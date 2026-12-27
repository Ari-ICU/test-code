'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';

import {
  Sparkles,
  Layers,
  Plus,
  RefreshCw,
  X,
  Trash2,
  Pause,
  Play,
  Globe,
  Bot
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { accountsService } from '@/services';

const KHMER_TRANSLATOR_ROSTER = ['បញ្ញា (Panya)', 'សុភាព (Sopheap)', 'វិជ្ជា (Vichea)', 'សោភា (Sophea)', 'រតនា (Ratana)', 'ធីតា (Thida)'];
const KHMER_PRO_REVIEWER_NAME = 'ឧត្តម (Oudom)';
const KHMER_CHATGPT_ROSTER = ['គតិ (Kati)', 'នាថ (Neath)', 'មេត្តា (Meta)', 'បុប្ផា (Bopha)'];

function resolveAccountAgentName(a: PoolAccount, accounts: PoolAccount[], idx: number, gpt: boolean): string {
  if (a.agentName?.trim()) return a.agentName.trim();
  if (gpt) return KHMER_CHATGPT_ROSTER[idx % KHMER_CHATGPT_ROSTER.length];
  if (a.isPrimary || a.id === 'acc_primary') return KHMER_PRO_REVIEWER_NAME;
  const nonPrimaryIdx = accounts.slice(0, idx).filter((x) => !x.isPrimary && x.id !== 'acc_primary').length;
  return KHMER_TRANSLATOR_ROSTER[nonPrimaryIdx % KHMER_TRANSLATOR_ROSTER.length];
}

function resolveAccountRoomLabel(a: PoolAccount, gpt: boolean): string {
  if (gpt) return 'Room 103 · Final QA';
  if (a.isPrimary || a.id === 'acc_primary') return 'Room 102 · Pro QA';
  return 'Room 101 · Translator';
}

export interface PoolAccount {
  id: string;
  provider?: 'gemini' | 'chatgpt';
  email: string;
  name?: string;
  agentName?: string;
  maskedEmail: string;
  status: 'ready' | 'in_flight' | 'cooldown' | 'error' | 'login_required' | 'disconnected';
  requestsServed: number;
  inFlight: number;
  model: string;
  tier: 'FREE' | 'PLUS' | 'PRO' | 'ULTRA' | 'WORKSPACE' | 'UNKNOWN';
  plan?:
    | 'FREE'
    | 'GOOGLE_AI_PLUS'
    | 'GOOGLE_AI_PRO'
    | 'GOOGLE_AI_ULTRA'
    | 'WORKSPACE_OR_ORGANIZATION'
    | 'UNKNOWN';
  planLabel?: string;
  planLastSeen?: boolean;
  planVerified?: boolean;
  availableModels?: string[];
  lastDetectedAt?: string;
  latencyMs: number;
  successRate: number;
  lastActive: string;
  isPrimary?: boolean;
  sharedChrome?: boolean;
  connected?: boolean;
  busy?: boolean;
  switchPending?: boolean;
  googleAccountIndex?: number;
  debugPort?: number;
  profileDir?: string;
}

function getPlanBadgeClasses(plan?: string, planVerified?: boolean): string {
  if (!planVerified || !plan || plan === 'UNKNOWN') {
    return 'bg-amber-500/15 text-amber-300 border-amber-500/35';
  }
  switch (plan) {
    case 'GOOGLE_AI_ULTRA':
      return 'bg-cyan-500/15 text-cyan-300 border-cyan-500/35';
    case 'GOOGLE_AI_PRO':
      return 'bg-purple-500/20 text-purple-200 border-purple-500/40';
    case 'GOOGLE_AI_PLUS':
    case 'WORKSPACE_OR_ORGANIZATION':
      return 'bg-blue-500/15 text-blue-300 border-blue-500/35';
    case 'FREE':
    default:
      return 'bg-zinc-700/40 text-zinc-300 border-zinc-600/40';
  }
}

export interface PoolSummary {
  core: {
    name: string;
    status: string;
    message: string;
    activeRequests: number;
    totalServed: number;
    readyCount: number;
    poolCount: number;
    cooldownCount: number;
    errorCount: number;
    mode: string;
  };
  accounts: PoolAccount[];
}

function formatLatency(ms?: number) {
  if (!ms || ms <= 0) return '—';
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms)}ms`;
}

type Provider = 'gemini' | 'chatgpt';
const labels = {
  cooldown: 'Paused',
  error: 'Error',
  login_required: 'Sign in',
  ready: 'Ready',
  in_flight: 'Working',
  disconnected: 'Offline'
};
export function displayStatus(a: PoolAccount) {
  if (a.switchPending) return 'Verify account';
  if (a.status === 'cooldown' || a.status === 'error') return labels[a.status];
  if (a.connected === false) return 'Offline';
  if (a.busy) return 'Working';
  return labels[a.status] || 'Unknown';
}

export function AccountGroup({
  provider,
  accounts,
  pending,
  run
}: {
  provider: Provider;
  accounts: PoolAccount[];
  pending: boolean;
  run: (task: () => Promise<string>) => void;
}) {
  const [remove, setRemovalId] = useState('');
  const gpt = provider === 'chatgpt';
  const Icon = gpt ? Bot : Sparkles;
  const title = gpt ? 'ChatGPT' : 'Gemini';
  const color = gpt ? 'text-teal-300 bg-teal-400/10' : 'text-violet-300 bg-violet-400/10';
  const ready = accounts.filter((a) => ['Ready', 'Working'].includes(displayStatus(a))).length;
  return (
    <section
      id={provider}
      className="rounded-2xl border border-white/10 bg-[#12151b] overflow-hidden scroll-mt-16"
    >
      <div className="flex items-center flex-wrap gap-3 px-4 sm:px-6 py-4 border-b border-white/[.07]">
        <span className={'rounded-xl p-2.5 ' + color}>
          <Icon size={19} />
        </span>
        <div className="flex-1 min-w-[160px]">
          <h2 className="font-semibold text-base">
            {title}{' '}
            <span className="ml-2 text-xs font-normal text-zinc-400">
              {ready} / {accounts.length} online
            </span>
          </h2>
          <p className="text-xs text-zinc-400">
            {gpt ? 'Room 103 · Final Khmer review' : 'Rooms 101 & 102 · Translation and semantic review'}
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          className={color}
          onClick={() =>
            run(async () => {
              const a = await accountsService.launchNew({ provider });
              if (a.status === 'error') throw Error('Chrome could not start. Use Open to retry.');
              return gpt
                ? 'New Chrome profile opened. Sign in to ChatGPT and select Verify.'
                : 'Sign in to Google in the new Gemini tab, then select Verify.';
            })
          }
        >
          <Plus size={15} />
          {gpt ? 'New QA profile' : 'Add Gemini'}
        </Button>
      </div>
      {!accounts.length && <p className="p-6 text-sm text-zinc-400">No {title} profiles connected.</p>}
      <div className="divide-y divide-white/[.07]">
        {accounts.map((a, i) => {
          const status = displayStatus(a);
          const active = status === 'Ready' || status === 'Working';
          const port = a.debugPort ? 'Chrome :' + a.debugPort : 'Chrome';
          const model =
            a.model && !['UNKNOWN', 'Unavailable', 'Detecting...'].includes(a.model) ? a.model : null;
          return (
            <article key={a.id} className="px-4 sm:px-6 py-4 hover:bg-white/[.015]">
              <div className="flex flex-col lg:flex-row lg:items-center gap-3">
                <div className="flex gap-3 items-start flex-1 min-w-0">
                  <span
                    className={
                      'mt-0.5 rounded-full text-xs font-mono w-9 h-9 grid place-items-center shrink-0 ' +
                      color
                    }
                  >
                    {gpt ? 'Q' : 'G'}
                    {i + 1}
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center flex-wrap gap-2">
                      <h3 className="font-semibold text-sm text-zinc-100">
                        {a.switchPending ? 'Confirm active account' : resolveAccountAgentName(a, accounts, i, gpt)}
                      </h3>
                      <span className="text-[11px] px-1.5 py-0.5 rounded bg-white/[.05] border border-white/10 text-zinc-300">
                        {resolveAccountRoomLabel(a, gpt)}
                      </span>
                      {!a.switchPending && (
                        <span className="text-xs text-zinc-400 break-all">{a.email}</span>
                      )}
                      {a.isPrimary && <span className="text-xs text-zinc-400">Primary</span>}
                      <span
                        className={
                          'text-xs ' +
                          (active
                            ? 'text-emerald-300'
                            : status === 'Offline'
                              ? 'text-zinc-400'
                              : 'text-amber-300')
                        }
                      >
                        ● {status}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1.5 text-xs text-zinc-400">
                      <span className="font-mono">
                        {port}
                        {!gpt ? ' · /u/' + (a.googleAccountIndex ?? 0) : ''}
                      </span>
                      {!a.switchPending && (
                        <span
                          className={
                            'text-[11px] border rounded-md px-1.5 py-0.5 ' +
                            getPlanBadgeClasses(a.plan, a.planVerified)
                          }
                        >
                          {a.planLabel || a.tier}
                          {a.planVerified ? (active && !a.planLastSeen ? ' · Verified' : ' · Last seen') : ''}
                        </span>
                      )}
                      <span>{a.requestsServed || 0} tasks</span>
                      <span>{formatLatency(a.latencyMs)}</span>
                      {model && <span>{model}</span>}
                    </div>
                    {!!a.availableModels?.length && (
                      <details className="mt-1.5 text-xs text-zinc-400">
                        <summary className="cursor-pointer">
                          {a.availableModels.length} available models
                        </summary>
                        <p className="mt-1 break-words">{a.availableModels.join(' · ')}</p>
                      </details>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={pending}
                    onClick={() =>
                      run(async () => {
                        await accountsService.launchBrowser(a.id);
                        return port + ' opened.';
                      })
                    }
                  >
                    <Globe size={14} />
                    Open
                  </Button>
                  <Button
                    size="sm"
                    variant={a.switchPending ? 'success' : 'secondary'}
                    disabled={pending || a.busy}
                    onClick={() =>
                      run(async () => {
                        const result = await accountsService.checkAuth(a.id);
                        return result?.status?.status === 'ready'
                          ? 'Verified ' + (result.info?.email || title)
                          : 'Check sign-in in ' + port + ' and verify again.';
                      })
                    }
                  >
                    <RefreshCw size={13} />
                    Verify
                  </Button>
                  {!a.switchPending && ['ready', 'cooldown'].includes(a.status) && (
                    <Button
                      size="icon"
                      variant="ghost"
                      title={a.status === 'ready' ? 'Pause' : 'Resume'}
                      disabled={pending}
                      onClick={() =>
                        run(async () => {
                          await accountsService.toggleStatus(a.id);
                          return a.status === 'ready' ? 'Profile paused.' : 'Profile resumed.';
                        })
                      }
                    >
                      {a.status === 'ready' ? <Pause size={14} /> : <Play size={14} />}
                    </Button>
                  )}
                  {!a.isPrimary && (
                    <Button
                      size="icon"
                      variant="ghost"
                      title="Remove profile"
                      disabled={pending || a.busy}
                      onClick={() => setRemovalId(a.id)}
                    >
                      <Trash2 size={14} />
                    </Button>
                  )}
                </div>
              </div>
              {a.switchPending && (
                <p className="mt-3 text-xs leading-5 text-amber-200">
                  QA paused. Sign in to ChatGPT and select Verify to resume QA.
                </p>
              )}
              {remove === a.id && (
                <div className="flex items-center flex-wrap gap-2 mt-3 text-xs">
                  Remove this profile from Studio and close its managed Chrome window?
                  <Button variant="secondary" size="sm" onClick={() => setRemovalId('')}>
                    Cancel
                  </Button>
                  <Button
                    disabled={pending}
                    size="sm"
                    variant="destructive"
                    onClick={() =>
                      run(async () => {
                        await accountsService.deleteAccount(a.id);
                        setRemovalId('');
                        return 'Profile removed from Studio.';
                      })
                    }
                  >
                    Remove
                  </Button>
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}

export default function AccountPoolVisualizer() {
  const [data, set] = useState<PoolSummary | null>(null);
  const [pending, lock] = useState(false);
  const [message, notify] = useState('');
  const [offline, failed] = useState(false);
  const detected = React.useRef(false);
  const sequence = React.useRef(0);
  async function refresh() {
    const request = ++sequence.current;
    try {
      const pool = await accountsService.getPool<PoolSummary>();
      if (request === sequence.current) {
        set(pool);
        failed(false);
        if (
          !detected.current &&
          pool.accounts.some((a) => a.connected && !a.switchPending && !a.busy && !a.lastDetectedAt)
        ) {
          detected.current = true;
          void accountsService
            .detectAll()
            .then(() => refresh())
            .catch(() => notify('Automatic checks failed. Use Check all profiles to retry.'));
        }
      }
    } catch {
      if (request === sequence.current) failed(true);
    }
  }
  useEffect(() => {
    void refresh();
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, []);
  async function run(task: () => Promise<string>) {
    lock(true);
    notify('Updating Chrome profiles…');
    try {
      notify(await task());
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Could not update profiles.');
    } finally {
      await refresh();
      lock(false);
    }
  }
  const accounts = data?.accounts || [];
  return (
    <>
      <header className="border-b border-white/10 bg-[#12141a] px-4 sm:px-6 py-3 flex flex-wrap items-center gap-4 text-xs">
        <Link href="/" className="flex items-center gap-2 font-semibold text-sm">
          <img src="/logo.svg" alt="" className="w-6 h-6" />
          Khmer Studio
        </Link>
        <nav className="flex gap-1 items-center flex-wrap text-zinc-400">
          {[
            ['/', 'Workspace'],
            ['/recap', 'Recap'],
            ['/workforce', 'AI Workforce']
          ].map(([url, text]) => (
            <Link key={url} href={url} className="px-2 py-1 hover:text-white">
              {text}
            </Link>
          ))}
          <span aria-current="page" className="px-2.5 py-1.5 rounded-md bg-teal-400/10 text-teal-300">
            Accounts
          </span>
        </nav>
        <Link
          className="ml-auto hidden sm:inline-flex items-center gap-2 text-zinc-400 hover:text-teal-300"
          href="/workforce"
        >
          <Layers size={14} />
          View rooms →
        </Link>
      </header>
      <main className="w-full max-w-[1200px] mx-auto p-4 sm:p-8 space-y-5">
        <div className="flex gap-3 flex-wrap items-center justify-between">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Accounts</h1>
            <p className="text-sm text-zinc-400 mt-1">Manage browser profiles for translation and review.</p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Button
              size="sm"
              variant="default"
              disabled={pending || offline || accounts.length === 0}
              onClick={() =>
                run(async () => {
                  const res = await accountsService.connectAll<{
                    results?: {
                      launched?: string[];
                      alreadyConnected?: string[];
                      skipped?: string[];
                      failed?: Array<{ id: string; error: string }>;
                    };
                  }>();
                  const launched = res?.results?.launched?.length ?? 0;
                  const already = res?.results?.alreadyConnected?.length ?? 0;
                  const failedCount = res?.results?.failed?.length ?? 0;
                  if (launched === 0 && failedCount === 0 && already > 0) {
                    return `All ${already} profile${already === 1 ? '' : 's'} are already online.`;
                  }
                  const parts: string[] = [];
                  if (launched > 0) parts.push(`Connected ${launched}`);
                  if (already > 0) parts.push(`${already} already online`);
                  if (failedCount > 0) parts.push(`${failedCount} failed`);
                  return parts.length > 0 ? `${parts.join(' · ')}.` : 'Connect all complete.';
                })
              }
            >
              <Globe size={14} />
              Connect all
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={pending}
              onClick={() =>
                run(async () => {
                  await accountsService.detectAll();
                  return 'Profile checks complete.';
                })
              }
            >
              <RefreshCw className={pending ? 'animate-spin' : ''} size={14} />
              Check all profiles
            </Button>
          </div>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            ['Online', data?.core.readyCount],
            ['Working', data && accounts.filter((a) => a.busy).length],
            ['Tasks served', data?.core.totalServed],
            [
              'Need verification',
              data && accounts.filter((a) => a.switchPending || a.status === 'login_required').length
            ]
          ].map(([label, value]) => (
            <div key={label} className="rounded-xl bg-[#12151b] border border-white/[.08] px-4 py-3">
              <div className="text-xs text-zinc-400">{label}</div>
              <strong className="text-xl font-medium tabular-nums">{value ?? '—'}</strong>
            </div>
          ))}
        </div>
        {offline && (
          <p role="status" className="text-amber-300 text-sm">
            Cannot refresh accounts. Showing the last available status.
          </p>
        )}
        {message && (
          <div
            role="status"
            className="flex justify-between items-center bg-white/5 px-4 py-3 rounded-lg text-sm"
          >
            {message}
            <button aria-label="Dismiss" onClick={() => notify('')}>
              <X size={16} />
            </button>
          </div>
        )}
        {!data && !offline ? (
          <p>Loading profiles…</p>
        ) : (
          (['chatgpt', 'gemini'] as const).map((provider) => (
            <AccountGroup
              key={provider}
              provider={provider}
              accounts={accounts.filter((a) => (a.provider || 'gemini') === provider)}
              pending={pending || offline}
              run={run}
            />
          ))
        )}
      </main>
    </>
  );
}

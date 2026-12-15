'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Film,
  Plus,
  RefreshCw,
  X,
  Trash2,
  Pause,
  Play,
  Globe,
  AlertCircle
} from 'lucide-react';
import { Button } from '@/components/ui/button';

export interface PoolAccount {
  id: string;
  provider?: 'gemini' | 'chatgpt';
  email: string;
  name?: string;
  maskedEmail: string;
  status: 'ready' | 'in_flight' | 'cooldown' | 'error' | 'login_required' | 'disconnected';
  requestsServed: number;
  inFlight: number;
  model: string;
  tier: 'FREE' | 'PLUS' | 'PRO' | 'ULTRA' | 'WORKSPACE' | 'UNKNOWN';
  plan?: 'FREE' | 'GOOGLE_AI_PLUS' | 'GOOGLE_AI_PRO' | 'GOOGLE_AI_ULTRA' | 'WORKSPACE_OR_ORGANIZATION' | 'UNKNOWN';
  planLabel?: string;
  planVerified?: boolean;
  availableModels?: string[];
  lastDetectedAt?: string;
  latencyMs: number;
  successRate: number;
  lastActive: string;
  isPrimary?: boolean;
  sharedChrome?: boolean;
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

export default function AccountPoolVisualizer() {
  const [data, setData] = useState<PoolSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [isLaunchingChrome, setIsLaunchingChrome] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [detectingAll, setDetectingAll] = useState(false);
  const autoDetectedRef = React.useRef(false);

  const fetchPoolData = async () => {
    try {
      const res = await fetch('/api/accounts', { credentials: 'include' });
      if (res.ok) {
        const json = (await res.json()) as PoolSummary;
        setData(json);
        const needsDetect =
          !autoDetectedRef.current &&
          Array.isArray(json?.accounts) &&
          json.accounts.some((a) => !a.lastDetectedAt || a.model === 'Detecting...' || a.model === 'Unavailable');
        if (needsDetect) {
          autoDetectedRef.current = true;
          setDetectingAll(true);
          fetch('/api/accounts/detect-all', { method: 'POST', credentials: 'include' })
            .then((r) => (r.ok ? r.json() : null))
            .then((updated) => {
              if (updated) setData(updated);
            })
            .catch(() => {})
            .finally(() => setDetectingAll(false));
        }
      }
    } catch (_) {
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPoolData();
    const interval = setInterval(fetchPoolData, 5000);
    return () => clearInterval(interval);
  }, []);

  const handleLaunchNewChrome = async (provider: 'gemini' | 'chatgpt' = 'gemini') => {
    setIsLaunchingChrome(true);
    setActionMessage(
      provider === 'chatgpt'
        ? 'Opening ChatGPT Free tab in Chrome…'
        : 'Opening new Gemini account tab in Chrome…'
    );
    try {
      const res = await fetch('/api/accounts/launch-new', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider })
      });
      if (res.ok) {
        const acc = await res.json();
        setActionMessage(
          provider === 'chatgpt'
            ? `Opened ChatGPT tab in Chrome :${acc.debugPort}. Sign in to ChatGPT (Reviewer QA only).`
            : `Opened Gemini /u/${acc.googleAccountIndex ?? 0} tab in Chrome :${acc.debugPort}. Use "Add another account" in Google if needed.`
        );
        await fetchPoolData();
      }
    } catch (err: any) {
      setActionMessage(`Failed to open tab: ${err.message}`);
    } finally {
      setIsLaunchingChrome(false);
    }
  };

  const handleLaunchAccountChrome = async (accountId: string) => {
    try {
      setActionMessage('Bringing Chrome window to front…');
      await fetch(`/api/accounts/${accountId}/launch`, { method: 'POST' });
      await fetchPoolData();
      setTimeout(() => setActionMessage(null), 3500);
    } catch (_) {}
  };

  const handleCheckAccountAuth = async (accountId: string) => {
    try {
      setActionMessage('Verifying Google session…');
      const res = await fetch(`/api/accounts/${accountId}/check-auth`, { method: 'POST' });
      if (res.ok) {
        const json = await res.json();
        if (json.info?.email) {
          setActionMessage(`Verified: ${json.info.email}`);
        } else if (json.status?.status === 'ready') {
          setActionMessage('Gemini session is active and ready.');
        } else {
          setActionMessage('Sign-in required inside the opened Chrome window.');
        }
        await fetchPoolData();
        setTimeout(() => setActionMessage(null), 4500);
      }
    } catch (_) {}
  };

  const handleToggleStatus = async (id: string) => {
    try {
      await fetch(`/api/accounts/${id}/toggle`, { method: 'POST' });
      await fetchPoolData();
    } catch (_) {}
  };

  const confirmDeleteAccount = async () => {
    if (!confirmDeleteId) return;
    const id = confirmDeleteId;
    setConfirmDeleteId(null);
    try {
      await fetch(`/api/accounts/${id}`, { method: 'DELETE' });
      await fetchPoolData();
    } catch (_) {}
  };

  const accounts = data?.accounts || [];
  const core = data?.core || {
    name: 'Core',
    status: 'ready',
    message: 'all accounts ready',
    activeRequests: 0,
    totalServed: 0,
    readyCount: accounts.length,
    poolCount: accounts.length,
    cooldownCount: 0,
    errorCount: 0,
    mode: 'Round-Robin'
  };

  return (
    <div className="min-h-screen bg-[#08090c] text-zinc-100 flex flex-col font-sans">
      {/* Minimalist Top Bar (Matches Translate Studio) */}
      <header className="h-14 border-b border-white/[0.06] bg-[#08090c]/85 backdrop-blur-xl sticky top-0 z-40 px-5 sm:px-8 flex items-center justify-between gap-4">
        <div className="flex items-center gap-6">
          <Link href="/" className="flex items-center gap-2.5">
            <img src="/logo.svg" alt="Studio" className="w-7 h-7 rounded-lg" />
            <span className="text-sm font-semibold tracking-tight text-white">Studio</span>
          </Link>

          <nav className="flex items-center gap-1 text-xs">
            <Link
              href="/"
              className="px-2.5 py-1 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.04] transition-colors"
            >
              Translate
            </Link>
            <Link
              href="/workforce"
              className="px-2.5 py-1 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.04] transition-colors"
            >
              AI Workforce
            </Link>
            <span className="px-2.5 py-1 rounded-md bg-white/[0.08] text-white font-medium">
              Accounts
            </span>
          </nav>
        </div>

        <div className="flex items-center gap-2">
          <div className="hidden sm:flex items-center gap-2 px-2.5 py-1 rounded-full bg-white/[0.04] border border-white/[0.07] text-[11px] text-zinc-300">
            <span className={`w-1.5 h-1.5 rounded-full ${core.readyCount > 0 ? 'bg-emerald-400' : 'bg-zinc-500'}`} />
            <span>
              {core.readyCount} / {core.poolCount} ready
            </span>
          </div>

          <button
            type="button"
            onClick={fetchPoolData}
            className="p-1.5 rounded-md text-zinc-500 hover:text-zinc-200 hover:bg-white/[0.05] transition-colors"
            title="Refresh accounts"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>

          <Button
            size="sm"
            onClick={() => handleLaunchNewChrome('chatgpt')}
            disabled={isLaunchingChrome}
            className="h-8 px-3 text-xs gap-1.5 bg-teal-500/15 text-teal-200 border border-teal-500/35 hover:bg-teal-500/25 rounded-lg font-medium"
            title="Add a ChatGPT Free Chrome session dedicated to Reviewer QA only"
          >
            <Plus className="w-3.5 h-3.5" />
            Add ChatGPT (QA)
          </Button>

          <Button
            size="sm"
            onClick={() => handleLaunchNewChrome('gemini')}
            disabled={isLaunchingChrome}
            className="h-8 px-3.5 text-xs gap-1.5 bg-white text-black hover:bg-zinc-200 rounded-lg font-medium"
          >
            <Plus className="w-3.5 h-3.5" />
            {isLaunchingChrome ? 'Opening…' : 'Add Gemini'}
          </Button>
        </div>
      </header>

      {/* Subtle Toast-style Status Strip */}
      <AnimatePresence>
        {actionMessage && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            className="border-b border-white/[0.06] bg-white/[0.03] px-5 sm:px-8 py-2 text-xs text-zinc-300 flex items-center justify-between"
          >
            <span>{actionMessage}</span>
            <button
              type="button"
              onClick={() => setActionMessage(null)}
              className="text-zinc-500 hover:text-zinc-200 p-0.5"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <main className="flex-1 w-full max-w-[1000px] mx-auto px-4 sm:px-8 py-8 flex flex-col gap-6">
        {/* Page Heading */}
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-white">Accounts</h1>
          <p className="text-xs text-zinc-500 mt-1">
            All Gemini (/u/0, /u/1, /u/2…) and ChatGPT QA sessions run as tabs inside one shared Chrome window.
          </p>
        </div>

        {/* Unified Calm Metric Bar */}
        <div className="grid grid-cols-2 sm:grid-cols-4 rounded-2xl border border-white/[0.08] bg-[#101216] divide-y sm:divide-y-0 sm:divide-x divide-white/[0.06] overflow-hidden">
          <div className="px-5 py-4">
            <span className="text-[11px] text-zinc-500 block">Online</span>
            <span className="text-lg font-semibold text-white font-mono mt-1 block">
              {core.readyCount} <span className="text-xs font-normal text-zinc-500">/ {core.poolCount}</span>
            </span>
          </div>
          <div className="px-5 py-4">
            <span className="text-[11px] text-zinc-500 block">In-Flight</span>
            <span className="text-lg font-semibold text-white font-mono mt-1 block">
              {core.activeRequests || 0}
            </span>
          </div>
          <div className="px-5 py-4">
            <span className="text-[11px] text-zinc-500 block">Served</span>
            <span className="text-lg font-semibold text-white font-mono mt-1 block">
              {core.totalServed || 0}
            </span>
          </div>
          <div className="px-5 py-4">
            <span className="text-[11px] text-zinc-500 block">Routing</span>
            <span className="text-sm font-medium text-zinc-200 mt-1.5 block">
              Round-Robin
            </span>
          </div>
        </div>

        {/* Clean Account Rows */}
        <div className="rounded-2xl border border-white/[0.08] bg-[#101216] overflow-hidden divide-y divide-white/[0.05]">
          {accounts.map((acc) => {
            const isFlight = acc.status === 'in_flight' || (acc.inFlight || 0) > 0;
            const isReady = acc.status === 'ready';
            const isLoginReq = acc.status === 'login_required';

            const dotClass = isFlight
              ? 'bg-blue-400 animate-pulse'
              : isReady
              ? 'bg-emerald-400'
              : isLoginReq
              ? 'bg-amber-400 animate-pulse'
              : 'bg-zinc-600';

            return (
              <div
                key={acc.id}
                className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-white/[0.02] transition-colors"
              >
                {/* Left: Identity & Status */}
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="relative w-9 h-9 rounded-full bg-white/[0.06] flex items-center justify-center text-xs font-semibold text-zinc-200 flex-shrink-0">
                    {acc.email.charAt(0).toUpperCase()}
                    <span
                      className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ring-2 ring-[#101216] ${dotClass}`}
                    />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-medium text-white truncate">
                        {acc.email}
                      </span>
                      {acc.isPrimary && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/[0.06] text-zinc-400">
                          Primary
                        </span>
                      )}
                      {acc.provider === 'chatgpt' && (
                        <span className="text-[10px] px-2 py-0.5 rounded border font-medium bg-teal-500/15 text-teal-300 border-teal-500/35">
                          ChatGPT · Reviewer QA Only
                        </span>
                      )}
                      <span
                        className={`text-[10px] px-2 py-0.5 rounded border font-medium ${getPlanBadgeClasses(acc.plan, acc.planVerified)}`}
                      >
                        {detectingAll && !acc.lastDetectedAt
                          ? 'Detecting...'
                          : `${acc.planLabel || (acc.tier === 'FREE' ? 'Free' : 'Unknown')}${acc.planVerified ? ' · Verified' : ''}`}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-500 font-mono mt-1">
                      <span>:{acc.debugPort || 9223}</span>
                      {acc.provider !== 'chatgpt' && typeof acc.googleAccountIndex === 'number' && (
                        <>
                          <span>·</span>
                          <span>/u/{acc.googleAccountIndex}</span>
                        </>
                      )}
                      <span>·</span>
                      <span className="capitalize font-sans">
                        {acc.status.replace('_', ' ')}
                      </span>
                      <span>·</span>
                      <span>{acc.requestsServed || 0} tasks</span>
                      <span>·</span>
                      <span>{formatLatency(acc.latencyMs)}</span>
                      {acc.model && acc.model !== 'Unavailable' && acc.model !== 'Detecting...' && (
                        <>
                          <span>·</span>
                          <span className="font-sans text-zinc-300">Active: {acc.model}</span>
                        </>
                      )}
                    </div>
                    {Array.isArray(acc.availableModels) && acc.availableModels.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1 mt-1.5">
                        {acc.availableModels.map((mName) => (
                          <span
                            key={mName}
                            className="text-[10px] px-1.5 py-0.5 rounded bg-white/[0.04] border border-white/[0.08] text-zinc-300"
                          >
                            {mName}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Right: Quiet Action Controls */}
                <div className="flex items-center gap-1.5 flex-shrink-0">
                  <button
                    type="button"
                    onClick={() => handleLaunchAccountChrome(acc.id)}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-xs font-medium bg-white/[0.05] hover:bg-white/[0.1] text-zinc-200 border border-white/[0.08] transition-colors"
                    title="Bring Chrome window to front"
                  >
                    <Globe className="w-3.5 h-3.5 text-zinc-400" />
                    Open
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCheckAccountAuth(acc.id)}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-xs font-medium text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.05] border border-white/[0.06] transition-colors"
                    title="Verify Google sign-in"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Verify
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleStatus(acc.id)}
                    className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-zinc-500 hover:text-zinc-200 hover:bg-white/[0.05] transition-colors"
                    title={acc.status === 'ready' ? 'Pause account' : 'Resume account'}
                  >
                    {acc.status === 'ready' ? (
                      <Pause className="w-3.5 h-3.5" />
                    ) : (
                      <Play className="w-3.5 h-3.5 text-emerald-400" />
                    )}
                  </button>
                  {!acc.isPrimary && (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(acc.id)}
                      className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-zinc-500 hover:text-red-400 hover:bg-white/[0.05] transition-colors"
                      title="Remove account"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}

          <button
            type="button"
            onClick={() => handleLaunchNewChrome('gemini')}
            disabled={isLaunchingChrome}
            className="w-full px-5 py-3.5 text-xs text-zinc-400 hover:text-white hover:bg-white/[0.03] transition-colors flex items-center justify-center gap-2"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{isLaunchingChrome ? 'Opening Chrome window…' : 'Connect another Google account'}</span>
          </button>
        </div>
      </main>

      {/* Clean Delete Confirmation Modal */}
      <AnimatePresence>
        {confirmDeleteId && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setConfirmDeleteId(null)}
            className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ scale: 0.96, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.96, opacity: 0 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-2xl border border-white/[0.1] bg-[#12141a] p-5 shadow-2xl space-y-4"
            >
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-full bg-red-500/10 border border-red-500/20 flex items-center justify-center text-red-400 flex-shrink-0">
                  <AlertCircle className="w-4 h-4" />
                </div>
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold text-white">Remove account?</h3>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    Removes this account from the pool and closes its Chrome window.
                  </p>
                </div>
              </div>
              <div className="flex items-center justify-end gap-2">
                <Button size="sm" variant="secondary" onClick={() => setConfirmDeleteId(null)}>
                  Cancel
                </Button>
                <Button size="sm" variant="destructive" onClick={confirmDeleteAccount}>
                  Remove
                </Button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

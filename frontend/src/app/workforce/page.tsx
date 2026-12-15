'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Clock,
  Layers,
  Play,
  RefreshCw,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Square
} from 'lucide-react';
import {
  WorkforceSnapshotData,
  getTierBadgeClasses,
  getVerificationBadgeClasses
} from '@/components/studio/StudioWorkforcePanel';
import { WorkforceOfficeScene } from '@/components/studio/WorkforceOfficeScene';

interface JobSummary {
  id: string;
  fileName: string;
  status: string;
  cues?: any[];
}

function formatShortTime(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  } catch (_) {
    return iso;
  }
}

function getBatchBadge(stage: string): { label: string; cls: string } {
  switch (stage) {
    case 'translating':
      return { label: 'Translating', cls: 'bg-blue-500/15 text-blue-300 border-blue-500/35' };
    case 'translation_completed':
      return { label: 'Draft Ready', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35' };
    case 'reviewing':
      return { label: 'Reviewing', cls: 'bg-purple-500/15 text-purple-300 border-purple-500/35' };
    case 'changes_requested':
      return { label: 'Changes Requested', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/35' };
    case 'rechecking':
      return { label: 'Rechecking', cls: 'bg-purple-500/15 text-purple-300 border-purple-500/35' };
    case 'approved':
      return { label: 'Approved', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35' };
    case 'failed':
      return { label: 'Failed', cls: 'bg-red-500/15 text-red-300 border-red-500/35' };
    default:
      return { label: 'Waiting', cls: 'bg-zinc-700/30 text-zinc-400 border-zinc-600/40' };
  }
}

export default function WorkforcePage() {
  const [snapshot, setSnapshot] = useState<WorkforceSnapshotData | null>(null);
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'queue' | 'translation_qa' | 'timestamp_qa' | 'activity'>('queue');

  const fetchState = useCallback(async () => {
    try {
      const [wfRes, jobsRes] = await Promise.all([
        fetch('/api/workforce/state', { credentials: 'include' }),
        fetch('/api/jobs', { credentials: 'include' })
      ]);
      if (wfRes.ok) {
        const data = (await wfRes.json()) as WorkforceSnapshotData;
        setSnapshot(data);
        setSelectedJobId((prev) => prev || data.activeJobId || Object.keys(data.jobs || {})[0] || '');
      }
      if (jobsRes.ok) {
        const jData = await jobsRes.json();
        const list: JobSummary[] = Array.isArray(jData?.jobs) ? jData.jobs : [];
        setJobs(list);
        if (list.length > 0) {
          setSelectedJobId((prev) => prev || list[0].id);
        }
      }
    } catch (_) {}
  }, []);

  useEffect(() => {
    fetchState();
    const timer = setInterval(fetchState, 3000);

    let ws: WebSocket | null = null;
    try {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (
            msg?.type &&
            (msg.type.startsWith('employee_') ||
              msg.type.includes('batch') ||
              msg.type === 'timestamp_issue_found' ||
              msg.type === 'qa_approval_updated' ||
              msg.type === 'models_updated')
          ) {
            fetchState();
          }
        } catch (_) {}
      };
    } catch (_) {}

    return () => {
      clearInterval(timer);
      if (ws) ws.close();
    };
  }, [fetchState]);

  const handleVerifyModels = async () => {
    setBusy(true);
    setBannerError(null);
    try {
      const res = await fetch('/api/workforce/models/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ refresh: true })
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.message || `Verification failed (${res.status})`);
      }
      await fetchState();
    } catch (err: any) {
      setBannerError(err?.message || 'Could not verify models');
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateConfig = async (cfg: {
    translatorModel?: string;
    reviewerModel?: string;
    explicitFallbackModel?: string | null;
  }) => {
    setBusy(true);
    setBannerError(null);
    try {
      const res = await fetch('/api/workforce/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(cfg)
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.message || `Config update failed (${res.status})`);
      }
      await handleVerifyModels();
    } catch (err: any) {
      setBannerError(err?.message || 'Could not update config');
      setBusy(false);
    }
  };

  const handleJobAction = async (endpoint: string, body?: Record<string, any>) => {
    if (!selectedJobId) return;
    setBusy(true);
    setBannerError(null);
    try {
      const res = await fetch(`/api/workforce/jobs/${selectedJobId}/${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(body || {})
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.message || `Action failed (${res.status})`);
      }
      await fetchState();
    } catch (err: any) {
      setBannerError(err?.message || 'Workforce request failed');
    } finally {
      setBusy(false);
    }
  };

  const translator = snapshot?.employees?.gemini_translator;
  const reviewer = snapshot?.employees?.gemini_pro_reviewer;
  const jobState = selectedJobId ? snapshot?.jobs?.[selectedJobId] : undefined;
  const selectedJobMeta = useMemo(() => jobs.find((j) => j.id === selectedJobId), [jobs, selectedJobId]);
  const cuesCount = selectedJobMeta?.cues?.length || 0;

  const isRunning =
    translator?.status === 'WORKING' ||
    reviewer?.status === 'REVIEWING' ||
    jobState?.approvalStatus === 'in_progress';

  const discoveredModels = snapshot?.discoveredModels || [];
  const proModels = discoveredModels.filter((m) => (m.tier || (m.isPro ? 'PRO' : 'UNKNOWN')) === 'PRO');
  const nonProModels = discoveredModels.filter((m) => (m.tier || (m.isPro ? 'PRO' : 'UNKNOWN')) !== 'PRO');
  const approvedBatches = (jobState?.batches || []).filter((b) => b.stage === 'approved').length;

  return (
    <div className="min-h-screen bg-[#0b0d11] text-zinc-100 flex flex-col font-sans">
      {/* Studio Top Bar */}
      <header className="h-11 px-4 border-b border-[#232732] bg-[#12141a] flex items-center justify-between gap-3 sticky top-0 z-30">
        <div className="flex items-center gap-3 min-w-0">
          <Link href="/" className="flex items-center gap-2 flex-shrink-0">
            <img src="/logo.svg" alt="Donghua Studio" className="w-6 h-6 rounded" />
            <span className="text-[13px] font-semibold tracking-tight text-zinc-100 hidden sm:inline">
              Donghua Studio
            </span>
          </Link>

          <div className="h-4 w-px bg-[#2a2e37]" />

          <nav className="flex items-center gap-1 text-xs">
            <Link
              href="/"
              className="px-2.5 py-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-[#1f2229] transition-colors"
            >
              Workspace
            </Link>
            <span className="px-2.5 py-1 rounded bg-[#232730] text-amber-300 font-medium inline-flex items-center gap-1.5">
              <Bot className="w-3.5 h-3.5" />
              AI Workforce
            </span>
            <Link
              href="/accounts"
              className="px-2.5 py-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-[#1f2229] transition-colors"
            >
              Accounts
            </Link>
          </nav>
        </div>

        <div className="flex items-center gap-2">
          <span className="hidden md:inline-flex items-center gap-1.5 text-[11px] text-zinc-400 bg-[#181b23] border border-[#262b36] px-2.5 py-1 rounded">
            Discovery:{' '}
            <span className="font-mono text-zinc-200 uppercase">
              {snapshot?.modelDiscoverySource || 'none'}
            </span>
            {snapshot?.lastVerifiedAt && (
              <span className="text-zinc-500">· {formatShortTime(snapshot.lastVerifiedAt)}</span>
            )}
          </span>
          <button
            type="button"
            onClick={handleVerifyModels}
            disabled={busy}
            className="inline-flex items-center gap-1.5 h-7 px-3 rounded bg-amber-500 hover:bg-amber-400 text-black font-semibold text-xs disabled:opacity-50 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
            Verify Models
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 py-5 space-y-5">
        {/* Top Action & Job Selector Bar */}
        <section className="rounded-xl bg-[#12141a] border border-[#232732] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-base font-semibold text-zinc-100 flex items-center gap-2">
              AI Workforce Studio Floor
              {jobState?.approvalStatus && (
                <span className="text-[11px] px-2 py-0.5 rounded bg-[#1b1f29] border border-[#2a2e37] text-zinc-300 capitalize font-normal">
                  {jobState.approvalStatus.replace(/_/g, ' ')}
                </span>
              )}
            </h1>
            <p className="text-xs text-zinc-400 mt-0.5">
              Live two-desk translation &amp; QA studio — Employee 1 translates batches and hands them off to Employee 2 for verification.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Select episode job"
              value={selectedJobId}
              onChange={(e) => setSelectedJobId(e.target.value)}
              className="h-8 min-w-[200px] rounded-md bg-[#181b23] border border-[#2a2e37] px-2.5 text-xs text-zinc-200"
            >
              {jobs.length === 0 ? (
                <option value="">No loaded episodes yet</option>
              ) : (
                jobs.map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.fileName} ({j.cues?.length || 0} lines)
                  </option>
                ))
              )}
            </select>

            {!isRunning ? (
              <>
                <button
                  type="button"
                  onClick={() => handleJobAction('start', { batchSize: 20 })}
                  disabled={!selectedJobId || cuesCount === 0 || busy}
                  className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-amber-500 hover:bg-amber-400 text-black font-semibold text-xs disabled:opacity-40 transition-colors"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  Run Full Pipeline
                </button>
                <button
                  type="button"
                  onClick={() => handleJobAction('review', { batchSize: 20 })}
                  disabled={!selectedJobId || cuesCount === 0 || busy}
                  className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-[#1c202a] hover:bg-[#252a37] border border-[#2d3343] text-zinc-200 font-medium text-xs disabled:opacity-40 transition-colors"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-purple-400" />
                  Review Drafts
                </button>
                <button
                  type="button"
                  onClick={() => handleJobAction('retry', { batchSize: 20 })}
                  disabled={!selectedJobId || cuesCount === 0 || busy}
                  className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md bg-[#1c202a] hover:bg-[#252a37] border border-[#2d3343] text-zinc-300 text-xs disabled:opacity-40 transition-colors"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Retry Failed
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => handleJobAction('cancel')}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-red-500/20 hover:bg-red-500/30 border border-red-500/40 text-red-300 font-medium text-xs"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                Cancel Run
              </button>
            )}
          </div>
        </section>

        {bannerError && (
          <div className="rounded-lg bg-red-500/10 border border-red-500/35 px-3.5 py-2.5 text-xs text-red-300 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 flex-shrink-0" />
            <span>{bannerError}</span>
          </div>
        )}

        {/* Animated Two-Desk AI Office Floor */}
        <section>
          <WorkforceOfficeScene
            translator={translator}
            reviewer={reviewer}
            activeBatchCount={jobState?.batches?.length || 0}
            approvedBatchCount={approvedBatches}
          />
        </section>

        {/* Bottom Workspace Grid: Queue & QA (Left) + Model Configuration & Discovered Models (Right) */}
        <section className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {/* Left 2 cols: Batch Queue, Translation QA, Timing QA, Live Activity */}
          <div className="lg:col-span-2 rounded-xl bg-[#12141a] border border-[#232732] p-4 flex flex-col space-y-3">
            <div className="flex flex-wrap items-center gap-1.5 border-b border-[#232732] pb-3 text-xs">
              {(
                [
                  { id: 'queue', label: `Batch Queue (${jobState?.batches?.length || 0})`, icon: Layers },
                  {
                    id: 'translation_qa',
                    label: `Translation QA (${jobState?.translationFindings?.length || 0})`,
                    icon: CheckCircle2
                  },
                  {
                    id: 'timestamp_qa',
                    label: `Timing QA (${jobState?.timestampProposals?.length || 0})`,
                    icon: Clock
                  },
                  { id: 'activity', label: 'Live Activity', icon: Activity }
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium transition-colors ${
                      activeTab === tab.id
                        ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                        : 'bg-[#181b23] text-zinc-400 hover:text-zinc-200 border border-transparent'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {activeTab === 'queue' && (
              <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
                {jobState?.batches?.length ? (
                  jobState.batches.map((b) => {
                    const st = getBatchBadge(b.stage);
                    return (
                      <div
                        key={b.batchIndex}
                        className="rounded-lg bg-[#161922] border border-[#242936] px-3 py-2.5 flex items-center justify-between gap-3 text-xs"
                      >
                        <div>
                          <div className="font-medium text-zinc-100">
                            Batch #{b.batchIndex + 1}{' '}
                            <span className="font-mono text-[11px] text-zinc-500">
                              (Lines {b.startCueIndex + 1}–{b.endCueIndex + 1})
                            </span>
                          </div>
                          <div className="text-[11px] text-zinc-400 mt-0.5">
                            Draft: {b.translatedCount} · Approved: {b.approvedCount} · Corrected: {b.correctedCount}
                          </div>
                          {b.lastError && <div className="text-[11px] text-red-400 mt-1">{b.lastError}</div>}
                        </div>
                        <span className={`px-2.5 py-0.5 rounded-full border text-[11px] font-medium ${st.cls}`}>
                          {st.label}
                        </span>
                      </div>
                    );
                  })
                ) : (
                  <div className="py-10 text-center text-xs text-zinc-500">
                    No active batches yet. Select an episode with subtitle cues and click <strong>Run Full Pipeline</strong>.
                  </div>
                )}
              </div>
            )}

            {activeTab === 'translation_qa' && (
              <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
                {jobState?.translationFindings?.length ? (
                  jobState.translationFindings.map((f) => (
                    <div key={f.id} className="rounded-lg bg-[#161922] border border-[#242936] p-3 space-y-1 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-amber-300">Cue #{f.cueIndex + 1}</span>
                        <span className={f.applied ? 'text-emerald-400' : 'text-red-400'}>
                          {f.applied ? 'Applied' : 'Needs Review'}
                        </span>
                      </div>
                      <div className="text-zinc-400">{f.message}</div>
                      {f.suggestedKhmer && (
                        <div className="font-khmer text-zinc-100 bg-[#0e1016] rounded px-2.5 py-1.5 border border-[#232734]">
                          {f.suggestedKhmer}
                        </div>
                      )}
                    </div>
                  ))
                ) : (
                  <div className="py-10 text-center text-xs text-zinc-500">No translation QA findings recorded yet.</div>
                )}
              </div>
            )}

            {activeTab === 'timestamp_qa' && (
              <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
                {jobState?.timestampProposals?.length ? (
                  jobState.timestampProposals.map((p) => (
                    <div key={p.id} className="rounded-lg bg-[#161922] border border-[#242936] p-3 space-y-1.5 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-purple-300">Cue #{p.cueIndex + 1} Timing Proposal</span>
                        <span className="capitalize text-zinc-400">{p.status}</span>
                      </div>
                      <div className="font-mono text-zinc-200">
                        {p.originalStartMs}ms–{p.originalEndMs}ms -&gt; {p.proposedStartMs}ms–{p.proposedEndMs}ms
                      </div>
                      <div className="text-zinc-400">{p.reason}</div>
                      {p.validationError && <div className="text-red-400">{p.validationError}</div>}
                      {p.status === 'proposed' && (
                        <div className="flex items-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => handleJobAction(`proposals/${p.id}/approve`)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 text-[11px]"
                          >
                            <Check className="w-3.5 h-3.5" />
                            Approve
                          </button>
                          <button
                            type="button"
                            onClick={() => handleJobAction(`proposals/${p.id}/reject`)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-zinc-700/40 hover:bg-zinc-700/60 border border-zinc-600/50 text-zinc-300 text-[11px]"
                          >
                            Reject
                          </button>
                        </div>
                      )}
                    </div>
                  ))
                ) : (
                  <div className="py-10 text-center text-xs text-zinc-500">No timestamp proposals awaiting review.</div>
                )}
              </div>
            )}

            {activeTab === 'activity' && (
              <div className="space-y-1.5 max-h-[380px] overflow-y-auto pr-1 font-mono text-[11px]">
                {snapshot?.activityLog?.length ? (
                  [...snapshot.activityLog]
                    .reverse()
                    .slice(0, 30)
                    .map((ev) => (
                      <div key={ev.id} className="rounded-md bg-[#161922] border border-[#232734] px-3 py-2">
                        <div className="flex items-center justify-between text-zinc-500 text-[10px]">
                          <span>{ev.event}</span>
                          <span>{formatShortTime(ev.timestamp)}</span>
                        </div>
                        <div className="text-zinc-200 font-sans text-xs mt-0.5">{ev.message}</div>
                      </div>
                    ))
                ) : (
                  <div className="py-10 text-center text-xs text-zinc-500 font-sans">
                    No workforce activity recorded yet.
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right Col: Model Configuration + Discovered Live Models */}
          <div className="rounded-xl bg-[#12141a] border border-[#232732] p-4 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-200 flex items-center gap-1.5">
                <Settings2 className="w-4 h-4 text-amber-400" />
                Model Configuration
              </h2>
              <span className="text-[10px] font-mono uppercase text-zinc-400">
                {snapshot?.modelDiscoverySource || 'none'}
              </span>
            </div>

            {(snapshot?.configWarnings?.length || 0) > 0 && (
              <div className="space-y-1.5">
                {snapshot!.configWarnings!.map((w, i) => (
                  <div
                    key={i}
                    className="rounded-md bg-amber-500/10 border border-amber-500/35 px-2.5 py-2 text-[11px] text-amber-200 flex items-start gap-1.5"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-400 flex-shrink-0 mt-0.5" />
                    <span>{w}</span>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-3 text-xs">
              <div className="space-y-1">
                <label className="block text-zinc-400 text-[11px] font-medium">Translator Model</label>
                <select
                  value={snapshot?.modelConfig?.translatorModel || ''}
                  disabled={busy || discoveredModels.length === 0}
                  onChange={(e) => handleUpdateConfig({ translatorModel: e.target.value })}
                  className="w-full h-8 rounded-md bg-[#181b23] border border-[#2a2e37] px-2 text-xs text-zinc-200 disabled:opacity-50"
                >
                  <option value="">Auto-select first discovered model</option>
                  {discoveredModels.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.name} [{m.tier || 'UNKNOWN'} · {m.verificationSource || 'UNVERIFIED'}]
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="block text-zinc-400 text-[11px] font-medium">
                  Pro Reviewer Model (Verified PRO Only)
                </label>
                <select
                  value={snapshot?.modelConfig?.reviewerModel || ''}
                  disabled={busy || proModels.length === 0}
                  onChange={(e) => handleUpdateConfig({ reviewerModel: e.target.value })}
                  className="w-full h-8 rounded-md bg-[#181b23] border border-[#2a2e37] px-2 text-xs text-zinc-200 disabled:opacity-50"
                >
                  {proModels.length === 0 ? (
                    <option value="">No verified Pro model in live picker</option>
                  ) : (
                    <>
                      <option value="">Auto-select verified Pro model</option>
                      {proModels.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.name} [PRO · {m.verificationSource || 'LIVE'}]
                        </option>
                      ))}
                    </>
                  )}
                </select>
              </div>

              <div className="space-y-1">
                <label className="block text-zinc-400 text-[11px] font-medium">
                  Explicit Standard-Model Fallback
                </label>
                <select
                  value={snapshot?.modelConfig?.explicitFallbackModel || ''}
                  disabled={busy || discoveredModels.length === 0}
                  onChange={(e) => handleUpdateConfig({ explicitFallbackModel: e.target.value || null })}
                  className="w-full h-8 rounded-md bg-[#181b23] border border-[#2a2e37] px-2 text-xs text-zinc-200 disabled:opacity-50"
                >
                  <option value="">Disabled (require verified Gemini Pro)</option>
                  {(nonProModels.length > 0 ? nonProModels : discoveredModels).map((m) => (
                    <option key={m.value} value={m.value}>
                      STANDARD FALLBACK: {m.name} [{m.tier || 'UNKNOWN'}]
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Discovered Live Models List */}
            <div className="pt-2 border-t border-[#232732] space-y-2">
              <div className="text-[11px] font-medium text-zinc-400">
                Discovered Live Models ({discoveredModels.length})
              </div>
              {discoveredModels.length > 0 ? (
                <div className="space-y-1.5">
                  {discoveredModels.map((m) => (
                    <div
                      key={m.value}
                      className="rounded-md bg-[#161922] border border-[#232734] px-2.5 py-2 flex items-center justify-between gap-2 text-[11px]"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-zinc-200 truncate">{m.name}</div>
                        {m.description && <div className="text-[10px] text-zinc-500 truncate">{m.description}</div>}
                      </div>
                      <div className="flex items-center gap-1 flex-shrink-0">
                        <span
                          className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold uppercase ${getTierBadgeClasses(m.tier)}`}
                        >
                          {m.tier || 'UNKNOWN'}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold uppercase ${getVerificationBadgeClasses(m.verificationSource)}`}
                        >
                          {m.verificationSource || 'UNVERIFIED'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-[11px] text-zinc-500">
                  Click <strong>Verify Models</strong> to read models from the connected Gemini browser.
                </div>
              )}
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}

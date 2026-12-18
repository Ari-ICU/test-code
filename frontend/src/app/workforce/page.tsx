'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { getWebSocketUrl, jobsService, workforceService } from '@/services';
import {
  Activity,
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Layers,
  Lock,
  Play,
  RefreshCw,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Square,
  UserCheck
} from 'lucide-react';
import {
  DetectionOverallStatus,
  WorkforceSnapshotData,
  formatModelOptionLabel,
  getTierBadgeClasses,
  getVerificationBadgeClasses,
  resolveMatchedModelValue
} from '@/components/studio/StudioWorkforcePanel';
import {
  AccessStatusValue,
  WorkforceOfficeScene,
  formatAccessStatusLabel,
  getAccessBadgeClasses
} from '@/components/studio/WorkforceOfficeScene';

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

function getDetectionStatusClasses(status: DetectionOverallStatus): string {
  switch (status) {
    case 'READY':
    case 'VERIFIED':
      return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35';
    case 'PARTIALLY_READY':
    case 'UNKNOWN':
      return 'bg-amber-500/15 text-amber-300 border-amber-500/35';
    case 'CONNECTING':
    case 'DETECTING':
      return 'bg-blue-500/15 text-blue-300 border-blue-500/35';
    case 'UNAVAILABLE':
    case 'ERROR':
    default:
      return 'bg-red-500/15 text-red-300 border-red-500/35';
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
  const [detecting, setDetecting] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'queue' | 'translation_qa' | 'timestamp_qa' | 'activity'>('queue');
  const [showAdvancedOverride, setShowAdvancedOverride] = useState(false);
  const autoDetectedRef = useRef(false);

  const fetchState = useCallback(async () => {
    try {
      const [wfResult, jobsResult] = await Promise.allSettled([
        workforceService.getState<WorkforceSnapshotData>(),
        jobsService.listJobs<{ jobs?: JobSummary[] }>()
      ]);
      let latestActiveJobId = '';
      if (wfResult.status === 'fulfilled' && wfResult.value) {
        const data = wfResult.value;
        setSnapshot(data);
        latestActiveJobId = data.activeJobId || '';

        // Only auto-trigger live detection when a Chrome browser is actually connected
        // (prevents premature "Browser is not open" checks before Chrome is launched).
        const anyBrowserConnected = Boolean(
          data.employees?.gemini_pro_reviewer?.browserStatus === 'CONNECTED' ||
            data.employees?.gemini_translator?.browserStatus === 'CONNECTED' ||
            data.translatorWorkers?.some((w) => w.browserStatus === 'CONNECTED' || w.connectionStatus === 'connected')
        );
        const needsDetection =
          anyBrowserConnected &&
          (!data.detection ||
            data.modelDiscoverySource === 'none' ||
            data.detection.status === 'UNAVAILABLE');

        if (!autoDetectedRef.current && needsDetection) {
          autoDetectedRef.current = true;
          setDetecting(true);
          workforceService
            .refreshDetection()
            .then(() => workforceService.getState<WorkforceSnapshotData>())
            .then((updated) => {
              if (updated) setSnapshot(updated);
            })
            .catch(() => {})
            .finally(() => setDetecting(false));
        }
      }
      if (jobsResult.status === 'fulfilled' && jobsResult.value) {
        const list: JobSummary[] = Array.isArray(jobsResult.value?.jobs) ? jobsResult.value.jobs : [];
        setJobs(list);
        const validIds = new Set(list.map((j) => j.id));
        const runningJob = list.find((j) => j.status === 'running' || j.status === 'starting');
        setSelectedJobId((prev) => {
          if (runningJob) return runningJob.id;
          if (latestActiveJobId && validIds.has(latestActiveJobId)) return latestActiveJobId;
          if (prev && validIds.has(prev)) return prev;
          return list[0]?.id || '';
        });
      }
    } catch (_) {}
  }, []);

  useEffect(() => {
    fetchState();
    const timer = setInterval(fetchState, 4000);

    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let closed = false;
    let lastWsFetch = 0;
    const scheduleFetch = () => {
      const now = Date.now();
      if (now - lastWsFetch < 250) return;
      lastWsFetch = now;
      fetchState();
    };
    const connectWs = () => {
      if (closed) return;
      try {
        ws = new WebSocket(getWebSocketUrl('/ws'));
        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data);
            if (msg?.type === 'init' && msg?.payload?.workforce) {
              setSnapshot(msg.payload.workforce);
              return;
            }
            if (msg?.type === 'workforce_state_updated' && msg?.payload) {
              setSnapshot(msg.payload);
              return;
            }
            if (
              msg?.type &&
              (msg.type === 'workforce_detection_updated' ||
                msg.type === 'workforce_diagnostic' ||
                msg.type === 'job_update' ||
                msg.type === 'job_cleared' ||
                msg.type === 'job_progress' ||
                msg.type === 'accounts_updated' ||
                msg.type === 'browser_status' ||
                msg.type.startsWith('employee_') ||
                msg.type.includes('batch') ||
                msg.type === 'timestamp_issue_found' ||
                msg.type === 'qa_approval_updated' ||
                msg.type === 'models_updated')
            ) {
              scheduleFetch();
            }
          } catch (_) {}
        };
        ws.onclose = () => {
          if (!closed) {
            reconnectTimer = setTimeout(connectWs, 2500);
          }
        };
      } catch (_) {}
    };
    connectWs();

    return () => {
      closed = true;
      clearInterval(timer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) ws.close();
    };
  }, [fetchState]);

  const handleDiagnosticRefresh = async () => {
    setBusy(true);
    setDetecting(true);
    setBannerError(null);
    try {
      await workforceService.refreshDetection();
      await fetchState();
    } catch (err: any) {
      setBannerError(err?.message || 'Could not refresh Gemini detection');
    } finally {
      setBusy(false);
      setDetecting(false);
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
      await workforceService.updateConfig(cfg);
      await handleDiagnosticRefresh();
    } catch (err: any) {
      setBannerError(err?.message || 'Could not update override');
      setBusy(false);
    }
  };

  const handleJobAction = async (endpoint: string, body?: Record<string, any>) => {
    if (!selectedJobId) return;
    setBusy(true);
    setBannerError(null);
    try {
      await workforceService.runJobAction(selectedJobId, endpoint, body || {});
      await fetchState();
    } catch (err: any) {
      setBannerError(err?.message || 'Workforce request failed');
    } finally {
      setBusy(false);
    }
  };

  const translator = snapshot?.employees?.gemini_translator;
  const reviewer = snapshot?.employees?.gemini_pro_reviewer;
  const detection = snapshot?.detection || null;
  const jobState = selectedJobId ? snapshot?.jobs?.[selectedJobId] : undefined;
  const selectedJobMeta = useMemo(() => jobs.find((j) => j.id === selectedJobId), [jobs, selectedJobId]);
  const cuesCount = selectedJobMeta?.cues?.length || 0;

  const isRunning =
    translator?.status === 'WORKING' ||
    reviewer?.status === 'REVIEWING' ||
    jobState?.approvalStatus === 'in_progress';

  const translatorReady =
    translator?.derivedStatus === 'READY' || translator?.derivedStatus === 'BUSY';
  const reviewerReady =
    reviewer?.derivedStatus === 'READY' || reviewer?.derivedStatus === 'BUSY';
  const overallStatus: DetectionOverallStatus = detecting
    ? 'DETECTING'
    : translatorReady && reviewerReady
    ? 'READY'
    : detection?.status || (snapshot ? 'UNKNOWN' : 'CONNECTING');

  const allDiscoveredModels = detection?.models?.discovered || [];
  const selectableModels = detection?.models?.verifiedSelectable || snapshot?.discoveredModels || [];
  const approvedBatches = (jobState?.batches || []).filter((b) => b.stage === 'approved').length;

  const reviewerModelAccessStatus: AccessStatusValue | null = useMemo(() => {
    if (!reviewer?.actualModel) return 'UNAVAILABLE';
    const match = allDiscoveredModels.find(
      (m) => m.value === reviewer.actualModel || m.name === reviewer.actualModelName
    );
    if (match?.verificationState) return match.verificationState;
    if (match?.selectionVerified) return 'SELECTION_VERIFIED';
    return match?.availability || (reviewer.connectionStatus === 'connected' ? 'AVAILABLE' : 'UNAVAILABLE');
  }, [reviewer, allDiscoveredModels]);

  return (
    <div className="min-h-screen bg-[#0b0d11] text-zinc-100 flex flex-col font-sans">
      {/* Studio Top Bar */}
      <header className="min-h-14 flex-wrap py-2 px-4 border-b border-[#232732] bg-[#12141a] flex items-center justify-between gap-3 sticky top-0 z-30">
        <div className="flex items-center gap-3 min-w-0">
          <Link href="/" className="flex items-center gap-2 flex-shrink-0">
            <img src="/logo.svg" alt="Khmer Studio" className="w-6 h-6 rounded" />
            <span className="text-[13px] font-semibold tracking-tight text-zinc-100 hidden sm:inline">
              Khmer Studio
            </span>
          </Link>

          <div className="h-4 w-px bg-[#2a2e37]" />

          <nav className="flex flex-wrap items-center gap-1 text-xs">
            <Link
              href="/"
              className="px-2.5 py-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-[#1f2229] transition-colors"
            >
              Workspace
            </Link>
            <Link href="/projects" className="px-2 py-1 text-zinc-400 hover:text-white">Projects</Link>
            <span className="px-2.5 py-1.5 rounded-md bg-teal-400/10 text-teal-300 font-medium inline-flex items-center gap-1.5">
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
          <span
            className={`hidden md:inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase px-2.5 py-1 rounded border ${getDetectionStatusClasses(overallStatus)}`}
          >
            {overallStatus}
          </span>
          <span className="hidden lg:inline-flex items-center gap-1.5 text-[11px] text-zinc-400 bg-[#181b23] border border-[#262b36] px-2.5 py-1 rounded">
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
            onClick={handleDiagnosticRefresh}
            disabled={busy || detecting}
            title="Diagnostic refresh (automatic detection runs on startup and account changes)"
            className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded bg-[#1f2229] hover:bg-[#262b36] border border-[#2c3140] text-zinc-200 font-medium text-[11px] disabled:opacity-50 transition-colors"
          >
            <RefreshCw className={`w-3 h-3 ${busy || detecting ? 'animate-spin' : ''}`} />
            Verify Models
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 py-5 space-y-5">
        {/* Top Action & Job Selector Bar */}
        <section className="rounded-xl bg-[#12141a] border border-[#232732] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold text-zinc-100 flex flex-wrap items-center gap-2">
              AI Workforce
              {jobState?.approvalStatus && (
                <span className="text-[11px] px-2 py-0.5 rounded bg-[#1b1f29] border border-[#2a2e37] text-zinc-300 capitalize font-normal">
                  {jobState.approvalStatus.replace(/_/g, ' ')}
                </span>
              )}
            </h1>
            <p className="text-xs text-zinc-400 mt-0.5">
              Gemini translation, semantic review and final Khmer QA.{' '}
              <Link className="text-teal-300 hover:underline" href="/accounts#chatgpt">Manage ChatGPT profiles →</Link>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Select episode job"
              value={selectedJobId}
              onChange={(e) => setSelectedJobId(e.target.value)}
              className="h-8 max-w-full min-w-0 sm:min-w-[200px] rounded-md bg-[#181b23] border border-[#2a2e37] px-2.5 text-xs text-zinc-200"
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
                  className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-teal-300 hover:bg-teal-200 text-black font-semibold text-xs disabled:opacity-40 transition-colors"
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

        {/* Animated Multi-Desk AI Office Floor */}
        <section>
          <WorkforceOfficeScene
            translator={translator}
            translatorWorkers={snapshot?.translatorWorkers}
            chatgptReviewer={(snapshot?.employees as any)?.chatgpt_reviewer}
            chatgptReviewers={(snapshot as any)?.chatgptReviewers}
            reviewer={reviewer}
            reviewerEmail={detection?.account?.emailMasked || null}
            reviewerDebugPort={detection?.account?.debugPort ?? null}
            reviewerPlanLabel={detection?.account?.planLabel || null}
            reviewerPlanVerified={Boolean(detection?.account?.planVerified)}
            reviewerModelAccessStatus={reviewerModelAccessStatus}
            activeBatchCount={jobState?.batches?.length || 0}
            approvedBatchCount={approvedBatches}
          />
        </section>

        {/* Bottom Workspace Grid: Queue & QA (Left) + Automatic Account & Capability Status (Right) */}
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
              <div className="space-y-2.5">
                {jobState?.batches?.length ? (() => {
                  const batches = jobState.batches;
                  const approvedCnt = batches.filter((b) => b.stage === 'approved').length;
                  const draftCnt = batches.filter((b) => b.stage === 'translation_completed').length;
                  const failedCnt = batches.filter((b) => b.stage === 'failed').length;
                  const activeCnt = batches.filter(
                    (b) => b.stage === 'translating' || b.stage === 'reviewing' || b.stage === 'rechecking'
                  ).length;
                  return (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#161922] border border-[#242936] px-3 py-2 text-[11px]">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-emerald-400 font-medium">{approvedCnt} Approved</span>
                          <span className="text-zinc-600">·</span>
                          <span className="text-sky-300">{draftCnt} Draft Ready</span>
                          {activeCnt > 0 && (
                            <>
                              <span className="text-zinc-600">·</span>
                              <span className="text-blue-400">{activeCnt} Active</span>
                            </>
                          )}
                          {failedCnt > 0 && (
                            <>
                              <span className="text-zinc-600">·</span>
                              <span className="text-red-400 font-medium">{failedCnt} Failed</span>
                            </>
                          )}
                        </div>
                        {failedCnt > 0 && !isRunning && (
                          <button
                            type="button"
                            onClick={() => handleJobAction('retry', { batchSize: 20 })}
                            disabled={busy}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-500/15 hover:bg-red-500/25 border border-red-500/35 text-red-200 text-[10px] font-medium disabled:opacity-40 transition-colors"
                          >
                            <RotateCcw className="w-3 h-3" />
                            Retry {failedCnt} Failed
                          </button>
                        )}
                      </div>
                      <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
                        {batches.map((b) => {
                          const st = getBatchBadge(b.stage);
                          return (
                            <div
                              key={b.batchIndex}
                              className={`rounded-lg bg-[#161922] border px-3 py-2.5 flex items-start justify-between gap-3 text-xs ${
                                b.stage === 'failed'
                                  ? 'border-red-500/35'
                                  : b.stage === 'approved'
                                  ? 'border-emerald-500/25'
                                  : 'border-[#242936]'
                              }`}
                            >
                              <div className="min-w-0">
                                <div className="font-medium text-zinc-100">
                                  Batch #{b.batchIndex + 1}{' '}
                                  <span className="font-mono text-[11px] text-zinc-500">
                                    (Lines {b.startCueIndex + 1}–{b.endCueIndex + 1})
                                  </span>
                                </div>
                                <div className="text-[11px] text-zinc-400 mt-0.5">
                                  Draft: {b.translatedCount} · Approved: {b.approvedCount} · Corrected: {b.correctedCount}
                                </div>
                                {b.lastError && (
                                  <div className="text-[11px] text-red-400 mt-1 break-words">{b.lastError}</div>
                                )}
                              </div>
                              <span className={`px-2.5 py-0.5 rounded-full border text-[11px] font-medium flex-shrink-0 ${st.cls}`}>
                                {st.label}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  );
                })() : (
                  <div className="py-10 text-center text-xs text-zinc-500">
                    No active batches yet. Select an episode with subtitle cues and click <strong>Run Full Pipeline</strong>.
                  </div>
                )}
              </div>
            )}

            {activeTab === 'translation_qa' && (
              <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                {jobState?.translationFindings?.length ? (
                  jobState.translationFindings.map((f: any) => (
                    <div key={f.id} className="rounded-lg bg-[#161922] border border-[#242936] p-3 space-y-2 text-xs">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-amber-300">Cue #{f.cueIndex + 1}</span>
                          {f.agent && (
                            <span
                              className={`text-[10px] px-1.5 py-0.5 rounded border font-medium ${
                                f.agent === 'chatgpt_reviewer'
                                  ? 'bg-teal-500/15 text-teal-300 border-teal-500/35'
                                  : 'bg-purple-500/15 text-purple-300 border-purple-500/35'
                              }`}
                            >
                              {f.agent === 'chatgpt_reviewer' ? 'ChatGPT Final QA' : 'Gemini Pro QA'}
                            </span>
                          )}
                        </div>
                        <span
                          className={
                            f.reverted
                              ? 'text-zinc-400'
                              : f.humanApproved
                              ? 'text-emerald-300 font-medium'
                              : f.applied
                              ? 'text-emerald-400'
                              : 'text-amber-400'
                          }
                        >
                          {f.reverted
                            ? 'Reverted to Draft'
                            : f.humanApproved
                            ? 'Human Approved'
                            : f.applied
                            ? 'Applied'
                            : 'Needs Review'}
                        </span>
                      </div>
                      <div className="text-zinc-400">{f.message}</div>
                      {f.originalKhmer && f.suggestedKhmer && f.originalKhmer !== f.suggestedKhmer && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                          <div className="rounded bg-[#0d0f15] border border-[#222634] px-2.5 py-1.5">
                            <span className="text-[10px] text-zinc-500 block mb-0.5">Original Draft</span>
                            <div className="font-khmer text-zinc-400">{f.originalKhmer}</div>
                          </div>
                          <div className="rounded bg-[#0e1318] border border-emerald-500/25 px-2.5 py-1.5">
                            <span className="text-[10px] text-emerald-400/80 block mb-0.5">Suggested Correction</span>
                            <div className="font-khmer text-zinc-100">{f.suggestedKhmer}</div>
                          </div>
                        </div>
                      )}
                      {f.suggestedKhmer && (!f.originalKhmer || f.originalKhmer === f.suggestedKhmer) && (
                        <div className="font-khmer text-zinc-100 bg-[#0e1016] rounded px-2.5 py-1.5 border border-[#232734]">
                          {f.suggestedKhmer}
                        </div>
                      )}
                      <div className="flex items-center gap-2 pt-0.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleJobAction(`findings/${f.id}/approve`)}
                          className="px-2.5 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 text-[11px] font-medium disabled:opacity-50"
                        >
                          Approve &amp; Lock
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleJobAction(`findings/${f.id}/revert`)}
                          className="px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 border border-zinc-600/50 text-zinc-300 text-[11px] font-medium disabled:opacity-50"
                        >
                          Revert to Draft
                        </button>
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="py-10 text-center text-xs text-zinc-500">No translation QA findings recorded yet.</div>
                )}
              </div>
            )}

            {activeTab === 'timestamp_qa' && (
              <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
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
              <div className="space-y-1.5 max-h-[420px] overflow-y-auto pr-1 font-mono text-[11px]">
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

          {/* Right Col: Automatic Detection Status Panel (Google Account + AI Workforce + Available Models) */}
          <div className="rounded-xl bg-[#12141a] border border-[#232732] p-4 space-y-4">
            {/* 1. Google Account */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-200 flex items-center gap-1.5">
                  <UserCheck className="w-4 h-4 text-emerald-400" />
                  Google Account
                </h2>
                <span
                  className={`px-2 py-0.5 rounded border text-[9px] font-semibold uppercase ${getDetectionStatusClasses(overallStatus)}`}
                >
                  {overallStatus}
                </span>
              </div>

              <div className="rounded-lg bg-[#161922] border border-[#232734] p-3 space-y-1.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-500">Browser</span>
                  <span
                    className={
                      reviewer?.browserStatus === 'CONNECTED'
                        ? 'text-emerald-400 font-medium'
                        : reviewer?.browserStatus === 'STARTING'
                        ? 'text-blue-300 font-medium'
                        : reviewer?.browserStatus === 'ERROR'
                        ? 'text-red-400 font-medium'
                        : 'text-zinc-400 font-medium'
                    }
                  >
                    {reviewer?.browserStatus || 'DISCONNECTED'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-500">Account</span>
                  <span className="font-mono text-zinc-100">
                    {detection?.account?.emailMasked ||
                      (reviewer?.authStatus === 'SIGNED_IN' || detection?.account?.signedIn
                        ? 'Signed in'
                        : reviewer?.authStatus === 'SIGNED_OUT' || reviewer?.authStatus === 'SESSION_EXPIRED'
                        ? 'Signed out'
                        : 'Not connected')}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-500">Detected Plan</span>
                  <span className="font-semibold text-zinc-100">
                    {detection?.account?.planLabel || 'Unknown'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-500">Verification</span>
                  <span
                    className={
                      detection?.account?.planVerified
                        ? 'text-emerald-400 font-medium'
                        : 'text-amber-300 font-medium'
                    }
                  >
                    {detection?.account?.planVerified ? 'Verified' : 'Unverified'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="text-zinc-500">Last Check</span>
                  <span className="font-mono text-zinc-400">
                    {formatShortTime(detection?.account?.lastCheckedAt || snapshot?.lastVerifiedAt)}
                  </span>
                </div>
              </div>
            </div>

            {/* 2. Automatic Workforce Assignment */}
            <div className="pt-2 border-t border-[#232732] space-y-2">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                AI Workforce Status
              </h3>
              <div className="rounded-lg bg-[#161922] border border-[#232734] p-3 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400">Gemini Translator</span>
                  <span className="font-mono text-emerald-300">
                    {translator?.actualModelName || translator?.actualModel || 'Unavailable'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400">Gemini Pro Reviewer</span>
                  <span
                    className={`font-mono ${
                      reviewer?.isExplicitFallback
                        ? 'text-amber-300'
                        : reviewer?.actualModel
                        ? 'text-purple-300'
                        : 'text-red-400'
                    }`}
                  >
                    {reviewer?.actualModelName || reviewer?.actualModel || 'Unavailable'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px] pt-1 border-t border-[#232734]">
                  <span className="text-zinc-500">Advanced Review</span>
                  <span
                    className={
                      detection?.capabilities?.advancedReview ||
                      (reviewer?.actualModel && !reviewer?.isExplicitFallback)
                        ? 'text-purple-300 font-medium'
                        : reviewer?.isExplicitFallback
                        ? 'text-amber-300 font-medium'
                        : 'text-zinc-400'
                    }
                  >
                    {detection?.capabilities?.advancedReview
                      ? 'Available (Auto)'
                      : reviewer?.actualModel && !reviewer?.isExplicitFallback
                      ? 'Auto-Selected'
                      : reviewer?.isExplicitFallback
                      ? 'STANDARD REVIEW FALLBACK'
                      : 'Unavailable'}
                  </span>
                </div>
                {reviewer?.derivedStatus === 'WAITING_FOR_MODEL' && selectableModels.length > 0 && (
                  <div className="pt-1.5 border-t border-[#232734] text-[10px] text-amber-300/90 flex items-center justify-between gap-2">
                    <span>
                      No explicit PRO badge on discovered models — pick a reviewer model explicitly if desired.
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowAdvancedOverride(true)}
                      className="px-2 py-0.5 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-200 font-medium flex-shrink-0"
                    >
                      Choose Model
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* 3. Available Models */}
            <div className="pt-2 border-t border-[#232732] space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  Available Models ({selectableModels.length} available
                  {allDiscoveredModels.length > selectableModels.length
                    ? ` / ${allDiscoveredModels.length} seen`
                    : ''}
                  )
                </h3>
                <span className="text-[10px] font-mono uppercase text-zinc-500">
                  {snapshot?.modelDiscoverySource || 'none'}
                </span>
              </div>

              {allDiscoveredModels.length > 0 ? (
                <div className="space-y-1.5">
                  {allDiscoveredModels.map((m) => {
                    const isLocked = m.availability === 'LOCKED';
                    return (
                      <div
                        key={m.value}
                        className={`rounded-md border px-2.5 py-2 flex items-center justify-between gap-2 text-[11px] ${
                          isLocked
                            ? 'bg-[#13151c] border-[#222530] opacity-60'
                            : 'bg-[#161922] border-[#232734]'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="font-medium text-zinc-200 flex items-center gap-1.5 truncate">
                            {isLocked && <Lock className="w-3 h-3 text-zinc-500 flex-shrink-0" />}
                            <span>{m.name}</span>
                          </div>
                          {m.description && (
                            <div className="text-[10px] text-zinc-500 truncate">{m.description}</div>
                          )}
                        </div>
                        <div className="flex items-center gap-1 flex-wrap justify-end flex-shrink-0">
                          <span
                            title="Model capability tier (independent of access status and subscription)"
                            className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold uppercase ${
                              !m.tier || m.tier === 'UNKNOWN'
                                ? 'bg-zinc-800/80 text-amber-300 border-amber-500/35'
                                : getTierBadgeClasses(m.tier)
                            }`}
                          >
                            {m.tier || 'UNKNOWN'}
                          </span>
                          <span
                            title="Live model access / selection verification status"
                            className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold uppercase ${getAccessBadgeClasses(
                              isLocked
                                ? 'LOCKED'
                                : m.verificationState || (m.selectionVerified ? 'SELECTION_VERIFIED' : m.availability)
                            )}`}
                          >
                            {formatAccessStatusLabel(
                              isLocked
                                ? 'LOCKED'
                                : m.verificationState || (m.selectionVerified ? 'SELECTION_VERIFIED' : m.availability)
                            )}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold uppercase ${getVerificationBadgeClasses(m.verificationSource)}`}
                          >
                            {m.verificationSource || 'UNVERIFIED'}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="text-[11px] text-zinc-500">
                  {detecting
                    ? 'Detecting live Gemini models from your signed-in browser...'
                    : 'Waiting for connected Gemini browser session.'}
                </div>
              )}
            </div>

            {/* 4. Optional Manual Override (Collapsed by default) */}
            {(() => {
              const matchedTranslatorValue = resolveMatchedModelValue(
                snapshot?.modelConfig?.translatorModel,
                selectableModels
              );
              const matchedFallbackValue = resolveMatchedModelValue(
                snapshot?.modelConfig?.explicitFallbackModel,
                selectableModels
              );
              const savedTranslatorRaw = snapshot?.modelConfig?.translatorModel || '';
              const savedFallbackRaw = snapshot?.modelConfig?.explicitFallbackModel || '';
              const activeFallbackModel = selectableModels.find((m) => m.value === matchedFallbackValue);
              const hasActiveOverride = Boolean(matchedTranslatorValue || matchedFallbackValue);

              return (
                <div className="pt-2 border-t border-[#232732]">
                  <button
                    type="button"
                    onClick={() => setShowAdvancedOverride((v) => !v)}
                    className="w-full flex items-center justify-between gap-2 text-[11px] text-zinc-400 hover:text-zinc-200"
                  >
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <Settings2 className="w-3.5 h-3.5 flex-shrink-0" />
                      <span className="truncate">Manual Model Override (Optional)</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 flex-shrink-0">
                      {hasActiveOverride && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-amber-300 text-[9px] font-medium">
                          {activeFallbackModel ? activeFallbackModel.name : 'Custom'}
                        </span>
                      )}
                      {showAdvancedOverride ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5" />
                      )}
                    </span>
                  </button>

                  {showAdvancedOverride && (
                    <div className="mt-3 space-y-3 text-xs">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <label className="block text-zinc-400 text-[11px]">Draft Translator Model</label>
                          {savedTranslatorRaw && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleUpdateConfig({ translatorModel: '' })}
                              className="text-[10px] text-zinc-500 hover:text-zinc-300 disabled:opacity-40"
                            >
                              Reset to Auto
                            </button>
                          )}
                        </div>
                        <select
                          aria-label="Draft Translator Model"
                          value={matchedTranslatorValue || (savedTranslatorRaw ? `__saved__:${savedTranslatorRaw}` : '')}
                          disabled={busy || selectableModels.length === 0}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (!val.startsWith('__saved__:')) {
                              handleUpdateConfig({ translatorModel: val });
                            }
                          }}
                          className="w-full h-8 rounded-md bg-[#181b23] border border-[#2a2e37] px-2 text-xs text-zinc-200 disabled:opacity-50"
                        >
                          <option value="">Automatic (best available standard model)</option>
                          {savedTranslatorRaw && !matchedTranslatorValue && (
                            <option value={`__saved__:${savedTranslatorRaw}`} disabled>
                              Saved: {savedTranslatorRaw} (not in current live list)
                            </option>
                          )}
                          {selectableModels.map((m) => (
                            <option key={m.value} value={m.value}>
                              {formatModelOptionLabel(m)}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <label className="block text-zinc-400 text-[11px]">Pro QA Reviewer Override</label>
                          {savedFallbackRaw && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleUpdateConfig({ explicitFallbackModel: null })}
                              className="text-[10px] text-zinc-500 hover:text-zinc-300 disabled:opacity-40"
                            >
                              Reset to Auto
                            </button>
                          )}
                        </div>
                        <select
                          aria-label="Pro QA Reviewer Override"
                          value={matchedFallbackValue || (savedFallbackRaw ? `__saved__:${savedFallbackRaw}` : '')}
                          disabled={busy || selectableModels.length === 0}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (!val.startsWith('__saved__:')) {
                              handleUpdateConfig({ explicitFallbackModel: val || null });
                            }
                          }}
                          className="w-full h-8 rounded-md bg-[#181b23] border border-[#2a2e37] px-2 text-xs text-zinc-200 disabled:opacity-50"
                        >
                          <option value="">Automatic (auto-detect best Pro model)</option>
                          {savedFallbackRaw && !matchedFallbackValue && (
                            <option value={`__saved__:${savedFallbackRaw}`} disabled>
                              Saved: {savedFallbackRaw} (not in current live list)
                            </option>
                          )}
                          {selectableModels.map((m) => (
                            <option key={m.value} value={m.value}>
                              {formatModelOptionLabel(m)}
                            </option>
                          ))}
                        </select>
                        <p className="text-[10px] text-zinc-500 leading-relaxed">
                          Optional. Leave on <span className="text-zinc-300">Automatic</span> to auto-select the best
                          unlocked Pro model (e.g. <span className="text-purple-300">4 Neon</span>) on verified Google AI
                          Pro/Ultra accounts.
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        </section>
      </main>
    </div>
  );
}

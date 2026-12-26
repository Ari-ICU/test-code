'use client';

import { ChangedText } from '@/components/studio/ReviewChanges';
import { BatchReviewResults, batchStatus, canResumeReview, getBatchBadge } from '@/components/studio/BatchReviewResults';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import GeminiAccountCard from '@/components/studio/GeminiAccountCard';
import { Dropdown } from '@/components/ui/dropdown';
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
  Square
} from 'lucide-react';
import {
  DetectionOverallStatus,
  WorkforceSnapshotData,
  formatModelOptionLabel,
  getTierBadgeClasses,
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
          if (prev && validIds.has(prev)) return prev;
          if (runningJob) return runningJob.id;
          if (latestActiveJobId && validIds.has(latestActiveJobId)) return latestActiveJobId;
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

  const isRunning = snapshot?.runtime?.activeIds.includes(selectedJobId) ??
    (translator?.status === 'WORKING' || reviewer?.status === 'REVIEWING' || jobState?.approvalStatus === 'in_progress');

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
  const [unresolvedOnly, setUnresolvedOnly] = useState(false);
  const findings = (jobState?.translationFindings || []).filter(f => !unresolvedOnly || (!f.humanApproved && !f.reverted));
  const approvedBatches = (jobState?.batches || []).filter(b => ['approved','ai_corrected'].includes(batchStatus(b))).length;

  const completed = jobState?.batches.filter(b => b.geminiReview?.status === 'completed' &&
    ['completed','skipped'].includes(b.chatgptReview?.status || '')).length || 0;
  const elapsed = Date.now() - Date.parse(jobState?.startedAt || '');
  const remaining = (jobState?.batches.length || 0) - completed;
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
    <div className="min-h-screen bg-[#090b10] bg-[radial-gradient(ellipse_at_top,_rgba(20,184,166,0.07),_transparent_55%)] text-zinc-100 flex flex-col font-sans">
      {/* Studio Top Bar */}
      <header className="min-h-14 flex-wrap py-2.5 px-5 border-b border-white/[0.06] bg-[#0d1017]/85 backdrop-blur-xl flex items-center justify-between gap-3 sticky top-0 z-30">
        <div className="flex items-center gap-3.5 min-w-0">
          <Link href="/" className="flex items-center gap-2.5 flex-shrink-0 group">
            <img src="/logo.svg" alt="Khmer Studio" className="w-6 h-6 rounded-md ring-1 ring-white/10 group-hover:ring-teal-400/50 transition-all" />
            <span className="text-[13px] font-semibold tracking-tight text-zinc-100 hidden sm:inline">
              Khmer Studio
            </span>
          </Link>

          <div className="h-4 w-px bg-white/10" />

          <nav className="flex flex-wrap items-center gap-1 text-xs">
            <Link
              href="/"
              className="px-3 py-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.05] transition-colors"
            >
              Workspace
            </Link>
            <Link
              href="/recap"
              className="px-3 py-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.05] transition-colors"
            >
              Recap
            </Link>
            <span className="px-3 py-1.5 rounded-lg bg-teal-400/15 text-teal-200 ring-1 ring-inset ring-teal-400/25 font-medium inline-flex items-center gap-1.5">
              <Bot className="w-3.5 h-3.5 text-teal-300" />
              AI Workforce
            </span>
            <Link
              href="/accounts"
              className="px-3 py-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.05] transition-colors"
            >
              Accounts
            </Link>
          </nav>
        </div>

        <div className="flex items-center gap-2.5">
          <span
            className={`hidden md:inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide px-2.5 py-1 rounded-full border ${getDetectionStatusClasses(overallStatus)}`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${overallStatus === 'READY' || overallStatus === 'VERIFIED' ? 'bg-emerald-400 animate-pulse' : overallStatus === 'DETECTING' || overallStatus === 'CONNECTING' ? 'bg-blue-400 animate-pulse' : 'bg-amber-400'}`} />
            {overallStatus}
          </span>
          {snapshot?.runtime && (
            <span className="hidden xl:inline-flex items-center gap-1.5 text-[11px] text-zinc-400 bg-white/[0.03] border border-white/[0.07] px-2.5 py-1 rounded-full">
              {snapshot.runtime.rssMiB} MiB · {snapshot.runtime.queuedJobs} queued
            </span>
          )}
          <button
            type="button"
            onClick={handleDiagnosticRefresh}
            disabled={busy || detecting || isRunning}
            title="Diagnostic refresh (automatic detection runs on startup and account changes)"
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.09] text-zinc-200 font-medium text-[11px] disabled:opacity-40 transition-all"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-teal-300 ${busy || detecting ? 'animate-spin' : ''}`} />
            Recheck
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-5 py-6 space-y-6">
        {/* Top Action & Job Selector Bar */}
        <section className="rounded-2xl bg-gradient-to-r from-[#11151f] via-[#121622] to-[#131420] border border-white/[0.08] shadow-[0_8px_30px_rgba(0,0,0,0.35)] px-5 py-4 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-lg font-semibold tracking-tight text-white">
                AI Workforce
              </h1>
              {jobState?.approvalStatus && (
                <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-teal-500/10 border border-teal-400/25 text-teal-200 capitalize font-medium">
                  {jobState.approvalStatus.replace(/_/g, ' ')}
                </span>
              )}
              {snapshot?.lastVerifiedAt && (
                <span className="hidden sm:inline text-[11px] text-zinc-500">
                  Synced {formatShortTime(snapshot.lastVerifiedAt)}
                </span>
              )}
            </div>
            {!!jobState?.batches?.length && (
              <div className="flex items-center gap-2.5 text-xs text-teal-200 pt-0.5" role="status">
                <progress aria-label="Reviewed batches" className="h-1.5 w-28 accent-teal-400 rounded-full overflow-hidden" max={jobState.batches.length} value={completed}/>
                <span className="font-medium">{completed}/{jobState.batches.length} reviewed</span>
                {isRunning && completed > 0 && elapsed >= 10000 && remaining > 0 && !jobState.resuming && (
                  <span className="text-zinc-400">· {(completed*60000/elapsed).toFixed(1)} batches/min · ~{Math.ceil(remaining*elapsed/completed/60000)}m left</span>
                )}
              </div>
            )}
            {!isRunning && jobState?.warnings?.map(w=><p key={w} className="text-xs text-amber-300">{w}</p>)}
            <p className="text-xs text-zinc-400">
              Multi-agent Khmer translation, semantic review &amp; final QA.{' '}
              <Link className="text-teal-300 hover:text-teal-200 hover:underline transition-colors" href="/accounts#chatgpt">Manage profiles →</Link>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <Dropdown
              size="sm"
              ariaLabel="Select episode job"
              className="!w-auto min-w-[220px] max-w-full"
              value={selectedJobId}
              onChange={(val) => setSelectedJobId(val)}
              options={
                jobs.length === 0
                  ? [{ value: '', label: 'No loaded episodes yet' }]
                  : jobs.map((j) => ({
                      value: j.id,
                      label: `${j.fileName} (${j.cues?.length || 0} lines)`
                    }))
              }
            />

            {!isRunning ? (
              <>
                <button
                  type="button"
                  onClick={() => handleJobAction('start', { batchSize: 20 })}
                  disabled={!selectedJobId || cuesCount === 0 || busy}
                  className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-gradient-to-r from-teal-400 to-emerald-400 hover:from-teal-300 hover:to-emerald-300 text-zinc-950 font-semibold text-xs shadow-sm shadow-teal-500/20 disabled:opacity-40 transition-all"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  Run Full Pipeline
                </button>
                <button
                  type="button"
                  onClick={() => handleJobAction('review', { batchSize: 20 })}
                  disabled={!selectedJobId || cuesCount === 0 || busy}
                  className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.09] text-zinc-100 font-medium text-xs disabled:opacity-40 transition-all"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-purple-400" />
                  Review Drafts
                </button>
                <button
                  type="button"
                  onClick={() => handleJobAction('retry', {})}
                  disabled={busy || !canResumeReview(jobState)}
                  className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.09] text-zinc-300 text-xs disabled:opacity-40 transition-all"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Resume
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => handleJobAction('cancel')}
                className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-200 font-medium text-xs transition-all"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                Cancel Run
              </button>
            )}
          </div>
        </section>

        {bannerError && (
          <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 px-4 py-3 text-xs text-rose-200 flex items-center gap-2.5">
            <AlertTriangle className="w-4 h-4 text-rose-400 flex-shrink-0" />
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
        <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Left 2 cols: Batch Queue, Translation QA, Timing QA, Live Activity */}
          <div className="lg:col-span-2 min-w-0 h-[clamp(24rem,75dvh,48rem)] lg:h-auto lg:min-h-[max(28rem,100dvh-6rem)] lg:[contain:size] rounded-2xl bg-[#10131b]/95 border border-white/[0.08] shadow-[0_8px_30px_rgba(0,0,0,0.3)] p-5 flex flex-col gap-4">
            <div className="inline-flex shrink-0 flex-wrap items-center gap-1 p-1 rounded-xl bg-white/[0.03] border border-white/[0.06] text-xs self-start">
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
                    aria-pressed={activeTab === tab.id}
                    onClick={() => setActiveTab(tab.id)}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg font-medium transition-all ${
                      activeTab === tab.id
                        ? 'bg-teal-400/15 text-teal-200 ring-1 ring-inset ring-teal-400/30 shadow-sm'
                        : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.04]'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {activeTab === 'queue' && (
              <div className="flex min-h-0 flex-1 flex-col gap-2.5">
                {jobState?.batches?.length ? (() => {
                  const batches = jobState.batches;
                  const statuses = batches.map(batchStatus);
                  const approvedCnt = statuses.filter(s => s === 'approved').length;
                  const correctedCnt = statuses.filter(s => s === 'ai_corrected').length;
                  const humanCnt = statuses.filter(s => s === 'changes_requested').length;
                  const draftCnt = batches.filter((b) => b.stage === 'translation_completed').length;
                  const failedCnt = statuses.filter(s => s === 'failed').length;
                  const activeCnt = statuses.filter(s => ['translating','reviewing','rechecking'].includes(s)).length;
                  return (
                    <>
                      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl bg-white/[0.025] border border-white/[0.07] px-3.5 py-2.5 text-[11px]">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-emerald-400 font-medium">{approvedCnt} Approved</span>
                          <span className="text-zinc-600">·</span>
                          <span className="text-sky-300">{draftCnt} Draft Ready</span>
                          {correctedCnt > 0 && <span className="text-teal-300">{correctedCnt} AI Corrected</span>}
                          {humanCnt > 0 && <span className="text-amber-300">{humanCnt} Needs Human Review</span>}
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
                            onClick={() => handleJobAction('retry', {})}
                            disabled={busy}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-500/15 hover:bg-red-500/25 border border-red-500/35 text-red-200 text-[10px] font-medium disabled:opacity-40 transition-colors"
                          >
                            <RotateCcw className="w-3 h-3" />
                            Retry {failedCnt} Failed
                          </button>
                        )}
                      </div>
                      <div role="region" aria-label="Batch queue" tabIndex={0} className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1 [overflow-wrap:anywhere] focus-visible:outline-teal-400">
                        {batches.map((b) => {
                          const status = batchStatus(b);
                          const st = getBatchBadge(status);
                          return (
                            <div
                              key={b.batchIndex}
                              className={`rounded-xl bg-white/[0.025] hover:bg-white/[0.04] border px-3.5 py-3 flex items-start justify-between gap-3 text-xs transition-colors ${
                                status === 'failed'
                                  ? 'border-rose-500/35'
                                  : status === 'approved' || status === 'ai_corrected'
                                  ? 'border-emerald-500/25'
                                  : 'border-white/[0.07]'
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
                                <BatchReviewResults batch={b} />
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
              <div role="region" aria-label="Translation QA" tabIndex={0} className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1 [overflow-wrap:anywhere] focus-visible:outline-teal-400">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
                  <label className="inline-flex items-center gap-2 text-xs text-zinc-300">
                    <input type="checkbox" checked={unresolvedOnly} onChange={e=>setUnresolvedOnly(e.target.checked)}/>
                    Unresolved only · {findings.length} shown
                  </label>
                  {findings.some((f) => !f.humanApproved && !f.reverted) && (
                    <button
                      type="button"
                      disabled={busy || isRunning}
                      onClick={() => handleJobAction('findings/approve-all')}
                      className="px-3 py-1.5 rounded-md bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 text-emerald-200 text-xs font-semibold disabled:opacity-50 transition-colors"
                    >
                      ✓ Approve All ({findings.filter((f) => !f.humanApproved && !f.reverted).length})
                    </button>
                  )}
                </div>
                {findings.length ? (
                  findings.map((f) => (
                    <div key={f.id} className="rounded-xl bg-white/[0.025] border border-white/[0.07] p-3.5 space-y-2.5 text-xs">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-amber-300">Cue #{f.subtitleId ?? f.cueIndex + 1}</span>
                          {f.agent && (
                            <span
                              className={`text-[10px] px-1.5 py-0.5 rounded border font-medium ${
                                f.agent === 'chatgpt_reviewer'
                                  ? 'bg-teal-500/15 text-teal-300 border-teal-500/35'
                                  : 'bg-purple-500/15 text-purple-300 border-purple-500/35'
                              }`}
                            >
                              {f.agent === 'chatgpt_reviewer' ? 'ChatGPT Final QA' : f.agent === 'deterministic_qa' ? 'Automated QA' : 'Gemini Pro QA'}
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
                      <p lang="zh" className="text-zinc-300">{f.originalChinese}</p>
                      {f.originalKhmer && f.suggestedKhmer && f.originalKhmer !== f.suggestedKhmer && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                          <div className="rounded-lg bg-[#090b10] border border-white/[0.06] px-3 py-2">
                            <span className="text-[10px] text-zinc-500 block mb-1">Original Draft</span>
                            <div className="font-khmer text-sm leading-relaxed text-zinc-400">{f.originalKhmer}</div>
                          </div>
                          <div className="rounded-lg bg-emerald-500/[0.05] border border-emerald-500/25 px-3 py-2">
                            <span className="text-[10px] text-emerald-400/90 block mb-1">Suggested Correction</span>
                            <div className="font-khmer text-sm leading-relaxed text-zinc-100"><ChangedText text={f.suggestedKhmer} draft={f.originalKhmer}/></div>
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
                          disabled={busy || isRunning || f.humanApproved || f.reverted}
                          onClick={() => handleJobAction(`findings/${f.id}/approve`)}
                          className="px-2.5 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 text-[11px] font-medium disabled:opacity-50"
                        >
                          Approve &amp; Lock
                        </button>
                        <button
                          type="button"
                          disabled={busy || isRunning || f.humanApproved || f.reverted}
                          onClick={() => handleJobAction(`findings/${f.id}/revert`)}
                          className="px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 border border-zinc-600/50 text-zinc-300 text-[11px] font-medium disabled:opacity-50"
                        >
                          Revert to Draft
                        </button>
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="py-10 text-center text-xs text-zinc-500">No matching QA findings.</div>
                )}
              </div>
            )}

            {activeTab === 'timestamp_qa' && (
              <div role="region" aria-label="Timing QA" tabIndex={0} className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1 [overflow-wrap:anywhere] focus-visible:outline-teal-400">
                {jobState?.timestampIssues?.map((issue,i)=><p key={i} className={issue.severity==='error'?'text-xs text-red-300':'text-xs text-amber-200'}>{issue.message}</p>)}
                {jobState?.timestampProposals?.length ? (
                  jobState.timestampProposals.map((p) => (
                    <div key={p.id} className="rounded-lg bg-[#161922] border border-[#242936] p-3 space-y-1.5 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-purple-300">Cue #{p.subtitleId ?? p.cueIndex + 1} Timing Proposal</span>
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
                            disabled={busy || isRunning}
                            onClick={() => handleJobAction(`proposals/${p.id}/approve`)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 text-[11px]"
                          >
                            <Check className="w-3.5 h-3.5" />
                            Approve
                          </button>
                          <button
                            type="button"
                            disabled={busy || isRunning}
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
              <div role="region" aria-label="Live activity" tabIndex={0} className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1 [overflow-wrap:anywhere] focus-visible:outline-teal-400 font-mono text-[11px]">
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
          <div className="rounded-2xl bg-[#10131b]/95 border border-white/[0.08] shadow-[0_8px_30px_rgba(0,0,0,0.3)] p-5 space-y-5">
            <GeminiAccountCard
              account={detection?.account}
              reviewer={reviewer}
              checking={detecting}
              disabled={busy || isRunning}
              checkedAt={formatShortTime(detection?.account?.lastCheckedAt || snapshot?.lastVerifiedAt)}
              refresh={handleDiagnosticRefresh}
            />

            {/* 2. Automatic Workforce Assignment */}
            <div className="pt-2 border-t border-[#232732] space-y-2">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                Model assignments
              </h3>
              <div className="rounded-xl bg-white/[0.025] border border-white/[0.07] p-3.5 space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400">Gemini Translator</span>
                  <span className="font-mono text-emerald-300">
                    {translator?.actualModelName || translator?.actualModel || 'Unavailable'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400">Gemini Reviewer</span>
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
                  <span className="text-zinc-400">Review mode</span>
                  <span className={reviewer?.isExplicitFallback ? 'text-amber-300' : 'text-zinc-200'}>
                    {reviewer?.isExplicitFallback ? 'Standard fallback'
                      : reviewer?.actualModel && reviewer?.modelTier === 'PRO' ? 'Advanced'
                      : reviewer?.actualModel ? 'Automatic' : 'Unavailable'}
                  </span>
                </div>
                {reviewer?.isExplicitFallback && (
                  <p className="text-[11px] leading-5 text-zinc-400">
                    {selectableModels.length === 1 && selectableModels[0].value === 'auto'
                      ? 'Only Auto was detected. Recheck models when Gemini is idle to look for advanced options.'
                      : 'The selected fallback is handling review. Check the model settings below.'}
                  </p>
                )}
                {reviewer?.derivedStatus === 'WAITING_FOR_MODEL' && selectableModels.length > 0 && (
                  <div className="pt-1.5 border-t border-[#232734] text-[10px] text-amber-300/90 flex items-center justify-between gap-2">
                    <span>
                      No advanced reviewer was verified. You can choose a standard fallback.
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
                  Models · {selectableModels.length} available
                  {allDiscoveredModels.length > selectableModels.length
                    ? ` / ${allDiscoveredModels.length} seen`
                    : ''}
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
                        className={`rounded-xl border px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs transition-colors ${
                          isLocked
                            ? 'bg-white/[0.015] border-white/[0.05] opacity-55'
                            : 'bg-white/[0.025] hover:bg-white/[0.04] border-white/[0.07]'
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
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span
                            title="Model capability tier (independent of access status and subscription)"
                            className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold uppercase ${
                              !m.tier || m.tier === 'UNKNOWN'
                                ? 'bg-zinc-800/80 text-amber-300 border-amber-500/35'
                                : getTierBadgeClasses(m.tier)
                            }`}
                          >
                            {m.tier && m.tier !== 'UNKNOWN' ? m.tier : 'Tier not shown'}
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
                    aria-expanded={showAdvancedOverride}
                    onClick={() => setShowAdvancedOverride((v) => !v)}
                    className="w-full flex items-center justify-between gap-2 text-[11px] text-zinc-400 hover:text-zinc-200"
                  >
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <Settings2 className="w-3.5 h-3.5 flex-shrink-0" />
                      <span className="truncate">Model settings</span>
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
                        <Dropdown
                          size="sm"
                          ariaLabel="Draft Translator Model"
                          value={matchedTranslatorValue || (savedTranslatorRaw ? `__saved__:${savedTranslatorRaw}` : '')}
                          disabled={busy || selectableModels.length === 0}
                          onChange={(val) => {
                            if (!val.startsWith('__saved__:')) {
                              handleUpdateConfig({ translatorModel: val });
                            }
                          }}
                          options={[
                            { value: '', label: 'Automatic (best available standard model)' },
                            ...(savedTranslatorRaw && !matchedTranslatorValue
                              ? [{ value: `__saved__:${savedTranslatorRaw}`, label: `Saved: ${savedTranslatorRaw} (not in current live list)`, disabled: true }]
                              : []),
                            ...selectableModels.map((m) => ({
                              value: m.value,
                              label: formatModelOptionLabel(m)
                            }))
                          ]}
                        />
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
                        <Dropdown
                          size="sm"
                          ariaLabel="Pro QA Reviewer Override"
                          value={matchedFallbackValue || (savedFallbackRaw ? `__saved__:${savedFallbackRaw}` : '')}
                          disabled={busy || selectableModels.length === 0}
                          onChange={(val) => {
                            if (!val.startsWith('__saved__:')) {
                              handleUpdateConfig({ explicitFallbackModel: val || null });
                            }
                          }}
                          options={[
                            { value: '', label: 'Automatic (auto-detect best Pro model)' },
                            ...(savedFallbackRaw && !matchedFallbackValue
                              ? [{ value: `__saved__:${savedFallbackRaw}`, label: `Saved: ${savedFallbackRaw} (not in current live list)`, disabled: true }]
                              : []),
                            ...selectableModels.map((m) => ({
                              value: m.value,
                              label: formatModelOptionLabel(m)
                            }))
                          ]}
                        />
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

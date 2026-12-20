'use client';

export interface LiveQualityMetrics {
  detectedDialogue: number;
  translatedLines: number;
  missingIds: number;
  recoveredDialogue: number;
  duplicateFixed: number;
  unresolvedConflicts: number;
  translationCoveragePct: number;
  speechCoveragePct: number | null;
  speechGaps?: number | null;
  matchedLines?: number;
  withinLines?: number;
  matchedWithin100msPct: number | null;
  averageTimingDriftMs: number | null;
  aiVerification: 'PENDING' | 'RUNNING' | 'PASSED' | 'NEEDS_REVIEW' | 'FAILED';
  exportStatus: 'IN_PROGRESS' | 'READY' | 'NEEDS_REVIEW' | 'BLOCKED';
  autoMode: boolean;
  blockingReasons: string[];
}

function badgeTone(status: string) {
  switch (status) {
    case 'PASSED':
    case 'READY':
      return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
    case 'RUNNING':
    case 'IN_PROGRESS':
      return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
    case 'FAILED':
    case 'BLOCKED':
      return 'bg-red-500/15 text-red-300 border-red-500/30';
    default:
      return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
  }
}

export function RealTimeQualityDashboard({metrics}: {metrics: LiveQualityMetrics}) {
  const fmtPct = (v: number | null) => (v === null ? '—' : `${v.toFixed(1)}%`);
  const fmtMs = (v: number | null) => (v === null ? '—' : `${v}ms`);

  return (
    <section
      aria-label="Translation quality metrics"
      className="mx-3 my-1.5 rounded-lg border border-zinc-800 bg-zinc-950/90 px-3 py-2 text-xs text-zinc-200"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-zinc-800/80">
        <div className="flex items-center gap-2">
          <span className="font-semibold tracking-wider text-zinc-400">TRANSLATION QUALITY</span>
          {metrics.autoMode && (
            <span className="rounded border border-teal-500/30 bg-teal-500/15 px-1.5 py-0.5 text-[10px] font-medium text-teal-300">
              AUTO MODE
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-zinc-400">
            AI Verification{' '}
            <span className={`ml-1 rounded border px-1.5 py-0.5 font-mono text-[10px] ${badgeTone(metrics.aiVerification)}`}>
              {metrics.aiVerification}
            </span>
          </span>
          <span className="text-zinc-400">
            Export Status{' '}
            <span className={`ml-1 rounded border px-1.5 py-0.5 font-mono text-[10px] ${badgeTone(metrics.exportStatus)}`}>
              {metrics.exportStatus}
            </span>
          </span>
        </div>
      </div>

      <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-5">
        <MetricCell label="Detected Dialogue" value={metrics.detectedDialogue.toLocaleString()} />
        <MetricCell label="Translated Lines" value={metrics.translatedLines.toLocaleString()} />
        <MetricCell
          label="Missing IDs"
          value={String(metrics.missingIds)}
          highlight={metrics.missingIds > 0 ? 'warn' : 'ok'}
        />
        <MetricCell
          label="Recovered Dialogue"
          value={String(metrics.recoveredDialogue)}
          highlight={metrics.recoveredDialogue > 0 ? 'accent' : undefined}
        />
        <MetricCell label="Duplicate Fixed" value={String(metrics.duplicateFixed)} />
        <MetricCell
          label="Unresolved Conflicts"
          value={String(metrics.unresolvedConflicts)}
          highlight={metrics.unresolvedConflicts > 0 ? 'warn' : 'ok'}
        />
        <MetricCell label="Translation Coverage" value={fmtPct(metrics.translationCoveragePct)} />
        <MetricCell label="Speech Coverage" value={fmtPct(metrics.speechCoveragePct)} />
        {metrics.speechGaps != null && (
          <MetricCell label="Speech gaps ≥300ms" value={String(metrics.speechGaps)} />
        )}
        <MetricCell label="Matched ±100ms" value={metrics.matchedLines && metrics.withinLines != null
          ? `${metrics.withinLines}/${metrics.matchedLines} (${fmtPct(metrics.matchedWithin100msPct)})`
          : fmtPct(metrics.matchedWithin100msPct)} />
        <MetricCell label="Avg Timing Drift" value={fmtMs(metrics.averageTimingDriftMs)} />
      </div>
    </section>
  );
}

function MetricCell({
  label,
  value,
  highlight
}: {
  label: string;
  value: string;
  highlight?: 'ok' | 'warn' | 'accent';
}) {
  const tone =
    highlight === 'warn'
      ? 'text-amber-300'
      : highlight === 'ok'
        ? 'text-emerald-300'
        : highlight === 'accent'
          ? 'text-teal-300'
          : 'text-zinc-100';
  return (
    <div className="flex items-baseline justify-between gap-2">
      <span className="truncate text-zinc-400">{label}</span>
      <span className={`font-mono font-medium ${tone}`}>{value}</span>
    </div>
  );
}

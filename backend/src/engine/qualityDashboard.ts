import {speechCoverage} from './masterTimeline';
import {duplicateTranslations} from './duplicateTranslations';
import {isSoundEffectCue} from './khmerUtils';

export type LiveQualityMetrics = {
  detectedDialogue: number;
  translatedLines: number;
  missingIds: number;
  recoveredDialogue: number;
  duplicateFixed: number;
  unresolvedConflicts: number;
  translationCoveragePct: number;
  speechCoveragePct: number | null;
  matchedWithin100msPct: number | null;
  averageTimingDriftMs: number | null;
  aiVerification: 'PENDING' | 'RUNNING' | 'PASSED' | 'NEEDS_REVIEW' | 'FAILED';
  exportStatus: 'IN_PROGRESS' | 'READY' | 'NEEDS_REVIEW' | 'BLOCKED';
  autoMode: boolean;
  blockingReasons: string[];
};

export function buildLiveQualityMetrics(
  job: any,
  options: {
    workforceState?: any;
    exportGate?: {allowed: boolean; blockingReasons: string[]} | null;
    isReviewing?: boolean;
  } = {}
): LiveQualityMetrics {
  const cues: any[] = Array.isArray(job?.cues) ? job.cues : [];
  const spokenCues = cues.filter((c) => !isSoundEffectCue(c?.text));
  const detectedDialogue = spokenCues.length;
  const translatedLines = spokenCues.filter((c) => Boolean(String(c?.translatedText || '').trim())).length;
  const missingIds = Math.max(0, detectedDialogue - translatedLines);

  const recoveredDialogue = Array.isArray(job?.missingDialogueRecovery?.recovered)
    ? job.missingDialogueRecovery.recovered.length
    : cues.filter((c) => Boolean(c?.recovered)).length;

  const duplicateFixed = Array.isArray(job?.duplicateCheck?.fixed)
    ? job.duplicateCheck.fixed.length
    : 0;

  const vad = Array.isArray(job?.syncEvidence?.vad) ? job.syncEvidence.vad : [];
  const durationSec = Number(job?.syncEvidence?.durationSec || 0);

  const explicitUnresolved = Array.isArray(job?.duplicateCheck?.unresolvedConflicts)
    ? job.duplicateCheck.unresolvedConflicts.length
    : 0;
  const remainingDupPairs =
    (job?.targetLanguage || 'km') === 'km' && translatedLines > 1
      ? duplicateTranslations(cues, vad).filter((p: any) => p.kind === 'translation').length
      : 0;
  const unresolvedConflicts = Math.max(explicitUnresolved, remainingDupPairs);

  const translationCoveragePct = detectedDialogue
    ? Math.round((translatedLines / detectedDialogue) * 1000) / 10
    : 0;

  let speechCoveragePct: number | null =
    typeof job?.autoTimestampSync?.coverage === 'number' ? job.autoTimestampSync.coverage : null;
  if (speechCoveragePct === null && vad.length > 0 && durationSec > 0) {
    speechCoveragePct = speechCoverage(cues, vad, durationSec).coverage;
  }

  const syncMatched = Number(job?.autoTimestampSync?.matched || 0);
  const syncWithin = Number(job?.autoTimestampSync?.within || 0);
  const matchedWithin100msPct =
    syncMatched > 0 ? Math.round((syncWithin / syncMatched) * 1000) / 10 : null;

  const averageTimingDriftMs =
    typeof job?.autoTimestampSync?.meanDrift === 'number' ? job.autoTimestampSync.meanDrift : null;

  const wf = options.workforceState;
  const qualityReport = job?.qualityReport;
  const isRunning = job?.status === 'running' || Boolean(options.isReviewing);

  let aiVerification: LiveQualityMetrics['aiVerification'] = 'PENDING';
  if (isRunning) {
    aiVerification = 'RUNNING';
  } else if (
    job?.status === 'error' ||
    wf?.status === 'failed' ||
    (qualityReport && qualityReport.errorCount > 0)
  ) {
    aiVerification = 'FAILED';
  } else if (
    wf?.status === 'waiting_for_approval' ||
    unresolvedConflicts > 0 ||
    missingIds > 0
  ) {
    aiVerification = 'NEEDS_REVIEW';
  } else if (
    wf?.status === 'completed' ||
    (job?.status === 'completed' && qualityReport?.passed)
  ) {
    aiVerification = 'PASSED';
  }

  const blockingReasons = Array.isArray(options.exportGate?.blockingReasons)
    ? options.exportGate!.blockingReasons
    : [];

  let exportStatus: LiveQualityMetrics['exportStatus'] = 'NEEDS_REVIEW';
  if (isRunning) {
    exportStatus = 'IN_PROGRESS';
  } else if (options.exportGate?.allowed) {
    exportStatus = 'READY';
  } else if (
    job?.status === 'error' ||
    missingIds > 0 ||
    unresolvedConflicts > 0 ||
    (qualityReport && qualityReport.errorCount > 0)
  ) {
    exportStatus = 'BLOCKED';
  } else if (job?.status === 'completed' && !options.exportGate && qualityReport?.passed) {
    exportStatus = job?.autoMode ? 'READY' : 'NEEDS_REVIEW';
  }

  return {
    detectedDialogue,
    translatedLines,
    missingIds,
    recoveredDialogue,
    duplicateFixed,
    unresolvedConflicts,
    translationCoveragePct,
    speechCoveragePct,
    matchedWithin100msPct,
    averageTimingDriftMs,
    aiVerification,
    exportStatus,
    autoMode: Boolean(job?.autoMode),
    blockingReasons
  };
}

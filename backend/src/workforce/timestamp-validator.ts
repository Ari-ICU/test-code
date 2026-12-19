import {readingUnits,isSoundEffectCue} from '../engine/khmerUtils';
import { TimestampIssue, TimestampProposal } from './workforce.types';
import { getStableCueId } from './review-validator';

export interface CueLike {
  index?: number;
  subtitleId?: number;
  originalId?: number;
  originalIndex?: number;
  startMs: number;
  endMs: number;
  startTime?: string;
  endTime?: string;
  text?: string;
  translatedText?: string;
}

export interface TimestampValidationResult {
  valid: boolean;
  error?: string;
}

const MIN_CUE_DURATION_MS = 250;
const MAX_CUE_DURATION_MS = 12000;
const MAX_KHMER_CHARS_PER_SEC = 28;

/**
 * Deterministically validate any proposed timestamp change (AI or user) before accepting it.
 * Guarantees:
 *  - No negative timestamps
 *  - End time strictly greater than start time (>= 250ms)
 *  - No unintended overlap with neighboring cues
 *  - Non-empty evidence/reason required (never blindly trust AI timestamps)
 */
export function validateTimestampProposal(
  cues: CueLike[],
  cueIndex: number,
  proposedStartMs: number,
  proposedEndMs: number,
  options: { reason?: string; evidence?: string; maxDurationSec?: number } = {}
): TimestampValidationResult {
  if (!Array.isArray(cues) || cueIndex < 0 || cueIndex >= cues.length) {
    return { valid: false, error: 'Invalid cue index' };
  }
  if (!Number.isSafeInteger(proposedStartMs) || !Number.isSafeInteger(proposedEndMs)) {
    return { valid: false, error: 'Timestamps must be finite numbers in whole milliseconds' };
  }
  if (proposedStartMs < 0 || proposedEndMs < 0) {
    return { valid: false, error: 'Negative timestamps are not allowed' };
  }
  if (proposedEndMs <= proposedStartMs) {
    return { valid: false, error: 'End timestamp must be strictly greater than start timestamp' };
  }
  const dur = proposedEndMs - proposedStartMs;
  if (dur < MIN_CUE_DURATION_MS) {
    return { valid: false, error: `Duration ${dur}ms is shorter than minimum ${MIN_CUE_DURATION_MS}ms` };
  }
  if (dur > MAX_CUE_DURATION_MS) {
    return { valid: false, error: `Duration ${dur}ms exceeds maximum ${MAX_CUE_DURATION_MS}ms` };
  }
  if (options.maxDurationSec && options.maxDurationSec > 0 && proposedEndMs > Math.round(options.maxDurationSec * 1000)) {
    return { valid: false, error: 'Proposed end timestamp exceeds media duration' };
  }

  // Require explicit evidence/reason so AI cannot arbitrarily shift timestamps without justification
  const reason = String(options.reason || '').trim();
  const evidence = String(options.evidence || '').trim();
  if (!reason && !evidence) {
    return { valid: false, error: 'Insufficient evidence: timestamp correction requires a reason or audio/timing evidence' };
  }

  // Prevent unintended overlap with previous or next cue
  if (cueIndex > 0) {
    const prev = cues[cueIndex - 1];
    if (prev && Number.isFinite(prev.endMs) && proposedStartMs < prev.endMs) {
      return {
        valid: false,
        error: `Proposed start (${proposedStartMs}ms) overlaps previous cue #${cueIndex} end (${prev.endMs}ms)`
      };
    }
  }
  if (cueIndex < cues.length - 1) {
    const next = cues[cueIndex + 1];
    if (next && Number.isFinite(next.startMs) && proposedEndMs > next.startMs) {
      return {
        valid: false,
        error: `Proposed end (${proposedEndMs}ms) overlaps next cue #${cueIndex + 2} start (${next.startMs}ms)`
      };
    }
  }

  return { valid: true };
}

/**
 * Run deterministic Timestamp QA across all cues (separate from Translation QA).
 * Checks negative timestamps, inverted spans, out-of-order dialogue, overlaps,
 * duplicate segments, media-duration bounds, and whether Khmer text fits the
 * available display duration.
 *
 * Duplicate policy: a cue is flagged as `duplicate` only when BOTH its exact
 * time window AND its normalized text match an earlier cue. Cues that merely
 * share a time window carry different text (intentional simultaneous dialogue)
 * and are deliberately preserved unflagged.
 *
 * Duration policy: when `options.maxDurationSec` is known (ffprobe of the
 * original media), any cue ending beyond that duration is an error. Timestamps
 * are never globally shifted; only evidenced per-cue proposals may repair them.
 */
export function auditCuesTimestampQa(
  cues: CueLike[],
  options: { maxDurationSec?: number } = {}
): {
  issues: TimestampIssue[];
  proposals: TimestampProposal[];
} {
  const list = Array.isArray(cues) ? cues : [];
  const issues: TimestampIssue[] = [];
  const proposals: TimestampProposal[] = [];
  const nowIso = new Date().toISOString();
  const seenWindows = new Map<string, number>();
  const maxDurationMs =
    Number(options.maxDurationSec) > 0 ? Math.round(Number(options.maxDurationSec) * 1000) : 0;

  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const subtitleId = getStableCueId(c, i + 1);
    const startMs = Number(c.startMs);
    const endMs = Number(c.endMs);
    const dur = endMs - startMs;

    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 || endMs < 0) {
      issues.push({
        cueIndex: i,
        subtitleId,
        severity: 'error',
        type: 'negative',
        message: `Cue #${subtitleId} has negative or invalid timestamp (${startMs}ms -> ${endMs}ms)`,
        startMs: Number.isFinite(startMs) ? startMs : 0,
        endMs: Number.isFinite(endMs) ? endMs : 0
      });
      continue;
    }

    if (endMs <= startMs) {
      issues.push({
        cueIndex: i,
        subtitleId,
        severity: 'error',
        type: 'inverted',
        message: `Cue #${subtitleId} end time (${endMs}ms) does not exceed start time (${startMs}ms)`,
        startMs,
        endMs
      });
      const nextStart = i < list.length - 1 ? Number(list[i + 1].startMs) : startMs + 1500;
      const safeEnd = Math.min(startMs + 1200, nextStart > startMs + 300 ? nextStart - 20 : startMs + 400);
      const check = validateTimestampProposal(list, i, startMs, safeEnd, {
        maxDurationSec: options.maxDurationSec,
        reason: 'Repair inverted timestamp span',
        evidence: 'Deterministic endMs <= startMs check'
      });
      if (check.valid) {
        proposals.push({
          id: `ts_prop_${subtitleId}_inverted`,
          cueIndex: i,
          subtitleId,
          originalStartMs: startMs,
          originalEndMs: endMs,
          proposedStartMs: startMs,
          proposedEndMs: safeEnd,
          reason: 'Repair inverted timestamp span',
          evidence: 'Deterministic check: end time must exceed start time',
          source: 'deterministic_qa',
          status: 'proposed',
          createdAt: nowIso
        });
      }
      continue;
    }

    if (i > 0) {
      const prev = list[i - 1];
      const prevId = getStableCueId(prev, i);
      if (startMs < Number(prev.startMs)) {
        issues.push({
          cueIndex: i,
          subtitleId,
          severity: 'error',
          type: 'out_of_order',
          message: `Cue #${subtitleId} starts (${startMs}ms) before previous cue #${prevId} (${prev.startMs}ms)`,
          startMs,
          endMs
        });
      } else if (startMs < Number(prev.endMs) &&
          !(startMs === Number(prev.startMs) && endMs === Number(prev.endMs))) {
        const overlapMs = Number(prev.endMs) - startMs;
        issues.push({
          cueIndex: i,
          subtitleId,
          severity: 'error',
          type: 'overlap',
          message: `Cue #${subtitleId} overlaps cue #${prevId} by ${overlapMs}ms`,
          startMs,
          endMs
        });
        const proposedStart = Number(prev.endMs) + 20;
        const proposedEnd = Math.max(endMs, proposedStart + 350);
        const check = validateTimestampProposal(list, i, proposedStart, proposedEnd, {
          reason: `Resolve ${overlapMs}ms overlap with cue #${prevId}`,
          maxDurationSec: options.maxDurationSec,
          evidence: 'Deterministic overlap detection'
        });
        if (check.valid) {
          proposals.push({
            id: `ts_prop_${subtitleId}_overlap`,
            cueIndex: i,
            subtitleId,
            originalStartMs: startMs,
            originalEndMs: endMs,
            proposedStartMs: proposedStart,
            proposedEndMs: proposedEnd,
            reason: `Resolve ${overlapMs}ms overlap with cue #${prevId}`,
            evidence: `Previous cue #${prevId} ends at ${prev.endMs}ms`,
            source: 'deterministic_qa',
            status: 'proposed',
            createdAt: nowIso
          });
        }
      }
    }

    if (dur < MIN_CUE_DURATION_MS) {
      issues.push({
        cueIndex: i,
        subtitleId,
        severity: 'error',
        type: 'too_short',
        message: `Cue #${subtitleId} duration is too short (${dur}ms < ${MIN_CUE_DURATION_MS}ms)`,
        startMs,
        endMs
      });
    } else if (dur > MAX_CUE_DURATION_MS) {
      issues.push({
        cueIndex: i,
        subtitleId,
        severity: 'warning',
        type: 'too_long',
        message: `Cue #${subtitleId} duration is unusually long (${(dur / 1000).toFixed(1)}s)`,
        startMs,
        endMs
      });
    }

    if (maxDurationMs > 0 && endMs > maxDurationMs) {
      issues.push({
        cueIndex: i,
        subtitleId,
        severity: 'error',
        type: 'exceeds_media_duration',
        message: `Cue #${subtitleId} ends at ${endMs}ms, beyond the original media duration (${Math.round(maxDurationMs)}ms)`,
        startMs,
        endMs
      });
    }

    const windowKey = `${startMs}|${endMs}`;
    const normalizedText = String(c.translatedText || c.text || '').trim();
    const duplicateOwner = seenWindows.get(`${windowKey}|${normalizedText}`);
    if (duplicateOwner !== undefined) {
      issues.push({
        cueIndex: i,
        subtitleId,
        severity: 'warning',
        type: 'duplicate',
        message: `Cue #${subtitleId} duplicates cue #${duplicateOwner} (identical time window and text)`,
        startMs,
        endMs
      });
    } else {
      seenWindows.set(`${windowKey}|${normalizedText}`, subtitleId);
    }

    const kmText = String(c.translatedText || '').trim();
    const units = readingUnits(kmText);
    if (!isSoundEffectCue(c.text) && units >= 16 && dur > 0) {
      const cps = units / (dur / 1000);
      if (cps > MAX_KHMER_CHARS_PER_SEC) {
        issues.push({
          cueIndex: i,
          subtitleId,
          severity: 'warning',
          type: 'reading_speed',
          message: `Cue #${subtitleId} Khmer text (${units} graphemes) is dense for ${(dur / 1000).toFixed(1)}s window (${cps.toFixed(1)} graphemes/s)`,
          startMs,
          endMs
        });
      }
    }
  }

  return { issues, proposals };
}

import { BadRequestException } from '@nestjs/common';
import { getStableCueId } from '../workforce/review-validator';

export interface CueValidationError {
  code:
    | 'invalid_payload'
    | 'payload_too_large'
    | 'too_many_cues'
    | 'invalid_cue'
    | 'missing_id'
    | 'invalid_id'
    | 'conflicting_id'
    | 'duplicate_id'
    | 'missing_field'
    | 'invalid_type'
    | 'invalid_timestamp'
    | 'text_too_long'
    | 'id_mutation'
    | 'protected_field_mutation'
    | 'reviewer_id_mutation'
    | 'reviewer_timestamp_mutation'
    | 'human_approval_protected';
  cueIndex?: number;
  subtitleId?: number;
  field: string;
  message: string;
}

export interface CueValidationResult {
  valid: boolean;
  errors: CueValidationError[];
  validatedIds: number[];
}

export interface ValidateCueUpdateOptions {
  existingCues?: any[];
  actor?: 'human' | 'reviewer' | 'system';
  allowTimestampChanges?: boolean;
  allowIdChanges?: boolean;
  maxCues?: number;
  maxTextLength?: number;
  maxPayloadBytes?: number;
}

export const PROTECTED_APPROVAL_METADATA_FIELDS = [
  'humanApproved',
  'approvedCorrection',
  'revisionHistory'
] as const;

function isSameJsonValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined && b === undefined) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch (_) {
    return false;
  }
}

export const DEFAULT_MAX_SUBTITLE_CUES = 10_000;
export const DEFAULT_MAX_CUE_TEXT_LENGTH = 4_000;
export const DEFAULT_MAX_CUES_PAYLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

function parseLimitEnv(raw: string | undefined, fallback: number): number {
  if (!raw || !raw.trim()) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export function getCueValidationLimits(overrides: ValidateCueUpdateOptions = {}) {
  return {
    maxCues:
      overrides.maxCues ??
      parseLimitEnv(process.env.MAX_SUBTITLE_CUES, DEFAULT_MAX_SUBTITLE_CUES),
    maxTextLength:
      overrides.maxTextLength ??
      parseLimitEnv(process.env.MAX_CUE_TEXT_LENGTH, DEFAULT_MAX_CUE_TEXT_LENGTH),
    maxPayloadBytes:
      overrides.maxPayloadBytes ??
      parseLimitEnv(process.env.MAX_CUES_PAYLOAD_BYTES, DEFAULT_MAX_CUES_PAYLOAD_BYTES)
  };
}

function isStrictPositiveInt(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && Number.isInteger(val) && val > 0;
}

/**
 * Strictly extract a cue's stable positive integer ID WITHOUT coercing strings/floats
 * and WITHOUT silently regenerating missing IDs.
 */
export function extractStrictStableCueId(
  cue: Record<string, unknown>,
  cueIndex: number
): { id?: number; error?: CueValidationError } {
  const idFields = ['originalId', 'subtitleId', 'index'] as const;
  const present: Array<{ field: string; value: number }> = [];

  for (const field of idFields) {
    if (Object.prototype.hasOwnProperty.call(cue, field) && cue[field] !== undefined) {
      const raw = cue[field];
      if (!isStrictPositiveInt(raw)) {
        return {
          error: {
            code: 'invalid_id',
            cueIndex,
            field,
            message: `Cue at position ${cueIndex} has invalid "${field}": must be a positive integer (got ${JSON.stringify(raw)})`
          }
        };
      }
      present.push({ field, value: raw });
    }
  }

  if (present.length === 0) {
    return {
      error: {
        code: 'missing_id',
        cueIndex,
        field: 'subtitleId',
        message: `Cue at position ${cueIndex} is missing a valid stable subtitle ID (originalId, subtitleId, or index)`
      }
    };
  }

  const primary = present[0];
  for (let i = 1; i < present.length; i++) {
    if (present[i].value !== primary.value) {
      return {
        error: {
          code: 'conflicting_id',
          cueIndex,
          subtitleId: primary.value,
          field: present[i].field,
          message: `Cue at position ${cueIndex} has conflicting IDs: ${primary.field}=${primary.value} vs ${present[i].field}=${present[i].value}`
        }
      };
    }
  }

  return { id: primary.value };
}

/**
 * Shared deterministic subtitle cue validation layer.
 * Preserves cue order and stable IDs — never silently regenerates IDs or reorders cues.
 */
export function validateSubtitleCuesUpdate(
  cues: unknown,
  options: ValidateCueUpdateOptions = {}
): CueValidationResult {
  const errors: CueValidationError[] = [];
  const validatedIds: number[] = [];

  if (!Array.isArray(cues)) {
    return {
      valid: false,
      errors: [
        {
          code: 'invalid_payload',
          field: 'cues',
          message: 'cues must be an array'
        }
      ],
      validatedIds: []
    };
  }

  const limits = getCueValidationLimits(options);

  if (cues.length > limits.maxCues) {
    return {
      valid: false,
      errors: [
        {
          code: 'too_many_cues',
          field: 'cues',
          message: `Cue count (${cues.length}) exceeds maximum allowed (${limits.maxCues})`
        }
      ],
      validatedIds: []
    };
  }

  try {
    const approxBytes = Buffer.byteLength(JSON.stringify(cues), 'utf8');
    if (approxBytes > limits.maxPayloadBytes) {
      return {
        valid: false,
        errors: [
          {
            code: 'payload_too_large',
            field: 'cues',
            message: `Subtitle cues payload (${approxBytes} bytes) exceeds maximum allowed (${limits.maxPayloadBytes} bytes)`
          }
        ],
        validatedIds: []
      };
    }
  } catch (_) {
    return {
      valid: false,
      errors: [
        {
          code: 'invalid_payload',
          field: 'cues',
          message: 'Subtitle cues payload is not serializable'
        }
      ],
      validatedIds: []
    };
  }

  const seenIds = new Set<number>();
  const existingById = new Map<number, any>();
  if (Array.isArray(options.existingCues)) {
    for (let i = 0; i < options.existingCues.length; i++) {
      const ex = options.existingCues[i];
      if (!ex || typeof ex !== 'object') continue;
      const exId = getStableCueId(ex, i + 1);
      existingById.set(exId, ex);
    }
  }

  const actor = options.actor || 'human';

  for (let i = 0; i < cues.length; i++) {
    const rawCue = cues[i];
    if (!rawCue || typeof rawCue !== 'object' || Array.isArray(rawCue)) {
      errors.push({
        code: 'invalid_cue',
        cueIndex: i,
        field: `cues[${i}]`,
        message: `Cue at position ${i} must be an object`
      });
      continue;
    }

    const cue = rawCue as Record<string, unknown>;

    // 1. Validate stable ID strictly
    const idCheck = extractStrictStableCueId(cue, i);
    if (idCheck.error || idCheck.id === undefined) {
      errors.push(idCheck.error!);
      continue;
    }
    const stableId = idCheck.id;

    // 2. Uniqueness check
    if (seenIds.has(stableId)) {
      errors.push({
        code: 'duplicate_id',
        cueIndex: i,
        subtitleId: stableId,
        field: 'subtitleId',
        message: `Duplicate subtitle ID #${stableId} at position ${i}`
      });
    } else {
      seenIds.add(stableId);
      validatedIds.push(stableId);
    }

    // 3. Validate timestamps (startMs, endMs required, finite, non-negative, endMs > startMs)
    const hasStart = Object.prototype.hasOwnProperty.call(cue, 'startMs') && cue.startMs !== undefined;
    const hasEnd = Object.prototype.hasOwnProperty.call(cue, 'endMs') && cue.endMs !== undefined;

    if (!hasStart) {
      errors.push({
        code: 'missing_field',
        cueIndex: i,
        subtitleId: stableId,
        field: 'startMs',
        message: `Cue #${stableId} is missing required field "startMs"`
      });
    } else if (typeof cue.startMs !== 'number' || !Number.isFinite(cue.startMs) || cue.startMs < 0) {
      errors.push({
        code: 'invalid_timestamp',
        cueIndex: i,
        subtitleId: stableId,
        field: 'startMs',
        message: `Cue #${stableId} "startMs" must be a finite non-negative number`
      });
    }

    if (!hasEnd) {
      errors.push({
        code: 'missing_field',
        cueIndex: i,
        subtitleId: stableId,
        field: 'endMs',
        message: `Cue #${stableId} is missing required field "endMs"`
      });
    } else if (typeof cue.endMs !== 'number' || !Number.isFinite(cue.endMs) || cue.endMs < 0) {
      errors.push({
        code: 'invalid_timestamp',
        cueIndex: i,
        subtitleId: stableId,
        field: 'endMs',
        message: `Cue #${stableId} "endMs" must be a finite non-negative number`
      });
    }

    if (
      typeof cue.startMs === 'number' &&
      Number.isFinite(cue.startMs) &&
      typeof cue.endMs === 'number' &&
      Number.isFinite(cue.endMs) &&
      cue.endMs <= cue.startMs
    ) {
      errors.push({
        code: 'invalid_timestamp',
        cueIndex: i,
        subtitleId: stableId,
        field: 'endMs',
        message: `Cue #${stableId} endMs (${cue.endMs}) must be strictly greater than startMs (${cue.startMs})`
      });
    }

    // 4. Validate required text field & optional translatedText / string metadata fields
    const hasText = Object.prototype.hasOwnProperty.call(cue, 'text') && cue.text !== undefined;
    if (!hasText) {
      errors.push({
        code: 'missing_field',
        cueIndex: i,
        subtitleId: stableId,
        field: 'text',
        message: `Cue #${stableId} is missing required field "text"`
      });
    } else if (typeof cue.text !== 'string') {
      errors.push({
        code: 'invalid_type',
        cueIndex: i,
        subtitleId: stableId,
        field: 'text',
        message: `Cue #${stableId} "text" must be a string`
      });
    } else if (cue.text.length > limits.maxTextLength) {
      errors.push({
        code: 'text_too_long',
        cueIndex: i,
        subtitleId: stableId,
        field: 'text',
        message: `Cue #${stableId} "text" length (${cue.text.length}) exceeds maximum (${limits.maxTextLength})`
      });
    }

    if (Object.prototype.hasOwnProperty.call(cue, 'translatedText') && cue.translatedText !== undefined) {
      if (typeof cue.translatedText !== 'string') {
        errors.push({
          code: 'invalid_type',
          cueIndex: i,
          subtitleId: stableId,
          field: 'translatedText',
          message: `Cue #${stableId} "translatedText" must be a string`
        });
      } else if (cue.translatedText.length > limits.maxTextLength) {
        errors.push({
          code: 'text_too_long',
          cueIndex: i,
          subtitleId: stableId,
          field: 'translatedText',
          message: `Cue #${stableId} "translatedText" length (${cue.translatedText.length}) exceeds maximum (${limits.maxTextLength})`
        });
      }
    }

    for (const optStrField of ['startTime', 'endTime'] as const) {
      if (
        Object.prototype.hasOwnProperty.call(cue, optStrField) &&
        cue[optStrField] !== undefined &&
        typeof cue[optStrField] !== 'string'
      ) {
        errors.push({
          code: 'invalid_type',
          cueIndex: i,
          subtitleId: stableId,
          field: optStrField,
          message: `Cue #${stableId} "${optStrField}" must be a string`
        });
      }
    }

    // 5. Existing stable ID preservation, approval metadata protection, and actor-specific guards
    const enforceStableIds = existingById.size > 0 && !(actor === 'system' && options.allowIdChanges);
    if (enforceStableIds) {
      const existing = existingById.get(stableId);
      if (!existing) {
        errors.push({
          code: actor === 'reviewer' ? 'reviewer_id_mutation' : 'id_mutation',
          cueIndex: i,
          subtitleId: stableId,
          field: 'subtitleId',
          message:
            actor === 'reviewer'
              ? `AI Reviewer cannot introduce or modify subtitle ID #${stableId}`
              : `Cannot introduce or modify subtitle ID #${stableId}: existing stable subtitle IDs must be preserved`
        });
      } else {
        if (getStableCueId(options.existingCues[i], i + 1) !== stableId) {
          errors.push({
            code: actor === 'reviewer' ? 'reviewer_id_mutation' : 'id_mutation',
            cueIndex: i, subtitleId: stableId, field: 'subtitleId',
            message: "Subtitle order must match the saved source"
          });
        }
        // Protect system-controlled approval & audit metadata from client/reviewer tampering
        if (actor !== 'system') {
          for (const protectedField of PROTECTED_APPROVAL_METADATA_FIELDS) {
            if (
              Object.prototype.hasOwnProperty.call(cue, protectedField) &&
              cue[protectedField] !== undefined &&
              !isSameJsonValue(cue[protectedField], existing[protectedField])
            ) {
              errors.push({
                code: 'protected_field_mutation',
                cueIndex: i,
                subtitleId: stableId,
                field: protectedField,
                message: `Protected approval metadata "${protectedField}" on cue #${stableId} can only be changed through the Human Approval workflow`
              });
            }
          }
        }

        // Timestamp mutation guard
        const timestampsChanged =
          Number(cue.startMs) !== Number(existing.startMs) || Number(cue.endMs) !== Number(existing.endMs);
        if (actor === 'reviewer' && !options.allowTimestampChanges && timestampsChanged) {
          errors.push({
            code: 'reviewer_timestamp_mutation',
            cueIndex: i,
            subtitleId: stableId,
            field: 'startMs',
            message: `AI Reviewer cannot modify timestamps on cue #${stableId} without explicit authorization`
          });
        } else if (actor === 'human' && options.allowTimestampChanges === false && timestampsChanged) {
          errors.push({
            code: 'protected_field_mutation',
            cueIndex: i,
            subtitleId: stableId,
            field: 'startMs',
            message: `Timestamps on cue #${stableId} cannot be modified without explicit authorization`
          });
        }

        // Human-approved lock: AI Reviewer can never overwrite human-approved translations
        if (
          actor === 'reviewer' &&
          existing.humanApproved === true &&
          typeof cue.translatedText === 'string' &&
          cue.translatedText !== String(existing.translatedText ?? '')
        ) {
          errors.push({
            code: 'human_approval_protected',
            cueIndex: i,
            subtitleId: stableId,
            field: 'translatedText',
            message: `Human-approved subtitle #${stableId} is locked and cannot be overwritten by AI Reviewer`
          });
        }
      }
    } else if (actor !== 'system') {
      // Even when no existing cues are present, client/reviewer payloads cannot forge approval metadata
      for (const protectedField of PROTECTED_APPROVAL_METADATA_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(cue, protectedField) && cue[protectedField] !== undefined) {
          const val = cue[protectedField];
          const isNonEmptyAttempt =
            protectedField === 'humanApproved'
              ? val === true
              : protectedField === 'revisionHistory'
              ? Array.isArray(val) && val.length > 0
              : Boolean(val);
          if (isNonEmptyAttempt) {
            errors.push({
              code: 'protected_field_mutation',
              cueIndex: i,
              subtitleId: stableId,
              field: protectedField,
              message: `Protected approval metadata "${protectedField}" cannot be supplied by client payloads`
            });
          }
        }
      }
    }
  }

  const enforceNoDroppedIds = existingById.size > 0 && !(actor === 'system' && options.allowIdChanges);
  if (enforceNoDroppedIds && seenIds.size !== existingById.size) {
    for (const exId of existingById.keys()) {
      if (!seenIds.has(exId)) {
        errors.push({
          code: actor === 'reviewer' ? 'reviewer_id_mutation' : 'id_mutation',
          subtitleId: exId,
          field: 'subtitleId',
          message:
            actor === 'reviewer'
              ? `AI Reviewer cannot drop existing subtitle ID #${exId}`
              : `Cannot remove existing subtitle ID #${exId}: existing stable subtitle IDs must be preserved`
        });
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    validatedIds
  };
}

export function assertValidSubtitleCuesUpdate(
  cues: unknown,
  options: ValidateCueUpdateOptions = {}
): number[] {
  const result = validateSubtitleCuesUpdate(cues, options);
  if (!result.valid) {
    const first = result.errors[0];
    throw new BadRequestException({
      message: first?.message || 'Invalid subtitle cue update payload',
      errors: result.errors.slice(0, 20)
    });
  }
  return result.validatedIds;
}

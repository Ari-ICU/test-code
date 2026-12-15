export type ModelTier = 'PRO' | 'STANDARD' | 'UNKNOWN';

export type ModelDiscoverySource = 'live' | 'cache' | 'fallback' | 'none';

export type VerificationSource = 'LIVE' | 'CACHE' | 'UNVERIFIED';

export interface RawDiscoveredModelInput {
  value?: string;
  name?: string;
  label?: string;
  description?: string;
  badge?: string | null;
  selected?: boolean;
  metadata?: {
    tier?: string;
    isPro?: boolean;
    badge?: string;
    [key: string]: any;
  };
}

export interface ClassifiedModel {
  value: string;
  name: string;
  label: string;
  description?: string;
  badge?: string;
  tier: ModelTier;
  isPro: boolean;
  verificationSource: VerificationSource;
  verifiedAt: string | null;
  selected?: boolean;
}

const EXPLICIT_PRO_BADGE_PATTERNS = [
  /^PRO$/i,
  /^GEMINI\s+PRO$/i,
  /^PRO\s+ONLY$/i,
  /^ADVANCED\s+PRO$/i
];

const EXPLICIT_STANDARD_BADGE_PATTERNS = [
  /^STANDARD$/i,
  /^DEFAULT$/i,
  /^FREE$/i,
  /^AUTO$/i,
  /^FAST$/i,
  /^BASE$/i
];

/**
 * Normalize a model identifier or display label into a canonical slug for exact comparisons.
 * Example: "4 Hydrogen" -> "4-hydrogen", "4_hydrogen" -> "4-hydrogen"
 */
export function normalizeModelIdentifier(raw: string | null | undefined): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Exact model comparison after canonical normalization.
 * Supports Gemini's closed picker button showing short name without leading version prefix
 * (e.g. requested "4-hydrogen" matches observed picker button "Hydrogen",
 * while "4-carbon" NEVER matches "Hydrogen" or "Neon", and "4-hydrogen" NEVER matches "3-hydrogen").
 */
export function modelsMatch(
  requested: string | null | undefined,
  observed: string | null | undefined,
  observedName?: string | null
): boolean {
  const reqNorm = normalizeModelIdentifier(requested);
  if (!reqNorm) return false;

  const stripThinkingLevel = (slug: string) => slug.replace(/-(?:low|medium|high|minimal)$/, '');
  const stripLeadingVersion = (slug: string) => slug.replace(/^\d+(?:\.\d+)?-/, '');
  const hasLeadingVersion = (slug: string) => /^\d+(?:\.\d+)?-/.test(slug);

  const reqBase = stripThinkingLevel(reqNorm);

  const checkOne = (candidate: string | null | undefined): boolean => {
    const obsNorm = normalizeModelIdentifier(candidate);
    if (!obsNorm) return false;
    const obsBase = stripThinkingLevel(obsNorm);
    if (obsNorm === reqNorm || obsBase === reqBase) return true;
    // Allow exact short-label match when one side has a leading version prefix and the other does not
    // (e.g. "4-hydrogen" <-> "hydrogen", "4-neon" <-> "neon" / "Neon High")
    if (hasLeadingVersion(reqBase) !== hasLeadingVersion(obsBase)) {
      const reqShort = stripLeadingVersion(reqBase);
      const obsShort = stripLeadingVersion(obsBase);
      if (reqShort.length >= 3 && reqShort === obsShort) return true;
    }
    return false;
  };

  return checkOne(observed) || checkOne(observedName);
}

export function mapDiscoverySourceToVerificationSource(
  source: ModelDiscoverySource | string | null | undefined
): VerificationSource {
  if (source === 'live') return 'LIVE';
  if (source === 'cache') return 'CACHE';
  return 'UNVERIFIED';
}

/**
 * Centralized, evidence-based model classifier.
 *
 * Rules:
 * - Never classifies a model as PRO based on its name/slug (e.g. Carbon, Neon, Hydrogen, Thinking, Ultra, or "Pro" in name).
 * - Never infers PRO from a model's description.
 * - Never classifies unverified fallback/static models as PRO.
 * - Classifies as PRO ONLY when live/cached discovery provides explicit Gemini metadata or an explicit PRO badge.
 * - Missing or ambiguous badges (e.g. NEW, BETA, EXPERIMENTAL, PREVIEW) result in UNKNOWN.
 */
export function classifyModel(
  raw: RawDiscoveredModelInput,
  options: {
    source: ModelDiscoverySource;
    verifiedAt?: string | null;
  }
): ClassifiedModel {
  const name = String(raw?.name || raw?.label || raw?.value || '').trim();
  const value = normalizeModelIdentifier(raw?.value || name);
  const description = raw?.description ? String(raw.description).trim() : undefined;
  const label = String(raw?.label || (description ? `${name} (${description})` : name) || value).trim();

  const rawBadge = raw?.badge ?? raw?.metadata?.badge ?? '';
  const badgeClean = String(rawBadge || '').trim();
  const badgeUpper = badgeClean ? badgeClean.toUpperCase() : undefined;

  const verificationSource = mapDiscoverySourceToVerificationSource(options.source);
  const isVerifiedSource = options.source === 'live' || options.source === 'cache';
  const verifiedAt = isVerifiedSource ? (options.verifiedAt ?? new Date().toISOString()) : null;

  let tier: ModelTier = 'UNKNOWN';

  if (isVerifiedSource) {
    const metaTier = String(raw?.metadata?.tier || '').trim().toUpperCase();
    const metaIsPro = raw?.metadata?.isPro === true;

    if (metaTier === 'PRO' || metaIsPro) {
      tier = 'PRO';
    } else if (metaTier === 'STANDARD') {
      tier = 'STANDARD';
    } else if (badgeUpper) {
      if (EXPLICIT_PRO_BADGE_PATTERNS.some((re) => re.test(badgeUpper))) {
        tier = 'PRO';
      } else if (EXPLICIT_STANDARD_BADGE_PATTERNS.some((re) => re.test(badgeUpper))) {
        tier = 'STANDARD';
      } else {
        // Ambiguous badges such as NEW, BETA, EXPERIMENTAL, PREVIEW -> UNKNOWN
        tier = 'UNKNOWN';
      }
    } else {
      // Missing badge and no explicit tier metadata -> UNKNOWN
      tier = 'UNKNOWN';
    }
  } else {
    // Fallback or none is never verified evidence
    tier = 'UNKNOWN';
  }

  return {
    value,
    name: name || value,
    label: label || name || value,
    description: description || undefined,
    badge: badgeUpper,
    tier,
    isPro: tier === 'PRO',
    verificationSource,
    verifiedAt,
    ...(raw?.selected !== undefined ? { selected: Boolean(raw.selected) } : {})
  };
}

export function classifyModels(
  rawModels: RawDiscoveredModelInput[],
  options: {
    source: ModelDiscoverySource;
    verifiedAt?: string | null;
  }
): ClassifiedModel[] {
  if (!Array.isArray(rawModels)) return [];
  const seen = new Set<string>();
  const out: ClassifiedModel[] = [];
  for (const item of rawModels) {
    const classified = classifyModel(item, options);
    if (!classified.value || seen.has(classified.value)) continue;
    seen.add(classified.value);
    out.push(classified);
  }
  return out;
}

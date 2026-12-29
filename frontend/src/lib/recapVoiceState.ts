export interface VoiceProfileSummary {
  id: string;
  name: string;
  fileName: string;
  createdAt?: string | null;
}

export interface NarratorVoiceStatusState {
  configured: boolean;
  voxcpmAvailable?: boolean;
  fileName?: string;
  activeProfileId?: string | null;
  profiles: VoiceProfileSummary[];
}

export function normalizeNarratorVoiceState(
  raw?: Partial<NarratorVoiceStatusState> | null,
  fallbackProfiles: VoiceProfileSummary[] = []
): NarratorVoiceStatusState {
  const profiles = Array.isArray(raw?.profiles) ? raw.profiles : fallbackProfiles;
  const activeProfileId = raw?.activeProfileId || null;
  return {
    configured: Boolean(raw?.configured),
    voxcpmAvailable: raw?.voxcpmAvailable,
    fileName: raw?.fileName,
    activeProfileId,
    profiles
  };
}

export function hasValidActiveVoiceProfile(state?: Partial<NarratorVoiceStatusState> | null): boolean {
  if (!state?.configured || !state.activeProfileId || !Array.isArray(state.profiles)) {
    return false;
  }
  return state.profiles.some((p) => p && p.id === state.activeProfileId);
}

export function resolveRestoredNarratorStyle(
  status: Partial<NarratorVoiceStatusState> | null | undefined,
  currentStyle: string,
  userChangedStyle: boolean
): string {
  if (userChangedStyle) return currentStyle;
  return hasValidActiveVoiceProfile(status) ? 'custom' : currentStyle;
}

export function resolveNarratorStyleAfterDelete(
  nextStatus: Partial<NarratorVoiceStatusState> | null | undefined,
  currentStyle: string
): string {
  if (currentStyle !== 'custom') return currentStyle;
  return hasValidActiveVoiceProfile(nextStatus) ? 'custom' : 'composed';
}

export function formatAudioEngineNotice(info: {
  engine: 'voxcpm' | 'edge';
  usedFallback?: boolean;
  fallbackReason?: string;
}): { tone: 'amber' | 'teal'; label: string } {
  if (info.usedFallback && info.engine === 'edge') {
    const detail = info.fallbackReason ? ` (${info.fallbackReason})` : '';
    return {
      tone: 'amber',
      label: `VoxCPM2 fallback → Generated with Edge TTS${detail}`
    };
  }
  return {
    tone: 'teal',
    label: info.engine === 'voxcpm' ? 'Generated with VoxCPM2 Local' : 'Generated with Edge TTS'
  };
}

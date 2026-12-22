export interface StudioCue {
  subtitleId?: number;
  index: number;
  startTime: string;
  endTime: string;
  startMs: number;
  endMs: number;
  text: string;
  translatedText: string;
  locked?: boolean;
  humanApproved?: boolean;
  originalTranslation?: string;
  geminiSuggestion?: string;
  chatgptSuggestion?: string;
  characterId?: string;
  dubbingText?: string;
  revisionHistory?: {agent:string;text:string;timestamp:string;reason?:string}[];
  speakerId?: string;
  emotion?: string;
  voiceProfile?: {
    speakerId?: string;
    gender?: 'male' | 'female';
  };
}

export function formatTimecode(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = Math.floor(safe % 60);
  const cs = Math.floor((safe % 1) * 100);
  const p2 = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${p2(h)}:${p2(m)}:${p2(s)}.${p2(cs)}` : `${p2(m)}:${p2(s)}.${p2(cs)}`;
}

export function parseSrtTimestampToMs(raw: string): number | null {
  const cleaned = String(raw || '').trim().replace(',', '.');
  const match = cleaned.match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{1,2}(?:\.\d{1,3})?)$/);
  if (!match) return null;
  const h = Number(match[1] || 0);
  const m = Number(match[2] || 0);
  const s = Number(match[3] || 0);
  if (!Number.isFinite(h) || !Number.isFinite(m) || !Number.isFinite(s) || m >= 60 || s >= 60) {
    return null;
  }
  return Math.round((h * 3600 + m * 60 + s) * 1000);
}

export function formatMsToSrtShort(ms: number): string {
  const safe = Math.max(0, Math.round(ms || 0));
  const h = Math.floor(safe / 3600000);
  const m = Math.floor((safe % 3600000) / 60000);
  const s = Math.floor((safe % 60000) / 1000);
  const ml = safe % 1000;
  const p2 = (n: number) => String(n).padStart(2, '0');
  const p3 = (n: number) => String(n).padStart(3, '0');
  return `${p2(h)}:${p2(m)}:${p2(s)},${p3(ml)}`;
}

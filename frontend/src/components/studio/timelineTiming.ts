import type { StudioCue } from './types';

export type TimingAction = 'start' | 'move' | 'end';
export type CueWindow = Pick<StudioCue, 'startMs' | 'endMs'>;

export function dragWindow(
  cues: StudioCue[],
  index: number,
  action: TimingAction,
  deltaPx: number,
  pxPerSec: number,
  durationSec: number
): CueWindow {
  const { startMs, endMs, locked, humanApproved } = cues[index];
  const original = { startMs, endMs };
  const length = endMs - startMs;
  if (locked || humanApproved || length <= 0 || pxPerSec <= 0) return original;
  const delta = Math.round((deltaPx * 1000) / pxPerSec);
  const floor = Math.max(0, cues[index - 1]?.endMs ?? 0);
  const ceiling = Math.min(
    cues[index + 1]?.startMs ?? Infinity,
    durationSec > 0 ? Math.round(durationSec * 1000) : Infinity
  );
  // Preserve existing short cues and never increase an existing overlap.
  const minimum = Math.min(200, length);
  const clamp = (low: number, high: number) => Math.max(Math.min(low, 0), Math.min(Math.max(high, 0), delta));
  if (action === 'start') return { startMs: startMs + clamp(floor - startMs, length - minimum), endMs };
  if (action === 'end') return { startMs, endMs: endMs + clamp(minimum - length, ceiling - endMs) };
  const shift = clamp(floor - startMs, ceiling - endMs);
  return { startMs: startMs + shift, endMs: endMs + shift };
}

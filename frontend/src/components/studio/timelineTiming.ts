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

// Keep space ahead of playback. Only pan when the cursor leaves the safe
// area so a stationary playhead does not fight manual horizontal scrolling.
export function followScroll(x: number, left: number, width: number, total: number) {
  if (width <= 0) return left;
  const max = Math.max(0, total - width);
  if (x >= left + width * 0.08 && x <= left + width * 0.87) return Math.min(left, max);
  return Math.max(0, Math.min(max, x - width * 0.32));
}

// Search from the last start time back to the last possible overlapping cue.
export function buildCueIndex(cues: CueWindow[]) {
  const rows = cues.map(({startMs,endMs},index)=>({startMs,endMs,index}))
    .sort((a,b)=>a.startMs-b.startMs);
  let end = -Infinity;
  const maxEnds = rows.map(row => end=Math.max(end,row.endMs));
  return (ms:number) => {
    let lo=0, hi=rows.length;
    while (lo<hi) {
      const mid=(lo+hi)>>>1;
      if (rows[mid].startMs<=ms) lo=mid+1;
      else hi=mid;
    }
    const active:number[]=[];
    for (let i=lo-1;i>=0 && maxEnds[i]>ms;i--)
      if (ms<rows[i].endMs) active.push(rows[i].index);
    return active.reverse();
  };
}

export function cueAtTime(cues: CueWindow[], ms:number) {
  return buildCueIndex(cues)(ms).at(-1) ?? null;
}

// Match captions to the presentation timestamp of the decoded video frame.
// Older browsers fall back to sampling the playback clock on repaint.
export function followVideoFrames(video: HTMLVideoElement, tick: (seconds:number)=>void) {
  let stopped = false;
  let id: number;
  const native = typeof video.requestVideoFrameCallback === 'function';
  const schedule = () => {
    id = native ? video.requestVideoFrameCallback((_, frame) => render(frame.mediaTime))
                : requestAnimationFrame(() => render(video.currentTime));
  };
  function render(time:number) {
    if (stopped) return;
    if (!video.seeking) tick(time);
    if (!stopped) schedule();
  }
  schedule();
  return () => {
    stopped = true;
    if (native) video.cancelVideoFrameCallback(id);
    else cancelAnimationFrame(id);
  };
}

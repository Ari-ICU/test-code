'use client';

import React, { useMemo, useRef, useState } from 'react';
import {
  Clock,
  LocateFixed,
  Loader2,
  Maximize2,
  ShieldCheck,
  Sparkles,
  ZoomIn,
  ZoomOut
} from 'lucide-react';
import { followScroll, dragWindow, type TimingAction, type CueWindow } from './timelineTiming';
import { StudioCue, formatTimecode, formatMsToSrtShort } from './types';

interface StudioTimelineProps {
  fileName: string;
  durationSec: number;
  currentTimeSec: number;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  playing: boolean;
  cues: StudioCue[];
  activeCueIndex: number | null;
  timingOffsetMs: number;
  aligningVoice: boolean;
  polishingTranslation: boolean;
  repairingTiming: boolean;
  jobRunning: boolean;
  isVideo: boolean;
  isGeminiReady: boolean;
  onSeek: (sec: number) => void;
  onSelectCue: (cue: StudioCue, idx: number) => void;
  timingBusy: boolean;
  onSetTiming: (idx: number, window: CueWindow) => void;
  onShiftTiming: (deltaMs: number) => void;
  onAlignVoice: () => void;
  onRepairTiming: () => void;
  onPolishTranslation: () => void;
}

export function StudioTimeline({
  fileName,
  durationSec,
  currentTimeSec,
  videoRef,
  playing,
  cues,
  activeCueIndex,
  timingOffsetMs,
  aligningVoice,
  polishingTranslation,
  repairingTiming,
  jobRunning,
  isVideo,
  isGeminiReady,
  onSeek,
  onSelectCue,
  timingBusy, onSetTiming,
  onShiftTiming,
  onAlignVoice,
  onRepairTiming,
  onPolishTranslation
}: StudioTimelineProps) {
  const [pxPerSec, setPxPerSec] = useState(18);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const [preview, setPreview] = useState<(CueWindow & { idx: number }) | null>(null);
  const gesture = useRef<{
    id: number; x: number; scroll: number; scale: number; idx: number;
    action: TimingAction; cue: StudioCue; moved: boolean;
  } | null>(null);
  const suppressClick = useRef(false);
  const canEdit = (cue: StudioCue) => !timingBusy && !cue.locked && !cue.humanApproved;
  const cancel = () => {
    if (gesture.current) suppressClick.current = true;
    gesture.current = null;
    setPreview(null);
  };
  React.useEffect(() => {
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') cancel(); };
    window.addEventListener('keydown', escape);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('keydown', escape);
      window.removeEventListener('blur', cancel);
    };
  }, []);

  const begin = (e: React.PointerEvent<HTMLButtonElement>, cue: StudioCue, idx: number) => {
    if (e.button !== 0 || !e.isPrimary) return;
    suppressClick.current = false;
    if (!canEdit(cue)) return;
    const edge = (e.target as HTMLElement).dataset.edge;
    const action = edge === 'start' || edge === 'end' ? edge : 'move';
    e.currentTarget.setPointerCapture(e.pointerId);
    gesture.current = { id: e.pointerId, x: e.clientX, scroll: scrollRef.current?.scrollLeft || 0,
      idx, action, scale: pxPerSec, cue, moved: false };
  };

  const drag = (e: React.PointerEvent<HTMLButtonElement>, finish = false) => {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    const cue = cues[g.idx];
    if (!cue || !canEdit(cue) || g.scale !== pxPerSec || cue.index !== g.cue.index ||
      cue.startMs !== g.cue.startMs || cue.endMs !== g.cue.endMs) return cancel();
    const dx = e.clientX - g.x + (scrollRef.current?.scrollLeft || 0) - g.scroll;
    if (Math.abs(dx) >= 2) g.moved = true;
    if (finish) gesture.current = null;
    if (!g.moved) return;
    suppressClick.current = true;
    const next = dragWindow(cues, g.idx, g.action, dx, g.scale, durationSec);
    if (!finish) return setPreview({ idx: g.idx, ...next });
    setPreview(null);
    if (next.startMs !== cue.startMs || next.endMs !== cue.endMs) onSetTiming(g.idx, next);
  };

  const geometry = (cue: StudioCue, idx: number) => {
    const range = preview?.idx === idx ? preview : cue;
    return { left: range.startMs * pxPerSec / 1000, width: Math.max(3, (range.endMs - range.startMs) * pxPerSec / 1000) };
  };

  const effectiveDuration = useMemo(() => {
    const maxCueSec = cues.reduce((max, c) => Math.max(max, (c.endMs || 0) / 1000), 0);
    return Math.max(durationSec || 0, maxCueSec, 30);
  }, [durationSec, cues]);

  const timelineWidth = Math.max(720, Math.ceil(effectiveDuration * pxPerSec));
  const playheadX = Math.min(timelineWidth, Math.max(0, currentTimeSec * pxPerSec));

  const [follow, setFollow] = useState(true);
  const cursorRef = useRef<HTMLDivElement>(null);
  const clockRef = useRef<HTMLSpanElement>(null);

  // Update only the cursor and clock at frame rate, not every cue component.
  React.useLayoutEffect(() => {
    const viewport = scrollRef.current;
    if (!viewport) return;
    let frame = 0;
    function paint() {
      const seconds = videoRef.current?.currentTime ?? currentTimeSec;
      const x = Math.max(0, Math.min(timelineWidth - 1, seconds * pxPerSec));
      if (cursorRef.current) cursorRef.current.style.left = x + 'px';
      if (clockRef.current) clockRef.current.textContent = formatTimecode(seconds);
      if (follow && !gesture.current && viewport) {
        const left = viewport.scrollLeft;
        const next = followScroll(x, left, viewport.clientWidth, timelineWidth);
        if (Math.abs(next - left) >= 1) viewport.scrollLeft = next;
      }
    }
    function tick() {
      paint();
      frame = requestAnimationFrame(tick);
    }
    paint();
    if (playing) frame = requestAnimationFrame(tick);
    const observer = new ResizeObserver(paint);
    observer.observe(viewport);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [playing, currentTimeSec, pxPerSec, timelineWidth, follow, videoRef]);

  const tickInterval = useMemo(() => {
    if (pxPerSec >= 40) return 2;
    if (pxPerSec >= 20) return 5;
    if (pxPerSec >= 10) return 10;
    return 30;
  }, [pxPerSec]);

  const ticks = useMemo(() => {
    const arr: number[] = [];
    for (let t = 0; t <= effectiveDuration; t += tickInterval) {
      arr.push(t);
    }
    return arr;
  }, [effectiveDuration, tickInterval]);

  const handleTrackClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, e.clientX - rect.left);
    const sec = Math.min(effectiveDuration, x / pxPerSec);
    onSeek(sec);
  };

  const fitToView = () => {
    const containerW = scrollRef.current?.clientWidth || 800;
    const target = Math.max(4, Math.min(60, Math.floor((containerW - 32) / effectiveDuration)));
    setPxPerSec(target);
  };

  return (
    <section className="h-[232px] studio-timeline relative flex-shrink-0 bg-[#181a1f] border-t border-[#2a2e37] flex flex-col select-none">
      {/* Timeline Toolbar */}
      <div className="h-11 px-3 border-b border-[#2a2e37] flex items-center justify-between gap-2 flex-shrink-0 bg-[#15171c]">
        <div className="flex items-center gap-2 min-w-0 overflow-x-auto no-scrollbar">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400 flex-shrink-0">
            Timeline
          </span>
          <span ref={clockRef} className="font-mono text-[11px] text-teal-400 bg-[#1f2229] border border-[#2a2e37] px-2 py-0.5 rounded flex-shrink-0">
            {formatTimecode(currentTimeSec)}
          </span>
          <div className="h-3.5 w-px bg-[#2a2e37] flex-shrink-0" />

          <button type="button" aria-label="Follow timeline playhead" aria-pressed={follow}
            title={follow ? 'Pause timeline following' : 'Follow timeline playhead'}
            onClick={() => setFollow(value => !value)}
            className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] shrink-0 ${follow
              ? 'border-teal-500/40 bg-teal-500/10 text-teal-300' : 'border-zinc-700 text-zinc-400'}`}>
            <LocateFixed size={14} /><span>Follow</span>
          </button>
          {/* Timing Offset Nudge */}
          <div className="inline-flex items-center h-6 rounded border border-[#2a2e37] bg-[#121316] font-mono text-[10px] overflow-hidden flex-shrink-0">
            <button
              type="button"
              onClick={() => onShiftTiming(-200)}
              disabled={cues.length === 0}
              title="Shift all subtitles earlier by 0.2s"
              className="px-1.5 h-full text-zinc-400 hover:text-white hover:bg-[#232730] disabled:opacity-40"
            >
              -0.2s
            </button>
            <button
              type="button"
              onClick={() => timingOffsetMs !== 0 && onShiftTiming(-timingOffsetMs)}
              disabled={timingOffsetMs === 0}
              title="Reset timing offset"
              className="px-1.5 h-full border-x border-[#2a2e37] text-zinc-300 hover:text-white disabled:opacity-60"
            >
              {timingOffsetMs === 0 ? '0.0s' : `${timingOffsetMs > 0 ? '+' : ''}${(timingOffsetMs / 1000).toFixed(1)}s`}
            </button>
            <button
              type="button"
              onClick={() => onShiftTiming(200)}
              disabled={cues.length === 0}
              title="Shift all subtitles later by 0.2s"
              className="px-1.5 h-full text-zinc-400 hover:text-white hover:bg-[#232730] disabled:opacity-40"
            >
              +0.2s
            </button>
          </div>

          {isVideo && (
            <button
              type="button"
              onClick={onAlignVoice}
              disabled={aligningVoice || jobRunning || cues.length === 0}
              title="Align subtitles to detected speech boundaries"
              className="inline-flex items-center gap-1 h-6 px-2 rounded bg-[#1f2229] hover:bg-[#262a33] border border-[#2a2e37] text-[11px] text-zinc-300 disabled:opacity-40 transition-colors whitespace-nowrap flex-shrink-0"
            >
              {aligningVoice ? <Loader2 className="w-3 h-3 animate-spin" /> : <Clock className="w-3 h-3 text-teal-400" />}
              <span>{aligningVoice ? 'Syncing...' : 'Sync Subtitles'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onRepairTiming}
            disabled={repairingTiming || jobRunning || cues.length === 0}
            title="Auto-repair overlapping timestamps, invalid durations, and duplicate cues"
            className="inline-flex items-center gap-1 h-6 px-2 rounded bg-[#1f2229] hover:bg-[#262a33] border border-[#2a2e37] text-[11px] text-zinc-300 disabled:opacity-40 transition-colors whitespace-nowrap flex-shrink-0"
          >
            {repairingTiming ? <Loader2 className="w-3 h-3 animate-spin" /> : <ShieldCheck className="w-3 h-3 text-emerald-400" />}
            <span>Repair Timing</span>
          </button>

          <button
            type="button"
            onClick={onPolishTranslation}
            disabled={polishingTranslation || jobRunning || !isGeminiReady || cues.length === 0}
            title="Polish Khmer phrasing across the episode"
            className="inline-flex items-center gap-1 h-6 px-2 rounded bg-[#1f2229] hover:bg-[#262a33] border border-[#2a2e37] text-[11px] text-zinc-300 disabled:opacity-40 transition-colors whitespace-nowrap flex-shrink-0"
          >
            <Sparkles className={`w-3 h-3 text-teal-400 ${polishingTranslation ? 'animate-spin' : ''}`} />
            <span>{polishingTranslation ? 'Polishing...' : 'Polish Khmer'}</span>
          </button>
        </div>

        {preview && <output className="timeline-readout">
            #{preview.idx + 1} · {formatMsToSrtShort(preview.startMs)} → {formatMsToSrtShort(preview.endMs)}
          </output>}
          {/* Zoom Controls */}
        <div className="flex items-center gap-1 flex-shrink-0">
          <button
            type="button"
            onClick={() => setPxPerSec((z) => Math.max(4, Math.round(z * 0.75)))}
            title="Zoom out timeline"
            className="p-1 rounded hover:bg-[#262a33] text-zinc-400 hover:text-white transition-colors"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="font-mono text-[10px] text-slate-400 w-9 text-center">{pxPerSec}px/s</span>
          <button
            type="button"
            onClick={() => setPxPerSec((z) => Math.min(80, Math.round(z * 1.35)))}
            title="Zoom in timeline"
            className="p-1 rounded hover:bg-[#262a33] text-zinc-400 hover:text-white transition-colors"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={fitToView}
            title="Fit entire episode to timeline"
            className="p-1 rounded hover:bg-[#262a33] text-zinc-400 hover:text-white transition-colors"
          >
            <Maximize2 className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Multi-track Area */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Track Headers */}
        <div className="w-[126px] flex-shrink-0 bg-[#15171c] border-r border-[#2a2e37] flex flex-col text-[10px]">
          <div className="h-6 border-b border-[#2a2e37] px-2.5 flex items-center text-slate-400 font-mono">
            TIMECODE
          </div>
          <div className="h-7 border-b border-[#232730] px-2.5 flex items-center gap-2 text-zinc-300">
            <span className="w-1.5 h-3.5 rounded-sm bg-slate-500" />
            <span className="font-medium">V1 · Video</span>
          </div>
          <div className="h-8 border-b border-[#232730] px-2.5 flex items-center gap-2 text-zinc-300">
            <span className="w-1.5 h-3.5 rounded-sm bg-blue-500" />
            <span className="font-medium truncate">S1 · Chinese</span>
          </div>
          <div className="h-8 border-b border-[#232730] px-2.5 flex items-center gap-2 text-zinc-200">
            <span className="w-1.5 h-3.5 rounded-sm bg-teal-500" />
            <span className="font-medium truncate">S2 · Khmer</span>
          </div>
          <div className="h-7 border-b border-[#232730] px-2.5 flex items-center gap-2 text-zinc-400">
            <span className="w-1.5 h-3.5 rounded-sm bg-violet-500" />
            <span className="truncate">A1 · Voiceover</span>
          </div>
          <div className="h-7 px-2.5 flex items-center gap-2 text-zinc-400">
            <span className="w-1.5 h-3.5 rounded-sm bg-teal-500" />
            <span className="truncate">A2 · SFX / BGM</span>
          </div>
        </div>

        {/* Scrollable Track Lanes */}
        <div ref={scrollRef} className="flex-1 overflow-x-auto overflow-y-hidden bg-[#121316]">
          <div
            className="relative h-full cursor-pointer"
            style={{ width: `${timelineWidth}px` }}
            onClick={handleTrackClick}
          >
            {/* Time Ruler */}
            <div className="h-6 border-b border-[#2a2e37] bg-[#15171c] relative">
              {ticks.map((t) => (
                <div
                  key={t}
                  className="absolute top-0 bottom-0 border-l border-[#2a2e37] pl-1 flex items-center"
                  style={{ left: `${t * pxPerSec}px` }}
                >
                  <span className="font-mono text-[9px] text-slate-400">
                    {formatTimecode(t).slice(0, 5)}
                  </span>
                </div>
              ))}
            </div>

            {/* V1: Video Track */}
            <div className="h-7 border-b border-[#232730] relative flex items-center px-1">
              {isVideo && (
                <div
                  className="h-5 rounded bg-slate-700/60 border border-slate-500/40 px-2 flex items-center overflow-hidden"
                  style={{ width: `${Math.max(40, (durationSec || effectiveDuration) * pxPerSec)}px` }}
                >
                  <span className="text-[10px] text-slate-200 truncate">{fileName}</span>
                </div>
              )}
            </div>

            {(['zh', 'km'] as const).map(language => (
              <div key={language} className="h-8 border-b border-[#232730] relative">
                {cues.map((cue, idx) => {
                  const editable = canEdit(cue);
                  const active = (preview?.idx ?? activeCueIndex) === idx;
                  const text = language === 'zh' ? cue.text : cue.translatedText;
                  const label = text || (language === 'km' ? 'Untranslated' : '#' + (idx + 1));
                  const hint = editable ? 'Drag to move · Drag edges to trim · Esc to cancel' : 'Timing protected';
                  return (
                    <button
                      key={cue.index}
                      type="button"
                      lang={language}
                      className="timeline-cue"
                      data-editable={editable}
                      data-active={active}
                      data-empty={!text}
                      style={geometry(cue, idx)}
                      title={`#${idx+1} ${label} — ${hint}`}
                      onPointerDown={e => begin(e, cue, idx)}
                      onPointerMove={e => drag(e)}
                      onPointerUp={e => drag(e, true)}
                      onPointerCancel={cancel}
                      onLostPointerCapture={e => { if (gesture.current?.id === e.pointerId) cancel(); }}
                      onClick={e => {
                        e.stopPropagation();
                        if (!suppressClick.current || e.detail === 0) onSelectCue(cue, idx);
                        suppressClick.current = false;
                      }}
                    >
                      <span className="block truncate px-2">{label}</span>
                      {editable && <>
                        <span data-edge="start" title="Drag to change start time" />
                        <span data-edge="end" title="Drag to change end time" />
                      </>}
                    </button>
                  );
                })}
              </div>
            ))}

            {/* A1: Khmer Voiceover Track */}
            <div className="h-7 border-b border-[#232730] relative">
              {cues.map((cue, idx) => {
                if (!(cue.translatedText || '').trim()) return null;
                return (
                  <div
                    key={`vo-${idx}`}
                    style={geometry(cue, idx)}
                    className="absolute top-1.5 h-4 rounded-sm bg-violet-500/25 border border-violet-400/35"
                    title={`Voice segment #${idx + 1}${cue.speakerId ? ` (${cue.speakerId})` : ''}`}
                  />
                );
              })}
            </div>

            {/* A2: Original SFX / BGM Audio Track */}
            <div className="h-7 relative flex items-center px-1">
              {isVideo && (
                <div
                  className="h-4 rounded-sm bg-teal-600/25 border border-teal-500/40 px-2 flex items-center"
                  style={{ width: `${Math.max(40, (durationSec || effectiveDuration) * pxPerSec)}px` }}
                >
                  <span className="text-[9px] text-teal-200/80 truncate">Original Audio / SFX Bed</span>
                </div>
              )}
            </div>

            {/* Live Playhead */}
            <div
              className="absolute top-0 bottom-0 w-px bg-red-500 pointer-events-none z-20"
              ref={cursorRef}
              style={{ left: `${playheadX}px` }}
            >
              <div className="w-2.5 h-2.5 -ml-[5px] bg-red-500 rotate-45 -mt-1 rounded-[1px]" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

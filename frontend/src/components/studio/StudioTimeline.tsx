'use client';

import React, { useMemo, useRef, useState } from 'react';
import {
  Clock,
  Loader2,
  Maximize2,
  ShieldCheck,
  Sparkles,
  ZoomIn,
  ZoomOut
} from 'lucide-react';
import { StudioCue, formatTimecode } from './types';

interface StudioTimelineProps {
  fileName: string;
  durationSec: number;
  currentTimeSec: number;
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
  onShiftTiming: (deltaMs: number) => void;
  onAlignVoice: () => void;
  onRepairTiming: () => void;
  onPolishTranslation: () => void;
}

export function StudioTimeline({
  fileName,
  durationSec,
  currentTimeSec,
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
  onShiftTiming,
  onAlignVoice,
  onRepairTiming,
  onPolishTranslation
}: StudioTimelineProps) {
  const [pxPerSec, setPxPerSec] = useState(18);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const effectiveDuration = useMemo(() => {
    const maxCueSec = cues.reduce((max, c) => Math.max(max, (c.endMs || 0) / 1000), 0);
    return Math.max(durationSec || 0, maxCueSec, 30);
  }, [durationSec, cues]);

  const timelineWidth = Math.max(720, Math.ceil(effectiveDuration * pxPerSec));
  const playheadX = Math.min(timelineWidth, Math.max(0, currentTimeSec * pxPerSec));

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
    <section className="h-[232px] studio-timeline flex-shrink-0 bg-[#181a1f] border-t border-[#2a2e37] flex flex-col select-none">
      {/* Timeline Toolbar */}
      <div className="h-11 px-3 border-b border-[#2a2e37] flex items-center justify-between gap-2 flex-shrink-0 bg-[#15171c]">
        <div className="flex items-center gap-2 min-w-0 overflow-x-auto no-scrollbar">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400 flex-shrink-0">
            Timeline
          </span>
          <span className="font-mono text-[11px] text-teal-400 bg-[#1f2229] border border-[#2a2e37] px-2 py-0.5 rounded flex-shrink-0">
            {formatTimecode(currentTimeSec)}
          </span>
          <div className="h-3.5 w-px bg-[#2a2e37] flex-shrink-0" />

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
            className="hidden xl:inline-flex items-center gap-1 h-6 px-2 rounded bg-[#1f2229] hover:bg-[#262a33] border border-[#2a2e37] text-[11px] text-zinc-300 disabled:opacity-40 transition-colors whitespace-nowrap flex-shrink-0"
          >
            <Sparkles className={`w-3 h-3 text-teal-400 ${polishingTranslation ? 'animate-spin' : ''}`} />
            <span>{polishingTranslation ? 'Polishing...' : 'Polish Khmer'}</span>
          </button>
        </div>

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

            {/* S1: Original Chinese Track */}
            <div className="h-8 border-b border-[#232730] relative">
              {cues.map((cue, idx) => {
                const left = ((cue.startMs || 0) / 1000) * pxPerSec;
                const width = Math.max(14, (((cue.endMs || 0) - (cue.startMs || 0)) / 1000) * pxPerSec);
                const active = activeCueIndex === idx;
                return (
                  <button
                    key={`zh-${idx}`}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectCue(cue, idx);
                    }}
                    style={{ left: `${left}px`, width: `${width}px` }}
                    title={`#${idx + 1} ${cue.text || ''}`}
                    className={`absolute top-1 h-6 rounded px-1.5 text-left text-[10px] truncate border transition-colors ${
                      active
                        ? 'bg-blue-500/40 border-blue-300 text-white z-10'
                        : 'bg-blue-600/25 border-blue-500/40 text-blue-100/90 hover:bg-blue-500/35'
                    }`}
                  >
                    {cue.text || `#${idx + 1}`}
                  </button>
                );
              })}
            </div>

            {/* S2: Khmer Translation Track */}
            <div className="h-8 border-b border-[#232730] relative">
              {cues.map((cue, idx) => {
                const left = ((cue.startMs || 0) / 1000) * pxPerSec;
                const width = Math.max(14, (((cue.endMs || 0) - (cue.startMs || 0)) / 1000) * pxPerSec);
                const active = activeCueIndex === idx;
                const hasKm = Boolean((cue.translatedText || '').trim());
                return (
                  <button
                    key={`km-${idx}`}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectCue(cue, idx);
                    }}
                    style={{ left: `${left}px`, width: `${width}px` }}
                    title={`#${idx + 1} ${cue.translatedText || '(Untranslated)'}`}
                    className={`absolute top-1 h-6 rounded px-1.5 text-left text-[10px] font-khmer truncate border transition-colors ${
                      active
                        ? 'bg-teal-500/45 border-teal-300 text-white z-10'
                        : hasKm
                        ? 'bg-teal-600/25 border-teal-500/45 text-teal-100 hover:bg-teal-500/35'
                        : 'bg-red-500/15 border-dashed border-red-400/50 text-red-200/80'
                    }`}
                  >
                    {cue.translatedText || 'Untranslated'}
                  </button>
                );
              })}
            </div>

            {/* A1: Khmer Voiceover Track */}
            <div className="h-7 border-b border-[#232730] relative">
              {cues.map((cue, idx) => {
                if (!(cue.translatedText || '').trim()) return null;
                const left = ((cue.startMs || 0) / 1000) * pxPerSec;
                const width = Math.max(10, (((cue.endMs || 0) - (cue.startMs || 0)) / 1000) * pxPerSec);
                return (
                  <div
                    key={`vo-${idx}`}
                    style={{ left: `${left}px`, width: `${width}px` }}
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

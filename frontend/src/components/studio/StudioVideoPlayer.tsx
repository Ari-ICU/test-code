'use client';

import { NameReader } from './NameReader';
import { StudyCards, StudyData } from './StudyCards';
import { studyCue, pronunciation } from './pronunciation';
import React, { useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Maximize,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Subtitles,
  Video,
  Volume2,
  VolumeX
} from 'lucide-react';
import { StudioCue, formatTimecode } from './types';

interface StudioVideoPlayerProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  src?: string;
  hasVideo: boolean;
  isPlaying: boolean;
  currentTimeSec: number;
  durationSec: number;
  activeSubtitle?: StudioCue | null;
  activeSubtitles?: StudioCue[];
  study?: StudyData;
  namesOnly?: boolean;
  showPinyin: boolean;
  showBilingualOverlay: boolean;
  onToggleBilingual: () => void;
  onTimeUpdate: () => void;
  onSeeked: () => void;
  onPlay: () => void;
  onPause: () => void;
  onLoadedMetadata: (duration: number) => void;
  onSeek: (sec: number) => void;
}

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2];

export function StudioVideoPlayer({
  videoRef,
  src,
  hasVideo,
  isPlaying,
  currentTimeSec,
  durationSec,
  activeSubtitle,
  activeSubtitles = activeSubtitle ? [activeSubtitle] : [],
  study,
  namesOnly,
  showPinyin,
  showBilingualOverlay,
  onToggleBilingual,
  onTimeUpdate,
  onSeeked,
  onPlay,
  onPause,
  onLoadedMetadata,
  onSeek
}: StudioVideoPlayerProps) {
  const [selecting,setSelecting] = useState(false);
  const closeReader = React.useCallback(()=>setSelecting(false),[]);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      v.play().catch(() => {});
    } else {
      v.pause();
    }
  };

  const stepSeconds = (delta: number) => {
    const v = videoRef.current;
    if (!v) return;
    const next = Math.max(0, Math.min(durationSec || v.duration || 0, v.currentTime + delta));
    onSeek(next);
  };

  const handleVolumeChange = (val: number) => {
    setVolume(val);
    setMuted(val === 0);
    if (videoRef.current) {
      videoRef.current.volume = val;
      videoRef.current.muted = val === 0;
    }
  };

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    if (videoRef.current) {
      videoRef.current.muted = next;
    }
  };

  const cycleSpeed = () => {
    const idx = SPEED_OPTIONS.indexOf(playbackRate);
    const next = SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length];
    setPlaybackRate(next);
    if (videoRef.current) {
      videoRef.current.playbackRate = next;
    }
  };

  const toggleFullscreen = () => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      el.requestFullscreen().catch(() => {});
    }
  };

  const pct = durationSec > 0 ? Math.min(100, Math.max(0, (currentTimeSec / durationSec) * 100)) : 0;

  return (
    <div ref={stageRef} className="preview-stage flex-1 min-h-[280px] flex flex-col bg-[#0b0c0e] overflow-hidden">
      {/* Video Monitor Canvas */}
      <div className="flex-1 relative min-h-0 flex items-center justify-center overflow-hidden bg-[#0b0c0e]">
        {hasVideo ? (
          <>
            <video
              ref={videoRef}
              playsInline
              onClick={togglePlay}
              className="w-full h-full object-contain cursor-pointer"
              src={src}
              onTimeUpdate={onTimeUpdate}
              onSeeked={onSeeked}
              onPlay={onPlay}
              onPause={onPause}
              onEnded={onPause}
              onLoadedMetadata={(e) => {
                const dur = e.currentTarget.duration;
                if (Number.isFinite(dur) && dur > 0) onLoadedMetadata(dur);
              }}
            />

            {selecting && <NameReader videoRef={videoRef} data={study || {}} close={closeReader}/>}
            {study && <StudyCards videoRef={videoRef} source={src || ''} data={study} namesOnly={namesOnly} enabled={showPinyin && !selecting}/>}
            {/* Readable Khmer Subtitle Overlay */}
            {!selecting && activeSubtitles.length>0 && (
              <div className="absolute bottom-5 inset-x-4 text-center pointer-events-none z-10">
                <div className="inline-block bg-black/85 px-4 py-1.5 rounded-md border border-white/10 max-w-3xl shadow-lg">
                  {activeSubtitles.map(raw=>{
                    const activeSubtitle = studyCue(raw);
                    const reading = showPinyin && !namesOnly && showBilingualOverlay && pronunciation(activeSubtitle?.text || '');
                    return <div key={raw.index} className="whitespace-pre-line">
                      <div className="font-khmer text-white font-medium text-base sm:text-lg lg:text-xl leading-[1.7]">
                        {activeSubtitle.translatedText || activeSubtitle.text}
                      </div>
                      {showBilingualOverlay &&
                        activeSubtitle.text &&
                        activeSubtitle.translatedText &&
                        activeSubtitle.text !== activeSubtitle.translatedText && (
                          <div className="text-zinc-300 text-xs sm:text-sm font-sans mt-0.5 leading-snug">
                            {activeSubtitle.text}
                          </div>
                        )}
                      {reading && (
                        <div lang="zh-Latn-pinyin" className="mt-1 text-amber-200 text-sm sm:text-base leading-snug break-words">
                          {reading}
                        </div>
                      )}
                    </div>;
                  })}
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="text-center text-slate-400 p-6">
            <Video className="w-9 h-9 mx-auto mb-2 opacity-40" />
            <p className="text-xs font-medium text-zinc-400">Subtitle-only project</p>
            <p className="text-[11px] text-zinc-400 mt-0.5">
              Import an MP4 or MKV video from the left panel to preview synchronized playback.
            </p>
          </div>
        )}
      </div>

      {/* NLE Transport & Scrubber Bar */}
      <div className="bg-[#15171c] border-t border-[#2a2e37] px-3 py-2 flex flex-col gap-1.5 flex-shrink-0">
        {/* Precision Seek Bar */}
        <div
          className="group relative h-3 flex items-center cursor-pointer"
          onClick={(e) => {
            if (!hasVideo || durationSec <= 0) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            onSeek(ratio * durationSec);
          }}
        >
          <div className="w-full h-1 rounded-full bg-[#2a2e37] overflow-hidden group-hover:h-1.5 transition-all">
            <div className="h-full bg-teal-500" style={{ width: `${pct}%` }} />
          </div>
          <div
            className="absolute w-2.5 h-2.5 rounded-full bg-teal-400 border border-black -ml-1.5 opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none"
            style={{ left: `${pct}%` }}
          />
        </div>

        {/* Transport Controls Row */}
        <div className="flex items-center justify-between gap-2 text-xs">
          {/* Left: Timecode */}
          <div className="flex items-center gap-1.5 font-mono text-[11px] min-w-[130px]">
            <span className="text-zinc-100">{formatTimecode(currentTimeSec)}</span>
            <span className="text-zinc-400">/</span>
            <span className="text-slate-400">{formatTimecode(durationSec)}</span>
            {hasVideo && <button type="button" aria-pressed={selecting}
            className="shrink-0 whitespace-nowrap rounded px-2 py-1 font-khmer border border-teal-400/30 text-teal-200 hover:bg-teal-500/10"
            title="Pause and select a name or credit for Pinyin and Khmer"
            onClick={()=>setSelecting(s=>!s)}>字 · អានឈ្មោះ</button>}
          </div>

          {/* Center: Frame & Playback Transport */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => stepSeconds(-5)}
              disabled={!hasVideo}
              title="Seek back 5 seconds"
              className="p-1.5 rounded hover:bg-[#262a33] text-zinc-400 hover:text-white disabled:opacity-35 transition-colors"
            >
              <SkipBack className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => stepSeconds(-1 / 30)}
              disabled={!hasVideo}
              title="Previous frame"
              className="p-1.5 rounded hover:bg-[#262a33] text-zinc-400 hover:text-white disabled:opacity-35 transition-colors"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={togglePlay}
              disabled={!hasVideo}
              title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
              className="w-9 h-9 rounded-full bg-teal-300 hover:bg-teal-200 text-black flex items-center justify-center disabled:opacity-35 transition-colors"
            >
              {isPlaying ? <Pause className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current ml-0.5" />}
            </button>
            <button
              type="button"
              onClick={() => stepSeconds(1 / 30)}
              disabled={!hasVideo}
              title="Next frame"
              className="p-1.5 rounded hover:bg-[#262a33] text-zinc-400 hover:text-white disabled:opacity-35 transition-colors"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => stepSeconds(5)}
              disabled={!hasVideo}
              title="Seek forward 5 seconds"
              className="p-1.5 rounded hover:bg-[#262a33] text-zinc-400 hover:text-white disabled:opacity-35 transition-colors"
            >
              <SkipForward className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Right: Speed, Volume, CC, Fullscreen */}
          <div className="flex items-center gap-2 min-w-[130px] justify-end">
            <button
              type="button"
              onClick={cycleSpeed}
              disabled={!hasVideo}
              title="Playback speed"
              className="px-1.5 py-0.5 rounded bg-[#1f2229] hover:bg-[#262a33] border border-[#2a2e37] font-mono text-[10px] text-zinc-300 disabled:opacity-35"
            >
              {playbackRate}x
            </button>

            <div className="hidden sm:flex items-center gap-1">
              <button
                type="button"
                onClick={toggleMute}
                disabled={!hasVideo}
                title={muted ? 'Unmute' : 'Mute'}
                className="p-1 rounded hover:bg-[#262a33] text-zinc-400 hover:text-white disabled:opacity-35"
              >
                {muted || volume === 0 ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                disabled={!hasVideo}
                onChange={(e) => handleVolumeChange(Number(e.target.value))}
                className="w-14 accent-teal-500 h-1 cursor-pointer"
                aria-label="Volume"
              />
            </div>

            <button
              type="button"
              onClick={onToggleBilingual}
              title={showBilingualOverlay ? 'Hide Chinese source overlay' : 'Show bilingual Chinese + Khmer overlay'}
              className={`p-1 rounded border transition-colors ${
                showBilingualOverlay
                  ? 'bg-teal-500/20 border-teal-500/40 text-teal-300'
                  : 'border-transparent text-zinc-400 hover:text-white hover:bg-[#262a33]'
              }`}
            >
              <Subtitles className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={toggleFullscreen}
              disabled={!hasVideo}
              title="Toggle fullscreen"
              className="p-1 rounded hover:bg-[#262a33] text-zinc-400 hover:text-white disabled:opacity-35"
            >
              <Maximize className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

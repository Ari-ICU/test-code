import { studyCue, pronunciation } from './pronunciation';
import React, { useEffect, useRef, useState } from 'react';
import { Maximize, Minimize, Pause, Play, RotateCcw, Volume2, VolumeX } from 'lucide-react';
import { cueAtTime, type CueWindow } from './timelineTiming';

type Props = {
  src?: string;
  showPinyin: boolean;
  start: number;
  duration: number;
  cues: { startMs?: number; endMs?: number; translatedText?: string; text: string }[];
  title: string;
  badge: string;
  subtitle: string;
  cta: string;
  onPlay: () => void;
};

function clock(seconds: number) {
  const s = Math.floor(seconds);
  return [Math.floor(s / 60), s % 60].map(n => String(n).padStart(2, '0')).join(':');
}

export function ReelPreview({ src, showPinyin, start, duration, cues, title, badge, subtitle, cta, onPlay }: Props) {
  const player = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const backdrop = useRef<HTMLCanvasElement>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [time, setTime] = useState(start);
  const [length, setLength] = useState(Infinity);
  const [height, setHeight] = useState(36.6);
  const [error, setError] = useState('');
  const end = Math.min(start + duration, length);
  const total = Math.max(0, end - start);
  const elapsed = Math.min(total, Math.max(0, time - start));
  const index = cueAtTime(cues as CueWindow[], time * 1000);
  const cue = index === null ? undefined : studyCue(cues[index]);
  const reading = showPinyin && cue ? pronunciation(cue.text) : '';
  const disabled = !src || !total;

  useEffect(() => {
    const sync = () => setExpanded(document.fullscreenElement === player.current);
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    v.pause();
    if (v.readyState) v.currentTime = Math.min(start, v.duration);
    setTime(start);
    setError('');
  }, [start, src]);

  // Sample the same decoder at low resolution for the blurred export background.
  function paint(v: HTMLVideoElement) {
    if (!v.videoWidth || v.readyState < 2) return;
    const w = Math.min(v.videoWidth, v.videoHeight * 9 / 16);
    const h = w * 16 / 9;
    backdrop.current?.getContext('2d')?.drawImage(v, (v.videoWidth-w)/2, (v.videoHeight-h)/2, w, h, 0, 0, 54, 96);
  }

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    let frame = 0;
    let lastPaint = -Infinity;
    function tick(now: number) {
      if (!v) return;
      if (v.currentTime >= end) {
        v.pause();
        if (v.currentTime > end) v.currentTime = end;
        setTime(end);
        return;
      }
      setTime(v.currentTime);
      if (now - lastPaint >= 100) {
        paint(v);
        lastPaint = now;
      }
      if (!v.paused) frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, end]);

  function seek(offset: number) {
    if (!video.current) return;
    video.current.currentTime = start + offset;
    setTime(start + offset);
  }

  function toggle() {
    const v = video.current;
    if (!v || disabled) return;
    if (!v.paused) return v.pause();
    if (v.currentTime < start || v.currentTime >= end) seek(0);
    setError('');
    v.play().catch(e => {
      if (e.name !== 'AbortError') setError('Unable to play this video.');
    });
  }

  return (
    <div className="reel-player" ref={player}>
      <div className="reel-canvas" data-portrait={height === 100} style={{gridTemplateRows: height === 100 ? "28% 44% 28%" : "1fr "+height+"% 1fr"}} onClick={toggle}>
        <canvas ref={backdrop} width="54" height="96" aria-hidden="true" />
        <div className="reel-heading">
          {badge && <span className="reel-badge">{badge}</span>}
          {title && <strong>{title}</strong>}
          {subtitle && <span className="reel-series">{subtitle}</span>}
        </div>
        <div className="reel-footage">
          <video ref={video} src={src} playsInline muted={muted} preload="auto"
            onLoadedMetadata={({currentTarget:v}) => {
              setLength(v.duration);
              v.currentTime = Math.min(start, v.duration);
              const ratio = v.videoWidth / v.videoHeight;
              // Match the exporter's centered landscape crop and height limits.
              setHeight(ratio > 1 ? Math.max(460, Math.min(1120, 1080 / (ratio * .865))) / 19.2 : 100);
            }}
            onLoadedData={e => paint(e.currentTarget)}
            onSeeked={e => { paint(e.currentTarget); setTime(e.currentTarget.currentTime); }}
            onPlay={() => { onPlay(); setPlaying(true); }}
            onPause={() => setPlaying(false)}
            onError={() => setError('Unable to load video.')} />
        </div>
        <div className="reel-follow" data-learning={showPinyin}>
          {cue && (
            <div className="reel-bilingual-card">
              <div className="reel-khmer font-khmer" lang="km">{cue.translatedText || cue.text}</div>
              {reading && (
                <div className="reel-reading">
                  {cue.translatedText && <div lang="zh">{cue.text}</div>}
                  <div lang="zh-Latn-pinyin">{reading}</div>
                </div>
              )}
            </div>
          )}
          {cta && <span className="reel-cta">{cta}</span>}
        </div>
      </div>
      <div className="reel-transport">
        <input aria-label="Seek within reel" type="range" min={0} step="0.01" max={total}
          value={elapsed} disabled={disabled} onChange={e => seek(e.target.valueAsNumber)}
          style={{backgroundSize: (total ? elapsed / total * 100 : 0)+'% 4px, 100% 4px'}} />
        <div>
          <button type="button" disabled={disabled} onClick={toggle} className="reel-play" aria-label={playing ? 'Pause reel' : 'Play reel'}>
            {playing ? <Pause size={15} fill="currentColor"/> : <Play size={15} fill="currentColor"/>}
          </button>
          <button type="button" disabled={disabled} onClick={() => seek(0)} aria-label="Restart reel"><RotateCcw size={16}/></button>
          <span className="font-mono"><b>{clock(elapsed)}</b> / {clock(total)}</span>
          <button type="button" onClick={() => setMuted(!muted)} aria-label={muted ? 'Unmute reel' : 'Mute reel'}>
            {muted ? <VolumeX size={17}/> : <Volume2 size={17}/>}
          </button>
          <button type="button" aria-label={expanded ? 'Exit fullscreen' : 'Fullscreen reel'} onClick={async () => {
            try {
              if (expanded) await document.exitFullscreen();
              else await player.current?.requestFullscreen();
            } catch { setError('Fullscreen unavailable in this browser.'); }
          }}>{expanded ? <Minimize size={16}/> : <Maximize size={16}/>}</button>
        </div>
        {(error || disabled) && <p role="status">{error || (src ? 'Choose a start within the video.' : 'Load a video to preview.')}</p>}
      </div>
    </div>
  );
}

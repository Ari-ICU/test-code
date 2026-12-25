'use client';

import React from 'react';
import { Dropdown } from '../ui/dropdown';
import {
  Download,
  FileAudio,
  FileText,
  Film,
  FolderOpen,
  Languages,
  Layers,
  Scissors,
  Settings2,
  Sparkles,
  Upload,
  Wand2
} from 'lucide-react';
import { StudioCue, formatTimecode } from './types';

interface ExistingSrtInfo {
  srtPath: string;
  srtFileName: string;
  cueCount: number;
}

interface StudioMediaSidebarProps {
  fileName: string;
  inputType: 'video' | 'subtitle';
  durationSec: number;
  cues: StudioCue[];
  jobStatus?: string;
  jobRunning: boolean;
  srtUrl?: string;
  muxedVideoUrl?: string;
  existingSrtInfo: ExistingSrtInfo | null;
  translationStyle: string;
  selectedModel: string;
  hasGlossary: boolean;
  isLoadingSrt: boolean;
  isExportingVideo: boolean;
  isExportingReel: boolean;
  onImportMedia: () => void;
  onLoadSrtClick: () => void;
  onUseSavedSrt: () => void;
  onOpenSettings: () => void;
  onExportMp4: (captionStyle:string, voiceover:boolean) => void;
  onExportMkv: () => void;
  onOpenReelPanel: () => void;
  onSyncTiming: () => void;
  aligningVoice: boolean;
}

export function StudioMediaSidebar({
  fileName,
  inputType,
  durationSec,
  cues,
  jobStatus,
  jobRunning,
  srtUrl,
  muxedVideoUrl,
  existingSrtInfo,
  translationStyle,
  selectedModel,
  hasGlossary,
  isLoadingSrt,
  isExportingVideo,
  isExportingReel,
  onImportMedia,
  onLoadSrtClick,
  onUseSavedSrt,
  onOpenSettings,
  onExportMp4,
  onExportMkv,
  onOpenReelPanel,
  onSyncTiming,
  aligningVoice
}: StudioMediaSidebarProps) {
  const [captionStyle,setCaptionStyle] = React.useState('bold');
  const [dub,setDub] = React.useState(false);
  const translatedCount = cues.filter((c) => Boolean((c.translatedText || '').trim())).length;
  const untranslatedCount = Math.max(0, cues.length - translatedCount);

  return (
    <aside className="media-rail w-full lg:w-[248px] xl:w-[268px] flex-shrink-0 bg-[#181a1f] border-b lg:border-b-0 lg:border-r border-[#2a2e37] flex flex-col overflow-hidden">
      <div className="h-9 px-3 border-b border-[#2a2e37] flex items-center justify-between flex-shrink-0">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
          <FolderOpen className="w-3.5 h-3.5 text-teal-400" />
          <span>Media</span>
        </div>
        <button
          type="button"
          onClick={onImportMedia}
          title="Import another video or subtitle file"
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#232730] hover:bg-[#2c313d] border border-[#323743] text-[10px] font-medium text-zinc-200 transition-colors"
        >
          <Upload className="w-3 h-3" />
          Import
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-4 text-xs">
        {/* Translation progress */}
        <section className="space-y-1.5">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Translation progress
          </div>
          <div className="rounded-md bg-[#121316] border border-[#2a2e37] p-2.5 space-y-1.5">
            <div className="flex items-center justify-between text-zinc-300">
              Translated <strong className="text-teal-200">{Math.round(100*translatedCount/Math.max(1,cues.length))}%</strong>
            </div>
            <progress aria-label="Translated subtitles" value={translatedCount} max={Math.max(1,cues.length)}/>
            <div className="grid grid-cols-2 gap-1.5 text-[11px] text-zinc-400 pt-0.5">
              <div>
                <span className="text-slate-400 block text-[10px]">Duration</span>
                <span className="font-mono text-zinc-200">
                  {durationSec > 0 ? formatTimecode(durationSec) : '--:--'}
                </span>
              </div>
              <div>
                <span className="text-slate-400 block text-[10px]">Lines</span>
                <span className="font-mono text-zinc-200">
                  {translatedCount}/{cues.length}
                </span>
              </div>
            </div>
            {untranslatedCount > 0 && (
              <div className="text-[10px] text-teal-400 pt-0.5">
                {untranslatedCount} line{untranslatedCount === 1 ? '' : 's'} pending translation
              </div>
            )}
          </div>
        </section>

        {/* Video Files */}
        <section className="space-y-1.5">
          <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            <span className="flex items-center gap-1.5">
              <Film className="w-3 h-3 text-slate-400" />
              Video Files
            </span>
            <span className="font-mono text-zinc-400">{inputType === 'video' ? 1 : 0}</span>
          </div>
          {inputType === 'video' ? (
            <div className="rounded-md bg-[#1f2229] border border-[#2a2e37] px-2.5 py-2 flex items-center gap-2">
              <div className="w-6 h-6 rounded bg-slate-700/60 flex items-center justify-center flex-shrink-0">
                <Film className="w-3.5 h-3.5 text-slate-200" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-medium text-zinc-200 truncate">{fileName}</div>
                <div className="text-[10px] text-slate-400">Primary video track (V1)</div>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={onImportMedia}
              className="w-full rounded-md border border-dashed border-[#323743] hover:border-teal-500/50 py-2 px-2.5 text-[11px] text-zinc-400 hover:text-zinc-200 text-left transition-colors"
            >
              + Attach MP4 / MKV video
            </button>
          )}
        </section>

        {/* Subtitle Files */}
        <section className="space-y-1.5">
          <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            <span className="flex items-center gap-1.5">
              <FileText className="w-3 h-3 text-teal-400" />
              Subtitle Files
            </span>
            <span className="font-mono text-zinc-400">{cues.length > 0 ? 1 : 0}</span>
          </div>
          <div className="space-y-1.5">
            {existingSrtInfo && !jobRunning && (
              <button
                type="button"
                onClick={onUseSavedSrt}
                disabled={isLoadingSrt || isExportingVideo || isExportingReel}
                className="w-full rounded-md bg-teal-500/10 hover:bg-teal-500/20 border border-teal-500/30 px-2.5 py-1.5 text-left transition-colors disabled:opacity-40"
              >
                <div className="text-[11px] font-medium text-teal-300 truncate">
                  {isLoadingSrt ? 'Loading saved SRT...' : `Use Saved SRT (${existingSrtInfo.cueCount})`}
                </div>
                <div className="text-[10px] text-teal-200/60 truncate">{existingSrtInfo.srtFileName}</div>
              </button>
            )}
            <button
              type="button"
              onClick={onLoadSrtClick}
              disabled={jobRunning || isLoadingSrt}
              className="w-full rounded-md bg-[#1f2229] hover:bg-[#262a33] border border-[#2a2e37] px-2.5 py-1.5 text-[11px] text-zinc-200 flex items-center gap-2 transition-colors disabled:opacity-40"
            >
              <FileText className="w-3.5 h-3.5 text-zinc-400" />
              <span>Load SRT / VTT File</span>
            </button>
          </div>
        </section>

        {/* Audio Track */}
        <section className="space-y-1.5">
          <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            <span className="flex items-center gap-1.5">
              <FileAudio className="w-3 h-3 text-teal-400" />
              Audio Track
            </span>
          </div>
          <div className="rounded-md bg-[#121316] border border-[#2a2e37] p-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-zinc-400">Original Audio</span>
              <span className="text-teal-400 font-medium">Active</span>
            </div>
          </div>
        </section>

        {/* Translation Resources */}
        <section className="space-y-1.5">
          <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            <span className="flex items-center gap-1.5">
              <Languages className="w-3 h-3 text-blue-400" />
              Translation Setup
            </span>
          </div>
          <div className="rounded-md bg-[#121316] border border-[#2a2e37] p-2.5 space-y-1.5 text-[11px]">
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Target</span>
              <span className="text-zinc-200 font-medium">Khmer (km)</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Style</span>
              <span className="text-zinc-200 capitalize">{translationStyle}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400">Model</span>
              <span className="text-zinc-300 font-mono text-[10px] truncate">{selectedModel}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Glossary</span>
              <span className={hasGlossary ? 'text-emerald-400' : 'text-slate-400'}>
                {hasGlossary ? 'Active' : 'Auto'}
              </span>
            </div>
            <button
              type="button"
              onClick={onOpenSettings}
              className="w-full mt-1 rounded bg-[#1f2229] hover:bg-[#262a33] border border-[#2a2e37] px-2 py-1 text-[11px] text-zinc-200 flex items-center justify-center gap-1.5 transition-colors"
            >
              <Settings2 className="w-3 h-3" />
              Configure Translation
            </button>
          </div>
        </section>

        {/* Exported Files */}
        <section className="space-y-1.5">
          <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            <span className="flex items-center gap-1.5">
              <Layers className="w-3 h-3 text-zinc-400" />
              Exports
            </span>
          </div>
          <div className="space-y-1.5">
            {srtUrl && (
              <a
                href={srtUrl}
                download
                className="w-full rounded-md bg-[#1f2229] hover:bg-[#262a33] border border-[#2a2e37] px-2.5 py-1.5 text-[11px] text-zinc-200 flex items-center justify-between transition-colors"
              >
                <span className="flex items-center gap-1.5">
                  <Download className="w-3.5 h-3.5 text-teal-400" />
                  Download SRT
                </span>
                <span className="text-[10px] font-mono text-slate-400">.srt</span>
              </a>
            )}
            {inputType === 'video' && (
              <>
                <details className="text-[11px] rounded border border-zinc-700 p-2">
                  <summary className="cursor-pointer text-zinc-300">MP4 captions &amp; voice</summary>
                  <Dropdown
                    size="sm"
                    ariaLabel="MP4 caption style"
                    className="mt-2"
                    value={captionStyle}
                    onChange={(val) => setCaptionStyle(val)}
                    options={[
                      { value: 'bold', label: 'Gold on black' },
                      { value: 'subtitle', label: 'White on black' },
                      { value: 'clean', label: 'White outline' },
                      { value: 'box', label: 'Gold box' }
                    ]}
                  />
                  <div className="my-2 bg-slate-700 rounded p-2 text-center leading-6" lang="km">
                    <span className={'rounded px-1 font-khmer '+(captionStyle==='box'?'bg-yellow-400 text-black':captionStyle==='clean'?'text-white':captionStyle==='subtitle'?'bg-black text-white':'bg-black text-yellow-400')}>
                      {cues.find(c=>c.translatedText)?.translatedText || 'សួស្តី'}
                    </span>
                  </div>
                  <label className="flex items-center gap-2"><input type="checkbox" checked={dub} onChange={e=>setDub(e.target.checked)}/>Add Khmer dubbing</label>
                  {dub && <p className="mt-1 text-amber-200">Your speech engine may send dialogue to an online provider.</p>}
                </details>
                <button
                  type="button"
                  onClick={()=>onExportMp4(captionStyle,dub)}
                  disabled={isExportingVideo || isExportingReel || jobRunning || cues.length === 0}
                  className="w-full rounded-md bg-[#1f2229] hover:bg-[#262a33] border border-[#2a2e37] px-2.5 py-1.5 text-[11px] text-zinc-200 flex items-center justify-between transition-colors disabled:opacity-40"
                >
                  <span className="flex items-center gap-1.5">
                    <Film className="w-3.5 h-3.5 text-zinc-400" />
                    {dub ? 'Export Dubbed MP4' : 'Export Burned MP4'}
                  </span>
                  <span className="text-[10px] font-mono text-slate-400">.mp4</span>
                </button>
                <button
                  type="button"
                  onClick={onExportMkv}
                  disabled={isExportingVideo || isExportingReel || jobRunning || cues.length === 0}
                  className="w-full rounded-md bg-[#1f2229] hover:bg-[#262a33] border border-[#2a2e37] px-2.5 py-1.5 text-[11px] text-zinc-200 flex items-center justify-between transition-colors disabled:opacity-40"
                >
                  <span className="flex items-center gap-1.5">
                    <Film className="w-3.5 h-3.5 text-zinc-400" />
                    Export Softsub MKV
                  </span>
                  <span className="text-[10px] font-mono text-slate-400">.mkv</span>
                </button>
                <button
                  type="button"
                  onClick={onOpenReelPanel}
                  disabled={isExportingVideo || isExportingReel || jobRunning || cues.length === 0}
                  className="w-full rounded-md bg-[#1f2229] hover:bg-[#262a33] border border-[#2a2e37] px-2.5 py-1.5 text-[11px] text-zinc-200 flex items-center justify-between transition-colors disabled:opacity-40"
                >
                  <span className="flex items-center gap-1.5">
                    <Scissors className="w-3.5 h-3.5 text-teal-400" />
                    Reels &amp; Split Parts
                  </span>
                  <span className="text-[10px] font-mono text-slate-400">9:16</span>
                </button>
              </>
            )}
            {muxedVideoUrl && (
              <a
                href={muxedVideoUrl}
                download
                className="w-full rounded-md bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 px-2.5 py-1.5 text-[11px] text-emerald-300 flex items-center justify-between transition-colors"
              >
                <span className="flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" />
                  Latest Export Ready
                </span>
                <Download className="w-3 h-3" />
              </a>
            )}
            {!srtUrl && jobStatus !== 'completed' && (
              <p className="text-[10px] text-slate-400 px-1">
                Translate or load an SRT to unlock exports.
              </p>
            )}
          </div>
        </section>
      </div>
    </aside>
  );
}

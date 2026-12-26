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

        {/* Export Studio */}
        <section className="space-y-2">
          <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            <span className="flex items-center gap-1.5">
              <Layers className="w-3 h-3 text-teal-400" />
              Export Studio
            </span>
            <span className="font-mono text-[9px] text-zinc-500">
              {cues.length > 0 ? `${cues.length} lines` : 'Empty'}
            </span>
          </div>

          <div className="rounded-xl border border-[#2a3342] bg-[#12161e] p-2.5 space-y-2.5">
            {inputType === 'video' && (
              <>
                {/* Live Caption Style Preview + Preset Pills */}
                <div className="space-y-2">
                  <div
                    className="relative rounded-lg bg-gradient-to-b from-[#0b0e14] via-[#131924] to-[#0a0c11] border border-[#263040] px-2.5 py-3 text-center overflow-hidden"
                    lang="km"
                  >
                    <span className="absolute top-1.5 left-2 text-[9px] font-mono uppercase tracking-wider text-zinc-500">
                      Preview
                    </span>
                    <div className="pt-2">
                      <span
                        className={`inline-block rounded px-2 py-0.5 text-[12px] font-khmer leading-relaxed ${
                          captionStyle === 'box'
                            ? 'bg-amber-400 text-zinc-950 font-semibold shadow'
                            : captionStyle === 'clean'
                            ? 'text-white font-semibold drop-shadow-[0_1px_3px_rgba(0,0,0,0.95)]'
                            : captionStyle === 'subtitle'
                            ? 'bg-black/90 text-white border border-white/10'
                            : 'bg-black/90 text-amber-300 font-semibold border border-amber-400/20'
                        }`}
                      >
                        {cues.find((c) => c.translatedText)?.translatedText?.slice(0, 34) || 'សួស្តី អ្នកទាំងអស់គ្នា'}
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-1">
                    {(
                      [
                        { value: 'bold', label: 'Gold / Black', dot: 'bg-amber-300' },
                        { value: 'subtitle', label: 'White / Black', dot: 'bg-white' },
                        { value: 'clean', label: 'Clean Outline', dot: 'bg-zinc-400' },
                        { value: 'box', label: 'Gold Box', dot: 'bg-amber-400' }
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setCaptionStyle(opt.value)}
                        className={`flex items-center gap-1.5 rounded-md border px-2 py-1 text-[10px] font-medium transition-all ${
                          captionStyle === opt.value
                            ? 'border-teal-400/60 bg-teal-500/15 text-teal-200'
                            : 'border-[#252d3b] bg-[#171c26] text-zinc-400 hover:text-zinc-200 hover:border-[#343f52]'
                        }`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${opt.dot}`} />
                        <span className="truncate">{opt.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Primary Export CTA */}
                <button
                  type="button"
                  onClick={() => onExportMp4(captionStyle, false)}
                  disabled={isExportingVideo || isExportingReel || jobRunning || cues.length === 0}
                  className="w-full rounded-lg bg-gradient-to-r from-teal-400 to-emerald-400 hover:from-teal-300 hover:to-emerald-300 text-zinc-950 font-semibold px-3 py-2 text-[11px] flex items-center justify-between shadow-sm transition-all disabled:opacity-40"
                >
                  <span className="flex items-center gap-1.5">
                    <Film className="w-3.5 h-3.5" />
                    {isExportingVideo ? 'Exporting MP4…' : 'Export Burned MP4'}
                  </span>
                  <span className="text-[10px] font-mono bg-zinc-950/15 px-1.5 py-0.5 rounded">.mp4</span>
                </button>

                {/* Secondary Formats Grid */}
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={onExportMkv}
                    disabled={isExportingVideo || isExportingReel || jobRunning || cues.length === 0}
                    className="rounded-lg bg-[#1a202c] hover:bg-[#222938] border border-[#2a3342] px-2 py-1.5 text-[10.5px] text-zinc-200 flex flex-col items-start gap-0.5 transition-colors disabled:opacity-40"
                  >
                    <span className="flex items-center gap-1 font-medium">
                      <Film className="w-3 h-3 text-sky-300" />
                      Softsub
                    </span>
                    <span className="text-[9.5px] font-mono text-zinc-400">MKV Track</span>
                  </button>
                  <button
                    type="button"
                    onClick={onOpenReelPanel}
                    disabled={isExportingVideo || isExportingReel || jobRunning || cues.length === 0}
                    className="rounded-lg bg-[#1a202c] hover:bg-[#222938] border border-[#2a3342] px-2 py-1.5 text-[10.5px] text-zinc-200 flex flex-col items-start gap-0.5 transition-colors disabled:opacity-40"
                  >
                    <span className="flex items-center gap-1 font-medium">
                      <Scissors className="w-3 h-3 text-teal-300" />
                      Reels
                    </span>
                    <span className="text-[9.5px] font-mono text-zinc-400">9:16 Split</span>
                  </button>
                </div>
              </>
            )}

            {srtUrl && (
              <a
                href={srtUrl}
                download
                className="w-full rounded-lg bg-[#1a202c] hover:bg-[#222938] border border-[#2a3342] px-2.5 py-1.5 text-[11px] text-zinc-200 flex items-center justify-between transition-colors"
              >
                <span className="flex items-center gap-1.5">
                  <Download className="w-3.5 h-3.5 text-teal-400" />
                  Download SRT
                </span>
                <span className="text-[10px] font-mono text-zinc-400">.srt</span>
              </a>
            )}

            {muxedVideoUrl && (
              <a
                href={muxedVideoUrl}
                download
                className="w-full rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/40 px-2.5 py-2 text-[11px] font-medium text-emerald-200 flex items-center justify-between transition-colors"
              >
                <span className="flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-emerald-300" />
                  Latest Export Ready
                </span>
                <Download className="w-3.5 h-3.5" />
              </a>
            )}

            {!srtUrl && jobStatus !== 'completed' && (
              <p className="text-[10px] text-zinc-400 text-center py-1">
                Translate or load an SRT to unlock exports.
              </p>
            )}
          </div>
        </section>
      </div>
    </aside>
  );
}

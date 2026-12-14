'use client';

import React from 'react';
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
  onExportMp4: () => void;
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
  const translatedCount = cues.filter((c) => Boolean((c.translatedText || '').trim())).length;
  const untranslatedCount = Math.max(0, cues.length - translatedCount);

  return (
    <aside className="w-full lg:w-[248px] xl:w-[268px] flex-shrink-0 bg-[#181a1f] border-b lg:border-b-0 lg:border-r border-[#2a2e37] flex flex-col overflow-hidden">
      <div className="h-9 px-3 border-b border-[#2a2e37] flex items-center justify-between flex-shrink-0">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
          <FolderOpen className="w-3.5 h-3.5 text-amber-400" />
          <span>Project &amp; Media</span>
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
        {/* Project Info */}
        <section className="space-y-1.5">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
            Project Info
          </div>
          <div className="rounded-md bg-[#121316] border border-[#2a2e37] p-2.5 space-y-1.5">
            <div className="text-[12px] font-medium text-zinc-100 truncate" title={fileName}>
              {fileName}
            </div>
            <div className="grid grid-cols-2 gap-1.5 text-[11px] text-zinc-400 pt-0.5">
              <div>
                <span className="text-zinc-500 block text-[10px]">Duration</span>
                <span className="font-mono text-zinc-200">
                  {durationSec > 0 ? formatTimecode(durationSec) : '--:--'}
                </span>
              </div>
              <div>
                <span className="text-zinc-500 block text-[10px]">Lines</span>
                <span className="font-mono text-zinc-200">
                  {translatedCount}/{cues.length}
                </span>
              </div>
            </div>
            {untranslatedCount > 0 && (
              <div className="text-[10px] text-amber-400 pt-0.5">
                {untranslatedCount} line{untranslatedCount === 1 ? '' : 's'} pending translation
              </div>
            )}
          </div>
        </section>

        {/* Video Files */}
        <section className="space-y-1.5">
          <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
            <span className="flex items-center gap-1.5">
              <Film className="w-3 h-3 text-slate-400" />
              Video Files
            </span>
            <span className="font-mono text-zinc-600">{inputType === 'video' ? 1 : 0}</span>
          </div>
          {inputType === 'video' ? (
            <div className="rounded-md bg-[#1f2229] border border-[#2a2e37] px-2.5 py-2 flex items-center gap-2">
              <div className="w-6 h-6 rounded bg-slate-700/60 flex items-center justify-center flex-shrink-0">
                <Film className="w-3.5 h-3.5 text-slate-200" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-medium text-zinc-200 truncate">{fileName}</div>
                <div className="text-[10px] text-zinc-500">Primary video track (V1)</div>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={onImportMedia}
              className="w-full rounded-md border border-dashed border-[#323743] hover:border-amber-500/50 py-2 px-2.5 text-[11px] text-zinc-400 hover:text-zinc-200 text-left transition-colors"
            >
              + Attach MP4 / MKV video
            </button>
          )}
        </section>

        {/* Subtitle Files */}
        <section className="space-y-1.5">
          <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
            <span className="flex items-center gap-1.5">
              <FileText className="w-3 h-3 text-amber-400" />
              Subtitle Files
            </span>
            <span className="font-mono text-zinc-600">{cues.length > 0 ? 1 : 0}</span>
          </div>
          <div className="space-y-1.5">
            {existingSrtInfo && !jobRunning && (
              <button
                type="button"
                onClick={onUseSavedSrt}
                disabled={isLoadingSrt || isExportingVideo || isExportingReel}
                className="w-full rounded-md bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 px-2.5 py-1.5 text-left transition-colors disabled:opacity-40"
              >
                <div className="text-[11px] font-medium text-amber-300 truncate">
                  {isLoadingSrt ? 'Loading saved SRT...' : `Use Saved SRT (${existingSrtInfo.cueCount})`}
                </div>
                <div className="text-[10px] text-amber-200/60 truncate">{existingSrtInfo.srtFileName}</div>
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

        {/* Audio & Sync */}
        <section className="space-y-1.5">
          <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
            <span className="flex items-center gap-1.5">
              <FileAudio className="w-3 h-3 text-teal-400" />
              Audio &amp; Sync
            </span>
          </div>
          <div className="rounded-md bg-[#121316] border border-[#2a2e37] p-2 space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-zinc-400">Original Track</span>
              <span className="text-teal-400 font-medium">Active</span>
            </div>
            {inputType === 'video' && (
              <button
                type="button"
                onClick={onSyncTiming}
                disabled={aligningVoice || jobRunning || cues.length === 0}
                className="w-full rounded bg-[#1f2229] hover:bg-[#262a33] border border-[#2a2e37] px-2 py-1 text-[11px] text-zinc-200 flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40"
              >
                <Wand2 className="w-3 h-3 text-amber-400" />
                {aligningVoice ? 'Aligning Speech...' : 'Voice-Align Subtitles'}
              </button>
            )}
          </div>
        </section>

        {/* Translation Resources */}
        <section className="space-y-1.5">
          <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
            <span className="flex items-center gap-1.5">
              <Languages className="w-3 h-3 text-blue-400" />
              Translation Setup
            </span>
          </div>
          <div className="rounded-md bg-[#121316] border border-[#2a2e37] p-2.5 space-y-1.5 text-[11px]">
            <div className="flex items-center justify-between">
              <span className="text-zinc-500">Target</span>
              <span className="text-zinc-200 font-medium">Khmer (km)</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-zinc-500">Style</span>
              <span className="text-zinc-200 capitalize">{translationStyle}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-zinc-500">Model</span>
              <span className="text-zinc-300 font-mono text-[10px] truncate">{selectedModel}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-zinc-500">Glossary</span>
              <span className={hasGlossary ? 'text-emerald-400' : 'text-zinc-500'}>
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
          <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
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
                  <Download className="w-3.5 h-3.5 text-amber-400" />
                  Download SRT
                </span>
                <span className="text-[10px] font-mono text-zinc-500">.srt</span>
              </a>
            )}
            {inputType === 'video' && (
              <>
                <button
                  type="button"
                  onClick={onExportMp4}
                  disabled={isExportingVideo || isExportingReel || jobRunning || cues.length === 0}
                  className="w-full rounded-md bg-[#1f2229] hover:bg-[#262a33] border border-[#2a2e37] px-2.5 py-1.5 text-[11px] text-zinc-200 flex items-center justify-between transition-colors disabled:opacity-40"
                >
                  <span className="flex items-center gap-1.5">
                    <Film className="w-3.5 h-3.5 text-zinc-400" />
                    Export Burned MP4
                  </span>
                  <span className="text-[10px] font-mono text-zinc-500">.mp4</span>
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
                  <span className="text-[10px] font-mono text-zinc-500">.mkv</span>
                </button>
                <button
                  type="button"
                  onClick={onOpenReelPanel}
                  disabled={isExportingVideo || isExportingReel || jobRunning || cues.length === 0}
                  className="w-full rounded-md bg-[#1f2229] hover:bg-[#262a33] border border-[#2a2e37] px-2.5 py-1.5 text-[11px] text-zinc-200 flex items-center justify-between transition-colors disabled:opacity-40"
                >
                  <span className="flex items-center gap-1.5">
                    <Scissors className="w-3.5 h-3.5 text-amber-400" />
                    Reels &amp; Split Parts
                  </span>
                  <span className="text-[10px] font-mono text-zinc-500">9:16</span>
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
              <p className="text-[10px] text-zinc-500 px-1">
                Translate or load an SRT to unlock exports.
              </p>
            )}
          </div>
        </section>
      </div>
    </aside>
  );
}

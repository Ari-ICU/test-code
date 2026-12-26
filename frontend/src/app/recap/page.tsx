'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  BookOpen,
  Bot,
  Clapperboard,
  Copy,
  Download,
  Film,
  Loader2,
  Mic,
  PanelsTopLeft,
  Sparkles,
  Trash2,
  Upload,
  UsersRound,
  Volume2,
  Check
} from 'lucide-react';
import { apiRequest, jobsService } from '@/services';
import { Dropdown } from '@/components/ui/dropdown';

interface NarrationPart {
  part?: string;
  previewTimestamp?: string;
  text: string;
}

interface RecapResult {
  ok?: boolean;
  novelTitle: string;
  chapterLabel: string;
  novelChapterRange?: string;
  hookTitle: string;
  questionCard?: { author: string; text: string };
  summary: string;
  narrationScript: NarrationPart[];
  keyEvents?: string[];
  characters?: Array<{ sourceName: string; khmerName: string; realmOrRole: string }>;
  nextPreviewTease?: string;
  reelCaption?: string;
}

interface ExportResult {
  ok?: boolean;
  fileName?: string;
  downloadUrl?: string;
  durationSec?: number;
  parts?: Array<{ fileName: string; downloadUrl?: string }>;
}

const PRESET_SERIES = [
  'Renegade Immortal (仙逆)',
  'Battle Through the Heavens (斗破苍穹)',
  'Perfect World (完美世界)',
  'Swallowed Star (吞噬星空)',
  'Soul Land 2 (绝世唐门)'
];

export default function RecapStudioPage() {
  const [novelTitle, setNovelTitle] = useState('Renegade Immortal (仙逆)');
  const [chapter, setChapter] = useState('Latest Preview');
  const [youtubeUrl, setYoutubeUrl] = useState('');
  const [fetchingMeta, setFetchingMeta] = useState(false);
  const [metaSourceNote, setMetaSourceNote] = useState('');
  const [contentType, setContentType] = useState<'preview' | 'episode' | 'novel_chapter'>('preview');
  const [recapStyle, setRecapStyle] = useState<'full' | 'qa_story' | 'reel' | 'breakdown'>('full');
  const [viewerQuestion, setViewerQuestion] = useState('');
  const [rawText, setRawText] = useState('');
  const [previewPath, setPreviewPath] = useState('');
  const [previewFileName, setPreviewFileName] = useState('');
  const [uploadingPreview, setUploadingPreview] = useState(false);

  const [generating, setGenerating] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportingAudio, setExportingAudio] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<RecapResult | null>(null);
  const [exportRes, setExportRes] = useState<ExportResult | null>(null);
  const [copied, setCopied] = useState(false);

  // Export options
  const [aspect, setAspect] = useState<'16:9' | '9:16'>('16:9');
  const [videoLayoutStyle, setVideoLayoutStyle] = useState<'clean_black' | 'reel_overlay'>('clean_black');
  const [voiceGender, setVoiceGender] = useState<'male' | 'female'>('male');
  const [voiceEngine, setVoiceEngine] = useState<'edge' | 'voxcpm'>('edge');
  const [videoSyncMode, setVideoSyncMode] = useState<'smart' | 'slowmo' | 'loop'>('smart');
  const [partCount, setPartCount] = useState(1);

  // Custom VoxCPM2 narrator voice clone
  const [narratorVoice, setNarratorVoice] = useState<{
    configured: boolean;
    voxcpmAvailable?: boolean;
    fileName?: string;
  }>({ configured: false });
  const [uploadingVoice, setUploadingVoice] = useState(false);

  // Per-part TTS preview
  const [ttsPlayingIdx, setTtsPlayingIdx] = useState<number | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const voiceInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    apiRequest<{ ok?: boolean; configured?: boolean; voxcpmAvailable?: boolean; fileName?: string }>(
      '/api/jobs/novel-voice-status'
    )
      .then((res) => {
        if (res) {
          setNarratorVoice({
            configured: Boolean(res.configured),
            voxcpmAvailable: res.voxcpmAvailable,
            fileName: res.fileName
          });
          if (res.configured) setVoiceEngine('voxcpm');
        }
      })
      .catch(() => {});
  }, []);

  const handleUploadNarratorVoice = async (file: File) => {
    setUploadingVoice(true);
    setError('');
    try {
      const res = await fetch(`/api/jobs/novel-upload-voice?fileName=${encodeURIComponent(file.name)}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file
      });
      if (!res.ok) {
        let msg = `Voice upload failed (${res.status})`;
        try {
          const j = await res.json();
          if (j?.message || j?.error) msg = String(j.message || j.error);
        } catch {}
        throw new Error(msg);
      }
      const data = await res.json();
      setNarratorVoice({
        configured: Boolean(data.configured),
        voxcpmAvailable: data.voxcpmAvailable,
        fileName: data.fileName || file.name
      });
      if (data.configured) setVoiceEngine('voxcpm');
    } catch (err: any) {
      setError(err?.message || 'Could not upload narrator voice sample');
    } finally {
      setUploadingVoice(false);
    }
  };

  const handleClearNarratorVoice = async () => {
    try {
      const data = await apiRequest<{ configured?: boolean; voxcpmAvailable?: boolean }>('/api/jobs/novel-voice', {
        method: 'DELETE'
      });
      setNarratorVoice({
        configured: Boolean(data?.configured),
        voxcpmAvailable: data?.voxcpmAvailable
      });
    } catch (err: any) {
      setError(err?.message || 'Could not remove narrator voice');
    }
  };

  const handleFetchYoutubeMeta = async () => {
    const url = youtubeUrl.trim();
    if (!url) return;
    setFetchingMeta(true);
    setError('');
    setMetaSourceNote('');
    try {
      const meta = await apiRequest<{
        ok?: boolean;
        rawTitle?: string;
        novelTitle?: string;
        chapter?: string;
        contentType?: 'preview' | 'episode';
      }>('/api/jobs/novel-youtube-meta', {
        method: 'POST',
        body: { url }
      });
      if (meta?.novelTitle) setNovelTitle(meta.novelTitle);
      if (meta?.chapter) setChapter(meta.chapter);
      if (meta?.contentType) setContentType(meta.contentType);
      if (meta?.rawTitle) setMetaSourceNote(`Detected: ${meta.rawTitle}`);
    } catch (err: any) {
      setError(err?.message || 'Could not fetch YouTube metadata');
    } finally {
      setFetchingMeta(false);
    }
  };

  const handleUploadPreview = async (file: File) => {
    setUploadingPreview(true);
    setError('');
    try {
      const res = await fetch(`/api/jobs/novel-upload-preview?fileName=${encodeURIComponent(file.name)}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file
      });
      if (!res.ok) {
        let msg = `Preview upload failed (${res.status})`;
        try {
          const j = await res.json();
          if (j?.message || j?.error) msg = String(j.message || j.error);
        } catch {}
        throw new Error(msg);
      }
      const data = await res.json();
      setPreviewPath(String(data.previewPath || data.uploadRef || ''));
      setPreviewFileName(String(data.fileName || file.name));
    } catch (err: any) {
      setError(err?.message || 'Could not upload preview video');
    } finally {
      setUploadingPreview(false);
    }
  };

  const handleGenerate = async () => {
    if (!novelTitle.trim()) {
      setError('Please enter a Donghua or Novel title.');
      return;
    }
    setGenerating(true);
    setError('');
    setExportRes(null);
    try {
      const data = await apiRequest<RecapResult>('/api/jobs/novel-chapter', {
        method: 'POST',
        body: {
          novelTitle: novelTitle.trim(),
          chapter: chapter.trim(),
          contentType,
          recapStyle,
          viewerQuestion: viewerQuestion.trim() || undefined,
          rawText: rawText.trim() || undefined,
          previewPath: previewPath || undefined
        }
      });
      const mergedText = Array.isArray(data?.narrationScript)
        ? data.narrationScript
            .map((p) => String(p?.text || '').trim())
            .filter(Boolean)
            .join('\n\n')
        : '';
      setResult({
        ...data,
        narrationScript: mergedText ? [{ text: mergedText }] : []
      });
    } catch (err: any) {
      setError(err?.message || 'Failed to generate recap script');
    } finally {
      setGenerating(false);
    }
  };

  const handlePreviewVoice = async (text: string, idx: number) => {
    if (!text.trim()) return;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    setTtsPlayingIdx(idx);
    try {
      const blob = await jobsService.synthesizeTts({
        text: text.trim().slice(0, 1800),
        lang: 'km',
        gender: voiceGender,
        engine: voiceEngine
      });
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audioRef.current = audio;
      audio.onended = () => URL.revokeObjectURL(url);
      audio.onerror = () => URL.revokeObjectURL(url);
      await audio.play();
    } catch (err: any) {
      setError(err?.message || 'Voice preview failed');
    } finally {
      setTtsPlayingIdx(null);
    }
  };

  const handleExportAudio = async () => {
    if (!result?.narrationScript?.length) return;
    setExportingAudio(true);
    setError('');
    try {
      const res = await apiRequest<ExportResult>('/api/jobs/novel-export-audio', {
        method: 'POST',
        body: {
          narrationScript: result.narrationScript,
          novelTitle: result.novelTitle,
          chapterLabel: result.chapterLabel,
          voiceGender,
          voiceEngine,
          partCount
        }
      });
      setExportRes(res);
    } catch (err: any) {
      setError(err?.message || 'Recap MP3 export failed');
    } finally {
      setExportingAudio(false);
    }
  };

  const handleExportVideo = async () => {
    if (!result?.narrationScript?.length) return;
    if (!previewPath) {
      setError('Please upload a Preview / Donghua video clip first to export the recap video.');
      return;
    }
    setExporting(true);
    setError('');
    try {
      const res = await apiRequest<ExportResult>('/api/jobs/novel-export-video', {
        method: 'POST',
        body: {
          previewPath,
          narrationScript: result.narrationScript,
          novelTitle: result.novelTitle,
          chapterLabel: result.chapterLabel,
          hookTitle: result.hookTitle,
          questionCardAuthor: result.questionCard?.author,
          questionCardText: result.questionCard?.text,
          aspect,
          videoLayoutStyle,
          videoSyncMode,
          voiceGender,
          voiceEngine,
          partCount
        }
      });
      setExportRes(res);
    } catch (err: any) {
      setError(err?.message || 'Recap video export failed');
    } finally {
      setExporting(false);
    }
  };

  const fullNarrationText = result?.narrationScript
    ? result.narrationScript
        .map((p) => String(p?.text || '').trim())
        .filter(Boolean)
        .join('\n\n')
    : '';

  const handleCopyFullScript = async () => {
    if (!result) return;
    const full = [
      result.hookTitle,
      result.novelChapterRange ? `(${result.novelChapterRange})` : '',
      fullNarrationText,
      result.nextPreviewTease || ''
    ]
      .filter(Boolean)
      .join('\n\n');
    try {
      await navigator.clipboard.writeText(full);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {}
  };

  return (
    <div className="min-h-screen bg-[#0f1115] text-zinc-100 flex flex-col">
      <header className="h-12 border-b border-[#2a2e37] bg-[#15171c] sticky top-0 z-40 px-3 sm:px-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <Clapperboard size={18} className="text-teal-300" />
            <span className="text-[15px] font-semibold tracking-tight text-zinc-100 whitespace-nowrap">
              Khmer Studio
            </span>
          </div>
          <div className="h-4 w-px bg-[#2a2e37] hidden md:block" />
          <nav className="flex items-center gap-1 text-xs">
            <Link
              href="/"
              className="px-2.5 py-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-[#1f2229] inline-flex items-center gap-1.5"
            >
              <PanelsTopLeft className="w-3.5 h-3.5" />
              Workspace
            </Link>
            <span className="px-2.5 py-1 rounded bg-teal-400/15 text-teal-200 font-medium inline-flex items-center gap-1.5">
              <BookOpen className="w-3.5 h-3.5" />
              Recap
            </span>
            <Link
              href="/workforce"
              className="px-2.5 py-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-[#1f2229] inline-flex items-center gap-1.5"
            >
              <Bot className="w-3.5 h-3.5" />
              AI Workforce
            </Link>
            <Link
              href="/accounts"
              className="px-2.5 py-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-[#1f2229] inline-flex items-center gap-1.5"
            >
              <UsersRound className="w-3.5 h-3.5" />
              Accounts
            </Link>
          </nav>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto p-4 grid grid-cols-1 lg:grid-cols-[400px_1fr] gap-4">
        {/* Left: Preview & Novel Research Configuration */}
        <section className="rounded-xl border border-[#2a2e37] bg-[#15171c] p-4 space-y-4 h-fit">
          <div>
            <h1 className="text-base font-semibold font-khmer text-zinc-100">
              សម្រាយរឿង Donghua (Preview → Novel)
            </h1>
            <p className="text-xs text-zinc-400 mt-1 font-khmer">
              ភ្ជាប់ឈុត Preview ភាគថ្មីជាមួយសាច់រឿងប្រលោមលោក (Novel) និងស្វែងរកទិន្នន័យ Wiki ស្វ័យប្រវត្តិ ដើម្បីបង្កើតស្គ្រីប និងវីដេអូសម្រាយរឿងជាភាសាខ្មែរ។
            </p>
          </div>

          {error && (
            <div role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
              {error}
            </div>
          )}

          <div className="space-y-1.5 rounded-lg border border-[#2a2e37] bg-[#0f1115] p-2.5">
            <label className="text-[11px] font-medium text-teal-300">
              YouTube Preview URL (Metadata Only · Copyright Safe)
            </label>
            <div className="flex gap-1.5">
              <input
                type="url"
                value={youtubeUrl}
                onChange={(e) => setYoutubeUrl(e.target.value)}
                placeholder="https://www.youtube.com/watch?v=..."
                className="flex-1 min-w-0 rounded border border-[#2a2e37] bg-[#15171c] px-2.5 py-1.5 text-xs text-zinc-100 focus:border-teal-400 focus:outline-none"
              />
              <button
                type="button"
                disabled={fetchingMeta || !youtubeUrl.trim()}
                onClick={handleFetchYoutubeMeta}
                className="rounded bg-teal-500/20 border border-teal-500/40 px-2.5 py-1.5 text-xs font-medium text-teal-200 hover:bg-teal-500/30 disabled:opacity-40 shrink-0"
              >
                {fetchingMeta ? 'Reading...' : 'Auto-Fill'}
              </button>
            </div>
            {metaSourceNote && <p className="text-[10px] text-emerald-300 truncate">{metaSourceNote}</p>}
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-300">Series / Novel Title</label>
            <input
              type="text"
              value={novelTitle}
              onChange={(e) => setNovelTitle(e.target.value)}
              placeholder="e.g. Renegade Immortal (仙逆)"
              className="w-full rounded-lg border border-[#2a2e37] bg-[#0f1115] px-3 py-2 text-xs text-zinc-100 focus:border-teal-400 focus:outline-none"
            />
            <div className="flex flex-wrap gap-1 pt-0.5">
              {PRESET_SERIES.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setNovelTitle(preset)}
                  className="rounded border border-[#2a2e37] bg-[#1b1e25] px-2 py-0.5 text-[10px] text-zinc-300 hover:border-teal-400 hover:text-teal-200"
                >
                  {preset.split(' (')[0]}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label className="text-xs font-medium text-zinc-300">Target Episode / Preview</label>
              <input
                type="text"
                value={chapter}
                onChange={(e) => setChapter(e.target.value)}
                placeholder="Latest Preview / EP 158"
                className="w-full rounded-lg border border-[#2a2e37] bg-[#0f1115] px-3 py-2 text-xs text-zinc-100 focus:border-teal-400 focus:outline-none"
              />
              <div className="flex flex-wrap gap-1 pt-0.5">
                {(['Latest Preview', 'Latest Episode'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => {
                      setChapter(t);
                      setContentType(t === 'Latest Preview' ? 'preview' : 'episode');
                    }}
                    className={`rounded border px-1.5 py-0.5 text-[10px] transition-colors ${
                      chapter === t
                        ? 'border-teal-400 bg-teal-500/15 text-teal-200'
                        : 'border-[#2a2e37] bg-[#1b1e25] text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-zinc-300">Mode</label>
              <Dropdown
                size="sm"
                ariaLabel="Recap mode"
                value={contentType}
                onChange={(val) => setContentType(val as 'preview' | 'episode' | 'novel_chapter')}
                options={[
                  { value: 'preview', label: 'Preview → Novel Match' },
                  { value: 'episode', label: 'Full Episode Recap' },
                  { value: 'novel_chapter', label: 'Novel Chapter' }
                ]}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-300">Storytelling Style</label>
            <div className="grid grid-cols-2 gap-1.5 text-xs">
              {(
                [
                  ['full', 'សម្រាយពេញ (5–8m)'],
                  ['qa_story', 'Q&A និយាយធម្មជាតិ'],
                  ['reel', 'Reel / TikTok (1–2m)'],
                  ['breakdown', 'វិភាគកម្រិត / Lore']
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setRecapStyle(val)}
                  className={`rounded-lg border px-2.5 py-1.5 text-left font-khmer transition-colors ${
                    recapStyle === val
                      ? 'border-teal-400 bg-teal-500/15 text-teal-200'
                      : 'border-[#2a2e37] bg-[#0f1115] text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-300">Preview Video Clip (Optional for script, required for MP4 export)</label>
            <input
              ref={fileInputRef}
              type="file"
              accept=".mp4,.mkv,.mov,.webm"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleUploadPreview(f);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              disabled={uploadingPreview}
              onClick={() => fileInputRef.current?.click()}
              className="w-full rounded-lg border border-dashed border-zinc-600 hover:border-teal-400 bg-[#0f1115] px-3 py-3 text-xs text-zinc-300 flex items-center justify-center gap-2 transition-colors"
            >
              {uploadingPreview ? <Loader2 className="w-4 h-4 animate-spin text-teal-300" /> : <Upload className="w-4 h-4 text-teal-300" />}
              <span className="truncate">
                {uploadingPreview
                  ? 'Uploading preview clip...'
                  : previewFileName
                  ? `Ready: ${previewFileName}`
                  : 'Upload Donghua Preview Video (MP4/MKV)'}
              </span>
            </button>
          </div>

          <div className="space-y-1.5 rounded-lg border border-teal-500/25 bg-teal-500/5 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-medium text-teal-200 inline-flex items-center gap-1.5">
                <Mic className="w-3.5 h-3.5" />
                My Narrator Voice (VoxCPM2 Clone)
              </label>
              {narratorVoice.configured && (
                <button
                  type="button"
                  onClick={handleClearNarratorVoice}
                  title="Remove custom voice"
                  className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-rose-300"
                >
                  <Trash2 className="w-3 h-3" />
                  Clear
                </button>
              )}
            </div>
            <input
              ref={voiceInputRef}
              type="file"
              accept=".wav,.mp3,.m4a,.ogg,.webm,.flac"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleUploadNarratorVoice(f);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              disabled={uploadingVoice}
              onClick={() => voiceInputRef.current?.click()}
              className="w-full rounded-lg border border-dashed border-teal-500/40 hover:border-teal-300 bg-[#0f1115] px-3 py-2 text-xs text-zinc-200 flex items-center justify-center gap-2 transition-colors"
            >
              {uploadingVoice ? <Loader2 className="w-3.5 h-3.5 animate-spin text-teal-300" /> : <Mic className="w-3.5 h-3.5 text-teal-300" />}
              <span className="truncate font-khmer">
                {uploadingVoice
                  ? 'កំពុងរៀបចំសំឡេង...'
                  : narratorVoice.configured
                  ? `Active: ${narratorVoice.fileName} (ចុចដើម្បីប្តូរ)`
                  : 'Upload សំឡេងអ្នក ១០–២៥ វិនាទី (WAV/MP3/M4A)'}
              </span>
            </button>
            <p className="text-[11px] text-zinc-400 font-khmer leading-snug">
              ពេល Upload រួច VoxCPM2 នឹងប្រើសំឡេងអ្នកដោយស្វ័យប្រវត្តិលើគ្រប់វគ្គសម្រាយរឿង (Listen, MP3 និង MP4)។
            </p>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-medium text-zinc-300">Viewer Question Hook (Optional)</label>
            <input
              type="text"
              value={viewerQuestion}
              onChange={(e) => setViewerQuestion(e.target.value)}
              placeholder="ឧ. តើ វ៉ាងលីន អាចទម្លុះកម្រិតថ្មីក្នុងភាគនេះបានទេ?"
              className="w-full rounded-lg border border-[#2a2e37] bg-[#0f1115] px-3 py-2 text-xs font-khmer text-zinc-100 focus:border-teal-400 focus:outline-none"
            />
          </div>

          <div className="space-y-1">
            <label className="text-xs font-medium text-zinc-300">Extra Novel Excerpt / Preview Notes (Optional)</label>
            <textarea
              rows={3}
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder="Paste Chinese novel excerpt or preview notes to lock the exact scene..."
              className="w-full rounded-lg border border-[#2a2e37] bg-[#0f1115] px-3 py-2 text-xs text-zinc-100 focus:border-teal-400 focus:outline-none"
            />
          </div>

          <button
            type="button"
            disabled={generating || !novelTitle.trim()}
            onClick={handleGenerate}
            className="w-full rounded-lg bg-teal-400 hover:bg-teal-300 text-zinc-950 font-semibold py-2.5 text-xs flex items-center justify-center gap-2 disabled:opacity-40 transition-colors font-khmer"
          >
            {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
            {generating ? 'កំពុងស្រាវជ្រាវ Novel និងសរសេរស្គ្រីប...' : 'បង្កើតស្គ្រីបសម្រាយរឿង (Generate)'}
          </button>
        </section>

        {/* Right: Generated Script, Voice Preview & Video Export */}
        <section className="rounded-xl border border-[#2a2e37] bg-[#15171c] p-4 space-y-4 min-w-0">
          {!result ? (
            <div className="h-full min-h-[420px] flex flex-col items-center justify-center text-center text-zinc-400 space-y-3 p-6">
              <BookOpen className="w-10 h-10 text-teal-400/50" />
              <div className="space-y-1 max-w-md">
                <p className="text-sm font-medium text-zinc-200 font-khmer">
                  រួចរាល់សម្រាប់ស្រាវជ្រាវ Preview និងសម្រាយរឿងពី Novel
                </p>
                <p className="text-xs text-zinc-400 font-khmer leading-relaxed">
                  ជ្រើសរើសឈ្មោះរឿង (ឧ. Renegade Immortal), បញ្ចូលលេខភាគ Preview (ឧ. EP 158 Preview) ឬ upload ឈុត preview ខ្លី រួចចុច Generate — ប្រព័ន្ធនឹងផ្ទៀងផ្ទាត់ជំពូកប្រលោមលោក និងសរសេរស្គ្រីបសម្រាយរឿងជាភាសាខ្មែរធម្មជាតិ ព្រមទាំងអាច export ជាវីដេអូមានសំឡេងខ្មែរភ្លាមៗ។
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#2a2e37] pb-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-teal-500/20 border border-teal-500/40 px-2 py-0.5 text-[11px] text-teal-200 font-medium">
                      {result.chapterLabel}
                    </span>
                    {result.novelChapterRange && (
                      <span className="rounded bg-amber-500/15 border border-amber-500/35 px-2 py-0.5 text-[11px] text-amber-200 font-khmer">
                        {result.novelChapterRange}
                      </span>
                    )}
                  </div>
                  <h2 className="text-base font-semibold text-zinc-100 font-khmer">{result.hookTitle}</h2>
                  <p className="text-xs text-zinc-300 font-khmer leading-relaxed">{result.summary}</p>
                </div>
                <button
                  type="button"
                  onClick={handleCopyFullScript}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#2a2e37] bg-[#1f2229] px-3 py-1.5 text-xs text-zinc-200 hover:border-teal-400"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Copied' : 'Copy Script'}
                </button>
              </div>

              {/* Unified Full Continuous Narration Script */}
              <div className="rounded-lg border border-[#2a2e37] bg-[#0f1115] p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-xs font-semibold text-teal-300 font-khmer truncate">
                      ស្គ្រីបសម្រាយរឿងទាំងមូល (Full Script)
                    </span>
                    <span className="font-mono text-[10px] text-zinc-400 bg-[#1b1e25] px-1.5 py-0.5 rounded">
                      {fullNarrationText.length.toLocaleString()} chars
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={ttsPlayingIdx !== null || !fullNarrationText.trim()}
                    onClick={() => handlePreviewVoice(fullNarrationText, 0)}
                    className="inline-flex items-center gap-1 rounded border border-[#2a2e37] bg-[#1b1e25] px-2.5 py-1 text-[11px] text-zinc-300 hover:border-teal-400 hover:text-teal-200 disabled:opacity-40"
                  >
                    {ttsPlayingIdx === 0 ? <Loader2 className="w-3 h-3 animate-spin" /> : <Volume2 className="w-3 h-3" />}
                    Listen
                  </button>
                </div>
                <textarea
                  rows={14}
                  value={fullNarrationText}
                  onChange={(e) => {
                    const val = e.target.value;
                    setResult((prev) =>
                      prev
                        ? {
                            ...prev,
                            narrationScript: [{ text: val }]
                          }
                        : prev
                    );
                  }}
                  className="w-full rounded border border-[#2a2e37] bg-[#15171c] p-3 text-sm font-khmer leading-[1.9] text-zinc-100 focus:border-teal-400 focus:outline-none"
                />
              </div>

              {/* Characters & Next Preview Tease */}
              {((result.characters && result.characters.length > 0) || result.nextPreviewTease) && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  {result.characters && result.characters.length > 0 && (
                    <div className="rounded-lg border border-[#2a2e37] bg-[#0f1115] p-3 space-y-1.5">
                      <div className="font-semibold text-zinc-300">Characters & Realms</div>
                      {result.characters.map((c, i) => (
                        <div key={i} className="text-zinc-300 font-khmer">
                          <span className="text-teal-300">{c.khmerName}</span> ({c.sourceName}) — {c.realmOrRole}
                        </div>
                      ))}
                    </div>
                  )}
                  {result.nextPreviewTease && (
                    <div className="rounded-lg border border-[#2a2e37] bg-[#0f1115] p-3 space-y-1.5">
                      <div className="font-semibold text-amber-300">Cliffhanger / Next Episode Tease</div>
                      <p className="text-zinc-300 font-khmer leading-relaxed">{result.nextPreviewTease}</p>
                    </div>
                  )}
                </div>
              )}

              {/* Export Video Bar */}
              <div className="rounded-xl border border-teal-500/30 bg-teal-500/5 p-3.5 space-y-3">
                <div className="flex items-center gap-2 text-xs font-semibold text-teal-200">
                  <Film className="w-4 h-4" />
                  <span>Export សម្រាយរឿង Video (Khmer Voiceover + Subtitles)</span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
                  <Dropdown
                    size="sm"
                    ariaLabel="Aspect ratio"
                    value={aspect}
                    onChange={(val) => setAspect(val as '16:9' | '9:16')}
                    options={[
                      { value: '16:9', label: '16:9 YouTube' },
                      { value: '9:16', label: '9:16 Reel/TikTok' }
                    ]}
                  />
                  <Dropdown
                    size="sm"
                    ariaLabel="Video layout"
                    value={videoLayoutStyle}
                    onChange={(val) => setVideoLayoutStyle(val as 'clean_black' | 'reel_overlay')}
                    options={[
                      { value: 'clean_black', label: 'Clean Cinema' },
                      { value: 'reel_overlay', label: 'Reel Overlay' }
                    ]}
                  />
                  <Dropdown
                    size="sm"
                    ariaLabel="Voice gender"
                    value={voiceGender}
                    onChange={(val) => setVoiceGender(val as 'male' | 'female')}
                    options={[
                      { value: 'male', label: 'Male Voice' },
                      { value: 'female', label: 'Female Voice' }
                    ]}
                  />
                  <Dropdown
                    size="sm"
                    ariaLabel="Voice engine"
                    value={voiceEngine}
                    onChange={(val) => setVoiceEngine(val as 'edge' | 'voxcpm')}
                    options={[
                      { value: 'edge', label: 'Edge TTS' },
                      { value: 'voxcpm', label: 'VoxCPM2 Local' }
                    ]}
                  />
                  <Dropdown
                    size="sm"
                    ariaLabel="Video sync mode"
                    value={videoSyncMode}
                    onChange={(val) => setVideoSyncMode(val as 'smart' | 'slowmo' | 'loop')}
                    options={[
                      { value: 'smart', label: 'Smart Sync' },
                      { value: 'slowmo', label: 'Slow-Mo Fit' },
                      { value: 'loop', label: 'Loop Clip' }
                    ]}
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2 text-xs text-zinc-300">
                    <span>Split Parts:</span>
                    <input
                      type="number"
                      min={1}
                      max={5}
                      value={partCount}
                      onChange={(e) => setPartCount(Math.max(1, Math.min(5, Number(e.target.value) || 1)))}
                      className="w-14 rounded border border-[#2a2e37] bg-[#0f1115] px-2 py-1 text-zinc-100"
                    />
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={exportingAudio || exporting}
                      onClick={handleExportAudio}
                      className="inline-flex items-center gap-2 rounded-lg border border-teal-400/50 bg-teal-500/15 hover:bg-teal-500/25 text-teal-200 font-semibold px-3.5 py-2 text-xs disabled:opacity-40"
                    >
                      {exportingAudio ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Volume2 className="w-3.5 h-3.5" />}
                      {exportingAudio ? 'Rendering MP3...' : 'Export Recap MP3'}
                    </button>
                    <button
                      type="button"
                      disabled={exporting || exportingAudio || !previewPath}
                      title={!previewPath ? 'Upload a local preview video clip first to export MP4' : 'Render full Recap MP4 video'}
                      onClick={handleExportVideo}
                      className="inline-flex items-center gap-2 rounded-lg bg-teal-400 hover:bg-teal-300 text-zinc-950 font-semibold px-4 py-2 text-xs disabled:opacity-40"
                    >
                      {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                      {exporting ? 'Rendering MP4...' : 'Export Recap MP4'}
                    </button>
                  </div>
                </div>
                {!previewPath && (
                  <p className="text-[11px] text-amber-300/90 font-khmer">
                    ចំណាំ៖ លីង YouTube គ្រាន់តែទាញឈ្មោះរឿង និងលេខភាគប៉ុណ្ណោះ។ អ្នកអាចចុច Export Recap MP3 ភ្លាមៗបាន ឬ upload វីដេអូ preview (.mp4) ដើម្បី Export Recap MP4។
                  </p>
                )}

                {exportRes?.ok && (
                  <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-200 space-y-1.5">
                    <div className="font-semibold">Recap exported! ({exportRes.fileName})</div>
                    {exportRes.downloadUrl && (
                      <a href={exportRes.downloadUrl} download className="inline-flex items-center gap-1 underline text-teal-200">
                        <Download className="w-3.5 h-3.5" /> Download {exportRes.fileName}
                      </a>
                    )}
                    {exportRes.parts && exportRes.parts.length > 0 && (
                      <div className="flex flex-wrap gap-2 pt-1">
                        {exportRes.parts.map((p, i) =>
                          p.downloadUrl ? (
                            <a key={i} href={p.downloadUrl} download className="underline text-teal-200">
                              Part {i + 1}: {p.fileName}
                            </a>
                          ) : null
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

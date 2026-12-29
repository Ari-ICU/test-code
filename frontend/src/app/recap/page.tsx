'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  BookmarkPlus,
  BookOpen,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Copy,
  Download,
  Film,
  Loader2,
  Mic,
  Music,
  PanelsTopLeft,
  Play,
  Sparkles,
  Square,
  Trash2,
  Upload,
  UsersRound,
  Volume2,
  X
} from 'lucide-react';
import { apiRequest, jobsService } from '@/services';
import { Dropdown } from '@/components/ui/dropdown';
import {
  formatAudioEngineNotice,
  normalizeNarratorVoiceState,
  resolveNarratorStyleAfterDelete,
  resolveRestoredNarratorStyle
} from '@/lib/recapVoiceState';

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
  actualEngine?: 'voxcpm' | 'edge';
  usedFallback?: boolean;
  fallbackReason?: string;
  parts?: Array<{ fileName: string; downloadUrl?: string }>;
}

interface VoiceProfile {
  id: string;
  name: string;
  fileName: string;
  createdAt?: string | null;
}

interface NarratorVoiceState {
  configured: boolean;
  voxcpmAvailable?: boolean;
  fileName?: string;
  activeProfileId?: string | null;
  profiles: VoiceProfile[];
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
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [previewPath, setPreviewPath] = useState('');
  const [previewFileName, setPreviewFileName] = useState('');
  const [uploadingPreview, setUploadingPreview] = useState(false);

  // Optional BGM with auto-ducking
  const [bgmPath, setBgmPath] = useState('');
  const [bgmFileName, setBgmFileName] = useState('');
  const [bgmVolume, setBgmVolume] = useState(0.15);
  const [uploadingBgm, setUploadingBgm] = useState(false);

  const [generating, setGenerating] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportingAudio, setExportingAudio] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<RecapResult | null>(null);
  const [exportRes, setExportRes] = useState<ExportResult | null>(null);
  const [copied, setCopied] = useState(false);

  // 1-Click Save Characters to Series Glossary
  const [savingGlossary, setSavingGlossary] = useState(false);
  const [glossarySavedMsg, setGlossarySavedMsg] = useState('');

  // Export options
  const [aspect, setAspect] = useState<'16:9' | '9:16'>('16:9');
  const [videoLayoutStyle, setVideoLayoutStyle] = useState<'clean_black' | 'reel_overlay'>('clean_black');
  const [narrationTempo, setNarrationTempo] = useState(0.8);
  const [narratorStyle, setNarratorStyle] = useState('composed');
  const [voiceGender, setVoiceGender] = useState<'male' | 'female'>('male');
  const [voiceEngine, setVoiceEngine] = useState<'edge' | 'voxcpm'>('edge');
  const [videoSyncMode, setVideoSyncMode] = useState<'smart' | 'slowmo' | 'loop'>('smart');
  const [partCount, setPartCount] = useState(1);

  // Multi-Voice VoxCPM2 Narrator Profiles
  const [narratorVoice, setNarratorVoice] = useState<NarratorVoiceState>({
    configured: false,
    profiles: []
  });
  const [newVoiceLabel, setNewVoiceLabel] = useState('');
  const [voiceReferenceText, setVoiceReferenceText] = useState('');
  const [uploadingVoice, setUploadingVoice] = useState(false);
  const [switchingVoiceId, setSwitchingVoiceId] = useState<string | null>(null);

  // Audio player preview controls
  const [ttsLoading, setTtsLoading] = useState(false);
  const [fullAudioUrl, setFullAudioUrl] = useState<string>();
  const [isAudioPlaying, setIsAudioPlaying] = useState(false);
  const [audioEngineInfo, setAudioEngineInfo] = useState<{
    engine: 'voxcpm' | 'edge';
    usedFallback: boolean;
    fallbackReason?: string;
  } | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const voiceInputRef = useRef<HTMLInputElement | null>(null);
  const bgmInputRef = useRef<HTMLInputElement | null>(null);
  const userChangedStyleRef = useRef(false);
  const voiceSwitchSeqRef = useRef(0);
  const voiceSwitchQueueRef = useRef<Promise<void>>(Promise.resolve());

  const handleNarratorStyleChange = (style: string) => {
    userChangedStyleRef.current = true;
    setNarratorStyle(style);
  };

  useEffect(() => {
    apiRequest<Partial<NarratorVoiceState> & { ok?: boolean }>('/api/jobs/novel-voice-status')
      .then((res) => {
        if (res) {
          const normalized = normalizeNarratorVoiceState(res);
          setNarratorVoice(normalized);
          if (normalized.voxcpmAvailable) setVoiceEngine('voxcpm');
          setNarratorStyle((prev) =>
            resolveRestoredNarratorStyle(normalized, prev, userChangedStyleRef.current)
          );
        }
      })
      .catch(() => {});
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
    };
  }, []);

  const handleUploadNarratorVoice = async (file: File) => {
    setUploadingVoice(true);
    setError('');
    try {
      const qs = new URLSearchParams({ fileName: file.name });
      if (newVoiceLabel.trim()) qs.set('label', newVoiceLabel.trim());
      if (voiceReferenceText.trim()) qs.set('refText', voiceReferenceText.trim());
      const res = await fetch(`/api/jobs/novel-upload-voice?${qs.toString()}`, {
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
      const normalized = normalizeNarratorVoiceState({
        ...data,
        fileName: data.fileName || file.name
      });
      setNarratorVoice(normalized);
      setNewVoiceLabel('');
      setVoiceReferenceText('');
      if (normalized.configured) {
        userChangedStyleRef.current = true;
        setVoiceEngine('voxcpm');
        setNarratorStyle('custom');
        setFullAudioUrl(undefined);
        setAudioEngineInfo(null);
      }
    } catch (err: any) {
      setError(err?.message || 'Could not upload narrator voice sample');
    } finally {
      setUploadingVoice(false);
    }
  };

  const handleSelectVoiceProfile = (id: string) => {
    const seq = ++voiceSwitchSeqRef.current;
    setSwitchingVoiceId(id);
    setError('');
    setFullAudioUrl(undefined);
    setAudioEngineInfo(null);
    const run = voiceSwitchQueueRef.current.then(async () => {
      try {
        const data = await apiRequest<Partial<NarratorVoiceState>>('/api/jobs/novel-voice/select', {
          method: 'POST',
          body: { id }
        });
        if (seq !== voiceSwitchSeqRef.current) return;
        if (data) {
          setNarratorVoice((prev) =>
            normalizeNarratorVoiceState(
              { ...data, activeProfileId: data.activeProfileId || id },
              prev.profiles
            )
          );
          userChangedStyleRef.current = true;
          setVoiceEngine('voxcpm');
          setNarratorStyle('custom');
        }
      } catch (err: any) {
        if (seq === voiceSwitchSeqRef.current) {
          setError(err?.message || 'Could not switch narrator voice');
        }
      } finally {
        if (seq === voiceSwitchSeqRef.current) {
          setSwitchingVoiceId(null);
        }
      }
    });
    voiceSwitchQueueRef.current = run.catch(() => {});
    return run;
  };

  const handleDeleteVoiceProfile = async (id?: string) => {
    try {
      const url = id ? `/api/jobs/novel-voice?id=${encodeURIComponent(id)}` : '/api/jobs/novel-voice';
      const data = await apiRequest<Partial<NarratorVoiceState>>(url, { method: 'DELETE' });
      const normalized = normalizeNarratorVoiceState(data);
      setNarratorVoice(normalized);
      setNarratorStyle((prev) => resolveNarratorStyleAfterDelete(normalized, prev));
      setFullAudioUrl(undefined);
      setAudioEngineInfo(null);
    } catch (err: any) {
      setError(err?.message || 'Could not remove narrator voice');
    }
  };

  const handleUploadBgm = async (file: File) => {
    setUploadingBgm(true);
    setError('');
    try {
      const res = await fetch(`/api/jobs/novel-upload-bgm?fileName=${encodeURIComponent(file.name)}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file
      });
      if (!res.ok) {
        let msg = `BGM upload failed (${res.status})`;
        try {
          const j = await res.json();
          if (j?.message || j?.error) msg = String(j.message || j.error);
        } catch {}
        throw new Error(msg);
      }
      const data = await res.json();
      setBgmPath(String(data.bgmPath || data.uploadRef || ''));
      setBgmFileName(String(data.fileName || file.name));
    } catch (err: any) {
      setError(err?.message || 'Could not upload BGM track');
    } finally {
      setUploadingBgm(false);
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
    setGlossarySavedMsg('');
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
      setFullAudioUrl(undefined);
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

  const handleStopAudio = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current = null;
    }
    setIsAudioPlaying(false);
  };

  const handleListenFull = async () => {
    if (!result?.narrationScript?.length) return;
    handleStopAudio();
    setFullAudioUrl(undefined);
    setTtsLoading(true);
    setError('');
    try {
      const audio = await apiRequest<ExportResult>('/api/jobs/novel-export-audio', {
        method: 'POST',
        body: {
          narrationScript: result.narrationScript,
          novelTitle: result.novelTitle,
          chapterLabel: result.chapterLabel,
          voiceGender,
          narratorStyle,
          narrationTempo,
          voiceEngine,
          partCount: 1,
          playbackOnly: true
        }
      });
      if (!audio.downloadUrl) throw new Error('Full narration audio is unavailable.');
      setFullAudioUrl(audio.downloadUrl);
      setAudioEngineInfo({
        engine: audio.actualEngine || voiceEngine,
        usedFallback: Boolean(audio.usedFallback),
        fallbackReason: audio.fallbackReason
      });
    } catch (err: any) {
      setError(err?.message || 'Could not prepare the full narration.');
    } finally {
      setTtsLoading(false);
    }
  };

  const handlePreviewVoice = async (text: string) => {
    if (!text.trim()) return;
    if (isAudioPlaying) {
      handleStopAudio();
      return;
    }
    setFullAudioUrl(undefined);
    setTtsLoading(true);
    setError('');
    try {
      const { blob, engine, usedFallback } = await jobsService.synthesizeTtsWithMeta({
        text: text.trim().slice(0, 1800),
        lang: 'km',
        gender: voiceGender,
        narratorStyle,
        recapPreview: true,
        narrationTempo,
        engine: voiceEngine
      });
      setAudioEngineInfo({ engine, usedFallback });
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audioRef.current = audio;
      audio.onended = () => {
        URL.revokeObjectURL(url);
        setIsAudioPlaying(false);
      };
      audio.onerror = () => {
        URL.revokeObjectURL(url);
        setIsAudioPlaying(false);
      };
      await audio.play();
      setIsAudioPlaying(true);
    } catch (err: any) {
      setError(err?.message || 'Voice preview failed');
    } finally {
      setTtsLoading(false);
    }
  };

  const handleSaveCharactersToGlossary = async () => {
    if (!result?.characters?.length) return;
    setSavingGlossary(true);
    setGlossarySavedMsg('');
    setError('');
    try {
      const seriesList = await apiRequest<Array<{ id: string; title: string; revision: number }>>('/api/jobs/series');
      const targetTitle = (result.novelTitle || novelTitle || 'Donghua Series').trim();
      let series = (seriesList || []).find(
        (s) => s.title.toLowerCase() === targetTitle.toLowerCase()
      );
      if (!series) {
        series = await apiRequest<{ id: string; title: string; revision: number }>('/api/jobs/series', {
          method: 'POST',
          body: {
            action: 'profile',
            title: targetTitle,
            genre: 'Donghua / Xianxia',
            summary: result.summary || ''
          }
        });
      }
      const terms = result.characters
        .filter((c) => c.sourceName?.trim() && c.khmerName?.trim())
        .map((c) => ({
          source: c.sourceName.trim(),
          khmer: c.khmerName.trim(),
          category: 'character',
          scope: 'series'
        }));
      if (terms.length > 0 && series?.id) {
        await apiRequest('/api/jobs/series', {
          method: 'POST',
          body: {
            action: 'import',
            id: series.id,
            revision: series.revision,
            terms
          }
        });
        setGlossarySavedMsg(`បានរក្សាទុក ${terms.length} តួអង្គចូល Series "${series.title}"!`);
      }
    } catch (err: any) {
      setError(err?.message || 'Could not save characters to Series Glossary');
    } finally {
      setSavingGlossary(false);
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
          narratorStyle,
          narrationTempo,
          voiceEngine,
          partCount
        }
      });
      setExportRes(res);
      setAudioEngineInfo({
        engine: res.actualEngine || voiceEngine,
        usedFallback: Boolean(res.usedFallback),
        fallbackReason: res.fallbackReason
      });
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
          questionCardText: result.questionCard?.text || viewerQuestion.trim() || undefined,
          aspect,
          videoLayoutStyle,
          videoSyncMode,
          voiceGender,
          narratorStyle,
          narrationTempo,
          voiceEngine,
          bgmPath: bgmPath || undefined,
          bgmVolume: bgmPath ? bgmVolume : undefined,
          partCount
        }
      });
      setExportRes(res);
      setAudioEngineInfo({
        engine: res.actualEngine || voiceEngine,
        usedFallback: Boolean(res.usedFallback),
        fallbackReason: res.fallbackReason
      });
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

  const estimatedSec = Math.round(fullNarrationText.length / (11.5 * narrationTempo));
  const estMins = Math.floor(estimatedSec / 60);
  const estRemSec = estimatedSec % 60;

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

  const activeQuestionText = (result?.questionCard?.text || viewerQuestion || '').trim();
  const activeQuestionAuthor = (result?.questionCard?.author || 'Viewer Question').trim();

  return (
    <div className="min-h-screen bg-[#0a0d12] text-zinc-100 flex flex-col">
      {/* Studio-Consistent Header */}
      <header className="min-h-[54px] border-b border-[#242c38] bg-[#11151d]/95 backdrop-blur-md sticky top-0 z-40 px-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <span className="grid place-items-center w-7 h-7 rounded-lg bg-[#70e7d0] text-[#092720]">
              <Clapperboard size={16} />
            </span>
            <span className="text-[15px] font-semibold tracking-tight text-zinc-100 whitespace-nowrap">
              Khmer Studio
            </span>
          </div>
          <div className="h-4 w-px bg-[#29313e] hidden md:block" />
          <nav className="flex items-center gap-1 text-xs">
            <Link
              href="/"
              className="px-2.5 py-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-[#1a202c] inline-flex items-center gap-1.5 transition-colors"
            >
              <PanelsTopLeft className="w-3.5 h-3.5" />
              Workspace
            </Link>
            <span className="px-2.5 py-1.5 rounded-lg bg-[#193632] text-[#70e7d0] font-medium inline-flex items-center gap-1.5">
              <BookOpen className="w-3.5 h-3.5" />
              Recap
            </span>
            <Link
              href="/workforce"
              className="px-2.5 py-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-[#1a202c] inline-flex items-center gap-1.5 transition-colors"
            >
              <Bot className="w-3.5 h-3.5" />
              AI Workforce
            </Link>
            <Link
              href="/accounts"
              className="px-2.5 py-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-[#1a202c] inline-flex items-center gap-1.5 transition-colors"
            >
              <UsersRound className="w-3.5 h-3.5" />
              Accounts
            </Link>
          </nav>
        </div>
        <div className="hidden sm:flex items-center gap-2 text-[11px] text-zinc-400">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#151b26] border border-[#283242] px-2.5 py-1">
            <span className={`w-1.5 h-1.5 rounded-full ${narratorVoice.configured ? 'bg-emerald-400' : 'bg-zinc-500'}`} />
            {narratorVoice.configured ? `Voice: ${narratorVoice.fileName}` : 'Default Edge TTS'}
          </span>
        </div>
      </header>

      <main className="flex-1 max-w-[1440px] w-full mx-auto p-4 grid grid-cols-1 lg:grid-cols-[380px_1fr] gap-4 items-start">
        {/* LEFT COLUMN: Clean Step-by-Step Setup */}
        <aside className="space-y-3">
          {error && (
            <div role="alert" className="rounded-xl border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200 flex items-start justify-between gap-2">
              <span>{error}</span>
              <button type="button" onClick={() => setError('')} className="text-red-300 hover:text-white shrink-0">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Step 1: Source & Auto-Research */}
          <section className="rounded-xl border border-[#242d3b] bg-[#131820] p-3.5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="w-5 h-5 rounded-md bg-teal-500/15 border border-teal-400/30 text-teal-300 text-[10px] font-bold flex items-center justify-center">
                  1
                </span>
                <h2 className="text-xs font-semibold text-zinc-100 font-khmer">ប្រភពរឿង (Series &amp; Preview)</h2>
              </div>
              <span className="text-[10px] text-zinc-500">Auto-Wiki</span>
            </div>

            {/* YouTube Metadata Auto-Fill */}
            <div className="rounded-lg border border-[#232c3a] bg-[#0c1017] p-2 space-y-1.5">
              <div className="flex items-center justify-between text-[10px] text-teal-300/90 font-medium">
                <span>YouTube Preview URL</span>
                <span className="text-zinc-500">Metadata Only</span>
              </div>
              <div className="flex gap-1.5">
                <input
                  type="url"
                  value={youtubeUrl}
                  onChange={(e) => setYoutubeUrl(e.target.value)}
                  placeholder="https://youtube.com/watch?v=..."
                  className="flex-1 min-w-0 rounded-md border border-[#263040] bg-[#131820] px-2.5 py-1.5 text-xs text-zinc-100 focus:border-teal-400 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={fetchingMeta || !youtubeUrl.trim()}
                  onClick={handleFetchYoutubeMeta}
                  className="rounded-md bg-teal-500/15 border border-teal-400/35 px-2.5 py-1.5 text-[11px] font-medium text-teal-200 hover:bg-teal-500/25 disabled:opacity-40 shrink-0 transition-colors"
                >
                  {fetchingMeta ? '...' : 'Auto-Fill'}
                </button>
              </div>
              {metaSourceNote && <p className="text-[10px] text-emerald-300 truncate">{metaSourceNote}</p>}
            </div>

            {/* Series Title + Presets */}
            <div className="space-y-1.5">
              <label className="text-[11px] font-medium text-zinc-300">Series / Novel Title</label>
              <input
                type="text"
                value={novelTitle}
                onChange={(e) => setNovelTitle(e.target.value)}
                placeholder="e.g. Renegade Immortal (仙逆)"
                className="w-full rounded-lg border border-[#263040] bg-[#0c1017] px-3 py-2 text-xs text-zinc-100 focus:border-teal-400 focus:outline-none"
              />
              <div className="flex flex-wrap gap-1">
                {PRESET_SERIES.map((preset) => {
                  const active = novelTitle === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setNovelTitle(preset)}
                      className={`rounded-md border px-2 py-0.5 text-[10px] transition-colors ${
                        active
                          ? 'border-teal-400/60 bg-teal-500/15 text-teal-200'
                          : 'border-[#252e3c] bg-[#181e29] text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {preset.split(' (')[0]}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Episode + Mode */}
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-zinc-300">Episode / Preview</label>
                <input
                  type="text"
                  value={chapter}
                  onChange={(e) => setChapter(e.target.value)}
                  placeholder="EP 158 Preview"
                  className="w-full rounded-lg border border-[#263040] bg-[#0c1017] px-2.5 py-1.5 text-xs text-zinc-100 focus:border-teal-400 focus:outline-none"
                />
                <div className="flex gap-1">
                  {(['Latest Preview', 'Latest Episode'] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => {
                        setChapter(t);
                        setContentType(t === 'Latest Preview' ? 'preview' : 'episode');
                      }}
                      className={`rounded border px-1.5 py-0.5 text-[9.5px] transition-colors ${
                        chapter === t
                          ? 'border-teal-400/60 bg-teal-500/15 text-teal-200'
                          : 'border-[#252e3c] bg-[#181e29] text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {t === 'Latest Preview' ? 'Preview' : 'Episode'}
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-zinc-300">Research Mode</label>
                <Dropdown
                  size="sm"
                  ariaLabel="Recap mode"
                  value={contentType}
                  onChange={(val) => setContentType(val as 'preview' | 'episode' | 'novel_chapter')}
                  options={[
                    { value: 'preview', label: 'Preview → Novel' },
                    { value: 'episode', label: 'Full Episode' },
                    { value: 'novel_chapter', label: 'Novel Chapter' }
                  ]}
                />
              </div>
            </div>
          </section>

          {/* Step 2: Storytelling Style & Media Clip */}
          <section className="rounded-xl border border-[#242d3b] bg-[#131820] p-3.5 space-y-3">
            <div className="flex items-center gap-2">
              <span className="w-5 h-5 rounded-md bg-teal-500/15 border border-teal-400/30 text-teal-300 text-[10px] font-bold flex items-center justify-center">
                2
              </span>
              <h2 className="text-xs font-semibold text-zinc-100 font-khmer">ស្ទីលសម្រាយរឿង &amp; វីដេអូ Preview</h2>
            </div>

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
                  className={`rounded-lg border px-2.5 py-2 text-left text-[11px] font-khmer transition-all ${
                    recapStyle === val
                      ? 'border-teal-400/70 bg-teal-500/15 text-teal-200 shadow-sm'
                      : 'border-[#252e3c] bg-[#0c1017] text-zinc-400 hover:text-zinc-200 hover:border-[#344054]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Preview Video Upload */}
            <div>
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
                className={`w-full rounded-lg border border-dashed px-3 py-2.5 text-xs flex items-center justify-center gap-2 transition-colors ${
                  previewFileName
                    ? 'border-emerald-400/50 bg-emerald-500/10 text-emerald-200'
                    : 'border-[#334054] hover:border-teal-400 bg-[#0c1017] text-zinc-300'
                }`}
              >
                {uploadingPreview ? (
                  <Loader2 className="w-4 h-4 animate-spin text-teal-300" />
                ) : (
                  <Upload className="w-4 h-4 text-teal-300" />
                )}
                <span className="truncate">
                  {uploadingPreview
                    ? 'Uploading preview clip...'
                    : previewFileName
                    ? `Clip: ${previewFileName}`
                    : 'Upload Preview Video (Optional · MP4/MKV)'}
                </span>
              </button>
            </div>
          </section>

          {/* Step 3: Multi-Voice Profiles (VoxCPM2 Clone) */}
          <section className="rounded-xl border border-[#242d3b] bg-[#131820] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="w-5 h-5 rounded-md bg-teal-500/15 border border-teal-400/30 text-teal-300 text-[10px] font-bold flex items-center justify-center">
                  <Mic className="w-3 h-3" />
                </span>
                <h2 className="text-xs font-semibold text-zinc-100">Narrator Voices (VoxCPM2)</h2>
              </div>
              <span className="text-[10px] font-mono text-zinc-400">
                {narratorVoice.profiles.length} saved
              </span>
            </div>

            {narratorVoice.profiles.length > 0 && (
              <div className="space-y-1.5">
                {narratorVoice.profiles.map((p) => {
                  const isActive = narratorVoice.activeProfileId === p.id;
                  return (
                    <div
                      key={p.id}
                      className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${
                        isActive
                          ? 'border-teal-400/60 bg-teal-500/15 text-teal-100'
                          : 'border-[#252e3c] bg-[#0c1017] text-zinc-300 hover:border-[#364458]'
                      }`}
                    >
                      <button
                        type="button"
                        disabled={switchingVoiceId === p.id}
                        onClick={() => handleSelectVoiceProfile(p.id)}
                        className="flex items-center gap-2 min-w-0 flex-1 text-left"
                      >
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            isActive ? 'bg-teal-300' : 'bg-zinc-600'
                          }`}
                        />
                        <span className="truncate font-medium">{p.name}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteVoiceProfile(p.id)}
                        title="Remove voice profile"
                        className="p-1 text-zinc-500 hover:text-rose-400 shrink-0"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex gap-1.5">
              <input
                type="text"
                value={newVoiceLabel}
                onChange={(e) => setNewVoiceLabel(e.target.value)}
                placeholder="ឈ្មោះសំឡេង (ឧ. បុរសនិទាន)..."
                className="flex-1 min-w-0 rounded-lg border border-[#263040] bg-[#0c1017] px-2.5 py-1.5 text-[11px] font-khmer text-zinc-100 focus:border-teal-400 focus:outline-none"
              />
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
                className="rounded-lg border border-teal-400/40 bg-teal-500/10 hover:bg-teal-500/20 px-2.5 py-1.5 text-[11px] font-medium text-teal-200 inline-flex items-center gap-1.5 shrink-0 disabled:opacity-40 transition-colors"
              >
                {uploadingVoice ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                Add Voice
              </button>
            </div>
            <label className="block space-y-1 text-[11px] text-zinc-300">
              <span>Voice sample transcript (optional)</span>
              <input
                type="text"
                value={voiceReferenceText}
                onChange={(e) => setVoiceReferenceText(e.target.value)}
                maxLength={500}
                className="w-full rounded-lg border border-[#263040] bg-[#0c1017] px-2.5 py-1.5 font-khmer text-zinc-100"
              />
              <span className="block text-zinc-400">Use a clear 10–12 second recording. Enter the words spoken in that recording.</span>
            </label>
          </section>

          {/* Collapsible Advanced Options */}
          <section className="rounded-xl border border-[#242d3b] bg-[#131820] overflow-hidden">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-medium text-zinc-300 hover:bg-[#19202c] transition-colors"
            >
              <span className="flex items-center gap-1.5">
                {showAdvanced ? <ChevronDown className="w-3.5 h-3.5 text-teal-300" /> : <ChevronRight className="w-3.5 h-3.5 text-zinc-500" />}
                Advanced Options (Question Hook &amp; Notes)
              </span>
              {(viewerQuestion.trim() || rawText.trim()) && (
                <span className="w-2 h-2 rounded-full bg-teal-400" />
              )}
            </button>
            {showAdvanced && (
              <div className="px-3.5 pb-3.5 pt-1 space-y-2.5 border-t border-[#202836]">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-zinc-400">Viewer Question Hook</label>
                  <input
                    type="text"
                    value={viewerQuestion}
                    onChange={(e) => setViewerQuestion(e.target.value)}
                    placeholder="ឧ. តើ វ៉ាងលីន អាចទម្លុះកម្រិតថ្មីក្នុងភាគនេះបានទេ?"
                    className="w-full rounded-lg border border-[#263040] bg-[#0c1017] px-2.5 py-1.5 text-xs font-khmer text-zinc-100 focus:border-teal-400 focus:outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-zinc-400">Extra Novel Excerpt / Notes</label>
                  <textarea
                    rows={3}
                    value={rawText}
                    onChange={(e) => setRawText(e.target.value)}
                    placeholder="Paste Chinese novel excerpt or preview notes..."
                    className="w-full rounded-lg border border-[#263040] bg-[#0c1017] px-2.5 py-1.5 text-xs text-zinc-100 focus:border-teal-400 focus:outline-none"
                  />
                </div>
              </div>
            )}
          </section>

          {/* Primary Generate CTA */}
          <button
            type="button"
            disabled={generating || !novelTitle.trim()}
            onClick={handleGenerate}
            className="w-full rounded-xl bg-gradient-to-r from-teal-400 to-emerald-400 hover:from-teal-300 hover:to-emerald-300 text-zinc-950 font-semibold py-3 text-xs flex items-center justify-center gap-2 shadow-lg shadow-teal-500/10 disabled:opacity-40 transition-all font-khmer"
          >
            {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
            {generating ? 'កំពុងស្រាវជ្រាវ Novel និងសរសេរស្គ្រីប...' : 'បង្កើតស្គ្រីបសម្រាយរឿង (Generate)'}
          </button>
        </aside>

        {/* RIGHT COLUMN: Script Workspace, Live Preview & Export Studio */}
        <section className="rounded-xl border border-[#242d3b] bg-[#131820] p-4 sm:p-5 space-y-4 min-w-0">
          {!result ? (
            <div className="min-h-[520px] flex flex-col items-center justify-center text-center space-y-6 p-6">
              <div className="w-14 h-14 rounded-2xl bg-teal-500/10 border border-teal-400/25 flex items-center justify-center text-teal-300">
                <BookOpen className="w-7 h-7" />
              </div>
              <div className="space-y-1.5 max-w-lg">
                <h1 className="text-lg font-semibold text-zinc-100 font-khmer">
                  សម្រាយរឿង Donghua ស្វ័យប្រវត្តិ (Preview → Novel)
                </h1>
                <p className="text-xs text-zinc-400 font-khmer leading-relaxed">
                  ជ្រើសរើសរឿង ឬបិទភ្ជាប់លីង YouTube Preview នៅផ្នែកខាងឆ្វេង រួចចុច Generate — ប្រព័ន្ធនឹងស្រាវជ្រាវជំពូក Novel និងបង្កើតស្គ្រីប សំឡេងខ្មែរ និងវីដេអូសម្រាយរឿងភ្លាមៗ។
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 max-w-2xl w-full text-left">
                {[
                  {
                    step: '01',
                    title: 'Auto-Wiki & Novel Match',
                    desc: 'ផ្ទៀងផ្ទាត់ឈុត Preview ជាមួយជំពូកប្រលោមលោកដោយស្វ័យប្រវត្តិ'
                  },
                  {
                    step: '02',
                    title: 'Multi-Voice & BGM Mix',
                    desc: 'ប្រើសំឡេង Clone VoxCPM2 និងភ្លេង Background Auto-Ducking'
                  },
                  {
                    step: '03',
                    title: '1-Click Export Studio',
                    desc: 'Export ជា MP3 ឬ MP4 (16:9 YouTube / 9:16 Reels) បានភ្លាមៗ'
                  }
                ].map((item) => (
                  <div
                    key={item.step}
                    className="rounded-xl border border-[#232c3a] bg-[#0e1219] p-3.5 space-y-1"
                  >
                    <span className="font-mono text-[10px] font-bold text-teal-300">{item.step}</span>
                    <div className="text-xs font-semibold text-zinc-200">{item.title}</div>
                    <p className="text-[11px] text-zinc-400 font-khmer leading-relaxed">{item.desc}</p>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Top Result Header */}
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#232c3a] pb-3.5">
                <div className="space-y-1.5 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-md bg-teal-500/15 border border-teal-400/35 px-2 py-0.5 text-[11px] text-teal-200 font-medium">
                      {result.chapterLabel}
                    </span>
                    {result.novelChapterRange && (
                      <span className="rounded-md bg-amber-500/15 border border-amber-400/35 px-2 py-0.5 text-[11px] text-amber-200 font-khmer">
                        {result.novelChapterRange}
                      </span>
                    )}
                    <span className="rounded-md bg-[#1a212e] border border-[#2a3446] px-2 py-0.5 text-[10.5px] font-mono text-zinc-300">
                      ~{estMins}m {estRemSec.toString().padStart(2, '0')}s
                    </span>
                  </div>
                  <h2 className="text-base font-semibold text-zinc-100 font-khmer leading-snug">
                    {result.hookTitle}
                  </h2>
                  <p className="text-xs text-zinc-400 font-khmer leading-relaxed">{result.summary}</p>
                </div>
                <button
                  type="button"
                  onClick={handleCopyFullScript}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#2a3446] bg-[#19202c] px-3 py-1.5 text-xs text-zinc-200 hover:border-teal-400 shrink-0 transition-colors"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Copied' : 'Copy Script'}
                </button>
              </div>

              {/* Script Editor + Audio Player Controls */}
              <div className="rounded-xl border border-[#242e3e] bg-[#0c1017] overflow-hidden">
                <div className="px-3.5 py-2.5 bg-[#121722] border-b border-[#212a38] flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-teal-300 font-khmer">
                      ស្គ្រីបសម្រាយរឿងទាំងមូល (Full Script)
                    </span>
                    <span className="font-mono text-[10px] text-zinc-400 bg-[#1a212e] px-2 py-0.5 rounded">
                      {fullNarrationText.length.toLocaleString()} chars
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <select
                      aria-label="Narration speed"
                      disabled={ttsLoading || isAudioPlaying}
                      value={narrationTempo}
                      onChange={(event) => setNarrationTempo(Number(event.target.value))}
                      className="rounded-lg border border-[#263040] bg-[#0c1017] px-2 py-1 text-[11px] text-zinc-200"
                    >
                      <option value={0.7}>យឺតជាង · 0.70×</option>
                      <option value={0.8}>យឺត · 0.80×</option>
                      <option value={0.9}>0.90×</option>
                      <option value={1}>1.00×</option>
                    </select>
                    <button
                      type="button"
                      disabled={ttsLoading || !fullNarrationText.trim()}
                      onClick={() => handlePreviewVoice(fullNarrationText)}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1 text-[11px] font-medium transition-colors disabled:opacity-40 ${
                        isAudioPlaying
                          ? 'border-rose-400/50 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                          : 'border-teal-400/40 bg-teal-500/10 text-teal-200 hover:bg-teal-500/20'
                      }`}
                    >
                      {ttsLoading ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : isAudioPlaying ? (
                        <Square className="w-3 h-3 fill-current" />
                      ) : (
                        <Play className="w-3 h-3 fill-current" />
                      )}
                      {ttsLoading ? 'Synthesizing...' : isAudioPlaying ? 'Stop Preview' : 'Listen Preview (3 clips)'}
                    </button>
                    <button
                      type="button"
                      disabled={ttsLoading || !fullNarrationText.trim()}
                      onClick={() => void handleListenFull()}
                      className="rounded-lg border border-teal-400/40 bg-teal-500/10 px-3 py-1 text-[11px] font-medium text-teal-200 disabled:opacity-40"
                    >
                      ស្តាប់ស្គ្រីបទាំងមូល
                    </button>
                  </div>
                </div>
                {audioEngineInfo && (() => {
                  const notice = formatAudioEngineNotice(audioEngineInfo);
                  return (
                    <div
                      className={`mx-3 mt-2 rounded-md border px-2.5 py-1 text-[11px] font-medium ${
                        notice.tone === 'amber'
                          ? 'border-amber-400/40 bg-amber-500/10 text-amber-200'
                          : 'border-teal-400/30 bg-teal-500/10 text-teal-200'
                      }`}
                    >
                      {notice.label}
                    </div>
                  );
                })()}
                {fullAudioUrl && (
                  <audio
                    controls
                    autoPlay
                    src={fullAudioUrl}
                    aria-label="Full recap narration"
                    className="w-full px-3"
                  />
                )}
                <textarea
                  rows={13}
                  value={fullNarrationText}
                  onChange={(e) => {
                    const val = e.target.value;
                    setFullAudioUrl(undefined);
                    setResult((prev) =>
                      prev
                        ? {
                            ...prev,
                            narrationScript: [{ text: val }]
                          }
                        : prev
                    );
                  }}
                  className="w-full bg-transparent p-3.5 text-[14.5px] font-khmer leading-[1.95] text-zinc-100 focus:outline-none resize-y"
                />
              </div>

              {/* Live Question Card Preview + Characters (with 1-Click Glossary Save) */}
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-3 text-xs">
                {/* Characters & 1-Click Glossary Save */}
                {result.characters && result.characters.length > 0 && (
                  <div className="rounded-xl border border-[#242e3e] bg-[#0e1219] p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-zinc-200">Characters &amp; Realms</span>
                      <button
                        type="button"
                        disabled={savingGlossary}
                        onClick={handleSaveCharactersToGlossary}
                        className="inline-flex items-center gap-1.5 rounded-md border border-teal-400/40 bg-teal-500/10 hover:bg-teal-500/20 px-2.5 py-1 text-[11px] font-medium text-teal-200 disabled:opacity-40 transition-colors"
                      >
                        {savingGlossary ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <BookmarkPlus className="w-3 h-3" />
                        )}
                        Save to Series Glossary
                      </button>
                    </div>
                    {glossarySavedMsg && (
                      <div className="rounded-md border border-emerald-400/35 bg-emerald-500/10 px-2.5 py-1 text-[11px] text-emerald-200 font-khmer">
                        {glossarySavedMsg}
                      </div>
                    )}
                    <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                      {result.characters.map((c, i) => (
                        <div
                          key={i}
                          className="flex items-baseline justify-between gap-2 rounded-md bg-[#141a24] px-2.5 py-1.5 font-khmer"
                        >
                          <span>
                            <span className="text-teal-300 font-medium">{c.khmerName}</span>{' '}
                            <span className="text-zinc-400">({c.sourceName})</span>
                          </span>
                          <span className="text-[11px] text-zinc-400 text-right">{c.realmOrRole}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Live Question Card / Hook Preview */}
                <div className="rounded-xl border border-[#242e3e] bg-[#0e1219] p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-zinc-200">Live Card &amp; Tease Preview</span>
                    <span className="text-[10px] font-mono text-zinc-400">{aspect} · {videoLayoutStyle}</span>
                  </div>
                  <div className="rounded-lg bg-gradient-to-br from-[#07090d] via-[#101622] to-[#07090d] border border-[#253042] p-3 flex flex-col items-center justify-center min-h-[110px]">
                    {activeQuestionText ? (
                      <div className="w-full max-w-sm rounded-xl bg-white/95 text-zinc-900 p-3 shadow-lg flex items-start gap-2.5">
                        <div className="w-8 h-8 rounded-full bg-sky-500 text-white font-bold text-xs flex items-center justify-center shrink-0">
                          {activeQuestionAuthor.slice(0, 1).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <div className="text-[11px] font-bold text-zinc-500">{activeQuestionAuthor}</div>
                          <p className="text-xs font-khmer text-zinc-900 leading-relaxed mt-0.5">
                            {activeQuestionText}
                          </p>
                        </div>
                      </div>
                    ) : (
                      <div className="text-center space-y-1">
                        <span className="inline-block rounded-full bg-amber-400/15 border border-amber-400/35 px-2.5 py-0.5 text-[10px] text-amber-200 font-khmer">
                          {result.chapterLabel}
                        </span>
                        <p className="text-xs font-semibold font-khmer text-white max-w-xs leading-relaxed">
                          {result.hookTitle}
                        </p>
                      </div>
                    )}
                  </div>
                  {result.nextPreviewTease && (
                    <p className="text-[11px] text-amber-200/90 font-khmer leading-relaxed">
                      <span className="font-semibold text-amber-300">Next Tease: </span>
                      {result.nextPreviewTease}
                    </p>
                  )}
                </div>
              </div>

              {/* Export Studio Panel */}
              <div className="rounded-xl border border-[#2a3545] bg-gradient-to-b from-[#161c26] to-[#11151d] p-4 space-y-4 shadow-lg">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#232c3a] pb-3">
                  <div className="flex items-center gap-2">
                    <div className="w-7 h-7 rounded-lg bg-teal-500/15 border border-teal-400/30 flex items-center justify-center text-teal-300">
                      <Film className="w-3.5 h-3.5" />
                    </div>
                    <div>
                      <h3 className="text-xs font-semibold text-zinc-100 font-khmer">
                        Export Studio · សម្រាយរឿង
                      </h3>
                      <p className="text-[10.5px] text-zinc-400">
                        Khmer Voiceover + Auto-Ducking BGM + Subtitles
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                    <span className="rounded-full bg-[#1b2230] border border-[#2c374a] px-2 py-0.5 text-zinc-300">
                      {aspect}
                    </span>
                    <span className="rounded-full bg-teal-500/15 border border-teal-400/30 px-2 py-0.5 text-teal-200">
                      {voiceEngine === 'voxcpm' ? 'VoxCPM2' : 'Edge TTS'}
                    </span>
                    {bgmPath && (
                      <span className="rounded-full bg-amber-500/15 border border-amber-400/30 px-2 py-0.5 text-amber-200">
                        BGM {Math.round(bgmVolume * 100)}%
                      </span>
                    )}
                    <span className="rounded-full bg-[#1b2230] border border-[#2c374a] px-2 py-0.5 text-zinc-300">
                      {partCount} {partCount === 1 ? 'Part' : 'Parts'}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  {/* Video Format & Layout */}
                  <div className="rounded-lg border border-[#232c3a] bg-[#0e1219] p-3 space-y-2.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                      Video &amp; Layout
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="space-y-1">
                        <span className="text-[10.5px] text-zinc-400 block">Aspect Ratio</span>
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
                      </div>
                      <div className="space-y-1">
                        <span className="text-[10.5px] text-zinc-400 block">Visual Style</span>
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
                      </div>
                    </div>
                    <div className="space-y-1">
                      <span className="text-[10.5px] text-zinc-400 block">Clip Sync Mode</span>
                      <Dropdown
                        size="sm"
                        ariaLabel="Video sync mode"
                        value={videoSyncMode}
                        onChange={(val) => setVideoSyncMode(val as 'smart' | 'slowmo' | 'loop')}
                        options={[
                          { value: 'smart', label: 'Smart Sync (Recommended)' },
                          { value: 'slowmo', label: 'Slow-Mo Fit' },
                          { value: 'loop', label: 'Loop Clip' }
                        ]}
                      />
                    </div>
                  </div>

                  {/* Voice, BGM & Split Parts */}
                  <div className="rounded-lg border border-[#232c3a] bg-[#0e1219] p-3 space-y-2.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                      Voice, BGM &amp; Output Parts
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="space-y-1">
                        <span className="text-[10.5px] text-zinc-400 block">Voice Engine</span>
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
                      </div>
                      <div className="space-y-1">
                        <span className="text-[10.5px] text-zinc-400 block">Narrator Voice</span>
                        <Dropdown
                          size="sm"
                          ariaLabel="Voice gender"
                          value={voiceGender}
                          onChange={(val) => setVoiceGender(val as 'male' | 'female')}
                          options={[
                            { value: 'male', label: voiceEngine === 'edge' ? 'Piseth · ប្រុស' : 'ប្រុស' },
                            { value: 'female', label: voiceEngine === 'edge' ? 'Sreymom · ស្រី' : 'ស្រី' }
                          ]}
                        />
                      </div>
                    </div>

                    <div className="space-y-1">
                      <span className="text-[10.5px] text-zinc-400 block">របៀបសម្រាយ</span>
                      <Dropdown
                        size="sm"
                        ariaLabel="Narration style"
                        value={narratorStyle}
                        onChange={handleNarratorStyleChange}
                        options={[
                          { value: 'warm', label: 'ទន់ភ្លន់' },
                          { value: 'lively', label: 'រស់រវើក' },
                          { value: 'composed', label: 'ស្ងប់ ម៉ឺងម៉ាត់' },
                          ...(narratorVoice.configured ? [{ value: 'custom', label: 'សំឡេងដែលបានបញ្ចូល' }] : [])
                        ]}
                      />
                    </div>

                    {/* Optional BGM Auto-Ducking */}
                    <div className="rounded-md border border-[#222b39] bg-[#131822] p-2 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10.5px] text-zinc-300 inline-flex items-center gap-1.5">
                          <Music className="w-3 h-3 text-amber-300" />
                          BGM Track (Auto-Ducking)
                        </span>
                        <input
                          ref={bgmInputRef}
                          type="file"
                          accept=".mp3,.wav,.m4a,.ogg,.flac"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void handleUploadBgm(f);
                            e.target.value = '';
                          }}
                        />
                        <div className="flex items-center gap-1">
                          {bgmPath && (
                            <button
                              type="button"
                              onClick={() => {
                                setBgmPath('');
                                setBgmFileName('');
                              }}
                              className="text-[10px] text-zinc-400 hover:text-rose-300 px-1"
                            >
                              Clear
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={uploadingBgm}
                            onClick={() => bgmInputRef.current?.click()}
                            className="rounded border border-[#2d384b] bg-[#1a212e] hover:border-teal-400 px-2 py-0.5 text-[10px] text-zinc-200 transition-colors"
                          >
                            {uploadingBgm ? '...' : bgmFileName ? 'Change' : 'Upload BGM'}
                          </button>
                        </div>
                      </div>
                      {bgmPath && (
                        <div className="flex items-center gap-2 text-[10px] text-zinc-400">
                          <span className="truncate flex-1 text-amber-200/90">{bgmFileName}</span>
                          <input
                            type="range"
                            min={0.05}
                            max={0.45}
                            step={0.01}
                            value={bgmVolume}
                            onChange={(e) => setBgmVolume(Number(e.target.value))}
                            className="w-20 accent-teal-400"
                            aria-label="BGM volume"
                          />
                          <span className="font-mono w-7 text-right">{Math.round(bgmVolume * 100)}%</span>
                        </div>
                      )}
                    </div>

                    <div className="space-y-1">
                      <span className="text-[10.5px] text-zinc-400 block">Split Parts</span>
                      <div className="grid grid-cols-5 gap-1">
                        {[1, 2, 3, 4, 5].map((n) => (
                          <button
                            key={n}
                            type="button"
                            onClick={() => setPartCount(n)}
                            className={`rounded-md border py-1 text-xs font-mono font-medium transition-colors ${
                              partCount === n
                                ? 'border-teal-400 bg-teal-500/20 text-teal-200'
                                : 'border-[#252d3b] bg-[#151a24] text-zinc-400 hover:text-zinc-200'
                            }`}
                          >
                            {n}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="text-[11px] font-khmer text-zinc-400">
                    {!previewPath ? (
                      <span className="text-amber-300/90">
                        ចំណាំ៖ អាច Export MP3 ភ្លាមៗបាន ឬ Upload វីដេអូ preview (.mp4) ដើម្បី Export MP4។
                      </span>
                    ) : (
                      <span className="text-emerald-300/90">Preview Ready: {previewFileName}</span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 ml-auto">
                    <button
                      type="button"
                      disabled={exportingAudio || exporting}
                      onClick={handleExportAudio}
                      className="inline-flex items-center gap-2 rounded-lg border border-teal-400/45 bg-teal-500/10 hover:bg-teal-500/20 text-teal-200 font-semibold px-3.5 py-2 text-xs disabled:opacity-40 transition-colors"
                    >
                      {exportingAudio ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Volume2 className="w-3.5 h-3.5" />}
                      {exportingAudio ? 'Rendering MP3...' : 'Export Audio (MP3)'}
                    </button>
                    <button
                      type="button"
                      disabled={exporting || exportingAudio || !previewPath}
                      title={!previewPath ? 'Upload a local preview video clip first to export MP4' : 'Render full Recap MP4 video'}
                      onClick={handleExportVideo}
                      className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-teal-400 to-emerald-400 hover:from-teal-300 hover:to-emerald-300 text-zinc-950 font-semibold px-4 py-2 text-xs shadow-sm disabled:opacity-40 transition-all"
                    >
                      {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                      {exporting ? 'Rendering MP4...' : 'Export Video (MP4)'}
                    </button>
                  </div>
                </div>

                {exportRes?.ok && (
                  <div className="rounded-lg border border-emerald-400/40 bg-emerald-500/10 p-3 text-xs text-emerald-200 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold flex items-center gap-1.5">
                        <Check className="w-3.5 h-3.5 text-emerald-300" />
                        Recap exported! ({exportRes.fileName})
                      </span>
                      {exportRes.downloadUrl && (
                        <a
                          href={exportRes.downloadUrl}
                          download
                          className="inline-flex items-center gap-1.5 rounded-md bg-emerald-400/20 hover:bg-emerald-400/30 border border-emerald-400/40 px-2.5 py-1 text-emerald-100 font-medium transition-colors"
                        >
                          <Download className="w-3.5 h-3.5" /> Download
                        </a>
                      )}
                    </div>
                    {exportRes.parts && exportRes.parts.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1 border-t border-emerald-500/20">
                        {exportRes.parts.map((p, i) =>
                          p.downloadUrl ? (
                            <a
                              key={i}
                              href={p.downloadUrl}
                              download
                              className="inline-flex items-center gap-1 rounded bg-[#0e1518] border border-emerald-500/30 px-2 py-1 text-[11px] text-teal-200 hover:border-teal-300"
                            >
                              <Download className="w-3 h-3" />
                              Part {i + 1}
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

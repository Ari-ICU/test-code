'use client';

import './workspace.css';
import { ReelPreview } from '@/components/studio/ReelPreview';
import {SyncDashboard, type SyncReport} from '@/components/studio/SyncDashboard';
import {RealTimeQualityDashboard, type LiveQualityMetrics} from '@/components/studio/RealTimeQualityDashboard';
import { buildCueIndex, followVideoFrames } from '@/components/studio/timelineTiming';
import { PanelsTopLeft, UsersRound, Scan, Shrink, MonitorPlay, Clapperboard, Bell, BellOff, BookOpen } from 'lucide-react';
import { useStudioNotifications } from '@/components/studio/useStudioNotifications';
import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { getWebSocketUrl } from '@/services/apiClient';
import { SeriesLibrary } from '@/components/studio/SeriesLibrary';
import { BatchQueueModal } from '@/components/studio/BatchQueueModal';
import { accountsService, apiRequest, ApiError, browserService, jobsService, workforceService } from '@/services';
import {
  Film,
  Globe,
  RotateCw,
  Eye,
  Upload,
  Download,
  FileText,
  Sparkles,
  X,
  Settings2,
  Video,
  Search,
  Zap,
  CheckCircle2,
  AlertCircle,
  Info,
  Loader2,
  Clock,
  Trash2,
  HelpCircle,
  PanelLeft,
  Scissors,
  Bot
} from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Progress } from '@/components/ui/progress';
import { Dropdown, DropdownOption } from '@/components/ui/dropdown';
import { StudioMediaSidebar } from '@/components/studio/StudioMediaSidebar';
import { StudioVideoPlayer } from '@/components/studio/StudioVideoPlayer';
import { StudioTimeline } from '@/components/studio/StudioTimeline';
import { StudioSubtitleEditor, type AutomatedReport } from '@/components/studio/StudioSubtitleEditor';
import {
  StudioWorkforcePanel,
  WorkforceSnapshotData,
  getStatusBadgeClasses
} from '@/components/studio/StudioWorkforcePanel';
import { StudioCue, formatMsToSrtShort } from '@/components/studio/types';
import { SubtitleAutosaveController } from '@/lib/subtitleAutosave';
import { type ContinuityReviewSummary, getContinuityWarningMessage } from '@/lib/continuityNotice';

interface SubtitleCue {
  index: number;
  startTime: string;
  endTime: string;
  startMs?: number;
  endMs?: number;
  text: string;
  translatedText?: string;
}

interface BrowserStatus {
  status: 'disconnected' | 'launching' | 'login_required' | 'ready' | 'busy';
  currentAction?: string;
  queueLength?: number;
  messageCountInCurrentChat?: number;
  url?: string;
}

interface ExportCheck {
  jobId: string;
  version: number;
  allowed: boolean;
  reasons: string[];
  failed: number[];
  stale: boolean;
  changed: number[] | null;
}

interface TranslationJob {
  duplicateCheck?:{checked:number;fixed:number[];unresolvedConflicts?:number[];unavailable:boolean};
  liveQuality?:LiveQualityMetrics;
  autoMode?:boolean;
  qualityReport?:AutomatedReport;
  id: string;
  fileName: string;
  inputType: 'video' | 'subtitle';
  targetLanguage: string;
  seriesRevision?: number;
  seriesId?: string;
  episodeId?: string;
  lastClientRevision?: number;
  cuesVersion?: number;
  status: 'paused' | 'starting' | 'running' | 'completed' | 'error' | 'cancelled';
  phase?: string;
  episodeGlossary?: string;
  continuityReview?: ContinuityReviewSummary;
  percent: number;
  message?: string;
  cues?: SubtitleCue[];
  outputs?: {
    srtUrl?: string;
    srtPath?: string;
    muxedVideoUrl?: string;
    downloadVideoUrl?: string;
  };
  exportState?: {
    status: 'processing' | 'ready' | 'error';
    percent?: number;
    message?: string;
    downloadUrl?: string;
    fileName?: string;
  };
}

const DEFAULT_LANGUAGES: Record<string, string> = {
  km: 'Khmer (ភាសាខ្មែរ)'
};

const LANGUAGE_OPTIONS: DropdownOption[] = Object.entries(DEFAULT_LANGUAGES).map(([code, name]) => ({
  value: code,
  label: name,
  badge: code.toUpperCase()
}));

const VIDEO_MODE_OPTIONS: DropdownOption<'auto' | 'audio' | 'video'>[] = [
  {
    value: 'auto',
    label: 'Auto (recommended)',
    description: 'Auto-extracts existing movie subtitles or falls back to audio chunks'
  },
  {
    value: 'audio',
    label: 'Audio only (fast)',
    description: 'Converts dialogue to lightweight MP3 chunks for Gemini upload'
  },
  {
    value: 'video',
    label: 'Scene Upload (Visual)',
    description: 'Uploads compressed video scenes for visual OCR translation'
  }
];

const TRANSLATION_STYLE_OPTIONS: DropdownOption<string>[] = [
  {
    value: 'dramatic',
    label: 'Donghua បុរាណ & វាយតប់ (Epic Donghua)',
    description: 'សំនួនវោហាររឿងគំនូរជីវចលចិនបុរាណ រស់រវើក និងសព្វនាមឋានានុក្រមច្បាស់លាស់',
    badge: 'BEST'
  },
  {
    value: 'fantasy',
    label: 'ហ្វឹកហាត់គុន / Xianxia (Cultivation)',
    description: 'សម្រាប់រឿងបង្កើនកម្រិត អមតៈ កម្លាំងធាតុ និងឈ្មោះក្បាច់គុន'
  },
  {
    value: 'natural',
    label: 'Anime ទំនើប / និយាយធម្មជាតិ (Modern Anime)',
    description: 'ភាសាខ្មែរនិយាយធម្មជាតិ ខ្លី ងាយអាន សម្រាប់ Anime ទំនើប ឬបញ្ចូលសំឡេង'
  }
];

const REEL_DURATION_OPTIONS: DropdownOption<number>[] = [
  { value: 45, label: '45s', description: 'Fast hook clip' },
  { value: 60, label: '60s', description: 'Classic Reel length' },
  { value: 75, label: '75s', description: 'Best retention' },
  { value: 90, label: '90s', description: 'Extended highlight' }
];

const SPLIT_PARTS_OPTIONS: DropdownOption<1 | 3 | 4 | 5>[] = [
  { value: 1, label: '1 Full Video (ទាំងមូល មិនកាត់)', description: 'Export វីដេអូទាំងមូលជា ១ ឯកសារ (ឧ. ៨–១០ នាទីពេញ មិនបាច់បែងចែកភាគ)', badge: 'FULL' },
  { value: 3, label: '3 Parts (ភាគ ១–៣)', description: 'បែងចែកភាគពេញជា ៣ ផ្នែកស្មើគ្នា (មិនកាត់ចំកណ្តាលប្រយោគ)' },
  { value: 4, label: '4 Parts (ភាគ ១–៤ · ណែនាំ)', description: 'បែងចែកជា ៤ ផ្នែក — ល្អបំផុតសម្រាប់ Facebook Reels & Watch', badge: 'BEST' },
  { value: 5, label: '5 Parts (ភាគ ១–៥)', description: 'បែងចែកជា ៥ ផ្នែកខ្លីៗ ងាយរក្សាអ្នកមើលដល់ចប់' }
];

const SPLIT_ASPECT_OPTIONS: DropdownOption<'9:16' | '16:9'>[] = [
  { value: '9:16', label: '9:16 Reels (បញ្ឈរ)', description: 'មាន Badge ភាគ ១/៤, Hook Title និង តភាគទី N CTA', badge: 'REELS' },
  { value: '16:9', label: '16:9 Landscape MP4', description: 'ទម្រង់ផ្តេកដើម ជាមួយអក្សរខ្មែរច្បាស់តាមភាគនីមួយៗ' }
];

const DEFAULT_MODEL_OPTIONS: DropdownOption[] = [
  {
    value: 'auto',
    label: 'Auto (Adapts to your needs)',
    description: 'Automatically picks the best Gemini mode for your prompt',
    badge: 'AUTO'
  },
  {
    value: '4-hydrogen',
    label: '4 Hydrogen (Everyday help)',
    description: 'Fast & accurate translation for movies & subtitles',
    badge: 'DEFAULT'
  },
  {
    value: '4-neon',
    label: '4 Neon (Deeper analysis)',
    description: 'Balanced reasoning for nuanced dialogue and context',
    badge: 'NEW'
  },
  {
    value: '4-carbon',
    label: '4 Carbon (Code & complex work)',
    description: 'Maximum power for heavy reasoning and complex structure',
    badge: 'PRO'
  }
];

function getDirectBackendUrl(): string {
  if (process.env.NEXT_PUBLIC_BACKEND_URL) {
    return process.env.NEXT_PUBLIC_BACKEND_URL.replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined') {
    const h = window.location.hostname;
    if (h === 'localhost' || h === '127.0.0.1') {
      return `${window.location.protocol}//${h}:3456`;
    }
    // Over Cloudflare Tunnel / remote domains, use same-origin Next.js /api rewrite with HttpOnly session cookie
    return '';
  }
  return 'http://localhost:3456';
}

async function parseJsonSafely<T = any>(res: Response, defaultError = 'Request failed'): Promise<T> {
  if (!res.ok) {
    let errMsg = `${defaultError} (${res.status})`;
    try {
      const errData = await res.json();
      errMsg = errData.message || errData.error || errMsg;
    } catch (_) {
      const text = await res.text().catch(() => '');
      if (text) errMsg = text.slice(0, 300);
    }
    throw new Error(errMsg);
  }
  return await res.json();
}

export default function DashboardPage() {
  // Browser State
  const [browserStatus, setBrowserStatus] = useState<BrowserStatus>({
    status: 'disconnected',
    currentAction: 'Waiting for browser launch...'
  });
  const [screenshotModalOpen, setScreenshotModalOpen] = useState(false);
  const [screenshotSrc, setScreenshotSrc] = useState<string | null>(null);

  // Form State
  const [inputMode, setInputMode] = useState<'upload' | 'local'>('upload');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [detectedLocalPath, setDetectedLocalPath] = useState<string | null>(null);
  const [localPathInput, setLocalPathInput] = useState('');
  const [targetLanguage, setTargetLanguage] = useState('km');
  const [translationStyle, setTranslationStyle] = useState('natural');
  const [modelOptions, setModelOptions] = useState<DropdownOption[]>(DEFAULT_MODEL_OPTIONS);
  const [selectedModel, setSelectedModel] = useState('auto');
  const userPickedModelRef = useRef(false);
  const [batchSize, setBatchSize] = useState(25);
  const [videoMode, setVideoMode] = useState<'auto' | 'audio' | 'video'>('auto');
  const [audioChunkDurationSec, setAudioChunkDurationSec] = useState(150);
  const [movieContext, setMovieContext] = useState('');

  // Active Job State
  const [currentJob, setCurrentJob] = useState<TranslationJob | null>(null);
  const [selection,setSelection] = useState({seriesId:'',episodeId:''});
  const studioAlerts = useStudioNotifications();
  const prevJobStatusRef = useRef<{ id?: string; status?: string }>({});

  useEffect(() => {
    const prev = prevJobStatusRef.current;
    if (currentJob?.id && prev.id === currentJob.id && prev.status && prev.status !== currentJob.status) {
      if (currentJob.status === 'completed') {
        studioAlerts.notify(`done:${currentJob.id}`, 'Translation Completed', currentJob.fileName || currentJob.id);
      } else if (currentJob.status === 'error') {
        studioAlerts.notify(`fail:${currentJob.id}`, 'Translation Error', currentJob.message || currentJob.fileName || currentJob.id);
      }
    }
    prevJobStatusRef.current = { id: currentJob?.id, status: currentJob?.status };
  }, [currentJob?.id, currentJob?.status, currentJob?.fileName, currentJob?.message, studioAlerts]);

  const handleSaveGlossaryTerm = async (source: string, khmer: string) => {
    const activeSeriesId = currentJob?.seriesId || selection.seriesId;
    if (activeSeriesId) {
      const latest = await apiRequest<{ revision: number }>(`/api/jobs/series/${encodeURIComponent(activeSeriesId)}`);
      await apiRequest('/api/jobs/series', {
        method: 'POST',
        body: {
          id: activeSeriesId,
          revision: latest.revision,
          action: 'import',
          terms: [{ source, khmer, scope: 'series', category: 'Editor' }]
        }
      });
      return;
    }
    setMovieContext((prev) => {
      const line = `${source} -> ${khmer}`;
      return prev.includes(line) ? prev : prev.trim() ? `${prev.trim()}\n${line}` : line;
    });
  };
  const [cast,setCast] = useState<{id:string;chinese:string;khmer:string}[]>([]);
  const visibleId = useRef<string | undefined>(undefined);
  visibleId.current = currentJob?.id;
  // A picked file owns the workspace until its job is created or another job is opened.
  const pendingMedia = useRef<File | null>(null);
  const importSequence = useRef(0);
  const [startingJob, setStartingJob] = useState(false);
  useEffect(()=>{
    let active=true;
    setCast([]);
    if(currentJob?.seriesId) apiRequest('/api/jobs/series/'+currentJob.seriesId)
      .then(s=>{if(active)setCast(s.characters)}).catch(()=>{});
    return ()=>{active=false};
  },[currentJob?.seriesId,currentJob?.seriesRevision]);
  const [isTranslating, setIsTranslating] = useState(false);
  const [existingSrtInfo, setExistingSrtInfo] = useState<{
    srtPath: string;
    srtFileName: string;
    cueCount: number;
  } | null>(null);
  const [isLoadingSrt, setIsLoadingSrt] = useState(false);
  const srtFileInputRef = useRef<HTMLInputElement | null>(null);

  // Advanced Settings Toggle
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showActiveAdvanced, setShowActiveAdvanced] = useState(false);

  type Tone = 'info' | 'success' | 'warning' | 'error';
  type StatusLine = {
    id: number;
    message: string;
    variant: Tone;
    action?: { label: string; onClick: () => void };
  };
  const [messages, setMessages] = useState<StatusLine[]>([]);
  const messageId = useRef(0);
  const dismiss = (id: number) => setMessages(lines => lines.filter(line => line.id !== id));
  const reportStatus = (message: string, variant: Tone = 'info', action?: StatusLine['action']) => {
    const id = ++messageId.current;
    setMessages(lines => [...lines.slice(-3), {id, message, variant, action}]);
    if (!action && (variant === 'success' || variant === 'info')) {
      setTimeout(() => dismiss(id), 5000);
    }
  };
  const reportResult = (title: string, message: string, variant: Tone = 'info') =>
    reportStatus([title, message].filter(Boolean).join(' · '), variant);

  const refreshSync = useRef(false);
  const [timingReview, setTimingReview] = useState<{
    jobId: string; changes: string[]; report?:SyncReport; resolve: (apply: boolean) => void;
  } | null>(null);
  const reviewTiming = (jobId: string, changes: string[], report?:SyncReport) =>
    new Promise<boolean>(resolve => setTimingReview({jobId, changes, report, resolve}));
  useEffect(() => {
    if (!timingReview) return;
    if (currentJob?.id !== timingReview.jobId) {
      timingReview.resolve(false);
      setTimingReview(null);
    }
    return () => timingReview.resolve(false);
  }, [currentJob?.id, timingReview]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowClearConfirm(false);
        setTimingReview(null);
        setScreenshotModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Studio View: Subtitles vs Video Player vs Real-Time Debug Logs
  const [, setStudioView] = useState<'subtitles' | 'player'>('player');
  const [subtitleSearch, setSubtitleSearch] = useState('');

  // Video Player & Subtitle Sync State
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [activeCueIndex, setActiveCueIndex] = useState<number | null>(null);
  const [autoFollowCues, setAutoFollowCues] = useState(true);
  const [showBilingualOverlay, setShowBilingualOverlay] = useState(true);
  const [pinyinMode,setPinyinMode] = useState<'all'|'off'>('off');
  const showPinyin = pinyinMode !== 'off';
  useEffect(() => {
    try {
      const saved = localStorage.getItem('studio.showPinyin');
      if (saved === 'off' || saved === 'all') setPinyinMode(saved);
    } catch {}
  }, []);
  function choosePinyin(mode:typeof pinyinMode) {
    setPinyinMode(mode);
    if (mode === 'all') setShowBilingualOverlay(true);
    try { localStorage.setItem('studio.showPinyin',mode); } catch {}
  }
  const togglePinyin = () => choosePinyin(pinyinMode === 'all' ? 'off' : 'all');
  const [aligningVoice, setAligningVoice] = useState(false);
  const [timingOffsetMs, setTimingOffsetMs] = useState(0);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [polishingTranslation, setPolishingTranslation] = useState(false);
  const [isExportingVideo, setIsExportingVideo] = useState(false);
  const [exportProgress, setExportProgress] = useState<{ percent: number; message: string } | null>(null);
  const pendingAutoDownloadRef = useRef(false);
  const [showReelPanel, setShowReelPanel] = useState(false);
  const [showSettingsDrawer, setShowSettingsDrawer] = useState(false);
  const [showTimelineTools, setShowTimelineTools] = useState(false);
  const [isExportingReel, setIsExportingReel] = useState(false);
  const [reelStart, setReelStart] = useState('01:30');
  const [reelDuration, setReelDuration] = useState(75);
  const [reelBadge, setReelBadge] = useState('រឿងគំនូរជីវចលចិន • ភាគថ្មី');
  const [reelTitle, setReelTitle] = useState('ឈុតប្រយុទ្ធពិសេស!');
  const [reelSubtitle, setReelSubtitle] = useState('');
  const [reelCta, setReelCta] = useState('តាមដានទំព័រដើម្បីមើលភាគបន្ត!');
  const [reelOutputDir, setReelOutputDir] = useState('');
  const [splitPartCount, setSplitPartCount] = useState<1 | 3 | 4 | 5>(1);
  const [splitAspect, setSplitAspect] = useState<'9:16' | '16:9'>('9:16');
  const [isPickingFolder, setIsPickingFolder] = useState(false);
  const [reelBatchStatus, setReelBatchStatus] = useState<string | null>(null);
  const [reelCaption, setReelCaption] = useState('');
  const [isSuggestingReels, setIsSuggestingReels] = useState(false);
  const [smartReelClips, setSmartReelClips] = useState<
    Array<{ startSec: number; startTime: string; durationSec: number; badge: string; title: string; subtitle: string; reason: string }>
  >([]);

  const cueListRef = useRef<HTMLDivElement | null>(null);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [videoDurationSec, setVideoDurationSec] = useState(0);
  const [isVideoPlaying, setIsVideoPlaying] = useState(false);
  const [focusPreview, setFocusPreview] = useState(false);
  const [showMediaSidebar, setShowMediaSidebar] = useState(true);
  const [showHelpModal, setShowHelpModal] = useState(false);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [repairingTiming, setRepairingTiming] = useState(false);
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'error'>('saved');
  const [saveError, setSaveError] = useState<string | null>(null);
  const autosaveRef = useRef<SubtitleAutosaveController<SubtitleCue> | null>(null);
  if (!autosaveRef.current) {
    autosaveRef.current = new SubtitleAutosaveController<SubtitleCue>({
      debounceMs: 500,
      saveFn: (jobId, cues, revision) => jobsService.updateCues(jobId, cues, revision),
      onStatusChange: (status) => {
        setSaveState(status.state);
        setSaveError(status.error);
      }
    });
  }

  useEffect(()=>{
    if(currentJob?.id) autosaveRef.current?.resumeRevision(currentJob.id,currentJob.lastClientRevision || 0);
  },[currentJob?.id,currentJob?.lastClientRevision]);

  // Keep a local recovery copy while a page is leaving, without blocking navigation.
  const [draftBackup, setDraftBackup] = useState<string | null>(null);
  useEffect(() => {
    const key = 'studio:pending-subtitles';
    try { setDraftBackup(sessionStorage.getItem(key)); } catch {}
    const flushNow = () => {
      const controller = autosaveRef.current;
      const pending = controller?.unsavedSnapshots();
      if (!pending?.length) return;
      const backup = JSON.stringify(pending);
      try { sessionStorage.setItem(key, backup); } catch {}
      void controller.flush().then(() => {
        if (sessionStorage.getItem(key) === backup) sessionStorage.removeItem(key);
      }).catch(() => {
        setDraftBackup(backup);
      });
    };
    const visibility = () => {
      if (document.visibilityState === 'hidden') flushNow();
    };
    window.addEventListener('pagehide', flushNow);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('pagehide', flushNow);
      document.removeEventListener('visibilitychange', visibility);
      flushNow();
    };
  }, []);
  const [showWorkforcePanel, setShowWorkforcePanel] = useState(false);
  const [workforceSnapshot, setWorkforceSnapshot] = useState<WorkforceSnapshotData | null>(null);
  const [workforceBusy, setWorkforceBusy] = useState(false);

  const fetchWorkforceState = async () => {
    try {
      const data = await workforceService.getState();
      setWorkforceSnapshot(data);
      const wfTranslatorModel =
        data?.employees?.gemini_translator?.actualModel ||
        data?.modelConfig?.translatorModel ||
        null;
      if (!userPickedModelRef.current && wfTranslatorModel) {
        setSelectedModel(wfTranslatorModel);
      }
    } catch (_) {}
  };

  useEffect(() => {
    fetchWorkforceState();
  }, []);

  // ---------- Subtitle sync engine ----------
  // Latest values mirrored into refs so the animation-frame loop never reads stale state
  const cuesRef = useRef<SubtitleCue[]>([]);
  const activeIdxRef = useRef<number | null>(null);
  const stopFrames = useRef<(() => void) | null>(null);

  const lookup = useRef(buildCueIndex([]));
  const visibleKey = useRef('');
  const [visible,setVisible] = useState<number[]>([]);
  useEffect(() => {
    cuesRef.current = currentJob?.cues || [];
    lookup.current = buildCueIndex(cuesRef.current as StudioCue[]);
  }, [currentJob?.cues]);

  const syncTick = (frameSeconds?:number) => {
    const v = videoRef.current;
    if (!v) return;
    const indices = lookup.current((frameSeconds ?? v.currentTime)*1000);
    const key = indices.join(',');
    if (key!==visibleKey.current) {
      visibleKey.current=key;
      setVisible(indices);
    }
    const idx = indices.at(-1) ?? null;
    if (idx !== activeIdxRef.current) {
      activeIdxRef.current = idx;
      setActiveCueIndex(idx);
    }
  };

  const stopSyncLoop = () => {
    stopFrames.current?.();
    stopFrames.current = null;
  };
  const startSyncLoop = () => {
    stopSyncLoop();
    if (videoRef.current) stopFrames.current = followVideoFrames(videoRef.current, syncTick);
  };
  useEffect(() => () => stopSyncLoop(), []);

  // Re-sync instantly when cues update
  useEffect(() => {
    activeIdxRef.current = -2 as any;
    syncTick();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentJob?.cues]);

  const handleVideoPlay = () => {
    setIsVideoPlaying(true);
    syncTick();
    startSyncLoop();
  };
  const handleVideoPause = () => {
    setIsVideoPlaying(false);
    stopSyncLoop();
    if (videoRef.current) setCurrentTimeSec(videoRef.current.currentTime);
    syncTick();
  };
  const handleVideoSeeked = () => {
    activeIdxRef.current = -2 as any; // force refresh
    if (videoRef.current) setCurrentTimeSec(videoRef.current.currentTime || 0);
    syncTick();
  };
  const handleVideoTimeUpdate = () => {
    if (videoRef.current) setCurrentTimeSec(videoRef.current.currentTime || 0);
    if (!stopFrames.current) syncTick();
  };

  const handleSeekVideo = (sec: number) => {
    const clamped = Math.max(0, sec);
    setCurrentTimeSec(clamped);
    if (videoRef.current) {
      activeIdxRef.current = -2 as any;
      videoRef.current.currentTime = clamped;
      syncTick();
    }
  };

  // Spacebar Play/Pause shortcut when not editing text inputs
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || (e.target as HTMLElement)?.closest('.reel-drawer')) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target as HTMLElement | null)?.isContentEditable) {
        return;
      }
      if (!videoRef.current) return;
      e.preventDefault();
      if (videoRef.current.paused) {
        videoRef.current.play().catch(() => {});
      } else {
        videoRef.current.pause();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Jump video to specific cue timestamp
  const jumpToCue = (cue: SubtitleCue, _index?: number) => {
    if (cue.startMs !== undefined && videoRef.current) {
      activeIdxRef.current = -2 as any;
      videoRef.current.currentTime = cue.startMs / 1000 + 0.01;
      videoRef.current.play();
    }
    setStudioView('player');
  };

  // Keep the currently spoken subtitle visible in the list (paused while user edits text or turns off Follow)
  useEffect(() => {
    if (!autoFollowCues || activeCueIndex === null || !cueListRef.current) return;
    const list = cueListRef.current;
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    if (activeEl && list.contains(activeEl) && (activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'INPUT')) {
      return;
    }
    const el = list.querySelector(`[data-idx="${activeCueIndex}"]`) as HTMLElement | null;
    if (el) {
      const top = el.getBoundingClientRect().top - list.getBoundingClientRect().top;
      list.scrollTop += top - Math.max(0, (list.clientHeight - el.offsetHeight) / 2);
    }
  }, [activeCueIndex, autoFollowCues]);

  // WebSocket Connection to NestJS backend on :3456
  useEffect(() => {
    let ws: WebSocket | null = null;
    let reconnectTimeout: any = null;

    function connect() {
      const wsUrl = getWebSocketUrl();
      try {
        ws = new WebSocket(wsUrl);

        ws.onmessage = (event) => {
          try {
            const { type, payload } = JSON.parse(event.data);
            if (type === 'init') {
              if (payload.browser) setBrowserStatus(payload.browser);
              if (payload.workforce) setWorkforceSnapshot(payload.workforce);
              if (!pendingMedia.current && Array.isArray(payload.jobs) && payload.jobs.length > 0) {
                const activeOrLastJob = payload.jobs.find((j:any)=>j.id===visibleId.current) || payload.jobs.find((j: any) => j.status === 'running') || payload.jobs[0];
                if (activeOrLastJob && !autosaveRef.current?.hasPendingForJob(activeOrLastJob.id)) {
                  setCurrentJob(activeOrLastJob);
                  setIsTranslating(activeOrLastJob.status === 'running' || activeOrLastJob.status === 'starting');
                }
              }
            } else if (type === 'workforce_state_updated' && payload) {
              setWorkforceSnapshot(payload);
            } else if (
              type === 'employee_status_changed' ||
              type === 'employee_task_started' ||
              type === 'employee_progress' ||
              type === 'employee_task_completed' ||
              type === 'employee_task_failed' ||
              type === 'translation_batch_completed' ||
              type === 'review_batch_completed' ||
              type === 'timestamp_issue_found' ||
              type === 'qa_approval_updated'
            ) {
              fetchWorkforceState();
            } else if (type === 'browser_status') {
              if (!payload?.accountId || payload.accountId === 'acc_primary') {
                setBrowserStatus(payload);
              }
            } else if (type === 'models_updated') {
              if (Array.isArray(payload?.models) && payload.models.length > 0) {
                setModelOptions(payload.models);
              }
            } else if (type === 'job_cleared') {
              if (pendingMedia.current) return;
              autosaveRef.current?.reset();
              setCurrentJob(null);
              setIsTranslating(false);
              setActiveCueIndex(null);
              setSelectedFile(null);
              setLocalPathInput('');
              setDetectedLocalPath(null);
              setExistingSrtInfo(null);
              setIsExportingVideo(false);
              setExportProgress(null);
              pendingAutoDownloadRef.current = false;
            } else if (type === 'export_progress') {
              if (payload?.jobId && payload.jobId !== visibleId.current) return;
              if (payload?.status === 'ready') {
                setIsExportingVideo(false);
                setExportProgress(null);
                reportStatus('MP4 video with Khmer subtitles is ready!', 'success');
                if (pendingAutoDownloadRef.current && payload?.downloadUrl) {
                  pendingAutoDownloadRef.current = false;
                  triggerVideoAttachmentDownload(
                    payload.downloadUrl,
                    payload.fileName || 'video.km.mp4'
                  );
                }
              } else if (payload?.status === 'error') {
                setIsExportingVideo(false);
                setExportProgress(null);
                if (pendingAutoDownloadRef.current) {
                  pendingAutoDownloadRef.current = false;
                  reportResult('Export MP4 Failed', payload?.message || 'Export failed', 'error');
                }
              } else {
                setIsExportingVideo(true);
                setExportProgress({
                  percent: Number(payload?.percent) || 0,
                  message: payload?.message || 'Burning Khmer subtitles into MP4...'
                });
              }
            } else if (type === 'job_update') {
              if (pendingMedia.current || (visibleId.current && visibleId.current !== payload.id)) return;
              setCurrentJob((prev) => {
                if (!prev || prev.id === payload.id) {
                  // Protect in-progress local user edits from being overwritten by delayed WS job_update echoes
                  const keepLocalCues =
                    prev &&
                    prev.id === payload.id &&
                    payload.status !== 'running' &&
                    payload.status !== 'starting' &&
                    autosaveRef.current?.hasPendingForJob(payload.id);
                  return {
                    ...(prev || {}),
                    ...payload,
                    ...(keepLocalCues ? { cues: prev.cues } : {})
                  };
                }
                return prev;
              });
              if (payload.status === 'running' || payload.status === 'starting') {
                setIsTranslating(true);
              } else if (payload.status === 'completed' || payload.status === 'error' || payload.status === 'cancelled' || payload.status === 'paused') {
                setIsTranslating(false);
              }
            }
          } catch (_) {}
        };

        ws.onclose = () => {
          reconnectTimeout = setTimeout(connect, 2500);
        };
      } catch (_) {
        reconnectTimeout = setTimeout(connect, 3000);
      }
    }

    connect();

    // Check initial browser status & logs
    browserService
      .getStatus()
      .then((data) => setBrowserStatus(data))
      .catch(() => {});

    // Sync current active / completed jobs from backend
    jobsService
      .listJobs()
      .then((data) => {
        if (!pendingMedia.current && Array.isArray(data.jobs) && data.jobs.length > 0) {
          const activeOrLast = data.jobs.find((j:any)=>j.id===visibleId.current) || data.jobs.find((j: any) => j.status === 'running') || data.jobs[0];
          if (activeOrLast) {
            setCurrentJob(activeOrLast);
            setIsTranslating(activeOrLast.status === 'running' || activeOrLast.status === 'starting');
          }
        }
      })
      .catch(() => {});

    // Fetch dynamic Gemini models from live browser without overriding the Workforce Translator model
    // with the Reviewer account's active model (e.g. 4-neon).
    browserService
      .getModels()
      .then((data) => {
        if (Array.isArray(data?.models) && data.models.length > 0) {
          setModelOptions(data.models);
          if (!userPickedModelRef.current) {
            const autoOpt = data.models.find((m: any) => m.value === 'auto');
            if (autoOpt) {
              setSelectedModel((prev) => (prev && data.models.some((m: any) => m.value === prev) ? prev : autoOpt.value));
            }
          }
        }
      })
      .catch(() => {});


    return () => {
      if (ws) ws.close();
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
    };
  }, []);

  useEffect(() => {
    const fileName = currentJob?.fileName || selectedFile?.name || localPathInput.trim().split('/').pop();
    setExistingSrtInfo(null);
    if (!fileName || !/\.(mp4|mkv|mov|webm|avi|m4v|ts|mp3|wav|m4a)$/i.test(fileName)) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const data = await jobsService.findExistingSrt({fileName, targetLanguage});
        if (active && data?.found && data.srtPath) {
          setExistingSrtInfo({srtPath: data.srtPath, srtFileName: data.srtFileName, cueCount: Number(data.cueCount) || 0});
        }
      } catch { /* Existing subtitles are optional. */ }
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [localPathInput, currentJob?.fileName, selectedFile, targetLanguage]);

  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);

  const handleFileChange = async (file: File) => {
    if (startingJob || isLoadingSrt || editingStructure) {
      reportStatus('Wait for the current import or subtitle save to finish.', 'info');
      return;
    }
    const sequence = ++importSequence.current;
    try {
      await autosaveRef.current?.flush();
    } catch (err: any) {
      reportStatus(err.message || 'Save pending edits before switching media.', 'error');
      return;
    }
    if (sequence !== importSequence.current) return;
    pendingMedia.current = file;
    videoRef.current?.pause();
    setCurrentJob(null);
    setIsTranslating(false);
    setInputMode('upload');
    setSelectedFile(file);
    setLocalPathInput('');
    setDetectedLocalPath(null);
    setExistingSrtInfo(null);
    setShowReelPanel(false);
    setShowWorkforcePanel(false);
    setSmartReelClips([]);
    setReelCaption('');
    setSubtitleSearch('');
    setActiveCueIndex(null);
    setTimingOffsetMs(0);
    setCurrentTimeSec(0);
    setVideoDurationSec(0);
    setIsVideoPlaying(false);
    if (selection.episodeId && currentJob?.episodeId === selection.episodeId && currentJob.seriesId === selection.seriesId) setSelection(prev => ({...prev, episodeId:''}));
    const playable = /^(video|audio)\//.test(file.type) || /\.(mp4|mkv|mov|webm|avi|m4v|ts|mp3|wav|m4a)$/i.test(file.name);
    setPreviewUrl(playable ? URL.createObjectURL(file) : null);
    setMessages([]);
    reportStatus(file.name + ' selected.', 'info');
    try {
      const data = await jobsService.findLocal({ fileName: file.name, fileSize: file.size });
      if (pendingMedia.current === file && data.foundPath) setDetectedLocalPath(data.foundPath);
    } catch { /* Stream the selected file when local discovery is unavailable. */ }
  };

  // Launch browser (connect all configured Gemini & ChatGPT accounts, not only acc_primary)
  const handleLaunchBrowser = async () => {
    setBrowserStatus((prev) => ({ ...prev, status: 'launching', currentAction: 'Connecting all accounts...' }));
    try {
      const res = await accountsService.connectAll<{
        results?: {
          launched?: string[];
          alreadyConnected?: string[];
          skipped?: string[];
          failed?: Array<{ id: string; error: string }>;
        };
      }>();
      const status = await browserService.getStatus().catch(() => null);
      if (status) setBrowserStatus(status);
      const connectedCount =
        (res?.results?.launched?.length ?? 0) + (res?.results?.alreadyConnected?.length ?? 0);
      const failedCount = res?.results?.failed?.length ?? 0;
      if (failedCount > 0) {
        reportStatus(`Connected ${connectedCount} accounts (${failedCount} failed — check /accounts)`, 'warning');
      } else {
        reportStatus(
          connectedCount > 0 ? `Connected ${connectedCount} accounts` : 'Connected to Chrome accounts',
          'success'
        );
      }
    } catch (err: any) {
      reportResult('Browser Launch Failed', err.message || 'Could not launch Google Chrome.', 'error');
    }
  };

  // New Chat
  const handleNewChat = async () => {
    try {
      const data = await browserService.newChat();
      setBrowserStatus(data);
      reportStatus('Started a fresh Gemini chat', 'success');
    } catch (err: any) {
      reportResult('Reset Chat Failed', err.message || 'Could not reset Gemini chat.', 'error');
    }
  };

  // Switch Translator Model (kept in sync with /workforce)
  const handleModelChange = async (newModel: string) => {
    userPickedModelRef.current = true;
    setSelectedModel(newModel);
    try {
      await workforceService.updateConfig({ translatorModel: newModel });
    } catch (_) {}
  };

  const handleSyncJobs = async () => {
    try {
      await autosaveRef.current?.flush();
      const [data, modelsData] = await Promise.all([
        jobsService.listJobs(),
        browserService.getModels(true).catch(()=>({models:[]}))
      ]);
      if (!pendingMedia.current && Array.isArray(data.jobs) && data.jobs.length > 0) {
        const activeOrLast = data.jobs.find((j:any)=>j.id===visibleId.current) || data.jobs.find((j: any) => j.status === 'running') || data.jobs[0];
        if (activeOrLast) {
          setCurrentJob(activeOrLast);
          setIsTranslating(activeOrLast.status === 'running' || activeOrLast.status === 'starting');
        }
      }
      if (Array.isArray(modelsData?.models) && modelsData.models.length > 0) {
        setModelOptions(modelsData.models);
      }
      reportStatus('Synced latest subtitles from server', 'info');
    } catch (_) {
      reportStatus('Could not sync with server', 'error');
    }
  };

  // Archive all active jobs on the backend and reset Studio to clean state
  const handleClearAllJobs = async () => {
    try {
      await autosaveRef.current?.flush();
      await jobsService.clearAllJobs();
    } catch (error:any) {
      reportResult('Could not archive jobs',error.message,'error');
      return;
    }
    cuesRef.current = [];
    activeIdxRef.current = null;
    setCurrentJob(null);
    setIsTranslating(false);
    setActiveCueIndex(null);
    setSelectedFile(null);
    setDetectedLocalPath(null);
    setLocalPathInput('');
    setExistingSrtInfo(null);
    setTimingOffsetMs(0);
    setIsExportingVideo(false);
    setExportProgress(null);
    pendingAutoDownloadRef.current = false;
    pendingMedia.current = null;
    importSequence.current++;
    setPreviewUrl(null);
    reportStatus('Archived all jobs', 'success');
  };

  // Live Screenshot Peek
  const handlePeekScreenshot = async () => {
    try {
      const data = await browserService.getScreenshot();
      if (data?.image) {
        setScreenshotSrc(data.image);
        setScreenshotModalOpen(true);
      } else {
        reportResult(
          'Browser Not Ready',
          'Gemini Chrome is not open yet. Click Connect Gemini in the top bar first.',
          'warning'
        );
      }
    } catch (err: any) {
      reportResult('Screenshot Failed', err.message || 'Could not capture Gemini browser tab.', 'error');
    }
  };

  const restartExistingJobOrLocalFallback = async (job: TranslationJob) => {
    const payload = {
      ...(selection.seriesId ? selection : {}),
      targetLanguage,
      translationStyle,
      model: selectedModel,
      batchSize,
      videoMode,
      audioChunkDurationSec,
      movieContext
    };
    try {
      return await jobsService.restartJob(job.id, payload);
    } catch (err: any) {
      if (!(err instanceof ApiError) || err.status !== 404) throw err;
    }

    // Fallback for an already-running backend instance before server restart: resolve local path by fileName
    const findData = await jobsService.findLocal({ fileName: job.fileName }).catch(() => ({}));
    if (findData?.foundPath) {
      return await jobsService.startLocalPath({ filePath: findData.foundPath, ...payload });
    }
    throw new Error(
      'Please restart the backend server (`npm run dev`) to enable restarting loaded jobs, or click Switch movie to pick the file again.'
    );
  };

  const ensureVideoFilePathForSrt = async (): Promise<{
    jobId?: string;
    filePath?: string;
    fileName?: string;
  }> => {
    if (currentJob?.id && currentJob.inputType === 'video') {
      return { jobId: currentJob.id };
    }
    const localPath = detectedLocalPath || localPathInput.trim();
    if (localPath) {
      return { filePath: localPath, fileName: selectedFile?.name };
    }
    if (selectedFile) {
      const backendPort = getDirectBackendUrl();
      const upRes = await fetch(
        `${backendPort}/api/jobs/upload-video-only?fileName=${encodeURIComponent(selectedFile.name)}`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: selectedFile
        }
      );
      const upData = await parseJsonSafely<{ filePath: string; fileName: string }>(
        upRes,
        'Failed to upload video file'
      );
      return { filePath: upData.filePath, fileName: selectedFile.name || upData.fileName };
    }
    throw new Error('Please select or enter a video file first.');
  };

  const handleLoadSrt = async (opts: { srtPath?: string; srtContent?: string; label?: string }) => {
    if (isLoadingSrt || jobRunning) return;
    try {
      await autosaveRef.current?.flush();
    } catch (flushErr: any) {
      reportResult(
        'Unsaved Subtitle Changes',
        flushErr?.message || 'Previous subtitle edits could not be saved. Click Retry before switching jobs.',
        'error'
      );
      return;
    }
    setIsLoadingSrt(true);
    try {
      const videoTarget = await ensureVideoFilePathForSrt();
      const data = await jobsService.loadWithSrt({
        ...videoTarget, ...selection,
        srtPath: opts.srtPath,
        srtContent: opts.srtContent,
        targetLanguage,
        translationStyle
      });
      pendingMedia.current = null;
      visibleId.current = data.jobId;
      setCurrentJob({
        ...selection, id: data.jobId,
        fileName: data.fileName,
        inputType: data.inputType,
        targetLanguage,
        status: data.status || 'completed',
        percent: 100,
        message: `Loaded ${data.cues?.length || 0} subtitles — ready to export!`,
        cues: data.cues || [],
        outputs: data.outputs,
        episodeGlossary: data.episodeGlossary
      });
      setActiveCueIndex(null);
      setIsTranslating(false);
      reportStatus(
        `Loaded ${data.cues?.length || 0} subtitles from ${opts.label || 'SRT'} — ready to export!`,
        'success'
      );
    } catch (err: any) {
      reportResult('Load SRT Failed', err.message || 'Could not load SRT onto this video.', 'error');
    } finally {
      setIsLoadingSrt(false);
    }
  };

  const handleSrtFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const srtContent = await file.text();
      await handleLoadSrt({ srtContent, label: file.name });
    } catch (err: any) {
      reportResult('Read SRT Failed', err.message || 'Could not read the selected SRT file.', 'error');
    }
  };

  // Start Translation Job
  const handleStartTranslate = async () => {
    try {
      await autosaveRef.current?.flush();
    } catch (flushErr: any) {
      reportResult(
        'Unsaved Subtitle Changes',
        flushErr?.message || 'Previous subtitle edits could not be saved. Click Retry before starting a new job.',
        'error'
      );
      return;
    }
    try {
      setStartingJob(true);
      setIsTranslating(true);
      let data: any;

      if (inputMode === 'upload') {
        if (!selectedFile) {
          if (currentJob?.id) {
            data = await restartExistingJobOrLocalFallback(currentJob);
          } else {
            reportResult('No File Selected', 'Please select or drop a movie or subtitle file first.', 'warning');
            setIsTranslating(false);
            return;
          }
        } else if (detectedLocalPath) {
          data = await jobsService.startLocalPath({
            filePath: detectedLocalPath,
            ...selection, targetLanguage,
            translationStyle,
            model: selectedModel,
            batchSize,
            videoMode,
            audioChunkDurationSec,
            movieContext
          });
        } else {
          const query = new URLSearchParams({
            fileName: selectedFile.name,
            ...selection, targetLanguage,
            translationStyle,
            model: selectedModel,
            batchSize: String(batchSize),
            videoMode,
            audioChunkDurationSec: String(audioChunkDurationSec),
            movieContext
          });

          // Upload directly to backend port 3456 to bypass Next.js rewrite proxy memory limits on multi-GB files
          const backendPort = getDirectBackendUrl();

          const res = await fetch(`${backendPort}/api/jobs/upload-stream?${query.toString()}`, {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: selectedFile
          });
          data = await parseJsonSafely(res, 'Failed to start translation job');
        }
      } else {
        const p = localPathInput.trim();
        if (!p) {
          if (currentJob?.id) {
            data = await restartExistingJobOrLocalFallback(currentJob);
          } else {
            reportResult('Path Required', 'Please enter the full file path on your Mac.', 'warning');
            setIsTranslating(false);
            return;
          }
        } else {
          data = await jobsService.startLocalPath({
            filePath: p,
            ...selection, targetLanguage,
            translationStyle,
            model: selectedModel,
            batchSize,
            videoMode,
            audioChunkDurationSec,
            movieContext
          });
        }
      }

      pendingMedia.current = null;
      visibleId.current = data.jobId;
      setCurrentJob({
        ...selection, id: data.jobId,
        fileName: data.fileName,
        inputType: data.inputType,
        targetLanguage,
        status: 'running',
        percent: 0,
        message: 'Initializing Gemini Browser controller...',
        cues: []
      });
      const started = await jobsService.getJob(data.jobId);
      setCurrentJob(prev => prev?.id === data.jobId ? started : prev);
      setIsTranslating(started.status==='running');
      reportStatus('Translation job started', 'success');
    } catch (err: any) {
      reportResult('Translation Error', err.message || 'Could not start translation job.', 'error');
      setIsTranslating(false);
    } finally {
      setStartingJob(false);
    }
  };

  // Cancel Job
  const handleCancelJob = async () => {
    if (!currentJob) return;
    try {
      await jobsService.cancelJob(currentJob.id);
      setIsTranslating(false);
    } catch (_) {}
  };

  const triggerVideoAttachmentDownload = (relativePath: string, fileName: string) => {
    const directOrigin =
      process.env.NEXT_PUBLIC_BACKEND_URL ||
      (typeof window !== 'undefined'
        ? `${window.location.protocol}//${window.location.hostname}:3456`
        : 'http://localhost:3456');
    const href = relativePath.startsWith('http') ? relativePath : `${directOrigin}${relativePath}`;
    const a = document.createElement('a');
    a.href = href;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  // Export & download MP4 with burned-in Khmer subtitles (async background encode + direct attachment download)
  const handleMuxVideo = async (format: 'mp4' | 'mkv' = 'mp4', captionStyle='bold', voiceover=false) => {
    if (!currentJob || isExportingVideo) return;
    setIsExportingVideo(true);
    pendingAutoDownloadRef.current = true;
    const isMkv = format === 'mkv';
    setExportProgress({
      percent: 2,
      message: isMkv ? 'Muxing Khmer soft subtitles into MKV...' : 'Preparing Khmer subtitles for MP4...'
    });
    try {
      await autosaveRef.current?.flush();
      const data = await jobsService.muxVideo<{
        ok?: boolean;
        status?: 'ready' | 'processing';
        downloadUrl?: string;
        muxedVideoUrl?: string;
        fileName?: string;
      }>(currentJob.id, {
        format,
        burnSubtitles: !isMkv,
        captionStyle, voiceover,
        coverHardsubs: false,
        async: true
      });

      const relUrl = data.downloadUrl || data.muxedVideoUrl;
      const dlName = data.fileName || `${currentJob.fileName}.mp4`;

      if (data.status === 'ready' && relUrl) {
        pendingAutoDownloadRef.current = false;
        setIsExportingVideo(false);
        setExportProgress(null);
        triggerVideoAttachmentDownload(relUrl, dlName);
        return;
      }

      // Fallback status poll in case WebSocket misses the completion event
      const startedJobId = currentJob.id;
      const pollTimer = setInterval(async () => {
        if (!pendingAutoDownloadRef.current) {
          clearInterval(pollTimer);
          return;
        }
        try {
          const jdata = await jobsService.getJob(startedJobId);
          const st = jdata?.exportState;
          if (!st) return;
          if (st.status === 'ready' && (st.downloadUrl || relUrl)) {
            clearInterval(pollTimer);
            if (pendingAutoDownloadRef.current) {
              pendingAutoDownloadRef.current = false;
              setIsExportingVideo(false);
              setExportProgress(null);
              triggerVideoAttachmentDownload(st.downloadUrl || relUrl!, st.fileName || dlName);
            }
          } else if (st.status === 'error') {
            clearInterval(pollTimer);
            if (pendingAutoDownloadRef.current) {
              pendingAutoDownloadRef.current = false;
              setIsExportingVideo(false);
              setExportProgress(null);
              reportResult('Export MP4 Failed', st.message || 'Export failed', 'error');
            }
          }
        } catch (_) {}
      }, 3000);
    } catch (err: any) {
      pendingAutoDownloadRef.current = false;
      setIsExportingVideo(false);
      setExportProgress(null);
      reportResult('Export MP4 Failed', err.message || String(err), 'error');
    }
  };

  const [retranslatingIndex, setRetranslatingIndex] = useState<number | null>(null);

  const parseClockToSec = (str: string) => {
    const parts = String(str || '0').trim().split(':').map((p) => parseFloat(p) || 0);
    if (parts.length === 3) return Math.max(0, parts[0] * 3600 + parts[1] * 60 + parts[2]);
    if (parts.length === 2) return Math.max(0, parts[0] * 60 + parts[1]);
    return Math.max(0, parts[0] || 0);
  };

  const formatSecToClock = (sec: number) => {
    const s = Math.max(0, Math.floor(sec));
    const mm = String(Math.floor(s / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    return `${mm}:${ss}`;
  };

  const applySmartClip = (clip: { startSec: number; startTime: string; durationSec: number; badge: string; title: string; subtitle: string }) => {
    setReelStart(clip.startTime);
    setReelDuration(clip.durationSec);
    setReelTitle(clip.title);
    setReelBadge(clip.badge);
    setReelSubtitle(clip.subtitle);
    if (videoRef.current && Number.isFinite(clip.startSec)) {
      videoRef.current.currentTime = clip.startSec;
    }
  };

  const buildLocalSmartClips = () => {
    const fname = currentJob?.fileName || selectedFile?.name || '';
    const epMatch = fname.match(/(?:episode|ep\.?|ភាគ)\s*0*(\d{1,4})/i);
    const kmDigits = ['០', '១', '២', '៣', '៤', '៥', '៦', '៧', '៨', '៩'];
    const epNum = epMatch ? epMatch[1] : '';
    const epKm = epNum ? epNum.replace(/\d/g, (d) => kmDigits[Number(d)] || d) : '';
    const badge = epKm ? `រឿងគំនូរជីវចលចិន • ភាគ ${epKm}` : 'រឿងគំនូរជីវចលចិន • ភាគថ្មី';
    const subtitle = '';

    const dur = videoRef.current?.duration || Math.ceil(((cues[cues.length - 1]?.endMs || 600000) / 1000) + 10);
    const minStart = Math.min(90, Math.floor(dur * 0.1));
    const maxStart = Math.max(minStart + 10, dur - 95);
    const dramaticRe = /[!！?？]|ស្លាប់|សម្លាប់|កំទេច|បិសាច|ប្រយុទ្ធ|ថាមពល|អមតៈ|វ៉ាងលីន|ឈាម|រន្ទះ|មហា|បំបែក/;

    const candidates: Array<{ startSec: number; score: number; list: SubtitleCue[] }> = [];
    for (let s = minStart; s <= maxStart; s += 20) {
      const inWin = cues.filter((c) => (c.startMs ?? 0) >= s * 1000 && (c.startMs ?? 0) < (s + 70) * 1000);
      if (inWin.length < 2) continue;
      let score = inWin.length * 2;
      for (const c of inWin) {
        if (dramaticRe.test(`${c.translatedText || ''} ${c.text || ''}`)) score += 4;
      }
      if (s > dur * 0.45 && s < dur * 0.85) score += 6;
      candidates.push({ startSec: s, score, list: inWin });
    }
    candidates.sort((a, b) => b.score - a.score);
    const picked: Array<{ startSec: number; startTime: string; durationSec: number; badge: string; title: string; subtitle: string; reason: string }> = [];
    for (const cand of candidates) {
      if (picked.some((p) => Math.abs(p.startSec - cand.startSec) < 90)) continue;
      const firstSec = Math.max(0, Math.floor((cand.list[0].startMs ?? cand.startSec * 1000) / 1000));
      const hook = (cand.list.find((c) => /[!！]/.test(c.translatedText || ''))?.translatedText || cand.list[0]?.translatedText || 'ឈុតប្រយុទ្ធពិសេស!').trim();
      picked.push({
        startSec: firstSec,
        startTime: formatSecToClock(firstSec),
        durationSec: 70,
        badge,
        title: hook.length > 30 ? `${hook.slice(0, 28)}…` : hook,
        subtitle,
        reason: `High-action moment (${cand.list.length} lines)`
      });
      if (picked.length >= 3) break;
    }
    return picked.sort((a, b) => a.startSec - b.startSec);
  };

  const handleSuggestSmartReels = async () => {
    if (!currentJob || isSuggestingReels) return;
    setIsSuggestingReels(true);
    try {
      const backendDirect = getDirectBackendUrl();
      const res = await fetch(`${backendDirect}/api/jobs/${currentJob.id}/suggest-reels`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: selectedModel })
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.clips) && data.clips.length > 0) {
          setSmartReelClips(data.clips);
          applySmartClip(data.clips[0]);
          return;
        }
      }
      // Instant client-side fallback if backend hasn't been restarted yet
      const localClips = buildLocalSmartClips();
      if (localClips.length > 0) {
        setSmartReelClips(localClips);
        applySmartClip(localClips[0]);
      }
    } catch (_) {
      const localClips = buildLocalSmartClips();
      if (localClips.length > 0) {
        setSmartReelClips(localClips);
        applySmartClip(localClips[0]);
      }
    } finally {
      setIsSuggestingReels(false);
    }
  };

  const openReelPanel = () => {
    const nextOpen = !showReelPanel;
    if (nextOpen) {
      const dur = videoRef.current?.duration || 0;
      const curSec = Math.floor(videoRef.current?.currentTime || 0);
      const chosenSec = curSec > 0 && curSec < dur ? curSec : Math.min(90, Math.floor(dur * 0.15));
      const chosenClock = formatSecToClock(chosenSec);
      setReelStart(chosenClock);
      videoRef.current?.pause();
      // Auto-fill episode badge & subtitle from filename
      const fname = currentJob?.fileName || selectedFile?.name || '';
      const epMatch = fname.match(/(?:episode|ep\.?|ភាគ)\s*0*(\d{1,4})/i);
      if (epMatch) {
        const kmDigits = ['០', '១', '២', '៣', '៤', '៥', '៦', '៧', '៨', '៩'];
        const epKm = epMatch[1].replace(/\d/g, (d) => kmDigits[Number(d)] || d);
        setReelBadge(`រឿងគំនូរជីវចលចិន • ភាគ ${epKm}`);
      }
    }
    setShowReelPanel(nextOpen);
  };

  useEffect(() => {
    try {
      const savedDir = localStorage.getItem('studio_reel_output_dir');
      if (savedDir) setReelOutputDir(savedDir);
    } catch (_) {}
  }, []);

  const handlePickReelFolder = async () => {
    if (isPickingFolder) return;
    setIsPickingFolder(true);
    try {
      const backendDirect = getDirectBackendUrl();
      const res = await fetch(`${backendDirect}/api/jobs/pick-folder`, { method: 'POST', credentials: 'include' });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        reportResult(
          'Restart Backend Needed',
          res.status === 404
            ? 'Please restart npm run dev once so the new Finder folder picker route is active.'
            : data?.message || `Folder picker failed (${res.status})`,
          'warning'
        );
        return;
      }
      if (data?.folderPath) {
        setReelOutputDir(data.folderPath);
        try { localStorage.setItem('studio_reel_output_dir', data.folderPath); } catch (_) {}
      }
    } catch (err: any) {
      reportResult('Folder Picker Unavailable', err?.message || 'You can also type or paste any folder path directly.', 'warning');
    } finally {
      setIsPickingFolder(false);
    }
  };

  const handleExportReel = async () => {
    if (!currentJob || isExportingReel) return;
    setIsExportingReel(true);
    setExportProgress({ percent: 5, message: 'Exporting 9:16 Facebook Reel...' });
    try {
      const backendDirect = getDirectBackendUrl();
      const res = await fetch(`${backendDirect}/api/jobs/${currentJob.id}/export-reel`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          startTime: reelStart,
          durationSec: Number(reelDuration) || 75,
          badge: reelBadge,
          title: reelTitle,
          subtitle: reelSubtitle,
          cta: reelCta,
          voiceover: false,
          outputDir: reelOutputDir.trim() || undefined
        })
      });
      const data = await parseJsonSafely<{
        ok?: boolean;
        fileName?: string;
        outputPath?: string;
        downloadUrl?: string;
        reelUrl?: string;
        caption?: string;
      }>(res, 'Exporting 9:16 Reel failed');
      if (data.caption) setReelCaption(data.caption);
      const dlUrl = data.downloadUrl || data.reelUrl;
      if (dlUrl && !reelOutputDir.trim()) {
        triggerVideoAttachmentDownload(dlUrl, data.fileName || 'reel_9x16.mp4');
      }
      reportResult(
        '9:16 Reel Ready',
        data.outputPath
          ? `Saved to: ${data.outputPath}`
          : `Exported ${data.fileName || 'Reel 9:16'}! Caption is ready to copy.`,
        'success'
      );
    } catch (err: any) {
      reportResult('Export 9:16 Reel Failed', err?.message || String(err), 'error');
    } finally {
      setIsExportingReel(false);
      setExportProgress(null);
    }
  };

  const handleExportAllSmartReels = async () => {
    if (!currentJob || isExportingReel || smartReelClips.length === 0) return;
    setIsExportingReel(true);
    const backendDirect = getDirectBackendUrl();
    let exportedCount = 0;
    try {
      for (let i = 0; i < smartReelClips.length; i++) {
        const clip = smartReelClips[i];
        setReelBatchStatus(`Exporting Clip ${i + 1}/${smartReelClips.length}…`);
        setExportProgress({
          percent: Math.round(((i + 0.2) / smartReelClips.length) * 100),
          message: `Exporting Reel ${i + 1}/${smartReelClips.length} (${clip.startTime})...`
        });
        const res = await fetch(`${backendDirect}/api/jobs/${currentJob.id}/export-reel`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            startTime: clip.startTime,
            durationSec: clip.durationSec,
            badge: clip.badge,
            title: clip.title,
            subtitle: clip.subtitle,
            cta: reelCta,
            voiceover: false,
            outputDir: reelOutputDir.trim() || undefined
          })
        });
        const data = await parseJsonSafely<{ fileName?: string; outputPath?: string; downloadUrl?: string; reelUrl?: string; caption?: string }>(
          res,
          `Exporting Clip ${i + 1} failed`
        );
        if (data.caption) setReelCaption(data.caption);
        const dlUrl = data.downloadUrl || data.reelUrl;
        if (dlUrl && !reelOutputDir.trim()) {
          triggerVideoAttachmentDownload(dlUrl, data.fileName || `reel_clip_${i + 1}_9x16.mp4`);
        }
        exportedCount++;
        await new Promise((r) => setTimeout(r, 600));
      }
      reportResult('All Reels Ready', `Exported & downloaded ${exportedCount} vertical 9:16 Reels!`, 'success');
    } catch (err: any) {
      reportResult('Batch Reel Export Failed', err?.message || String(err), 'error');
    } finally {
      setReelBatchStatus(null);
      setIsExportingReel(false);
      setExportProgress(null);
    }
  };

  const [splitCheck, setSplitCheck] = useState<ExportCheck | null>(null);
  const [checkRevision, setCheckRevision] = useState(0);
  const splitJobId = showReelPanel ? currentJob?.id : undefined;
  const reviewRunning = workforceBusy || workforceSnapshot?.jobs?.[splitJobId || '']?.approvalStatus === 'in_progress';
  const checkSplit = async (id: string) => {
    const path = '/api/workforce/jobs/' + encodeURIComponent(id) + '/export-check';
    try {
      return await apiRequest<ExportCheck>(path, {cache: 'no-store'});
    } catch (err) {
      // Older servers enforce QA on export-parts but lack the preview route.
      if (err instanceof ApiError && err.status === 404 && err.message === 'Cannot GET ' + path) return null;
      throw err;
    }
  };
  useEffect(() => {
    setSplitCheck(null);
    if (!splitJobId || reviewRunning) return;
    let active = true;
    const timer = setTimeout(() => {
      checkSplit(splitJobId).then(result => {
        if (active) setSplitCheck(result);
      }).catch(() => { /* The export endpoint always enforces the same gate. */ });
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [splitJobId, currentJob?.cuesVersion, reviewRunning, checkRevision]);
  const blocked = splitCheck && splitCheck.jobId === splitJobId && !splitCheck.allowed ? splitCheck : null;
  const reviewCount = new Set([...(blocked?.failed || []), ...(blocked?.changed || [])]).size;

  const handleSplitEpisodeParts = async () => {
    if (!currentJob || isExportingReel) return;
    setIsExportingReel(true);
    setReelBatchStatus(splitPartCount === 1 ? 'Exporting full video…' : `Splitting EP into ${splitPartCount} parts…`);
    setExportProgress({
      percent: 4,
      message:
        splitPartCount === 1
          ? `Exporting full episode as 1 video (${splitAspect})...`
          : `Splitting episode into ${splitPartCount} sequential parts (${splitAspect})...`
    });
    try {
      await autosaveRef.current?.flush();
      const check = await checkSplit(currentJob.id);
      setSplitCheck(check);
      if (check && !check.allowed) {
        reportStatus('Resolve the review items under Split Episode before exporting.', 'error');
        return;
      }
      const backendDirect = getDirectBackendUrl();
      const res = await fetch(`${backendDirect}/api/jobs/${currentJob.id}/export-parts`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          partCount: splitPartCount,
          aspect: splitAspect,
          badge: reelBadge,
          title: reelTitle,
          subtitle: reelSubtitle,
          cta: reelCta,
          voiceover: false,
          outputDir: reelOutputDir.trim() || undefined
        })
      });
      const data = await parseJsonSafely<{
        ok?: boolean;
        partCount?: number;
        outputDir?: string;
        parts?: Array<{ partIndex: number; totalParts: number; durationSec: number; fileName: string; outputPath: string; downloadUrl?: string }>;
      }>(res, 'Splitting episode into parts failed');

      const parts = Array.isArray(data.parts) ? data.parts : [];
      if (!reelOutputDir.trim()) {
        for (const p of parts) {
          if (p.downloadUrl) {
            triggerVideoAttachmentDownload(p.downloadUrl, p.fileName);
            await new Promise((r) => setTimeout(r, 450));
          }
        }
      }
      const listSummary = parts.map((p) => `• Part ${p.partIndex}/${p.totalParts} (${Math.round(p.durationSec)}s): ${p.fileName}`).join('\n');
      reportResult(
        `Split EP into ${parts.length} Parts Ready!`,
        `${data.outputDir ? `Saved to: ${data.outputDir}\n` : ''}${listSummary}`,
        'success'
      );
    } catch (err: any) {
      setCheckRevision(n => n + 1);
      reportResult('Episode Split Failed', err?.message || String(err), 'error');
    } finally {
      setReelBatchStatus(null);
      setIsExportingReel(false);
      setExportProgress(null);
    }
  };

  // Update cue translated text inline (debounced + monotonic revision autosave)
  const handleCueChange = (index: number, newTranslated: string, expected?: {jobId:string; cue:SubtitleCue}) => {
    setCurrentJob((prev) => {
      if (!prev || !prev.cues || index < 0 || index >= prev.cues.length) return prev;
      const latest = prev.cues[index] as StudioCue;
      if (latest.locked || latest.humanApproved) return prev;
      if (expected && (prev.id !== expected.jobId ||
        latest.index !== expected.cue.index || latest.text !== expected.cue.text ||
        latest.translatedText !== expected.cue.translatedText)) return prev;
      const updated = [...prev.cues];
      updated[index] = { ...updated[index], translatedText: newTranslated };
      cuesRef.current = updated;
      if (prev.id) {
        autosaveRef.current?.scheduleSave(prev.id, updated);
      }
      return { ...prev, cues: updated };
    });
  };

  const [editingStructure, setEditingStructure] = useState(false);
  const structureBusy = useRef(false);
  const selectedJobId = useRef(currentJob?.id);
  useEffect(() => { selectedJobId.current = currentJob?.id; }, [currentJob?.id]);
  const timingBusy = editingStructure || currentJob?.status !== 'completed' || aligningVoice || repairingTiming ||
    polishingTranslation || currentJob?.phase === 'polishing_khmer' ||
    workforceSnapshot?.jobs?.[currentJob?.id || '']?.approvalStatus === 'in_progress';

  const handleTimelineTiming = (idx: number, window: {startMs:number;endMs:number}) => {
    const cue = currentJob?.cues?.[idx];
    if (timingBusy || !cue || (cue as StudioCue).locked || (cue as StudioCue).humanApproved) return;
    const updated = [...currentJob.cues];
    updated[idx] = {
      ...cue, ...window,
      startTime: formatMsToSrtShort(window.startMs),
      endTime: formatMsToSrtShort(window.endMs)
    };
    cuesRef.current = updated;
    setCurrentJob({ ...currentJob, cues: updated });
    videoRef.current?.pause();
    handleSeekVideo((window.startMs + 1) / 1000);
    setActiveCueIndex(idx);
    autosaveRef.current?.scheduleSave(currentJob.id, updated);
    void autosaveRef.current?.flush().catch(() => {});
  };

  const handleCueTimestampChange = (index: number, field: 'start' | 'end', newMs: number) => {
    setCurrentJob((prev) => {
      if (!prev || !prev.cues || index < 0 || index >= prev.cues.length) return prev;
      const updated = [...prev.cues];
      const target = { ...updated[index] };
      if (field === 'start') {
        target.startMs = Math.max(0, newMs);
        if ((target.endMs ?? 0) <= target.startMs) {
          target.endMs = target.startMs + 400;
        }
      } else {
        target.endMs = Math.max((target.startMs ?? 0) + 200, newMs);
      }
      target.startTime = formatMsToSrtShort(target.startMs ?? 0);
      target.endTime = formatMsToSrtShort(target.endMs ?? 400);
      updated[index] = target;
      cuesRef.current = updated;
      if (prev.id) {
        autosaveRef.current?.scheduleSave(prev.id, updated);
        // Timestamp inputs only fire onBlur, so flush immediately after scheduling
        void autosaveRef.current?.flush().catch(() => {});
      }
      return { ...prev, cues: updated };
    });
  };

  const handleWorkforceVerify = async () => {
    setWorkforceBusy(true);
    try {
      await workforceService.verifyModels({ refresh: true });
      await fetchWorkforceState();
    } catch (err: any) {
      reportResult('Model Verification Failed', err?.message || 'Could not verify models', 'error');
    } finally {
      setWorkforceBusy(false);
    }
  };

  const handleWorkforceConfig = async (cfg: { translatorModel?: string; reviewerModel?: string; explicitFallbackModel?: string | null }) => {
    setWorkforceBusy(true);
    try {
      await workforceService.updateConfig(cfg);
      await handleWorkforceVerify();
    } catch (err: any) {
      reportResult('Config Update Failed', err?.message || 'Could not update model config', 'error');
    } finally {
      setWorkforceBusy(false);
    }
  };

  const handleWorkforceAction = async (endpoint: string, body?: any) => {
    if (!currentJob?.id) return;
    setWorkforceBusy(true);
    try {
      await autosaveRef.current?.flush();
      await workforceService.runJobAction(currentJob.id, endpoint, body || {});
      await fetchWorkforceState();
      await handleSyncJobs();
    } catch (err: any) {
      reportResult('AI Workforce Error', err?.message || 'Workforce request failed', 'error');
    } finally {
      setWorkforceBusy(false);
    }
  };

  const openSaved = async (id:string) => {
    await autosaveRef.current?.flush();
    const next = await jobsService.getJob(id);
    pendingMedia.current = null;
    importSequence.current++;
    setPreviewUrl(null);
    setSelectedFile(null);
    setLocalPathInput('');
    setDetectedLocalPath(null);
    setActiveCueIndex(null);
    setCurrentJob(next);
    setIsTranslating(next.status==='running');
  };

  const controlJob = async (action:string) => {
    if (!currentJob) return;
    try {
      await apiRequest('/api/jobs/'+currentJob.id+'/'+action,{method:'POST'});
      await openSaved(currentJob.id);
    } catch(e:any) {reportResult('Job control',e.message,'error')}
  };

  const reviewCue = async (cue:StudioCue,action:string,details:Record<string,unknown>={}) => {
    if (!currentJob) return;
    try {
      await autosaveRef.current?.flush();
      const saved = await jobsService.getJob(currentJob.id);
      const latest = saved.cues.find((c:any)=>c.index===cue.index);
      if(!latest || latest.translatedText!==cue.translatedText || latest.text!==cue.text)
        throw new Error('This line changed. Sync the latest version before reviewing.');
      const next = await apiRequest('/api/jobs/'+currentJob.id+'/cues/'+cue.index+'/review',{
        method:'POST',body:{version:saved.cuesVersion,action,...details}
      });
      setCurrentJob(prev=>prev?.id===next.id?next:prev);
    } catch(e:any) {reportResult('Subtitle review',e.message,'error')}
  };

  const downloadRelease = async (format:string) => {
    if(!currentJob) return;
    try {
      await autosaveRef.current?.flush();
      const draft = format === 'draft-srt';
      const route = draft ? '/export-srt?mode=draft' : format === 'srt' ? '/export-srt?mode=final' : '/release/'+format;
      const url = '/api/jobs/'+currentJob.id+route;
      const response = await fetch(url);
      if(!response.ok) throw new Error((await response.json()).message);
      const href=URL.createObjectURL(await response.blob());
      const anchor=document.createElement('a');
      anchor.href=href;
      anchor.download=currentJob.fileName+'.'+(currentJob.targetLanguage || 'km')+'.'+(draft ? 'draft.srt' : format);
      anchor.click();
      setTimeout(()=>URL.revokeObjectURL(href),1000);
    } catch(e:any){reportResult('Export blocked',e.message,'error')}
  };

  const handleRepairTiming = async () => {
    if (!currentJob?.id || repairingTiming) return;
    setRepairingTiming(true);
    try {
      await autosaveRef.current?.flush();
      let data = await jobsService.runQualityCheck<any>(currentJob.id);
      if(data.proposedFixes?.length) {
        if (!await reviewTiming(currentJob.id, data.proposedFixes.map((f:any) => f.message))) return;
        await autosaveRef.current?.flush();
        data=await jobsService.runQualityCheck<any>(currentJob.id,{autoFix:true,version:data.cuesVersion});
      }
      await handleSyncJobs();
      const score = data?.report?.score ?? 100;
      const fixes = data?.fixesApplied?.length ?? 0;
      reportResult(
        'Timing & QC Complete',
        fixes > 0
          ? `Applied ${fixes} timing/subtitle repair(s). Automated score: ${score}/100.`
          : `Automated score ${score}/100. ${data.report?.errorCount || 0} errors. ${data.report?.warningCount || 0} warnings. ${data.report?.issues?.slice(0,6).map((i:any)=>i.message).join(' ') || ''}`,
        data.report?.passed ? 'success' : 'warning'
      );
    } catch (err: any) {
      reportResult('Repair Timing Failed', err?.message || 'Could not run quality check', 'error');
    } finally {
      setRepairingTiming(false);
    }
  };

  // Update cue original source text (e.g. Chinese) inline (debounced + monotonic revision autosave)
  const handleOriginalTextChange = (index: number, newText: string) => {
    setCurrentJob((prev) => {
      if (!prev || !prev.cues || index < 0 || index >= prev.cues.length) return prev;
      const updated = [...prev.cues];
      updated[index] = { ...updated[index], text: newText };
      cuesRef.current = updated;
      if (prev.id) {
        autosaveRef.current?.scheduleSave(prev.id, updated);
      }
      return { ...prev, cues: updated };
    });
  };

  const handleDeleteCue = async (index: number) => {
    const cue = currentJob?.cues?.[index];
    if (!cue || !currentJob || timingBusy) return;
    const jobId = currentJob.id;
    const change = async (action: 'delete' | 'undo', version?: number) => {
      if (structureBusy.current || selectedJobId.current !== jobId) return;
      structureBusy.current = true;
      setEditingStructure(true);
      try {
        await autosaveRef.current?.flush();
        if (selectedJobId.current !== jobId) return;
        let next: TranslationJob;
        if (jobId) {
          if (action === 'delete') {
            const saved = await jobsService.getJob(jobId);
            const latest = saved.cues?.[index];
            if (!latest || latest.index !== cue.index || latest.text !== cue.text ||
                latest.translatedText !== cue.translatedText || latest.startMs !== cue.startMs || latest.endMs !== cue.endMs)
              throw new Error('This line changed. Reload the latest draft before deleting.');
            version = saved.cuesVersion ?? 0;
          }
          next = await apiRequest('/api/jobs/'+encodeURIComponent(jobId)+'/cues/'+cue.index+'/deletion', {
            method: 'POST', body: { action, version }
          });
        } else {
          const cues = [...cuesRef.current];
          if (action === 'delete') cues.splice(index, 1);
          else cues.splice(index, 0, cue);
          next = { ...currentJob, cues };
        }
        if (selectedJobId.current !== jobId) return;
        activeIdxRef.current = -2;
        setCurrentJob(prev => prev && prev.id === jobId ? { ...prev, ...next } : prev);
        setExistingSrtInfo(prev => prev ? { ...prev, cueCount: next.cues?.length ?? 0 } : null);
        if (action === 'delete') {
          reportStatus('Deleted subtitle #' + (index + 1), 'info', {
            label: 'Undo', onClick: () => change('undo', next.cuesVersion)
          });
        } else reportStatus('Restored subtitle #' + (index + 1), 'success');
      } catch (err: any) {
        reportStatus(err?.message || 'Could not update subtitles.', 'error');
      } finally {
        structureBusy.current = false;
        setEditingStructure(false);
      }
    };
    await change('delete');
  };

  const formatCueMsToSrt = (msRaw: number) => {
    const ms = Math.max(0, Math.round(msRaw));
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    const mil = ms % 1000;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(mil).padStart(3, '0')}`;
  };

  // Re-synchronize all subtitle timestamps against dialogue & on-screen hardsubs
  const handleAlignVoice = async () => {
    if (!currentJob?.id || !currentJob.cues?.length || aligningVoice || jobRunning) return;
    setAligningVoice(true);
    activeIdxRef.current = -2 as any;
    try {
      await autosaveRef.current?.flush();
      do {
        refreshSync.current = false;
        const data = await jobsService.alignVoice<SyncReport & {cues: SubtitleCue[];version:number}>(
          currentJob.id,
          { force: false }
        );
        if (Array.isArray(data.cues) && data.cues.length > 0) {
          if (selectedJobId.current !== currentJob.id) return;
          if (!data.changes) throw new Error('Restart the backend after active jobs finish to enable the sync report.');
          const apply = await reviewTiming(currentJob.id, data.changes.map(c=>c.message), data);
          if (refreshSync.current && selectedJobId.current===currentJob.id) continue;
          if (!apply) return;
          if (!data.changes.length || selectedJobId.current !== currentJob.id) return;
          await autosaveRef.current?.flush();
          const saved = await apiRequest<{cuesVersion:number}>('/api/jobs/'+currentJob.id+'/update-cues',
            {method:'POST',body:{cues:data.cues,version:data.version}});
          if (selectedJobId.current !== currentJob.id) return;
          cuesRef.current = data.cues;
          setCurrentJob(prev => prev?.id === currentJob.id ? {...prev,cues:data.cues,cuesVersion:saved.cuesVersion} : prev);
          setTimingOffsetMs(0);
          syncTick();
          reportStatus(`Synchronized ${data.changes.length} subtitle lines!`, 'success');
        }
      } while (refreshSync.current);
    } catch (err: any) {
      reportResult('Sync Timing Failed', err.message || 'Could not synchronize subtitle timing.', 'error');
    } finally {
      setAligningVoice(false);
    }
  };

  // Fine-tune global subtitle timing by deltaMs (e.g. -200ms / +200ms or reset)
  const handleShiftCuesTiming = async (deltaMs: number) => {
    if (!currentJob?.cues?.length || deltaMs === 0) return;
    activeIdxRef.current = -2 as any;
    const updated = currentJob.cues.map((c) => {
      if ((c as any).locked || (c as any).humanApproved) return c;
      const newS = Math.max(0, (c.startMs ?? 0) + deltaMs);
      const dur = Math.max(400, (c.endMs ?? newS + 1500) - (c.startMs ?? 0));
      const newE = newS + dur;
      return {
        ...c,
        startMs: newS,
        endMs: newE,
        startTime: formatCueMsToSrt(newS),
        endTime: formatCueMsToSrt(newE)
      };
    });
    cuesRef.current = updated;
    setCurrentJob({ ...currentJob, cues: updated });
    setTimingOffsetMs((prev) => prev + deltaMs);
    syncTick();

    if (currentJob.id) {
      autosaveRef.current?.scheduleSave(currentJob.id, updated);
    }
  };

  // Polish all subtitles in the current job into modern, conversational, easy-to-understand Khmer
  const handlePolishTranslation = async () => {
    if (!currentJob?.id || !currentJob.cues?.length || polishingTranslation || currentJob?.phase === 'polishing_khmer') return;
    setPolishingTranslation(true);
    activeIdxRef.current = -2 as any;
    try {
      const data = await jobsService.polishTranslation<{ ok?: boolean; started?: boolean; cues?: SubtitleCue[] }>(
        currentJob.id,
        {
          translationStyle,
          model: selectedModel
        }
      );
      if (Array.isArray(data.cues) && data.cues.length > 0) {
        setCurrentJob((prev) => (prev?.id === currentJob.id ? { ...prev, cues: data.cues } : prev));
        reportStatus('Khmer subtitles modernized!', 'success');
      } else if (data.started) {
        setCurrentJob((prev) => (prev ? { ...prev, status: 'running', phase: 'polishing_khmer', percent: 0 } : null));
        reportStatus('Modernizing Khmer subtitles in background…', 'info');
      }
    } catch (err: any) {
      reportResult('Modernize Failed', err.message || 'Failed to modernize Khmer translation.', 'error');
    } finally {
      setPolishingTranslation(false);
    }
  };

  // One-click Re-translate this cue via Gemini using adjacent dialogue lines for natural conversation flow
  const handleRetranslateCue = async (
    index: number,
    styleOverride?: 'modern' | 'simple' | 'dramatic'
  ) => {
    if (!currentJob || !currentJob.cues || !currentJob.cues[index]) return;
    const allCues = currentJob.cues;
    const cue = allCues[index];
    if ((cue as StudioCue).locked || (cue as StudioCue).humanApproved) return;
    const textToTranslate = cue.text;
    if (!textToTranslate) return;

    const previousLines = allCues
      .slice(Math.max(0, index - 2), index)
      .map((c) => `${c.text} => ${c.translatedText || ''}`);
    const nextLines = allCues
      .slice(index + 1, Math.min(allCues.length, index + 3))
      .map((c) => `${c.text} => ${c.translatedText || ''}`);

    setRetranslatingIndex(index);
    try {
      const backendPort =
        process.env.NEXT_PUBLIC_BACKEND_URL ||
        (typeof window !== 'undefined'
          ? `${window.location.protocol}//${window.location.hostname}:3456`
          : 'http://localhost:3456');

      const endpoint = currentJob.id
        ? `${backendPort}/api/jobs/${currentJob.id}/retranslate-cue`
        : `${backendPort}/api/jobs/retranslate-text`;

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: textToTranslate,
          currentTranslation: cue.translatedText,
          previousLines,
          nextLines,
          translationStyle: styleOverride || translationStyle,
          targetLanguage,
          model: selectedModel,
          movieContext
        })
      });
      const data = await parseJsonSafely<{ translatedText?: string }>(res, 'Re-translation failed');
      if (data?.translatedText) {
        const latest = cuesRef.current[index] as StudioCue | undefined;
        if (!latest || latest.locked || latest.humanApproved || latest.index !== cue.index ||
            latest.text !== cue.text || latest.translatedText !== cue.translatedText) {
          reportStatus('Line changed during translation. Kept the latest edit.', 'info');
          return;
        }
        handleCueChange(index, data.translatedText, {jobId: currentJob.id, cue});
        reportStatus('Updated subtitle line', 'success');
      }
    } catch (err: any) {
      reportResult('Re-translation Failed', err.message || 'Could not refine this subtitle line.', 'error');
    } finally {
      setRetranslatingIndex(null);
    }
  };

  const cues = currentJob?.cues || [];
  const isReady = browserStatus.status === 'ready' || browserStatus.status === 'busy';
  const jobRunning = currentJob?.status === 'running' || currentJob?.status === 'starting';
  const hasVideo = currentJob ? currentJob.inputType === 'video' : Boolean(previewUrl);
  const hasMedia = Boolean(hasVideo || selectedFile || currentJob);

  const statusMeta: Record<string, { label: string; dot: string }> = {
    ready: { label: 'Gemini ready', dot: 'bg-emerald-500' },
    busy: { label: 'Gemini working…', dot: 'bg-blue-500 animate-pulse' },
    launching: { label: 'Connecting…', dot: 'bg-amber-500 animate-pulse' },
    login_required: { label: 'Login required', dot: 'bg-amber-500' },
    disconnected: { label: 'Not connected', dot: 'bg-red-500' }
  };
  const status = statusMeta[browserStatus.status] || statusMeta.disconnected;

  const filteredCues = cues
    .map((cue, idx) => ({ cue, idx }))
    .filter(({ cue }) => {
      if (!subtitleSearch.trim()) return true;
      const q = subtitleSearch.toLowerCase();
      return (
        cue.text.toLowerCase().includes(q) ||
        (cue.translatedText || '').toLowerCase().includes(q) ||
        cue.startTime.includes(q)
      );
    });

  const normalizedStudioCues: StudioCue[] = cues.map((c, i) => ({
    ...c, index: c.index ?? i + 1,
    startTime: c.startTime || formatMsToSrtShort(c.startMs ?? 0),
    endTime: c.endTime || formatMsToSrtShort(c.endMs ?? 400),
    startMs: c.startMs ?? 0,
    endMs: c.endMs ?? 400,
    text: c.text || '',
    translatedText: c.translatedText || '',
    speakerId: (c as any).speakerId,
    emotion: (c as any).emotion,
    voiceProfile: (c as any).voiceProfile
  }));

  return (
    <div className="studio-shell min-h-screen lg:h-screen bg-[#121316] text-zinc-100 flex flex-col font-sans lg:overflow-hidden">
      {/* Compact Desktop NLE Top Navigation */}
      <header className="studio-header h-12 border-b border-[#2a2e37] bg-[#15171c] sticky top-0 z-40 px-3 sm:px-4 flex items-center justify-between gap-3 flex-shrink-0">
        {/* Left: Brand, Sidebar Toggle, Project Name & Save Status */}
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2 flex-shrink-0">
            <span className="brand-mark"><Clapperboard size={18} /></span>
            <span className="text-[15px] font-semibold tracking-tight text-zinc-100 whitespace-nowrap">
              Khmer Studio
            </span>
          </div>

          <div className="h-4 w-px bg-[#2a2e37] hidden md:block" />

          <nav className="flex items-center gap-1 text-xs">
            <span className="px-2 py-1 rounded bg-[#232730] text-zinc-100 font-medium">
              <PanelsTopLeft /> Workspace
            </span>
            <Link
              href="/recap"
              className="px-2 py-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-[#1f2229] transition-colors"
            >
              <BookOpen /> Recap
            </Link>
            <Link
              href="/workforce"
              className="px-2 py-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-[#1f2229] transition-colors"
            >
              <Bot /> AI Workforce
            </Link>
            <Link
              href="/accounts"
              className="px-2 py-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-[#1f2229] transition-colors"
            >
              <UsersRound /> Accounts
            </Link>
          </nav>

        </div>

        {/* Center/Right: Grouped Action Toolbar + Session Controls */}
        <div className="flex items-center gap-2 flex-shrink-0">
          {hasMedia && (
            <div className="flex items-center gap-1.5 mr-1">
              {startingJob ? (
                <span role="status" className="inline-flex items-center gap-2 text-xs text-teal-200">
                  <Loader2 size={14} className="animate-spin" />
                  {selectedFile && !detectedLocalPath ? 'Uploading…' : 'Starting…'}
                </span>
              ) : isTranslating || jobRunning ? (
                <Button
                  size="sm"
                  variant="destructive"
                  className="h-7 px-3 rounded text-[11px] font-semibold"
                  onClick={handleCancelJob}
                >
                  Stop Job
                </Button>
              ) : (
                <Button
                  size="sm"
                  className="h-7 px-3 rounded text-[11px] font-semibold bg-teal-300 text-slate-950 hover:bg-teal-200 gap-1.5"
                  onClick={handleStartTranslate}
                  disabled={!isReady}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  {cues.length > 0 ? 'Re-translate' : 'Translate'}
                </Button>
              )}
            </div>
          )}

          <SeriesLibrary selection={selection} select={setSelection} currentId={currentJob?.id} openJob={openSaved}/>
          <BatchQueueModal
            seriesId={currentJob?.seriesId || selection.seriesId}
            targetLanguage={targetLanguage}
            translationStyle={translationStyle}
            movieContext={movieContext}
            openJob={openSaved}
          />
          {studioAlerts.supported && (
            <button
              type="button"
              onClick={() => void studioAlerts.toggle()}
              title={studioAlerts.enabled ? 'Desktop alerts enabled (click to disable)' : 'Enable desktop alerts when jobs finish'}
              aria-label="Toggle desktop alerts"
              className={`h-7 px-2 rounded border text-xs inline-flex items-center gap-1 transition-colors ${
                studioAlerts.enabled
                  ? 'bg-teal-500/20 border-teal-500/40 text-teal-200'
                  : 'bg-[#1f2229] border-[#2a2e37] text-zinc-400 hover:text-zinc-100'
              }`}
            >
              {studioAlerts.enabled ? <Bell className="w-3.5 h-3.5" /> : <BellOff className="w-3.5 h-3.5" />}
            </button>
          )}
          {jobRunning && (
            <button
              type="button"
              className="h-7 px-2.5 rounded-md border border-amber-500/35 bg-amber-500/10 text-xs font-medium text-amber-300 hover:bg-amber-500/20 transition-colors"
              onClick={()=>controlJob('pause')}
            >
              Pause
            </button>
          )}
          {currentJob && ['paused','error','cancelled'].includes(currentJob.status) && (
            <button
              type="button"
              className="h-7 px-2.5 rounded-md border border-amber-500/35 bg-amber-500/10 text-xs font-medium text-amber-300 hover:bg-amber-500/20 transition-colors"
              onClick={()=>controlJob('resume')}
            >
              {currentJob.status==='error'?'Retry':'Resume'}
            </button>
          )}
          {currentJob?.status==='completed' && (
            <Dropdown
              size="sm"
              ariaLabel="Export subtitles"
              placeholder="Export"
              align="right"
              className="!w-28"
              popoverClassName="w-48"
              triggerClassName="border-teal-400/35 bg-[#1b2430] text-teal-200 hover:border-teal-300/60"
              value=""
              onChange={(val) => { if (val) void downloadRelease(val); }}
              options={[
                { value: 'draft-srt', label: 'Automatic SRT (draft)' },
                { value: 'srt', label: 'Reviewed SRT' },
                { value: 'vtt', label: 'VTT' },
                { value: 'ass', label: 'ASS' },
                { value: 'json', label: 'Dubbing JSON' }
              ]}
            />
          )}
          {/* Gemini Connection Indicator */}
          <div
            className="flex items-center gap-1.5 h-7 px-2.5 rounded-full bg-[#1a1f28] border border-[#2d3544] text-[11px] font-medium text-zinc-200"
            title={`Gemini status: ${status.label}`}
          >
            <span className={`w-2 h-2 rounded-full ${status.dot}`} />
            <span className="hidden xl:inline">{status.label}</span>
          </div>

          {!isReady && (
            <Button
              size="sm"
              onClick={handleLaunchBrowser}
              className="h-7 px-2.5 text-[11px] gap-1.5 bg-teal-300 text-slate-950 hover:bg-teal-200 rounded font-semibold"
            >
              <Globe className="w-3.5 h-3.5" />
              Connect
            </Button>
          )}

          <div className="flex items-center gap-0.5 pl-1 border-l border-[#2a2e37]">
            {hasMedia && (
              <button
                type="button"
                onClick={() => {
                  setShowSettingsDrawer((prev) => !prev);
                  setShowReelPanel(false);
                }}
                className={`p-1.5 rounded transition-colors ${
                  showSettingsDrawer
                    ? 'bg-[#262a33] text-amber-400'
                    : 'text-zinc-400 hover:text-zinc-100 hover:bg-[#1f2229]'
                }`}
                title="Translation & Recognition Settings"
              >
                <Settings2 className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={handleSyncJobs}
              className="p-1.5 rounded text-zinc-400 hover:text-zinc-100 hover:bg-[#1f2229] transition-colors"
              title="Sync latest subtitles from backend"
            >
              <RotateCw className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handlePeekScreenshot}
              className="p-1.5 rounded text-zinc-400 hover:text-zinc-100 hover:bg-[#1f2229] transition-colors"
              title="Inspect live Gemini browser tab"
            >
              <Eye className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setShowHelpModal(true)}
              className="p-1.5 rounded text-zinc-400 hover:text-zinc-100 hover:bg-[#1f2229] transition-colors"
              title="Keyboard shortcuts & help"
            >
              <HelpCircle className="w-4 h-4" />
            </button>
            {hasMedia && (
              <button
                type="button"
                onClick={() => setShowClearConfirm(true)}
                className="p-1.5 rounded text-zinc-500 hover:text-red-400 hover:bg-red-500/10 transition-colors"
                title="Archive all jobs"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </header>
      {showClearConfirm && (
        <section className="studio-decision">
          <p>Archive all jobs and stop active work? Files stay on disk. Restore jobs from Library → Archives.</p>
          <button onClick={() => setShowClearConfirm(false)}>Cancel</button>
          <button className="text-red-300" onClick={() => {
            setShowClearConfirm(false);
            void handleClearAllJobs();
          }}>Archive all jobs</button>
        </section>
      )}
      {timingReview && (
        <section className="studio-decision max-h-[45vh] overflow-y-auto">
          <div className="flex-1 min-w-0">
            {timingReview.report && <>
              {timingReview.report.metrics && <SyncDashboard key={timingReview.report.version}
                report={timingReview.report} jobId={timingReview.jobId} seek={handleSeekVideo}
                onSaved={(result)=>{
                  if (selectedJobId.current!==timingReview.jobId) return;
                  setCurrentJob(prev=>prev?.id===timingReview.jobId ? {...prev,...result} : prev);
                  refreshSync.current=true;
                  timingReview.resolve(false);
                  setTimingReview(null);
                }}/>}
              <strong>Speech sync · {timingReview.report.matched} matched with word timing · {timingReview.report.findings.length} checks</strong>
              {!timingReview.report.hasVad && <p>No VAD evidence available. Check the audio manually.</p>}
              <ul className="max-h-32 overflow-y-auto text-xs text-zinc-300">
                {timingReview.report.findings.map(({at,message},i)=><li key={i}>
                  <button type="button" className="text-left hover:text-teal-300"
                    onClick={()=>handleSeekVideo(at/1000)}>
                    <span className="font-mono text-teal-300">{formatCueMsToSrt(at)}</span> · {message}
                  </button>
                </li>)}
              </ul>
            </>}
            <strong>Review timing changes ({timingReview.changes.length})</strong>
            <ul className="max-h-24 overflow-y-auto font-mono text-zinc-300">
              {timingReview.changes.map((change,i) => <li key={i}>
                {timingReview.report ? <button type="button" className="text-left hover:text-teal-300"
                  onClick={()=>handleSeekVideo(timingReview.report!.changes[i].at/1000)}>{change}</button> : change}
              </li>)}
            </ul>
          </div>
          <button onClick={() => { timingReview.resolve(false); setTimingReview(null); }}>{timingReview.changes.length ? 'Cancel' : 'Close'}</button>
          <button disabled={!timingReview.changes.length} className="text-teal-300 disabled:hidden" onClick={() => {
            timingReview.resolve(true);
            setTimingReview(null);
          }}>Apply changes</button>
        </section>
      )}
      {draftBackup && (
        <section className="studio-decision">
          <p>Subtitle edits were awaiting a save. Download a copy to compare with the latest saved version.</p>
          <button onClick={() => {
            const a = document.createElement('a');
            a.href = URL.createObjectURL(new Blob([draftBackup], {type: 'application/json'}));
            a.download = 'pending-subtitles.json';
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 30000);
          }}>Download edits</button>
          <button onClick={() => {
            try { sessionStorage.removeItem('studio:pending-subtitles'); } catch {}
            setDraftBackup(null);
          }}>Discard copy</button>
        </section>
      )}
      {currentJob?.liveQuality && (
        <RealTimeQualityDashboard metrics={currentJob.liveQuality} />
      )}
      <div role="status" className="studio-log">
        {messages.map(line => (
          <div key={line.id} data-tone={line.variant}>
            <span>{line.message}</span>
            {line.action && <button onClick={() => {
              dismiss(line.id);
              line.action.onClick();
            }}>{line.action.label}</button>}
            <button aria-label="Dismiss message" onClick={() => dismiss(line.id)}><X size={14}/></button>
          </div>
        ))}
      </div>


      <input
        ref={srtFileInputRef}
        type="file"
        accept=".srt,.vtt"
        onChange={handleSrtFilePicked}
        className="hidden"
      />
      <input
        type="file"
        id="studioFileInput"
        className="hidden"
        accept=".mp4,.mkv,.mov,.webm,.avi,.mp3,.wav,.m4a,.srt,.vtt,.ass"
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (file) void handleFileChange(file);
        }}
      />

      {!hasMedia ? (
        /* Full-Width, Intuitive Studio Import Workspace */
        <main className="import-screen flex-1 w-full px-4 sm:px-8 lg:px-12 py-6 sm:py-8 flex flex-col gap-6">
          {/* Top Hero + 3-Step Strip */}
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-4 border-b border-[#232b38]">
            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-teal-400/10 border border-teal-400/25 text-[11px] font-semibold uppercase tracking-widest text-teal-300">
                <Sparkles className="w-3.5 h-3.5" />
                Chinese → Khmer Donghua Studio
              </div>
              <h1 className="font-bold tracking-tight text-zinc-50 font-khmer">
                ចាប់ផ្ដើមបកប្រែរឿងថ្មី · Start a translation
              </h1>
              <p className="text-xs sm:text-sm text-zinc-400 font-khmer">
                បញ្ចូលវីដេអូ ឬ Subtitle ដើម្បីបកប្រែ ផ្ទៀងផ្ទាត់ AI QA និង Export ដោយងាយស្រួលក្នុង ៣ ជំហាន។
              </p>
            </div>

            {/* 3-Step Visual Workflow Guide */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs lg:w-[540px] flex-shrink-0">
              <div className="flex items-center gap-2.5 p-2.5 rounded-xl bg-[#151b24] border border-[#263040]">
                <span className="w-6 h-6 rounded-lg bg-teal-400/15 text-teal-300 font-bold flex items-center justify-center flex-shrink-0">1</span>
                <div className="min-w-0">
                  <div className="font-semibold text-zinc-100 font-khmer text-xs">បញ្ចូលវីដេអូ</div>
                  <div className="text-[11px] text-zinc-400 leading-snug">Upload / Path</div>
                </div>
              </div>
              <div className="flex items-center gap-2.5 p-2.5 rounded-xl bg-[#151b24] border border-[#263040]">
                <span className="w-6 h-6 rounded-lg bg-amber-400/15 text-amber-300 font-bold flex items-center justify-center flex-shrink-0">2</span>
                <div className="min-w-0">
                  <div className="font-semibold text-zinc-100 font-khmer text-xs">បកប្រែ &amp; QA</div>
                  <div className="text-[11px] text-zinc-400 leading-snug">OCR + Gemini</div>
                </div>
              </div>
              <div className="flex items-center gap-2.5 p-2.5 rounded-xl bg-[#151b24] border border-[#263040]">
                <span className="w-6 h-6 rounded-lg bg-emerald-400/15 text-emerald-300 font-bold flex items-center justify-center flex-shrink-0">3</span>
                <div className="min-w-0">
                  <div className="font-semibold text-zinc-100 font-khmer text-xs">Export</div>
                  <div className="text-[11px] text-zinc-400 leading-snug">SRT / MKV / MP4</div>
                </div>
              </div>
            </div>
          </div>

          {!isReady && (
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl bg-amber-500/10 border border-amber-400/30 text-xs">
              <div className="flex items-center gap-2.5 text-amber-200 font-khmer">
                <Globe className="w-4 h-4 text-amber-300 flex-shrink-0" />
                <span>Gemini Browser មិនទាន់ភ្ជាប់ទេ — ចុច Connect ដើម្បីចាប់ផ្ដើមបកប្រែបានភ្លាមៗ</span>
              </div>
              <Button
                size="sm"
                onClick={handleLaunchBrowser}
                className="h-8 px-3.5 text-xs gap-1.5 bg-teal-300 text-slate-950 hover:bg-teal-200 rounded-lg font-semibold"
              >
                <Globe className="w-3.5 h-3.5" />
                Connect Gemini
              </Button>
            </div>
          )}

          {/* Full-Width 2-Column Workspace Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start flex-1">
            {/* Left Column (7 cols): Upload / Local Path Card */}
            <div className="lg:col-span-7 rounded-2xl border border-[#2a3342] bg-[#141922] p-5 sm:p-6 space-y-5 shadow-2xl shadow-black/30">
              {/* Segmented Mode Toggle */}
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div className="inline-flex p-1 rounded-xl bg-[#0e1218] border border-[#252d3b]">
                  <button
                    type="button"
                    onClick={() => setInputMode('upload')}
                    className={`px-4 py-1.5 rounded-lg text-xs font-medium transition-all ${
                      inputMode === 'upload'
                        ? 'bg-[#1f2937] text-teal-200 shadow-sm'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Upload File
                  </button>
                  <button
                    type="button"
                    onClick={() => setInputMode('local')}
                    className={`px-4 py-1.5 rounded-lg text-xs font-medium transition-all ${
                      inputMode === 'local'
                        ? 'bg-[#1f2937] text-teal-200 shadow-sm'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Local Path (លឿនជាង)
                  </button>
                </div>
                <span className="text-[11px] text-zinc-500">Zero-copy សម្រាប់វីដេអូធំៗ</span>
              </div>

              {inputMode === 'upload' ? (
                <div
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (e.dataTransfer.files?.[0]) handleFileChange(e.dataTransfer.files[0]);
                  }}
                  role="button" tabIndex={0}
                  onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();e.currentTarget.click()}}}
                  onClick={() => document.getElementById('studioFileInput')?.click()}
                  className="min-h-[260px] text-center cursor-pointer transition-all group flex flex-col items-center justify-center gap-3.5"
                >
                  <div className="w-14 h-14 flex items-center justify-center border transition-all">
                    <Upload className="w-6 h-6" />
                  </div>
                  <div className="space-y-2">
                    <p className="text-base font-semibold text-zinc-100 font-khmer">
                      ទាញវីដេអូដាក់ទីនេះ ឬចុចដើម្បីជ្រើសរើស File
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1">
                      {['MP4', 'MKV', 'MOV', 'MP3', 'SRT', 'VTT'].map((ext) => (
                        <span key={ext} className="px-2.5 py-0.5 rounded-md bg-[#1a212d] border border-[#2a3444] text-[11px] font-mono text-zinc-400">
                          {ext}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-3 py-4">
                  <Input
                    placeholder="/Users/you/Movies/episode.mp4"
                    value={localPathInput}
                    onChange={(e) => setLocalPathInput(e.target.value)}
                    className="h-11 text-xs font-mono bg-[#0e1218] border-[#2a3342] focus:border-teal-400/60 text-zinc-100 rounded-xl"
                  />
                  <p className="text-xs text-zinc-400 font-khmer">
                    អានផ្ទាល់ពីម៉ាស៊ីនដោយមិនចាំបាច់ Upload យូរ (Zero upload copy time)។
                  </p>
                  {localPathInput.trim() && (
                    <div className="flex flex-wrap items-center gap-2 pt-2">
                      {existingSrtInfo && (
                        <Button
                          type="button"
                          size="sm"
                          disabled={isLoadingSrt}
                          onClick={() =>
                            handleLoadSrt({
                              srtPath: existingSrtInfo.srtPath,
                              label: existingSrtInfo.srtFileName
                            })
                          }
                          className="h-9 px-3.5 rounded-lg text-xs font-medium bg-amber-500/15 text-amber-300 border border-amber-500/35 hover:bg-amber-500/25 gap-1.5"
                        >
                          <FileText className="w-3.5 h-3.5" />
                          {isLoadingSrt ? 'Loading...' : `Use Saved SRT (${existingSrtInfo.cueCount})`}
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={isLoadingSrt}
                        onClick={() => srtFileInputRef.current?.click()}
                        className="h-9 px-3.5 rounded-lg text-xs font-medium bg-[#1f2229] border-[#2a2e37] text-zinc-200 hover:bg-[#262a33] gap-1.5"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        Load SRT &amp; Open Studio
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Right Column (5 cols): Translation Style & Settings */}
            <div className="lg:col-span-5 rounded-2xl border border-[#2a3342] bg-[#141922] p-5 sm:p-6 space-y-5 shadow-2xl shadow-black/30">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-zinc-200 font-khmer">រចនាប័ទ្មភាសាខ្មែរ · Khmer Dialogue Style</label>
                <Dropdown
                  value={translationStyle}
                  onChange={(val) => setTranslationStyle(val as any)}
                  options={TRANSLATION_STYLE_OPTIONS}
                />
              </div>

              <div className="flex items-center justify-between pt-3 border-t border-[#242c39] text-xs">
                <button
                  type="button"
                  onClick={() => setShowAdvanced(!showAdvanced)}
                  className="text-zinc-300 hover:text-teal-300 flex items-center gap-1.5 transition-colors font-medium"
                >
                  <Settings2 className="w-3.5 h-3.5" />
                  {showAdvanced ? 'លាក់ការកំណត់កម្រិតខ្ពស់' : 'ការកំណត់កម្រិតខ្ពស់ (Advanced)'}
                </button>
                <span className="text-[11px] text-emerald-400/90 font-medium">● Auto-Sync &amp; QA</span>
              </div>

              {showAdvanced && (
                <div className="space-y-3 pt-2 border-t border-[#232730]">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-[11px] text-zinc-400">Gemini Model</label>
                      <Dropdown value={selectedModel} onChange={(val) => handleModelChange(val)} options={modelOptions} />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] text-zinc-400">Source Recognition</label>
                      <Dropdown value={videoMode} onChange={(val) => setVideoMode(val as any)} options={VIDEO_MODE_OPTIONS} />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] text-zinc-400">Lines per Batch</label>
                      <Input
                        type="number"
                        min={5}
                        max={60}
                        value={batchSize}
                        onChange={(e) => setBatchSize(Number(e.target.value) || 25)}
                        className="h-9 bg-[#0e1218] border-[#2a3342] text-zinc-100 rounded-lg text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] text-zinc-400">Audio Chunk (sec)</label>
                      <Input
                        type="number"
                        min={60}
                        max={360}
                        value={audioChunkDurationSec}
                        onChange={(e) => setAudioChunkDurationSec(Number(e.target.value) || 150)}
                        className="h-9 bg-[#0e1218] border-[#2a3342] text-zinc-100 rounded-lg text-xs"
                      />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-zinc-400">Character Names / Episode Glossary</label>
                    <Textarea
                      placeholder="e.g. 王林 -> វ៉ាង លីន, 雷仙殿 -> ដំណាក់អមតៈរន្ទះ"
                      rows={2}
                      value={movieContext}
                      onChange={(e) => setMovieContext(e.target.value)}
                      className="bg-[#0e1218] border-[#2a3342] text-zinc-100 rounded-lg text-xs font-khmer"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </main>
      ) : (
        /* Full Desktop NLE Workspace: Left Media Sidebar | Center Video + Bottom Timeline | Right Subtitle Editor */
        <main onDragOver={e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
          onDrop={e => {
            if (!e.dataTransfer.files.length) return;
            e.preventDefault();
            void handleFileChange(e.dataTransfer.files[0]);
          }} data-focus={focusPreview} className="studio-desk flex-1 min-h-0 flex flex-col lg:flex-row overflow-y-auto lg:overflow-hidden">
          {showMediaSidebar && (
            <StudioMediaSidebar
              fileName={currentJob?.fileName || selectedFile?.name || 'Active Project'}
              inputType={currentJob?.inputType || (hasVideo ? 'video' : 'subtitle')}
              durationSec={videoDurationSec}
              cues={normalizedStudioCues}
              jobStatus={currentJob?.status}
              jobRunning={jobRunning}
              srtUrl={currentJob?.outputs?.srtUrl}
              muxedVideoUrl={currentJob?.outputs?.muxedVideoUrl}
              existingSrtInfo={existingSrtInfo}
              translationStyle={translationStyle}
              selectedModel={selectedModel}
              hasGlossary={Boolean(movieContext.trim() || currentJob?.episodeGlossary)}
              isLoadingSrt={isLoadingSrt}
              isExportingVideo={isExportingVideo}
              isExportingReel={isExportingReel}
              onImportMedia={() => document.getElementById('studioFileInput')?.click()}
              onLoadSrtClick={() => srtFileInputRef.current?.click()}
              onUseSavedSrt={() => {
                if (existingSrtInfo) {
                  handleLoadSrt({
                    srtPath: existingSrtInfo.srtPath,
                    label: existingSrtInfo.srtFileName
                  });
                }
              }}
              onOpenSettings={() => {
                setShowSettingsDrawer((prev) => !prev);
                setShowReelPanel(false);
              }}
              onExportMp4={(style,dub) => handleMuxVideo('mp4',style,dub)}
              onExportMkv={() => handleMuxVideo('mkv')}
              onOpenReelPanel={() => {
                setShowSettingsDrawer(false);
                openReelPanel();
              }}
              onSyncTiming={handleAlignVoice}
              aligningVoice={aligningVoice}
            />
          )}

          {/* Center Column: Progress / Settings Banner + Video Monitor + Multi-Track Timeline */}
          <div className="monitor-column flex-1 min-w-0 min-h-0 flex flex-col bg-[#121316]">
            <div className="monitor-bar">
              <button
                type="button"
                onClick={() => setShowMediaSidebar((v) => !v)}
                title={showMediaSidebar ? 'Hide media panel' : 'Show media panel'}
                className="media-toggle p-1.5 rounded text-zinc-400 hover:text-zinc-100 hover:bg-[#1f2229]"
                aria-pressed={showMediaSidebar}
              >
                <PanelLeft className="w-4 h-4" />
              </button>
              <MonitorPlay size={15} className="text-teal-300 shrink-0" />
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-xs font-medium text-zinc-200 truncate">
                  {currentJob?.fileName || selectedFile?.name || 'Untitled Project'}
                </span>
                <span
                  title={saveError || undefined}
                  className={`text-[10px] px-1.5 py-0.5 rounded border font-medium flex-shrink-0 ${
                    jobRunning
                      ? 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                      : saveState === 'error'
                      ? 'bg-red-500/15 border-red-500/40 text-red-300'
                      : saveState === 'saving'
                      ? 'bg-blue-500/15 border-blue-500/35 text-blue-300'
                      : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                  }`}
                >
                  {jobRunning
                    ? `Translating ${currentJob?.percent || 0}%`
                    : saveState === 'error'
                    ? 'Save failed'
                    : saveState === 'saving'
                    ? 'Saving...'
                    : 'Saved'}
                </span>
                {!jobRunning && saveState === 'error' && (
                  <button
                    type="button"
                    onClick={() => void autosaveRef.current?.retry().catch(() => {})}
                    className="text-[10px] px-1.5 py-0.5 rounded border border-red-500/45 bg-red-500/20 text-red-200 hover:bg-red-500/30 font-medium flex-shrink-0 transition-colors"
                    title={saveError || 'Retry saving pending subtitle edits'}
                  >
                    Retry
                  </button>
                )}
              </div>
              <button className="focus-preview" aria-pressed={focusPreview} onClick={()=>setFocusPreview(v=>!v)}>
                {focusPreview ? <Shrink size={14}/> : <Scan size={14}/>}
                {focusPreview ? 'Exit focus' : 'Focus'}
              </button>
            </div>
            {/* Persistent Job / Export Progress Strip */}
            {(jobRunning || exportProgress) && (
              <div className="px-3 py-2 border-b border-[#2a2e37] bg-[#181a1f] space-y-1 flex-shrink-0">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-zinc-200 truncate">
                    {exportProgress ? exportProgress.message : currentJob?.message || 'Processing...'}
                  </span>
                  <span className="font-mono text-amber-400 ml-2">
                    {exportProgress ? exportProgress.percent : currentJob?.percent || 0}%
                  </span>
                </div>
                <Progress value={exportProgress ? exportProgress.percent : currentJob?.percent || 0} />
              </div>
            )}

            {/* Continuity Review Incomplete Notice (subtitles remain editable and exportable) */}
            {!jobRunning && (() => {
              const continuityWarning = getContinuityWarningMessage(currentJob?.continuityReview);
              if (!continuityWarning) return null;
              return (
                <div
                  role="status"
                  className="px-3 py-2 border-b border-amber-500/35 bg-amber-500/10 text-[11px] text-amber-200 flex items-center gap-2 flex-shrink-0"
                >
                  <AlertCircle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>{continuityWarning}</span>
                </div>
              );
            })()}

            {/* Collapsible Settings Drawer */}
            {showSettingsDrawer && (
              <div className="border-b border-[#2a2e37] bg-[#181a1f] p-3.5 space-y-3 flex-shrink-0">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                    Translation &amp; Recognition Settings
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowSettingsDrawer(false)}
                    className="p-1 rounded text-zinc-500 hover:text-zinc-200 hover:bg-[#262a33]"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div className="space-y-1">
                    <label className="text-[10px] text-zinc-400">Khmer Style</label>
                    <Dropdown value={translationStyle} onChange={(val) => setTranslationStyle(val as any)} options={TRANSLATION_STYLE_OPTIONS} />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] text-zinc-400">Gemini Model</label>
                    <Dropdown value={selectedModel} onChange={(val) => handleModelChange(val)} options={modelOptions} />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] text-zinc-400">Recognition Mode</label>
                    <Dropdown value={videoMode} onChange={(val) => setVideoMode(val as any)} options={VIDEO_MODE_OPTIONS} />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                  <div className="space-y-1 sm:col-span-2">
                    <label className="text-[10px] text-zinc-400">
                      Episode Glossary {currentJob?.episodeGlossary ? '(auto-detected)' : ''}
                    </label>
                    <Input
                      placeholder="e.g. 王林 -> វ៉ាង លីន, 雷仙殿 -> ដំណាក់អមតៈរន្ទះ"
                      value={movieContext || currentJob?.episodeGlossary?.split('\n').slice(0, 6).join(', ') || ''}
                      onChange={(e) => setMovieContext(e.target.value)}
                      className="h-8 bg-[#121316] border-[#2a2e37] text-zinc-100 rounded text-xs font-khmer"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] text-zinc-400">Batch Lines</label>
                    <Input
                      type="number"
                      min={5}
                      max={60}
                      value={batchSize}
                      onChange={(e) => setBatchSize(Number(e.target.value) || 25)}
                      className="h-8 bg-[#121316] border-[#2a2e37] text-zinc-100 rounded text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] text-zinc-400">Chunk Sec</label>
                    <Input
                      type="number"
                      min={60}
                      max={360}
                      value={audioChunkDurationSec}
                      onChange={(e) => setAudioChunkDurationSec(Number(e.target.value) || 150)}
                      className="h-8 bg-[#121316] border-[#2a2e37] text-zinc-100 rounded text-xs"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Center Video Preview Monitor */}
            <StudioVideoPlayer
              videoRef={videoRef}
              key={'player-' + (currentJob?.id || previewUrl)}
              src={currentJob?.id ? `/api/jobs/${currentJob.id}/video-stream` : previewUrl || undefined}
              hasVideo={Boolean(hasVideo)}
              isPlaying={isVideoPlaying}
              currentTimeSec={currentTimeSec}
              durationSec={videoDurationSec}
              activeSubtitles={visible.map(i=>normalizedStudioCues[i]).filter(Boolean)}
              study={{ cast, cues: currentJob?.cues, glossary: currentJob?.episodeGlossary }}
              showPinyin={showPinyin}
              showBilingualOverlay={showBilingualOverlay}
              onToggleBilingual={() => setShowBilingualOverlay((prev) => !prev)}
              onTimeUpdate={handleVideoTimeUpdate}
              onSeeked={handleVideoSeeked}
              onPlay={handleVideoPlay}
              onPause={handleVideoPause}
              onLoadedMetadata={(dur) => setVideoDurationSec(dur)}
              onSeek={handleSeekVideo}
            />

            {/* Bottom Multi-Track Editing Timeline */}
            <StudioTimeline
              jobId={currentJob?.id}
              videoRef={videoRef}
              playing={isVideoPlaying}
              key={currentJob?.id || 'preview'}
              timingBusy={timingBusy}
              onSetTiming={handleTimelineTiming}
              fileName={currentJob?.fileName || selectedFile?.name || 'Episode'}
              durationSec={videoDurationSec}
              currentTimeSec={currentTimeSec}
              cues={normalizedStudioCues}
              activeCueIndex={activeCueIndex}
              timingOffsetMs={timingOffsetMs}
              aligningVoice={aligningVoice}
              polishingTranslation={polishingTranslation}
              repairingTiming={repairingTiming}
              jobRunning={jobRunning}
              isVideo={Boolean(hasVideo)}
              isGeminiReady={Boolean(isReady)}
              onSeek={handleSeekVideo}
              onSelectCue={(cue, idx) => jumpToCue(cue, idx)}
              onShiftTiming={handleShiftCuesTiming}
              onAlignVoice={handleAlignVoice}
              onRepairTiming={handleRepairTiming}
              onPolishTranslation={handlePolishTranslation}
            />
          </div>

          {/* Right Sidebar: AI Workforce OR Subtitle Editor OR Smart 9:16 Reel / Split Parts Drawer */}
          {showWorkforcePanel ? (
            <StudioWorkforcePanel
              initialTab={showReelPanel ? "translation_qa" : "queue"}
              snapshot={workforceSnapshot}
              currentJobId={currentJob?.id || null}
              cuesCount={cues.length}
              jobRunning={jobRunning}
              busy={workforceBusy}
              onClose={() => setShowWorkforcePanel(false)}
              onVerifyModels={handleWorkforceVerify}
              onUpdateConfig={handleWorkforceConfig}
              onStartPipeline={() => handleWorkforceAction('start', { batchSize })}
              onStartVideoTranslate={handleStartTranslate}
              onRunReviewerOnly={() => handleWorkforceAction('review', { batchSize })}
              onRetryFailed={() => handleWorkforceAction('retry', { batchSize })}
              onCancelPipeline={() => handleWorkforceAction('cancel')}
              onFinding={(id,action,edited)=>handleWorkforceAction('findings/'+id+'/'+action,{edited})}
              onApproveProposal={(pid) => handleWorkforceAction(`proposals/${pid}/approve`)}
              onRejectProposal={(pid) => handleWorkforceAction(`proposals/${pid}/reject`)}
            />
          ) : !showReelPanel ? (
            <StudioSubtitleEditor
              key={currentJob?.id || 'preview'}
              jobId={currentJob?.id}
              onSaveGlossaryTerm={handleSaveGlossaryTerm}
              review={currentJob ? workforceSnapshot?.jobs[currentJob.id] : undefined}
              cuesVersion={currentJob?.cuesVersion}
              report={currentJob?.qualityReport}
              duplicateCheck={currentJob?.duplicateCheck}
              reviewDuplicates={currentJob?.id && currentJob.targetLanguage==='km' ? async input=>{
                const jobId=currentJob.id;
                if (input.action==='apply') setEditingStructure(true);
                try {
                  await autosaveRef.current?.flush();
                  if (selectedJobId.current!==jobId) throw new Error('Project changed.');
                  const result=await apiRequest('/api/jobs/'+encodeURIComponent(jobId)+'/duplicates',
                    {method:'POST',body:input});
                  if (input.action==='apply' && selectedJobId.current===jobId) {
                    setCurrentJob(prev=>prev?.id===jobId ? result : prev);
                    return {};
                  }
                  return result;
                } finally {
                  if (input.action==='apply') setEditingStructure(false);
                }
              } : undefined}
              cast={cast}
              onReview={reviewCue}
              busy={timingBusy}
              cueListRef={cueListRef}
              cues={normalizedStudioCues}
              activeCueIndex={activeCueIndex}
              retranslatingIndex={retranslatingIndex}
              subtitleSearch={subtitleSearch}
              showPinyin={pinyinMode==='all'}
              pinyinMode={pinyinMode}
              onPinyinMode={choosePinyin}
              onTogglePinyin={togglePinyin}
              autoFollowCues={autoFollowCues}
              onSearchChange={setSubtitleSearch}
              onToggleAutoFollow={() => setAutoFollowCues((prev) => !prev)}
              onJumpToCue={(cue, idx) => {
                void autosaveRef.current?.flush().catch(() => {});
                jumpToCue(cue, idx);
              }}
              onCueTextChange={handleCueChange}
              onOriginalTextChange={handleOriginalTextChange}
              onCueTimestampChange={handleCueTimestampChange}
              onCueBlur={() => {
                void autosaveRef.current?.flush().catch(() => {});
              }}
              onRetranslateCue={handleRetranslateCue}
              onDeleteCue={handleDeleteCue}
            />
          ) : (
            currentJob?.inputType === 'video' && (
            <aside className="reel-drawer w-full lg:w-[370px] xl:w-[420px] flex-shrink-0 border-t lg:border-t-0 lg:border-l border-[#2a2e37] bg-[#181a1f] flex flex-col overflow-hidden">
              {/* Drawer Header */}
              <div className="h-9 px-3 border-b border-[#2a2e37] flex items-center justify-between gap-2 flex-shrink-0">
                <div className="flex items-center gap-2">
                  <Clapperboard className="text-teal-300" size={17}/> Reels
                  <span className="reel-ratio">9:16</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button type="button" aria-pressed={pinyinMode==='all'} onClick={togglePinyin}
                    title="Show Chinese and Pinyin in the preview only"
                    className="border border-slate-700 text-slate-300 hover:bg-slate-800 aria-pressed:border-amber-400/40 aria-pressed:bg-amber-400/10 aria-pressed:text-amber-200">
                    Pinyin
                  </button>
                  <button
                    type="button"
                    onClick={handleSuggestSmartReels}
                    disabled={isSuggestingReels || jobRunning}
                    className="inline-flex items-center gap-1 h-6 px-2 rounded text-[10px] font-medium bg-[#232730] hover:bg-[#2c313d] text-zinc-100 border border-[#323743] disabled:opacity-40 transition-colors"
                  >
                    {isSuggestingReels ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3 text-amber-400" />}
                    {isSuggestingReels ? 'Finding...' : 'Auto-Pick'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowReelPanel(false)}
                    title="Back to Subtitle Editor"
                    className="p-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-[#262a33]"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="reel-settings min-h-0 flex-1 overflow-y-auto p-4 space-y-4">
                <ReelPreview
                  key={currentJob.id || previewUrl}
                  showPinyin={pinyinMode==='all'}
                  src={hasVideo ? (currentJob.id ? '/api/jobs/'+currentJob.id+'/video-stream' : previewUrl || undefined) : undefined}
                  start={parseClockToSec(reelStart)} duration={Number(reelDuration) || 75}
                  cues={currentJob.cues || []} title={reelTitle} badge={reelBadge}
                  subtitle={reelSubtitle} cta={reelCta} onPlay={() => videoRef.current?.pause()}
                />

                {smartReelClips.length > 0 && (
                  <div className="space-y-1.5">
                    <span className="text-[11px] text-zinc-500 block">Smart Suggested Clips</span>
                    {smartReelClips.map((clip, i) => {
                      const active = reelStart === clip.startTime && reelTitle === clip.title;
                      return (
                        <button
                          key={`${clip.startTime}-${i}`}
                          type="button"
                          onClick={() => applySmartClip(clip)}
                          className={`w-full text-left p-2.5 rounded-lg border transition-colors ${
                            active
                              ? 'bg-white/[0.09] border-white/25'
                              : 'bg-[#08090c] border-white/[0.07] hover:border-white/20'
                          }`}
                        >
                          <div className="flex items-center justify-between text-[10px] font-mono text-zinc-400">
                            <span>Clip #{i + 1} · {clip.startTime}</span>
                            <span>{clip.durationSec}s</span>
                          </div>
                          <p className="text-xs font-khmer text-zinc-100 font-medium truncate mt-0.5">
                            {clip.title}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <div className="space-y-1">
                    <span className="text-[11px] text-zinc-500 block">Start (MM:SS)</span>
                    <input
                      type="text"
                      value={reelStart}
                      aria-label="Reel start (MM:SS)"
                      onChange={(e) => setReelStart(e.target.value)}
                      className="w-full h-9 px-2.5 rounded-lg bg-[#08090c] border border-white/[0.09] text-zinc-100 font-mono text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <span className="text-[11px] text-zinc-500 block">Duration</span>
                    <Dropdown
                      value={reelDuration}
                      onChange={(val) => setReelDuration(Number(val))}
                      options={REEL_DURATION_OPTIONS}
                    />
                  </div>
                  <label className="space-y-1 col-span-2">
                    <span className="text-[11px] text-zinc-500">Khmer Hook Title</span>
                    <input
                      type="text"
                      value={reelTitle}
                      onChange={(e) => setReelTitle(e.target.value)}
                      className="w-full h-8 px-2.5 rounded-lg bg-[#08090c] border border-white/[0.09] text-zinc-100 text-xs font-khmer"
                    />
                  </label>
                  <label className="space-y-1 col-span-2">
                    <span className="text-[11px] text-zinc-500">Top Badge</span>
                    <input
                      type="text"
                      value={reelBadge}
                      onChange={(e) => setReelBadge(e.target.value)}
                      className="w-full h-8 px-2.5 rounded-lg bg-[#08090c] border border-white/[0.09] text-zinc-100 text-xs font-khmer"
                    />
                  </label>
                  <label className="space-y-1 col-span-2">
                    <span className="text-[11px] text-zinc-500">Subtitle</span>
                    <input
                      type="text"
                      value={reelSubtitle}
                      onChange={(e) => setReelSubtitle(e.target.value)}
                      className="w-full h-8 px-2.5 rounded-lg bg-[#08090c] border border-white/[0.09] text-zinc-100 text-xs"
                    />
                  </label>
                  <label className="space-y-1 col-span-2">
                    <span className="text-[11px] text-zinc-500">Bottom CTA</span>
                    <input
                      type="text"
                      value={reelCta}
                      onChange={(e) => setReelCta(e.target.value)}
                      className="w-full h-8 px-2.5 rounded-lg bg-[#08090c] border border-white/[0.09] text-zinc-100 text-xs font-khmer"
                    />
                  </label>
                  <div className="col-span-2 space-y-1.5">
                    <span className="text-[11px] text-zinc-500 block">Save Location (Folder)</span>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={reelOutputDir}
                        onChange={(e) => {
                          setReelOutputDir(e.target.value);
                          try { localStorage.setItem('studio_reel_output_dir', e.target.value); } catch (_) {}
                        }}
                        placeholder="Default (data/outputs)"
                        className="flex-1 min-w-0 h-8 px-2.5 rounded-lg bg-[#08090c] border border-white/[0.09] text-zinc-100 font-mono text-[11px]"
                      />
                      <button
                        type="button"
                        onClick={handlePickReelFolder}
                        disabled={isPickingFolder}
                        className="h-8 px-2.5 rounded-lg text-[11px] font-medium bg-white/[0.07] hover:bg-white/[0.14] text-zinc-100 border border-white/[0.1] disabled:opacity-40 transition-colors whitespace-nowrap"
                      >
                        {isPickingFolder ? 'Opening…' : 'Browse…'}
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {[
                        { label: 'Default', path: '' },
                        { label: 'Desktop', path: '~/Desktop' },
                        { label: 'Downloads', path: '~/Downloads' },
                        { label: 'Movies', path: '~/Movies' }
                      ].map((preset) => (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() => {
                            setReelOutputDir(preset.path);
                            try { localStorage.setItem('studio_reel_output_dir', preset.path); } catch (_) {}
                          }}
                          className={`px-2 py-0.5 rounded text-[10px] border transition-colors ${
                            reelOutputDir === preset.path
                              ? 'bg-white/[0.12] text-white border-white/25'
                              : 'bg-white/[0.02] text-zinc-400 border-white/[0.07] hover:text-zinc-200'
                          }`}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Split Full Episode into 3, 4, or 5 sequential parts */}
                  <div className="col-span-2 mt-1 pt-3 border-t border-white/[0.08] space-y-2.5">
                    <div>
                      <span className="text-xs font-semibold text-amber-300 font-khmer block">
                        Export ភាគពេញ ឬ បែងចែកភាគ (Full / 3, 4, 5 Parts)
                      </span>
                      <span className="text-[10px] text-zinc-500 font-khmer">
                        អាច Export វីដេអូទាំងមូលជា ១ ឯកសារ ឬបំបែកជា ៣, ៤ ឬ ៥ ភាគតគ្នាដោយកាត់ត្រឹមចន្លោះស្ងាត់!
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="space-y-1">
                        <span className="text-[10px] text-zinc-500 block">Split Parts</span>
                        <Dropdown
                          value={splitPartCount}
                          onChange={(val) => setSplitPartCount(Number(val) as 1 | 3 | 4 | 5)}
                          options={SPLIT_PARTS_OPTIONS}
                        />
                      </div>
                      <div className="space-y-1">
                        <span className="text-[10px] text-zinc-500 block">Part Format</span>
                        <Dropdown
                          value={splitAspect}
                          onChange={(val) => setSplitAspect(val)}
                          options={SPLIT_ASPECT_OPTIONS}
                        />
                      </div>
                    </div>
                    {reviewRunning ? (
                      <p role="status" className="text-xs text-teal-200">Review in progress. Export checks will refresh when it finishes.</p>
                    ) : blocked && (
                      <div role="status" className="space-y-2 rounded-lg border border-amber-400/25 bg-amber-400/5 p-3 text-xs leading-relaxed text-slate-200">
                        <strong className="text-amber-200">Review required before splitting</strong>
                        {!!blocked.failed.length && (
                          <p>Failed batches {blocked.failed.join(', ')}. {blocked.stale && (
                            blocked.changed === null ? 'The old review cannot be matched to this draft.' :
                            'The draft changed. Only failed or changed batches need another pass.'
                          )}</p>
                        )}
                        <ul className="list-disc pl-4">
                          {blocked.reasons.filter(reason => !/^\d+ review batch/.test(reason) || !blocked.failed.length)
                            .map((reason,i) => <li key={i}>{reason}</li>)}
                        </ul>
                        <div className="flex flex-wrap gap-2">
                          {!!blocked.failed.length && (
                            <button type="button" className="rounded-md bg-teal-300 px-2 py-1 font-semibold text-slate-950 disabled:opacity-50"
                              disabled={jobRunning || isExportingReel}
                              onClick={() => blocked.changed === null
                                ? handleWorkforceAction('review', {batchSize: 10})
                                : handleWorkforceAction('retry', {recoverVersion: blocked.version})}>
                              {blocked.changed === null ? 'Review full draft' : blocked.stale
                                ? 'Review ' + reviewCount + ' batches' : 'Retry failed batches'}
                            </button>
                          )}
                          <button type="button" className="text-teal-200 underline" onClick={() => setShowWorkforcePanel(true)}>Review findings</button>
                          <button type="button" className="text-teal-200 underline" onClick={() => setShowReelPanel(false)}>Open subtitles</button>
                          <button type="button" className="text-slate-300 underline" onClick={() => setCheckRevision(n => n + 1)}>Recheck</button>
                        </div>
                      </div>
                    )}
                    <Button
                      size="sm"
                      type="button"
                      onClick={handleSplitEpisodeParts}
                      disabled={!!blocked || reviewRunning || isExportingReel || isExportingVideo || jobRunning}
                      className="w-full h-9 text-xs bg-amber-400 text-black hover:bg-amber-300 rounded-lg font-semibold font-khmer"
                    >
                      {reelBatchStatus ||
                        (splitPartCount === 1
                          ? `Export វីដេអូទាំងមូល (${splitAspect} Full Video)`
                          : `បំបែក & Export ជា ${splitPartCount} ភាគ (Part 1–${splitPartCount})`)}
                    </Button>
                  </div>
                </div>

                {reelCaption && (
                  <div className="p-3 rounded-lg bg-[#08090c] border border-white/[0.07] space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-zinc-400">Facebook Caption</span>
                      <button
                        type="button"
                        onClick={() => navigator.clipboard?.writeText(reelCaption)}
                        className="text-[11px] text-white hover:underline"
                      >
                        Copy
                      </button>
                    </div>
                    <pre className="text-xs text-zinc-300 whitespace-pre-wrap font-sans leading-relaxed">{reelCaption}</pre>
                  </div>
                )}
              </div>

              {/* Sticky Export Buttons */}
              <div className="p-4 border-t border-white/[0.06] flex-shrink-0 flex items-center gap-2">
                <Button
                  size="sm"
                  onClick={handleExportReel}
                  disabled={isExportingReel || jobRunning}
                  className="flex-1 h-9 text-xs bg-teal-300 text-slate-950 hover:bg-teal-200 rounded-lg font-semibold"
                >
                  {reelBatchStatus || (isExportingReel ? 'Exporting…' : 'Generate Reel')}
                </Button>
                {smartReelClips.length > 1 && (
                  <button
                    type="button"
                    onClick={handleExportAllSmartReels}
                    disabled={isExportingReel || jobRunning}
                    className="h-9 px-3 rounded-lg text-xs font-medium bg-white/[0.06] hover:bg-white/[0.12] text-zinc-100 border border-white/[0.1] disabled:opacity-40 transition-colors whitespace-nowrap"
                    title="Export & download all suggested clips sequentially"
                  >
                    Export All ({smartReelClips.length})
                  </button>
                )}
              </div>
            </aside>
            )
          )}
        </main>
      )}

      {/* Keyboard Shortcuts & Workspace Help Modal */}
      {showHelpModal && (
        <div
          onClick={() => setShowHelpModal(false)}
          className="fixed inset-0 bg-black/75 z-50 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-lg border border-[#2a2e37] bg-[#181a1f] p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between border-b border-[#2a2e37] pb-2.5">
              <h3 className="text-sm font-semibold text-zinc-100">Studio Shortcuts &amp; Workflow</h3>
              <button
                type="button"
                onClick={() => setShowHelpModal(false)}
                className="p-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-[#262a33]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2 text-xs text-zinc-300">
              <div className="flex items-center justify-between py-1 border-b border-[#232730]">
                <span>Play / Pause Video</span>
                <kbd className="px-2 py-0.5 rounded bg-[#121316] border border-[#2a2e37] font-mono text-[10px]">Space</kbd>
              </div>
              <div className="flex items-center justify-between py-1 border-b border-[#232730]">
                <span>Jump to Subtitle Segment</span>
                <span className="text-zinc-400">Click #index or timeline block</span>
              </div>
              <div className="flex items-center justify-between py-1 border-b border-[#232730]">
                <span>Move a subtitle</span>
                <span className="text-zinc-400">Drag the middle of either subtitle track</span>
              </div>
              <div className="flex items-center justify-between py-1 border-b border-[#232730]">
                <span>Trim start or end</span>
                <span className="text-zinc-400">Drag an edge · Esc cancels</span>
              </div>
              <div className="flex items-center justify-between py-1 border-b border-[#232730]">
                <span>Edit Timestamps</span>
                <span className="text-zinc-400">Edit start/end fields in Subtitle Editor</span>
              </div>
              <div className="flex items-center justify-between py-1">
                <span>Auto-Repair Overlaps &amp; QC</span>
                <span className="text-zinc-400">Click Repair Timing in Timeline</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Gemini browser preview */}
      <AnimatePresence>
        {screenshotModalOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setScreenshotModalOpen(false)}
            className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-6"
          >
            <motion.div
              initial={{ scale: 0.96 }}
              animate={{ scale: 1 }}
              exit={{ scale: 0.96 }}
              onClick={(e) => e.stopPropagation()}
              className="bg-zinc-950 border border-zinc-800 rounded-xl max-w-4xl w-full overflow-hidden"
            >
              <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-800">
                <span className="text-xs font-medium text-zinc-200">Gemini browser</span>
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="outline" onClick={handlePeekScreenshot}>
                    Refresh
                  </Button>
                  <Button size="icon" variant="ghost" onClick={() => setScreenshotModalOpen(false)}>
                    <X className="w-4 h-4" />
                  </Button>
                </div>
              </div>
              <div className="p-4 bg-black flex items-center justify-center max-h-[75vh] overflow-auto">
                {screenshotSrc ? (
                  <img src={screenshotSrc} alt="Gemini browser" className="rounded max-h-full object-contain" />
                ) : (
                  <span className="text-xs text-zinc-500">No screenshot</span>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

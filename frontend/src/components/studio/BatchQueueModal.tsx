'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, Clock, FileVideo, ListVideo, Loader2, Play, Square, Trash2, Upload, X, XCircle } from 'lucide-react';
import { jobsService } from '@/services';

export interface BatchQueueItem {
  filePath: string;
  fileName: string;
  episodeId?: string;
  jobId?: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
  error?: string;
}

export interface BatchQueueState {
  active: boolean;
  queueId: string | null;
  seriesId?: string;
  currentIndex: number;
  items: BatchQueueItem[];
}

interface BatchQueueModalProps {
  seriesId?: string;
  targetLanguage: string;
  translationStyle: string;
  movieContext: string;
  openJob: (id: string) => Promise<void>;
}

const STATUS_BADGE: Record<BatchQueueItem['status'], string> = {
  pending: 'bg-zinc-800 text-zinc-300 border-zinc-700',
  running: 'bg-teal-500/20 text-teal-200 border-teal-500/40',
  completed: 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40',
  failed: 'bg-red-500/20 text-red-200 border-red-500/40',
  cancelled: 'bg-zinc-800 text-zinc-400 border-zinc-700'
};

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function BatchQueueModal({
  seriesId,
  targetLanguage,
  translationStyle,
  movieContext,
  openJob
}: BatchQueueModalProps) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'upload' | 'paths'>('upload');
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [pathsText, setPathsText] = useState('');
  const [startEpisode, setStartEpisode] = useState(1);
  const [submitting, setSubmitting] = useState(false);
  const [uploadStatus, setUploadStatus] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [queue, setQueue] = useState<BatchQueueState>({
    active: false,
    queueId: null,
    currentIndex: -1,
    items: []
  });

  const refresh = useCallback(async () => {
    try {
      const state = await jobsService.getBatchQueue<BatchQueueState>();
      if (state && Array.isArray(state.items)) setQueue(state);
    } catch {}
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!open && !queue.active) return;
    const id = window.setInterval(() => {
      void refresh();
    }, 3000);
    return () => window.clearInterval(id);
  }, [open, queue.active, refresh]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const parsedPaths = pathsText
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean);

  const readyCount = mode === 'upload' ? selectedFiles.length : parsedPaths.length;

  const addFiles = (incoming: FileList | File[]) => {
    const arr = Array.from(incoming || []);
    if (!arr.length) return;
    setSelectedFiles((prev) => {
      const next = [...prev];
      for (const f of arr) {
        if (next.length >= 50) break;
        if (!next.some((x) => x.name === f.name && x.size === f.size)) {
          next.push(f);
        }
      }
      return next;
    });
    setError('');
  };

  const resolveUploadedPaths = async (files: File[]): Promise<string[]> => {
    const resolved: string[] = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      setUploadStatus(`Preparing ${i + 1}/${files.length}: ${file.name}...`);
      let localPath: string | null = null;
      try {
        const found = await jobsService.findLocal<{ found?: boolean; filePath?: string }>({
          fileName: file.name,
          fileSize: file.size
        });
        if (found?.found && found.filePath) {
          localPath = found.filePath;
        }
      } catch {}

      if (localPath) {
        resolved.push(localPath);
        continue;
      }

      setUploadStatus(`Uploading ${i + 1}/${files.length}: ${file.name}...`);
      const res = await fetch(`/api/jobs/upload-video-only?fileName=${encodeURIComponent(file.name)}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file
      });
      if (!res.ok) {
        let msg = `Upload failed for ${file.name} (${res.status})`;
        try {
          const errJson = await res.json();
          if (errJson?.message || errJson?.error) msg = String(errJson.message || errJson.error);
        } catch {}
        throw new Error(msg);
      }
      const data = await res.json();
      if (!data?.filePath) throw new Error(`Missing uploaded file path for ${file.name}`);
      resolved.push(String(data.filePath));
    }
    return resolved;
  };

  const handleStart = async () => {
    if (readyCount === 0) {
      setError(mode === 'upload' ? 'Select or drop at least one episode file.' : 'Enter at least one local file path.');
      return;
    }
    setSubmitting(true);
    setError('');
    setUploadStatus('');
    try {
      const filePaths = mode === 'upload' ? await resolveUploadedPaths(selectedFiles) : parsedPaths;
      setUploadStatus('Starting batch queue...');
      const next = await jobsService.startBatchQueue<BatchQueueState>({
        filePaths,
        seriesId: seriesId || undefined,
        startEpisode: Math.max(1, Number(startEpisode) || 1),
        targetLanguage,
        translationStyle,
        movieContext
      });
      setQueue(next);
      setSelectedFiles([]);
      setPathsText('');
    } catch (err: any) {
      setError(err?.message || 'Failed to start batch queue');
    } finally {
      setSubmitting(false);
      setUploadStatus('');
    }
  };

  const handleCancel = async () => {
    setCancelling(true);
    setError('');
    try {
      await jobsService.cancelBatchQueue();
      await refresh();
    } catch (err: any) {
      setError(err?.message || 'Failed to cancel batch queue');
    } finally {
      setCancelling(false);
    }
  };

  const completedCount = queue.items.filter((i) => i.status === 'completed').length;

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
          void refresh();
        }}
        title="Multi-episode batch translation queue"
        className={`inline-flex items-center gap-1.5 rounded border px-2 py-1 text-xs transition-colors ${
          queue.active
            ? 'border-teal-500/50 bg-teal-500/15 text-teal-200'
            : 'border-zinc-700 text-zinc-200 hover:text-teal-300'
        }`}
      >
        {queue.active ? <Loader2 size={14} className="animate-spin" /> : <ListVideo size={14} />}
        <span>Batch</span>
        {queue.items.length > 0 && (
          <span className="font-mono text-[10px] text-teal-300">
            {completedCount}/{queue.items.length}
          </span>
        )}
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="fixed inset-0 z-[120] bg-black/70 flex items-center justify-center p-4 text-xs text-zinc-200">
            <section
              role="dialog"
              aria-modal="true"
              aria-label="Multi-episode batch queue"
              className="w-full max-w-2xl max-h-[88vh] overflow-auto bg-[#181a1f] border border-zinc-700 rounded-xl shadow-2xl"
            >
              <header className="flex items-center justify-between border-b border-zinc-700 px-4 py-3">
                <div className="flex items-center gap-2">
                  <ListVideo size={16} className="text-teal-300" />
                  <h2 className="text-sm font-semibold text-zinc-100">Multi-Episode Batch Queue</h2>
                </div>
                <button
                  type="button"
                  aria-label="Close batch queue"
                  onClick={() => setOpen(false)}
                  className="text-zinc-400 hover:text-white"
                >
                  <X size={18} />
                </button>
              </header>

              <div className="p-4 space-y-4">
                {error && (
                  <p role="alert" className="rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-red-200">
                    {error}
                  </p>
                )}

                <div className="flex items-center gap-1.5 rounded-lg bg-[#121316] p-1 w-fit border border-zinc-800">
                  <button
                    type="button"
                    onClick={() => setMode('upload')}
                    className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                      mode === 'upload' ? 'bg-teal-500/20 text-teal-200' : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Upload Files
                  </button>
                  <button
                    type="button"
                    onClick={() => setMode('paths')}
                    className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                      mode === 'paths' ? 'bg-teal-500/20 text-teal-200' : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Local Paths
                  </button>
                </div>

                {mode === 'upload' ? (
                  <div className="space-y-2.5">
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      accept=".mp4,.mkv,.mov,.webm,.avi,.mp3,.wav,.m4a,.srt,.vtt,.ass"
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files) addFiles(e.target.files);
                        e.target.value = '';
                      }}
                    />
                    <div
                      role="button"
                      tabIndex={0}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault();
                        if (!queue.active && !submitting && e.dataTransfer.files?.length) {
                          addFiles(e.dataTransfer.files);
                        }
                      }}
                      onClick={() => {
                        if (!queue.active && !submitting) fileInputRef.current?.click();
                      }}
                      onKeyDown={(e) => {
                        if ((e.key === 'Enter' || e.key === ' ') && !queue.active && !submitting) {
                          e.preventDefault();
                          fileInputRef.current?.click();
                        }
                      }}
                      className="rounded-xl border border-dashed border-zinc-600 hover:border-teal-400/70 bg-[#121316] p-6 text-center cursor-pointer transition-colors space-y-2"
                    >
                      <Upload className="w-6 h-6 mx-auto text-teal-300" />
                      <p className="text-sm font-medium text-zinc-100 font-khmer">
                        ទាញវីដេអូច្រើនភាគដាក់ទីនេះ ឬចុចដើម្បីជ្រើសរើស Files
                      </p>
                      <p className="text-[11px] text-zinc-400">
                        MP4, MKV, MOV, MP3, SRT, VTT · Up to 50 episodes (auto zero-copy if already on disk)
                      </p>
                    </div>

                    {selectedFiles.length > 0 && (
                      <div className="space-y-1.5 max-h-44 overflow-auto">
                        {selectedFiles.map((file, idx) => (
                          <div
                            key={`${file.name}-${file.size}-${idx}`}
                            className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-[#121316] px-3 py-1.5"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <FileVideo size={14} className="text-teal-300 shrink-0" />
                              <span className="truncate text-zinc-100">{file.name}</span>
                              <span className="text-[10px] text-zinc-500 shrink-0">{formatBytes(file.size)}</span>
                            </div>
                            <button
                              type="button"
                              disabled={submitting}
                              aria-label={`Remove ${file.name}`}
                              onClick={() => setSelectedFiles((prev) => prev.filter((_, i) => i !== idx))}
                              className="text-zinc-400 hover:text-red-400 disabled:opacity-40"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <label className="block text-zinc-300 font-medium">
                      Local Episode Paths (1 file path per line, up to 50)
                    </label>
                    <textarea
                      rows={5}
                      disabled={queue.active || submitting}
                      value={pathsText}
                      onChange={(e) => setPathsText(e.target.value)}
                      placeholder={`/Users/you/Movies/Donghua_Ep01.mp4\n/Users/you/Movies/Donghua_Ep02.mp4\n/Users/you/Movies/Donghua_Ep03.mp4`}
                      className="w-full rounded-lg border border-zinc-700 bg-[#121316] p-2.5 font-mono text-[11px] text-zinc-100 focus:border-teal-400 focus:outline-none disabled:opacity-50"
                    />
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 text-[11px] text-zinc-400">
                    <span>{uploadStatus || `${readyCount} file(s) ready`}</span>
                    {seriesId && (
                      <label className="inline-flex items-center gap-1.5 text-zinc-300">
                        <span>Start Ep #</span>
                        <input
                          type="number"
                          min={1}
                          value={startEpisode}
                          disabled={queue.active || submitting}
                          onChange={(e) => setStartEpisode(Math.max(1, Number(e.target.value) || 1))}
                          className="w-16 rounded border border-zinc-700 bg-[#121316] px-2 py-0.5 text-zinc-100"
                        />
                      </label>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    {queue.active && (
                      <button
                        type="button"
                        disabled={cancelling}
                        onClick={handleCancel}
                        className="inline-flex items-center gap-1.5 rounded bg-red-500/20 border border-red-500/40 px-3 py-1.5 text-red-200 hover:bg-red-500/30 disabled:opacity-40"
                      >
                        <Square size={12} />
                        {cancelling ? 'Cancelling...' : 'Cancel Remaining'}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={queue.active || submitting || readyCount === 0}
                      onClick={handleStart}
                      className="inline-flex items-center gap-1.5 rounded bg-teal-400 px-3.5 py-1.5 font-semibold text-zinc-950 hover:bg-teal-300 disabled:opacity-40"
                    >
                      {submitting ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
                      Start Batch ({readyCount})
                    </button>
                  </div>
                </div>

                {queue.items.length > 0 && (
                  <div className="space-y-2 border-t border-zinc-700 pt-3">
                    <div className="flex items-center justify-between text-[11px] text-zinc-400">
                      <span className="uppercase tracking-wide font-semibold">
                        Queue Status ({completedCount}/{queue.items.length} completed)
                      </span>
                      {queue.active && <span className="text-teal-300">Running sequentially...</span>}
                    </div>
                    <div className="space-y-1.5 max-h-60 overflow-auto">
                      {queue.items.map((item, idx) => (
                        <div
                          key={`${item.filePath}-${idx}`}
                          className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-[#121316] px-3 py-2"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              {item.status === 'running' && <Loader2 size={12} className="animate-spin text-teal-300 shrink-0" />}
                              {item.status === 'completed' && <CheckCircle2 size={12} className="text-emerald-400 shrink-0" />}
                              {item.status === 'failed' && <XCircle size={12} className="text-red-400 shrink-0" />}
                              {(item.status === 'pending' || item.status === 'cancelled') && (
                                <Clock size={12} className="text-zinc-500 shrink-0" />
                              )}
                              <span className="truncate font-medium text-zinc-100">{item.fileName}</span>
                              {item.episodeId && (
                                <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-amber-300">
                                  {item.episodeId}
                                </span>
                              )}
                            </div>
                            {item.error && <p className="mt-0.5 text-[11px] text-red-300 truncate">{item.error}</p>}
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className={`rounded border px-1.5 py-0.5 text-[10px] uppercase ${STATUS_BADGE[item.status]}`}>
                              {item.status}
                            </span>
                            {item.jobId && (
                              <button
                                type="button"
                                onClick={() => {
                                  void openJob(item.jobId!).then(() => setOpen(false));
                                }}
                                className="rounded border border-zinc-700 bg-zinc-800 px-2 py-0.5 text-[11px] text-zinc-200 hover:border-teal-400 hover:text-teal-200"
                              >
                                Open
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </section>
          </div>,
          document.body
        )}
    </>
  );
}

import { apiRequest } from './apiClient';

export const jobsService = {
  listJobs<T = any>() {
    return apiRequest<T>('/api/jobs', { method: 'GET' });
  },

  getJob<T = any>(jobId: string) {
    return apiRequest<T>(`/api/jobs/${encodeURIComponent(jobId)}`, { method: 'GET' });
  },

  clearAllJobs<T = any>() {
    return apiRequest<T>('/api/jobs/clear', { method: 'POST', body: {confirmation:'ARCHIVE ALL'} });
  },

  findExistingSrt<T = any>(body: Record<string, unknown>) {
    return apiRequest<T>('/api/jobs/find-existing-srt', {
      method: 'POST',
      body
    });
  },

  findLocal<T = any>(body: Record<string, unknown>) {
    return apiRequest<T>('/api/jobs/find-local', {
      method: 'POST',
      body
    });
  },

  startLocalPath<T = any>(body: Record<string, unknown>) {
    return apiRequest<T>('/api/jobs/local-path', {
      method: 'POST',
      body
    });
  },

  startBatchQueue<T = any>(body: Record<string, unknown>) {
    return apiRequest<T>('/api/jobs/batch-queue', {
      method: 'POST',
      body
    });
  },

  getBatchQueue<T = any>() {
    return apiRequest<T>('/api/jobs/batch-queue', { method: 'GET' });
  },

  cancelBatchQueue<T = any>() {
    return apiRequest<T>('/api/jobs/batch-queue/cancel', { method: 'POST' });
  },

  loadWithSrt<T = any>(body: Record<string, unknown>) {
    return apiRequest<T>('/api/jobs/load-with-srt', {
      method: 'POST',
      body
    });
  },

  restartJob<T = any>(jobId: string, body: Record<string, unknown>) {
    return apiRequest<T>(`/api/jobs/${encodeURIComponent(jobId)}/restart`, {
      method: 'POST',
      body
    });
  },

  cancelJob<T = any>(jobId: string) {
    return apiRequest<T>(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: 'POST'
    });
  },

  muxVideo<T = any>(jobId: string, body: Record<string, unknown>) {
    return apiRequest<T>(`/api/jobs/${encodeURIComponent(jobId)}/mux-video`, {
      method: 'POST',
      body
    });
  },

  updateCues<T = any>(jobId: string, cues: unknown[], revision?: number) {
    return apiRequest<T>(`/api/jobs/${encodeURIComponent(jobId)}/update-cues`, {
      method: 'POST',
      body: revision !== undefined ? { cues, revision } : { cues }
    });
  },

  runQualityCheck<T = any>(jobId: string, body: Record<string, unknown> = {}) {
    return apiRequest<T>(`/api/jobs/${encodeURIComponent(jobId)}/quality-check`, {
      method: 'POST',
      body
    });
  },

  alignVoice<T = any>(jobId: string, body: Record<string, unknown> = {}) {
    return apiRequest<T>(`/api/jobs/${encodeURIComponent(jobId)}/align-voice`, {
      method: 'POST',
      body
    });
  },

  polishTranslation<T = any>(jobId: string, body: Record<string, unknown> = {}) {
    return apiRequest<T>(`/api/jobs/${encodeURIComponent(jobId)}/polish-translation`, {
      method: 'POST',
      body
    });
  },

  async synthesizeTtsWithMeta(body: {
    text: string;
    lang?: string;
    jobId?: string;
    cueIndex?: number;
    gender?: 'male' | 'female';
    engine?: 'edge' | 'voxcpm';
    narratorStyle?: string;
    recapPreview?: boolean;
    narrationTempo?: number;
  }): Promise<{ blob: Blob; engine: 'voxcpm' | 'edge'; usedFallback: boolean }> {
    const res = await fetch('/api/tts', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!res.ok) {
      let msg = `TTS request failed (${res.status})`;
      try {
        const errBody = await res.json();
        if (errBody?.error || errBody?.message) msg = String(errBody.error || errBody.message);
      } catch (_) {}
      throw new Error(msg);
    }
    const headerEngine = res.headers?.get?.('X-TTS-Engine');
    const engine: 'voxcpm' | 'edge' =
      headerEngine === 'voxcpm'
        ? 'voxcpm'
        : headerEngine === 'edge'
          ? 'edge'
          : body.engine === 'voxcpm'
            ? 'voxcpm'
            : 'edge';
    const usedFallback = res.headers?.get?.('X-TTS-Fallback') === 'true';
    return { blob: await res.blob(), engine, usedFallback };
  },

  async synthesizeTts(body: {
    text: string;
    lang?: string;
    jobId?: string;
    cueIndex?: number;
    gender?: 'male' | 'female';
    engine?: 'edge' | 'voxcpm';
    narratorStyle?: string;
    recapPreview?: boolean;
    narrationTempo?: number;
  }): Promise<Blob> {
    const { blob } = await this.synthesizeTtsWithMeta(body);
    return blob;
  }
};

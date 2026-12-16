import { apiRequest } from './apiClient';

export const jobsService = {
  listJobs<T = any>() {
    return apiRequest<T>('/api/jobs', { method: 'GET' });
  },

  getJob<T = any>(jobId: string) {
    return apiRequest<T>(`/api/jobs/${encodeURIComponent(jobId)}`, { method: 'GET' });
  },

  clearAllJobs<T = any>() {
    return apiRequest<T>('/api/jobs/clear', { method: 'POST' });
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
  }
};

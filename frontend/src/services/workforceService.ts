import { apiRequest } from './apiClient';

export interface WorkforceConfigUpdate {
  translatorModel?: string;
  reviewerModel?: string;
  explicitFallbackModel?: string | null;
}

export const workforceService = {
  getState<T = any>() {
    return apiRequest<T>('/api/workforce/state', { method: 'GET' });
  },

  refreshDetection<T = any>() {
    return apiRequest<T>('/api/workforce/detection/refresh', {
      method: 'POST',
      body: {}
    });
  },

  verifyModels<T = any>(body: Record<string, unknown> = {}) {
    return apiRequest<T>('/api/workforce/models/verify', {
      method: 'POST',
      body
    });
  },

  updateConfig<T = any>(config: WorkforceConfigUpdate) {
    return apiRequest<T>('/api/workforce/config', {
      method: 'POST',
      body: config
    });
  },

  runJobAction<T = any>(
    jobId: string,
    action: string,
    body: Record<string, unknown> = {}
  ) {
    return apiRequest<T>(`/api/workforce/jobs/${encodeURIComponent(jobId)}/${action}`, {
      method: 'POST',
      body
    });
  },

  reviewTimestampProposal<T = any>(jobId: string, proposalId: string, decision: 'approve' | 'reject') {
    return apiRequest<T>(
      `/api/workforce/jobs/${encodeURIComponent(jobId)}/timestamps/${encodeURIComponent(proposalId)}/${decision}`,
      { method: 'POST', body: {} }
    );
  }
};

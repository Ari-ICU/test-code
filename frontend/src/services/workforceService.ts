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

  async runJobAction<T = any>(
    jobId: string,
    action: string,
    body: Record<string, unknown> = {}
  ) {
    const root = `/api/workforce/jobs/${encodeURIComponent(jobId)}`;
    if (['start', 'review', 'retry'].includes(action)) {
      const {runId} = await apiRequest<{runId: string}>(root + '/runs/' + action, {method:'POST', body});
      for (;;) {
        const run = await apiRequest<{status:string; message?:string}>(root + '/runs/' + runId, {cache:'no-store'});
        if (run.status === 'error') throw new Error(run.message || 'Review interrupted');
        if (run.status === 'finished') return run as T;
        await new Promise(resolve => setTimeout(resolve, 3000));
      }
    }
    return apiRequest<T>(root + '/' + action, {
      method: 'POST',
      body
    });
  },

  reviewTimestampProposal<T = any>(jobId: string, proposalId: string, decision: 'approve' | 'reject') {
    return apiRequest<T>(
      `/api/workforce/jobs/${encodeURIComponent(jobId)}/proposals/${encodeURIComponent(proposalId)}/${decision}`,
      { method: 'POST', body: {} }
    );
  }
};

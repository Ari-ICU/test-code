import { apiRequest } from './apiClient';

export type AccountProvider = 'gemini' | 'chatgpt';

export interface AccountLaunchParams {
  email?: string;
  provider?: AccountProvider;
  tier?: 'FREE' | 'PLUS' | 'PRO' | 'ULTRA' | 'WORKSPACE' | 'UNKNOWN';
  model?: string;
}

export const accountsService = {
  getPool<T = any>() {
    return apiRequest<T>('/api/accounts', { method: 'GET' });
  },

  detectAll<T = any>() {
    return apiRequest<T>('/api/accounts/detect-all', { method: 'POST' });
  },

  launchNew<T = any>(params: AccountLaunchParams = {}) {
    return apiRequest<T>('/api/accounts/launch-new', {
      method: 'POST',
      body: params
    });
  },

  openChatGptTab(accountId: string) {
    return apiRequest('/api/accounts/' + encodeURIComponent(accountId) + '/chatgpt-tab', { method: 'POST' });
  },

  launchBrowser<T = any>(accountId: string) {
    return apiRequest<T>(`/api/accounts/${encodeURIComponent(accountId)}/launch`, {
      method: 'POST'
    });
  },

  checkAuth<T = any>(accountId: string) {
    return apiRequest<T>(`/api/accounts/${encodeURIComponent(accountId)}/check-auth`, {
      method: 'POST'
    });
  },

  toggleStatus<T = any>(accountId: string) {
    return apiRequest<T>(`/api/accounts/${encodeURIComponent(accountId)}/toggle`, {
      method: 'POST'
    });
  },

  deleteAccount<T = any>(accountId: string) {
    return apiRequest<T>(`/api/accounts/${encodeURIComponent(accountId)}`, {
      method: 'DELETE'
    });
  }
};

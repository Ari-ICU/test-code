import { apiRequest } from './apiClient';

export const browserService = {
  getStatus<T = any>() {
    return apiRequest<T>('/api/browser/status', { method: 'GET' });
  },

  getModels<T = any>(refresh = false) {
    const query = refresh ? '?refresh=true' : '';
    return apiRequest<T>(`/api/browser/models${query}`, { method: 'GET' });
  },

  launch<T = any>() {
    return apiRequest<T>('/api/browser/launch', { method: 'POST' });
  },

  newChat<T = any>() {
    return apiRequest<T>('/api/browser/new-chat', { method: 'POST' });
  },

  getScreenshot<T = any>() {
    return apiRequest<T>('/api/browser/screenshot', { method: 'GET' });
  }
};

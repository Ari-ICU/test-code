import { apiRequest } from './apiClient';

export const authService = {
  getStatus<T = any>() {
    return apiRequest<T>('/api/auth/status', { method: 'GET' });
  },

  login<T = any>(token: string) {
    return apiRequest<T>('/api/auth/login', {
      method: 'POST',
      body: { token }
    });
  }
};

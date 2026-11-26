// Auth calls share the main client, so they send the session cookie and CSRF header.
import api from './axios';

export const login = (data) => api.post('/auth/login', data);
export const logout = () => api.post('/auth/logout');
export const me = () => api.get('/auth/me');
export const forgotPassword = (email) => api.post('/auth/forgot-password', { email });
export const checkResetToken = (token) => api.get(`/auth/reset-password/${token}`);
export const resetPassword = (token, password) => api.post(`/auth/reset-password/${token}`, { password });

export default api;

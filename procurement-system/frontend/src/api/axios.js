import axios from 'axios';

// The session lives in an httpOnly cookie set by the API: page scripts never see a token.
// Every call sends the cookie (withCredentials) and X-Requested-With, which the API
// requires on state-changing requests as CSRF protection.
const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || '/api',
  headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
  withCredentials: true,
});

/** Request options for polls (badges, notifications, auto-refresh). Background calls do
 *  not count as activity, so an open but unused tab still signs out after the idle limit. */
export const background = { headers: { 'X-Background': '1' } };

api.interceptors.request.use((config) => {
  // With the JSON default above, axios would serialise FormData to JSON and drop
  // the files. Let the browser set multipart/form-data with its boundary instead.
  if (typeof FormData !== 'undefined' && config.data instanceof FormData) {
    config.headers.delete?.('Content-Type');
  }
  return config;
});

// Paths whose 401 is an answer, not an ended session (wrong password, boot check).
const QUIET_401 = ['/auth/login', '/auth/me', '/auth/change-password', '/users/change-my-password'];

let redirecting = false;
api.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error.response?.status;
    const url = error.config?.url || '';
    if (status === 401 && !QUIET_401.some((p) => url.startsWith(p)) && !redirecting) {
      redirecting = true;
      const reason = error.response?.data?.message || 'Your session ended. Please log in again.';
      try { sessionStorage.setItem('session_end_reason', reason); } catch { /* private mode */ }
      const here = window.location.pathname + window.location.search;
      const next = here.startsWith('/login') ? '' : `?next=${encodeURIComponent(here)}`;
      window.location.assign(`/login${next}`);
    }
    return Promise.reject(error);
  },
);

export default api;

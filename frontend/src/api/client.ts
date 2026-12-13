import axios from 'axios';

/**
 * Where the API lives.
 * - Local dev: the FastAPI server on :8000.
 * - Deployed (Vercel): the same site, because /api/* is routed to the Python function.
 * VITE_API_URL overrides both.
 */
export const API_URL: string = import.meta.env.VITE_API_URL ?? (import.meta.env.DEV ? 'http://localhost:8000' : '');

/** 'ws' = instant updates over a live connection (local server); 'poll' = check for changes every few seconds (Vercel). */
export const REALTIME: 'ws' | 'poll' = (import.meta.env.VITE_REALTIME as 'ws' | 'poll' | undefined) ?? (import.meta.env.DEV ? 'ws' : 'poll');

const api = axios.create({ baseURL: API_URL });

/** When this browser last saved something. The background change check waits until things are quiet. */
let lastWriteAt = 0;
export const msSinceLastWrite = () => Date.now() - lastWriteAt;

api.interceptors.request.use((config) => {
  if (config.method && config.method.toLowerCase() !== 'get') lastWriteAt = Date.now();
  const token = localStorage.getItem('taskboard_token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (res) => { if (res.config.method && res.config.method.toLowerCase() !== 'get') lastWriteAt = Date.now(); return res; },
  (err) => {
    const isAuthRequest = /\/api\/auth\/(login|register)$/.test(err.config?.url ?? '');
    // Only an expired/revoked session (a request that carried a token) sends you to sign in.
    // Requests fired after you logged out carry no token: leave the landing page alone.
    const hadToken = !!err.config?.headers?.Authorization;
    if (err.response?.status === 401 && !isAuthRequest && hadToken) {
      localStorage.removeItem('taskboard_token');
      localStorage.removeItem('taskboard_user');
      window.location.href = '/login';
    }
    return Promise.reject(err);
  }
);

export default api;

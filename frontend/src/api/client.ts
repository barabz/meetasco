import axios from 'axios';

const api = axios.create({ baseURL: 'http://localhost:8000' });

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('taskboard_token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (res) => res,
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

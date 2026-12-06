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
    if (err.response?.status === 401 && !isAuthRequest) {
      localStorage.removeItem('taskboard_token');
      localStorage.removeItem('taskboard_user');
      window.location.href = '/login';
    }
    return Promise.reject(err);
  }
);

export default api;

import axios from 'axios';

export const api = axios.create({ baseURL: import.meta.env.VITE_API_URL || 'http://localhost:5000/api' });

api.interceptors.request.use((c) => {
  try { const t = localStorage.getItem('sps_token'); if (t) c.headers.Authorization = `Bearer ${t}`; } catch { /* storage unavailable */ }
  return c;
});
// An expired or revoked session sends the user back to the login screen.
api.interceptors.response.use((r) => r, (e) => {
  if (e.response?.status === 401 && !String(e.config?.url).includes('/auth/login')) window.dispatchEvent(new Event('sps-logout'));
  return Promise.reject(e);
});

export const errMsg = (e, fallback = 'Something went wrong. Please try again.') => e?.response?.data?.message || fallback;

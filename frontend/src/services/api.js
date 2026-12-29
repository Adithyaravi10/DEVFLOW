import axios from 'axios';

const apiOrigin = String(import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '');
const baseURL = apiOrigin ? `${apiOrigin}/api` : '/api';

export const api = axios.create({ baseURL, timeout: 180000, withCredentials: true });

api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error?.response?.status === 401 && typeof window !== 'undefined') {
      window.dispatchEvent(new Event('devflow:unauthorized'));
    }
    return Promise.reject(error);
  }
);

export function getErrorMessage(err) {
  if (err?.response?.data?.error?.message) {
    const details = err.response.data.error.details;
    if (Array.isArray(details) && details.length > 0) {
      return `${err.response.data.error.message}: ${details.map((d) => d.message).join('; ')}`;
    }
    return err.response.data.error.message;
  }
  if (err?.code === 'ECONNABORTED') return 'The request timed out.';
  return err?.message || 'Something went wrong.';
}

export async function get(path, config) {
  const { data } = await api.get(path, config);
  return data;
}

export async function post(path, body, config) {
  const { data } = await api.post(path, body, config);
  return data;
}

export async function put(path, body, config) {
  const { data } = await api.put(path, body, config);
  return data;
}

export async function remove(path, config) {
  const { data } = await api.delete(path, config);
  return data;
}

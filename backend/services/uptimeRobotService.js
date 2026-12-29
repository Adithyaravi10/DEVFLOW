const axios = require('axios');
const { AppError } = require('../utils/errors');
const settingsService = require('./settingsService');

const API_BASE = 'https://api.uptimerobot.com/v3';
const TIMEOUT = 20000;
const MAX_PAGE_SIZE = 50;

const TYPE_NAMES = {
  1: 'http',
  2: 'keyword',
  3: 'ping',
  4: 'port',
  5: 'heartbeat',
  http: 'http',
  http_s: 'http',
  keyword: 'keyword',
  ping: 'ping',
  port: 'port',
  heartbeat: 'heartbeat',
};

function mapUptimeError(err, context) {
  if (err instanceof AppError) return err;
  const status = err.response && err.response.status;
  const data = (err.response && err.response.data) || {};
  const message = data.message || (data.error && data.error.message) || data.error || '';
  if (err.code === 'ECONNABORTED') return new AppError(504, 'UptimeRobot did not respond in time. Try again.');
  if (status === 401 || status === 403) {
    return new AppError(401, 'UptimeRobot rejected the API key. Add a valid read-only API key on the Settings page.');
  }
  if (status === 429) return new AppError(429, 'UptimeRobot rate limit reached. Wait a minute before you refresh again.');
  if (status === 404) return new AppError(404, `${context || 'UptimeRobot resource'} not found.`);
  if (status === 400) return new AppError(400, `UptimeRobot rejected the request: ${typeof message === 'string' ? message : 'invalid input'}`);
  return new AppError(502, `UptimeRobot API error${status ? ` (HTTP ${status})` : ''}: ${typeof message === 'string' && message ? message : err.message || 'request failed'}`);
}

/** Map UptimeRobot v3 monitor status strings to simple DevFlow status keys. */
function normalizeStatus(raw) {
  const s = String(raw || '').toLowerCase().replace(/\s+/g, '_');
  if (['up', 'online', 'started'].includes(s)) return 'up';
  if (['seems_down', 'warning'].includes(s)) return 'seems_down';
  if (['down', 'offline'].includes(s)) return 'down';
  if (['paused', 'stopped'].includes(s)) return 'paused';
  if (['not_checked', 'pending', 'new', 'unknown'].includes(s)) return 'pending';
  return s || 'unknown';
}

function normalizeType(raw) {
  if (raw === null || raw === undefined) return null;
  const key = typeof raw === 'number' ? raw : String(raw).toLowerCase();
  return TYPE_NAMES[key] || String(raw).toLowerCase();
}

function pickResponseTime(m) {
  const candidates = [
    m.responseTime,
    m.response_time,
    m.averageResponseTime,
    m.avgResponseTime,
    m.avg_response_time,
    m.average_response_time,
  ];
  if (m.responseTimes && typeof m.responseTimes === 'object') {
    candidates.push(m.responseTimes.average, m.responseTimes.avg, m.responseTimes.last);
  }
  for (const c of candidates) {
    if (c === null || c === undefined || c === '') continue;
    const n = Number(c);
    if (Number.isFinite(n)) return Math.round(n);
  }
  return null;
}

function normalizeMonitor(m) {
  const monitor = m || {};
  return {
    id: monitor.id,
    name: monitor.friendlyName || monitor.friendly_name || monitor.name || `Monitor ${monitor.id}`,
    url: monitor.url || monitor.URL || null,
    type: normalizeType(monitor.type),
    status: normalizeStatus(monitor.status),
    rawStatus: monitor.status ?? null,
    intervalSeconds: Number(monitor.interval) > 0 ? Number(monitor.interval) : null,
    responseTimeMs: pickResponseTime(monitor),
    createdAt: monitor.createDatetime || monitor.createdAt || monitor.created_at || null,
    lastUpdated: monitor.updatedAt || monitor.updated_at || monitor.lastUpdated || null,
  };
}

function unwrapMonitor(payload) {
  if (!payload) return null;
  if (Array.isArray(payload.data)) return payload.data[0] || null;
  if (payload.data && typeof payload.data === 'object') return payload.data;
  if (payload.monitor && typeof payload.monitor === 'object') return payload.monitor;
  if (payload.id !== undefined) return payload;
  return null;
}

async function resolveKey(apiKeyOverride) {
  if (apiKeyOverride) return apiKeyOverride;
  const { apiKey } = await settingsService.getUptimeRobotKey();
  if (!apiKey) throw new AppError(400, 'UptimeRobot is not configured. Add a read-only API key on the Settings page.');
  return apiKey;
}

async function request(path, { apiKey, params } = {}) {
  const key = await resolveKey(apiKey);
  try {
    const res = await axios.get(`${API_BASE}${path}`, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      params,
      timeout: TIMEOUT,
      maxContentLength: 1024 * 1024,
    });
    return res;
  } catch (err) {
    throw mapUptimeError(err);
  }
}

/** Fetch monitors from UptimeRobot API v3. No background polling is done here. */
async function listMonitors({ limit = 50, offset = 0, search, apiKey } = {}) {
  const pageLimit = Math.min(Math.max(Number(limit) || 50, 1), MAX_PAGE_SIZE);
  const pageOffset = Math.max(Number(offset) || 0, 0);
  const params = { limit: pageLimit, offset: pageOffset };
  if (search && String(search).trim()) params.search = String(search).trim().slice(0, 100);
  const res = await request('/monitors', { apiKey, params });
  const payload = res.data || {};
  const rawList = Array.isArray(payload.data)
    ? payload.data
    : Array.isArray(payload.monitors)
      ? payload.monitors
      : Array.isArray(payload)
        ? payload
        : [];
  const monitors = rawList.map(normalizeMonitor);
  const pagination = payload.pagination || {};
  const total = Number(pagination.total ?? payload.total ?? monitors.length) || monitors.length;
  return { monitors, total, limit: pageLimit, offset: pageOffset };
}

/** Fetch one monitor with its full details. */
async function getMonitor(id, { apiKey } = {}) {
  const monitorId = Number(id);
  if (!Number.isInteger(monitorId) || monitorId <= 0) throw new AppError(400, 'Invalid UptimeRobot monitor id');
  const res = await request(`/monitors/${monitorId}`, { apiKey });
  const raw = unwrapMonitor(res.data);
  if (!raw) throw new AppError(404, 'UptimeRobot monitor not found.');
  return { monitor: normalizeMonitor(raw) };
}

/** Verify the API key with the smallest possible request (one monitor). */
async function verifyConnection({ apiKey } = {}) {
  const result = await listMonitors({ limit: 1, apiKey });
  return { connected: true, totalMonitors: result.total };
}

module.exports = {
  API_BASE,
  normalizeStatus,
  normalizeType,
  normalizeMonitor,
  mapUptimeError,
  listMonitors,
  getMonitor,
  verifyConnection,
};

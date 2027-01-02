const axios = require('axios');
const { AppError, badRequest } = require('../utils/errors');
const settingsService = require('./settingsService');

const API_BASE = 'https://api.render.com/v1';
const TIMEOUT = 20000;

function mapRenderError(err, context) {
  if (err instanceof AppError) return err;
  const status = err.response && err.response.status;
  const data = (err.response && err.response.data) || {};
  const message = data.message || (data.error && data.error.message) || data.detail || '';
  if (err.code === 'ECONNABORTED') return new AppError(504, 'Render did not respond in time. Try again.');
  if (status === 401) return new AppError(401, 'Render rejected the API key. Check the key on the Settings page.');
  if (status === 402) return new AppError(402, 'Render requires billing information for this request. Use a free instance only.');
  if (status === 403) return new AppError(403, 'Render refused the request for this account or token scope.');
  if (status === 404) return new AppError(404, `${context || 'Render resource'} not found.`);
  if (status === 409) return new AppError(409, `${context || 'Render resource'} already exists or conflicts with the current state.`);
  if (status === 400) return new AppError(400, `Render rejected the request: ${message || 'invalid input'}`);
  if (status === 429) return new AppError(429, 'Render rate limit reached. Try again in a moment.');
  return new AppError(502, `Render API error${status ? ` (HTTP ${status})` : ''}: ${message || err.message || 'request failed'}`);
}

async function resolveApiKey(apiKeyOverride) {
  if (apiKeyOverride) return apiKeyOverride;
  const { apiKey } = await settingsService.getRenderApiKey();
  if (!apiKey) throw new AppError(400, 'Render is not configured. Add an API key on the Settings page.');
  return apiKey;
}

async function request(method, path, { apiKey, params, data, timeout = TIMEOUT } = {}) {
  const key = await resolveApiKey(apiKey);
  try {
    const res = await axios({
      method,
      url: `${API_BASE}${path}`,
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: 'application/json',
        ...(data !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      params,
      data,
      timeout,
      maxContentLength: 2 * 1024 * 1024,
    });
    return res;
  } catch (err) {
    throw mapRenderError(err);
  }
}

function normalizeImagePath(image) {
  const value = String(image || '').trim();
  if (!value) throw badRequest('A Docker image is required.');
  if (value.includes('://')) throw badRequest('Enter a Docker image reference, not a URL.');
  // Docker Hub images without an explicit registry are normalized to docker.io.
  const firstSegment = value.split('/')[0] || '';
  const hasRegistry = firstSegment.includes('.') || firstSegment.includes(':') || firstSegment === 'localhost';
  if (!hasRegistry) {
    return `docker.io/${value}`;
  }
  return value;
}

function pickOwnerId(owner) {
  if (!owner || typeof owner !== 'object') return null;
  return owner.id || owner.ownerId || owner.workspaceId || owner.owner_id || null;
}

function normalizeOwner(owner) {
  const item = owner && owner.owner ? owner.owner : owner;
  return {
    id: pickOwnerId(item),
    name: item.name || item.workspaceName || item.ownerName || null,
    type: item.type || item.ownerType || null,
    email: item.email || null,
  };
}

async function listOwners({ apiKey } = {}) {
  const res = await request('get', '/owners', { apiKey });
  const raw = Array.isArray(res.data)
    ? res.data
    : Array.isArray(res.data && res.data.owners)
      ? res.data.owners
      : Array.isArray(res.data && res.data.data)
        ? res.data.data
        : [];
  return raw.map(normalizeOwner).filter((o) => o.id);
}

async function verifyConnection({ apiKey } = {}) {
  const owners = await listOwners({ apiKey });
  if (owners.length === 0) throw new AppError(400, 'Render API key is valid but no workspace was found.');
  return { connected: true, owners: owners.length, ownerId: owners[0].id, workspace: owners[0].name || null };
}

function normalizeService(service) {
  const s = service && service.service ? service.service : service;
  const details = s.serviceDetails || s.details || {};
  return {
    id: s.id || null,
    name: s.name || null,
    type: s.type || null,
    ownerId: s.ownerId || null,
    url: details.url || s.url || s.serviceUrl || null,
    dashboardUrl: s.dashboardUrl || null,
    suspended: s.suspended || null,
    autoDeploy: s.autoDeploy || null,
    plan: details.plan || null,
    region: details.region || null,
    runtime: details.runtime || null,
    createdAt: s.createdAt || null,
    updatedAt: s.updatedAt || null,
  };
}

function normalizeDeploy(deploy) {
  const d = deploy && deploy.deploy ? deploy.deploy : deploy;
  return {
    id: d.id || null,
    status: d.status || null,
    commitId: d.commitId || null,
    imageUrl: d.imageUrl || null,
    createdAt: d.createdAt || null,
    updatedAt: d.updatedAt || null,
    finishedAt: d.finishedAt || null,
  };
}

function normalizeLog(log) {
  const l = log && log.log ? log.log : log;
  return {
    timestamp: l.timestamp || l.time || l.createdAt || null,
    message: l.message || l.text || l.log || '',
    level: l.level || null,
    resource: l.resource || l.resourceId || null,
  };
}

async function createWebService({
  name,
  image,
  plan = 'free',
  region = 'oregon',
  healthCheckPath = '/',
  startCommand,
  envVars,
  ownerId,
  apiKey,
} = {}) {
  const serviceName = String(name || '').trim();
  if (!serviceName) throw badRequest('A service name is required.');
  if (plan !== 'free') throw new AppError(400, 'Render integration supports free instances only. Paid plans are not allowed.');

  const owners = ownerId ? [{ id: ownerId }] : await listOwners({ apiKey });
  const owner = ownerId || (owners[0] && owners[0].id);
  if (!owner) throw new AppError(400, 'No Render workspace found for this API key.');

  const imagePath = normalizeImagePath(image);
  const payload = {
    type: 'web_service',
    name: serviceName,
    ownerId: owner,
    image: {
      ownerId: owner,
      imagePath,
    },
    serviceDetails: {
      runtime: 'image',
      plan: 'free',
      region: region || 'oregon',
      numInstances: 1,
      healthCheckPath: healthCheckPath || '/',
      envSpecificDetails: startCommand ? { dockerCommand: String(startCommand).trim() } : {},
    },
  };

  if (Array.isArray(envVars) && envVars.length > 0) {
    payload.envVars = envVars
      .filter((v) => v && v.key)
      .map((v) => ({ key: String(v.key), value: String(v.value ?? '') }));
  }

  const res = await request('post', '/services', { apiKey, data: payload });
  const body = res.data || {};
  const service = body.service || body;
  const deployId = body.deployId || (body.deploy && body.deploy.id) || null;
  return {
    service: normalizeService(service),
    deployId,
    deploy: deployId ? { id: deployId } : null,
  };
}

async function getService(serviceId, { apiKey } = {}) {
  const id = String(serviceId || '').trim();
  if (!id) throw badRequest('Service id is required.');
  const res = await request('get', `/services/${encodeURIComponent(id)}`, { apiKey });
  const body = res.data || {};
  return { service: normalizeService(body.service || body) };
}

async function triggerDeploy(serviceId, { imageUrl, clearCache, deployMode, apiKey } = {}) {
  const id = String(serviceId || '').trim();
  if (!id) throw badRequest('Service id is required.');
  const body = {};
  if (imageUrl) body.imageUrl = normalizeImagePath(imageUrl);
  if (clearCache !== undefined) body.clearCache = Boolean(clearCache);
  if (deployMode) body.deployMode = deployMode;
  const res = await request('post', `/services/${encodeURIComponent(id)}/deploys`, { apiKey, data: body });
  const payload = res.data || {};
  return { deploy: normalizeDeploy(payload.deploy || payload) };
}

async function listDeploys(serviceId, { limit = 20, apiKey } = {}) {
  const id = String(serviceId || '').trim();
  if (!id) throw badRequest('Service id is required.');
  const res = await request('get', `/services/${encodeURIComponent(id)}/deploys`, { apiKey, params: { limit } });
  const payload = res.data || {};
  const raw = Array.isArray(payload)
    ? payload
    : Array.isArray(payload.deploys)
      ? payload.deploys
      : Array.isArray(payload.data)
        ? payload.data
        : [];
  return { deploys: raw.map(normalizeDeploy) };
}

async function getDeploy(serviceId, deployId, { apiKey } = {}) {
  const sid = String(serviceId || '').trim();
  const did = String(deployId || '').trim();
  if (!sid || !did) throw badRequest('Service id and deploy id are required.');
  const res = await request('get', `/services/${encodeURIComponent(sid)}/deploys/${encodeURIComponent(did)}`, { apiKey });
  const payload = res.data || {};
  return { deploy: normalizeDeploy(payload.deploy || payload) };
}

async function listLogs({ ownerId, resourceId, startTime, endTime, limit = 100, direction = 'backward', apiKey } = {}) {
  let owner = ownerId;
  if (!owner) {
    const owners = await listOwners({ apiKey });
    owner = owners[0] && owners[0].id;
  }
  if (!owner) throw new AppError(400, 'No Render workspace found for this API key.');
  const params = { ownerId: owner, limit, direction };
  if (resourceId) params.resource = resourceId;
  if (startTime) params.startTime = startTime;
  if (endTime) params.endTime = endTime;
  const res = await request('get', '/logs', { apiKey, params });
  const payload = res.data || {};
  const raw = Array.isArray(payload)
    ? payload
    : Array.isArray(payload.logs)
      ? payload.logs
      : Array.isArray(payload.data)
        ? payload.data
        : [];
  return {
    logs: raw.map(normalizeLog),
    hasMore: Boolean(payload.hasMore),
    nextStartTime: payload.nextStartTime || null,
    nextEndTime: payload.nextEndTime || null,
  };
}

async function deleteService(serviceId, { apiKey } = {}) {
  const id = String(serviceId || '').trim();
  if (!id) throw badRequest('Service id is required.');
  await request('delete', `/services/${encodeURIComponent(id)}`, { apiKey });
  return { deleted: true };
}

module.exports = {
  API_BASE,
  TIMEOUT,
  mapRenderError,
  resolveApiKey,
  requireApiKey: resolveApiKey,
  normalizeImagePath,
  listOwners,
  getOwners: listOwners,
  verifyConnection,
  createWebService,
  createService: createWebService,
  createRenderService: createWebService,
  getService,
  getRenderService: getService,
  triggerDeploy,
  triggerDeployment: triggerDeploy,
  deploy: triggerDeploy,
  listDeploys,
  listDeployments: listDeploys,
  getDeploy,
  listLogs,
  getLogs: listLogs,
  deleteService,
  removeService: deleteService,
};

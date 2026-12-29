const axios = require('axios');
const { AppError } = require('../utils/errors');
const settingsService = require('./settingsService');

const API_BASE = 'https://hub.docker.com/v2';
const TIMEOUT = 15000;

function mapHubError(err, context) {
  if (err instanceof AppError) return err;
  const status = err.response && err.response.status;
  const data = (err.response && err.response.data) || {};
  const detail = data.detail || data.message || data.errmsg || '';
  if (err.code === 'ECONNABORTED') return new AppError(504, 'Docker Hub did not respond in time. Try again.');
  if (status === 401) {
    return new AppError(401, 'Docker Hub rejected the credentials. Check the username and access token on the Settings page.');
  }
  if (status === 403) return new AppError(403, 'Docker Hub refused the request for this account.');
  if (status === 404) return new AppError(404, `${context || 'Docker Hub resource'} not found for this account.`);
  if (status === 429) return new AppError(429, 'Docker Hub rate limit reached. Try again in a moment.');
  if (status === 400) return new AppError(400, `Docker Hub rejected the request: ${detail || 'invalid input'}`);
  return new AppError(502, `Docker Hub API error${status ? ` (HTTP ${status})` : ''}: ${detail || err.message || 'request failed'}`);
}

async function requireCredentials() {
  const { username, token } = await settingsService.getDockerhubCredentials();
  if (!username || !token) {
    throw new AppError(400, 'Docker Hub credentials are not configured. Add them on the Settings page.');
  }
  return { username, token };
}

/** Exchange the username and personal access token for a short-lived Docker Hub JWT. */
async function login({ username, token } = {}) {
  const creds = username && token ? { username, token } : await requireCredentials();
  let res;
  try {
    res = await axios.post(
      `${API_BASE}/users/login`,
      { username: creds.username, password: creds.token },
      { headers: { 'Content-Type': 'application/json' }, timeout: TIMEOUT }
    );
  } catch (err) {
    throw mapHubError(err, 'Docker Hub account');
  }
  const jwt = res.data && res.data.token;
  if (!jwt) throw new AppError(502, 'Docker Hub did not return a login token.');
  return { jwt, username: creds.username };
}

async function hubGet(path, { jwt, params, context } = {}) {
  try {
    const res = await axios.get(`${API_BASE}${path}`, {
      headers: { Authorization: `Bearer ${jwt}`, Accept: 'application/json' },
      params,
      timeout: TIMEOUT,
      maxContentLength: 1024 * 1024,
    });
    return res.data || {};
  } catch (err) {
    throw mapHubError(err, context);
  }
}

const enc = (value) => encodeURIComponent(String(value));

/** Authenticated Docker Hub account information. */
async function getAccountInfo({ username, token } = {}) {
  const auth = await login({ username, token });
  let data;
  try {
    data = await hubGet('/user/', { jwt: auth.jwt, context: 'Docker Hub account' });
  } catch (err) {
    // Some token types cannot read /user/. Fall back to the public user profile.
    if (!(err instanceof AppError) || err.status !== 404) throw err;
    data = await hubGet(`/users/${enc(auth.username)}/`, { jwt: auth.jwt, context: 'Docker Hub user' });
  }
  return {
    account: {
      username: data.username || auth.username,
      fullName: data.full_name || null,
      email: data.email || null,
      company: data.company || null,
      location: data.location || null,
      profileUrl: data.profile_url || null,
      dateJoined: data.date_joined || null,
      authenticated: true,
      registry: 'registry-1.docker.io',
    },
  };
}

async function listRepositories({ username, token, page = 1, pageSize = 25, search } = {}) {
  const creds = username && token ? { username, token } : await requireCredentials();
  const auth = await login(creds);
  const p = Math.max(1, Number(page) || 1);
  const ps = Math.max(1, Math.min(Number(pageSize) || 25, 100));
  const data = await hubGet(`/repositories/${enc(creds.username)}/`, {
    jwt: auth.jwt,
    params: { page: p, page_size: ps, ordering: 'last_updated' },
    context: 'Docker Hub repositories',
  });
  let repositories = (Array.isArray(data.results) ? data.results : []).map((r) => ({
    name: r.name,
    namespace: r.namespace || creds.username,
    fullName: `${r.namespace || creds.username}/${r.name}`,
    description: r.description || null,
    isPrivate: Boolean(r.is_private),
    repositoryType: r.repository_type || null,
    status: r.status || null,
    lastUpdated: r.last_updated || null,
    pullCount: Number(r.pull_count) || 0,
    starCount: Number(r.star_count) || 0,
  }));
  if (search && String(search).trim()) {
    const q = String(search).trim().toLowerCase();
    repositories = repositories.filter((r) => r.name.toLowerCase().includes(q) || (r.description || '').toLowerCase().includes(q));
  }
  return {
    account: creds.username,
    registry: 'registry-1.docker.io',
    repositories,
    total: Number(data.count) || repositories.length,
    page: p,
    pageSize: ps,
  };
}

async function getRepository(name, { username, token } = {}) {
  const creds = username && token ? { username, token } : await requireCredentials();
  const auth = await login(creds);
  const r = await hubGet(`/repositories/${enc(creds.username)}/${enc(name)}/`, {
    jwt: auth.jwt,
    context: 'Docker Hub repository',
  });
  const namespace = r.namespace || creds.username;
  return {
    repository: {
      name: r.name || name,
      namespace,
      fullName: `${namespace}/${r.name || name}`,
      description: r.description || null,
      isPrivate: Boolean(r.is_private),
      repositoryType: r.repository_type || null,
      status: r.status || null,
      lastUpdated: r.last_updated || null,
      pullCount: Number(r.pull_count) || 0,
      starCount: Number(r.star_count) || 0,
      registry: 'registry-1.docker.io',
    },
  };
}

function mapTag(t, repository) {
  const images = Array.isArray(t.images) ? t.images : [];
  const first = images[0] || {};
  return {
    name: t.name,
    repository,
    fullName: `${repository}:${t.name}`,
    digest: t.digest || null,
    fullSize: Number(t.full_size) || null,
    lastUpdated: t.last_updated || null,
    lastUpdatedBy: t.last_updated_by || null,
    status: t.tag_status || null,
    architecture: first.architecture || null,
    os: first.os || null,
    images: images.map((i) => ({
      architecture: i.architecture || null,
      os: i.os || null,
      variant: i.variant || null,
      digest: i.digest || null,
      size: Number(i.size) || null,
      status: i.status || null,
    })),
  };
}

async function listTags(name, { username, token, page = 1, pageSize = 25 } = {}) {
  const creds = username && token ? { username, token } : await requireCredentials();
  const auth = await login(creds);
  const p = Math.max(1, Number(page) || 1);
  const ps = Math.max(1, Math.min(Number(pageSize) || 25, 100));
  const repository = `${creds.username}/${name}`;
  const data = await hubGet(`/repositories/${enc(creds.username)}/${enc(name)}/tags`, {
    jwt: auth.jwt,
    params: { page: p, page_size: ps, ordering: 'last_updated' },
    context: 'Docker Hub image tags',
  });
  const tags = (Array.isArray(data.results) ? data.results : []).map((t) => mapTag(t, repository));
  return {
    repository,
    registry: 'registry-1.docker.io',
    tags,
    total: Number(data.count) || tags.length,
    page: p,
    pageSize: ps,
  };
}

/** Image metadata for one tag: digest, size, architectures and OS. */
async function getTag(name, tag, { username, token } = {}) {
  const creds = username && token ? { username, token } : await requireCredentials();
  const auth = await login(creds);
  const repository = `${creds.username}/${name}`;
  const t = await hubGet(`/repositories/${enc(creds.username)}/${enc(name)}/tags/${enc(tag)}`, {
    jwt: auth.jwt,
    context: 'Docker Hub image tag',
  });
  return {
    repository,
    registry: 'registry-1.docker.io',
    tag: mapTag(t, repository),
  };
}

module.exports = {
  API_BASE,
  mapHubError,
  login,
  getAccountInfo,
  listRepositories,
  getRepository,
  listTags,
  getTag,
};

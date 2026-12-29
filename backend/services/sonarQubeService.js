const axios = require('axios');
const { AppError, badRequest } = require('../utils/errors');
const settingsService = require('./settingsService');
const { validateSonarQubeUrl } = require('../utils/urlValidation');

const TIMEOUT = 20000;
const METRIC_KEYS = [
  'bugs',
  'vulnerabilities',
  'code_smells',
  'coverage',
  'duplicated_lines_density',
  'ncloc',
  'sqale_index',
  'reliability_rating',
  'security_rating',
  'sqale_rating',
  'security_hotspots',
  'alert_status',
].join(',');

function mapSonarError(err, context) {
  if (err instanceof AppError) return err;
  const status = err.response && err.response.status;
  const data = (err.response && err.response.data) || {};
  const errors = Array.isArray(data.errors) && data.errors[0] && data.errors[0].msg;
  if (err.code === 'ECONNABORTED') return new AppError(504, 'SonarQube did not respond in time. Check the server and try again.');
  if (!err.response) {
    return new AppError(503, 'SonarQube is not reachable. Check the server URL and that SonarQube is running.');
  }
  if (status === 401) return new AppError(401, 'SonarQube rejected the token. Check the user token on the Settings page.');
  if (status === 403) return new AppError(403, 'SonarQube refused the request. The token needs permission for this project.');
  if (status === 404) return new AppError(404, `${context || 'SonarQube resource'} not found on this SonarQube server.`);
  if (status === 400) return new AppError(400, `SonarQube rejected the request: ${errors || 'invalid input'}`);
  return new AppError(502, `SonarQube API error${status ? ` (HTTP ${status})` : ''}: ${errors || err.message || 'request failed'}`);
}

async function resolveConfig(overrides = {}) {
  const stored = await settingsService.getSonarQubeConfig();
  const rawUrl = overrides.url || stored.url;
  const token = overrides.token || stored.token;
  if (!rawUrl || !token) {
    throw new AppError(400, 'SonarQube is not configured. Add the server URL and user token on the Settings page.');
  }
  // Validate the stored and environment URLs too, not only the values sent from the Settings page.
  const url = validateSonarQubeUrl(rawUrl);
  return { url, token };
}

async function sonarGet(path, params, { url, token, responseType, timeout = TIMEOUT } = {}) {
  const cfg = url && token ? { url, token } : await resolveConfig();
  try {
    const res = await axios.get(`${cfg.url}${path}`, {
      headers: { Authorization: `Bearer ${cfg.token}`, Accept: 'application/json' },
      params,
      timeout,
      responseType,
      maxContentLength: 2 * 1024 * 1024,
      // Do not follow redirects, so the SonarQube URL cannot forward a request to another host.
      maxRedirects: 0,
    });
    return res;
  } catch (err) {
    throw mapSonarError(err);
  }
}

function clampPage(value, fallback = 1) {
  return Math.max(1, Math.min(Number(value) || fallback, 1000));
}

/** Read the SonarQube server status and version. */
async function verifyConnection(overrides = {}) {
  const cfg = await resolveConfig(overrides);
  const [statusRes, versionRes] = await Promise.all([
    sonarGet('/api/system/status', undefined, { ...cfg, timeout: 12000 }),
    sonarGet('/api/server/version', undefined, { ...cfg, responseType: 'text', timeout: 12000 }).catch(() => null),
  ]);
  const data = statusRes.data || {};
  const version = versionRes && typeof versionRes.data === 'string' ? versionRes.data.trim() : data.version || null;
  return {
    connected: true,
    status: data.status || 'UP',
    version: version || null,
  };
}

/** Search analyzed projects (qualifier TRK). */
async function listProjects({ search, page = 1, pageSize = 50 } = {}) {
  const p = clampPage(page);
  const ps = Math.max(1, Math.min(Number(pageSize) || 50, 100));
  const params = { qualifiers: 'TRK', p, ps };
  if (search && String(search).trim()) params.q = String(search).trim().slice(0, 100);
  const res = await sonarGet('/api/components/search', params);
  const data = res.data || {};
  const projects = (Array.isArray(data.components) ? data.components : []).map((c) => ({
    key: c.key,
    name: c.name,
    qualifier: c.qualifier,
    visibility: c.visibility || null,
    analysisDate: c.lastAnalysisDate || null,
  }));
  return {
    projects,
    total: Number(data.paging && data.paging.total) || projects.length,
    page: Number(data.paging && data.paging.pageIndex) || p,
    pageSize: Number(data.paging && data.paging.pageSize) || ps,
  };
}

function metricsToObject(measures) {
  const out = {};
  for (const m of Array.isArray(measures) ? measures : []) {
    if (!m || !m.metric) continue;
    const n = Number(m.value);
    out[m.metric] = Number.isFinite(n) ? n : m.value ?? null;
  }
  return out;
}

/** Project measures plus the quality-gate status. Missing analysis is reported as analyzed: false. */
async function getProjectMetrics(projectKey) {
  const key = String(projectKey || '').trim();
  if (!key) throw badRequest('Project key is required');
  const measuresRes = await sonarGet('/api/measures/component', { component: key, metricKeys: METRIC_KEYS });
  const component = (measuresRes.data && measuresRes.data.component) || {};
  const measures = Array.isArray(component.measures) ? component.measures : [];
  const analyzed = measures.length > 0;

  let qualityGate = null;
  if (analyzed) {
    try {
      qualityGate = await getQualityGate(key);
    } catch (err) {
      // A project without a computed quality gate is not a connection error.
      if (!(err instanceof AppError) || err.status !== 404) throw err;
    }
  }

  return {
    projectKey: key,
    name: component.name || key,
    analyzed,
    analysisDate: component.analysisDate || null,
    metrics: metricsToObject(measures),
    qualityGate: qualityGate ? qualityGate.status : null,
    message: analyzed ? null : 'No SonarQube analysis exists for this project yet.',
  };
}

/** Issues for a project. Defaults to unresolved bugs, vulnerabilities and code smells. */
async function getIssues(projectKey, { types, severities, page = 1, pageSize = 50, resolved = false } = {}) {
  const key = String(projectKey || '').trim();
  if (!key) throw badRequest('Project key is required');
  const allowedTypes = ['BUG', 'VULNERABILITY', 'CODE_SMELL'];
  const allowedSeverities = ['INFO', 'MINOR', 'MAJOR', 'CRITICAL', 'BLOCKER'];
  const typeList = Array.isArray(types) && types.length ? types.filter((t) => allowedTypes.includes(t)) : allowedTypes;
  const severityList = Array.isArray(severities) && severities.length ? severities.filter((s) => allowedSeverities.includes(s)) : null;
  const p = clampPage(page);
  const ps = Math.max(1, Math.min(Number(pageSize) || 50, 100));
  const params = {
    componentKeys: key,
    types: (typeList.length ? typeList : allowedTypes).join(','),
    p,
    ps,
    resolved: resolved ? 'true' : 'false',
  };
  if (severityList && severityList.length) params.severities = severityList.join(',');
  const res = await sonarGet('/api/issues/search', params);
  const data = res.data || {};
  const issues = (Array.isArray(data.issues) ? data.issues : []).map((i) => ({
    key: i.key,
    rule: i.rule,
    type: i.type,
    severity: i.severity,
    message: i.message,
    component: i.component,
    project: i.project,
    line: i.line ?? null,
    status: i.status,
    resolution: i.resolution || null,
    author: i.author || null,
    creationDate: i.creationDate || null,
    effort: i.effort || null,
  }));
  return {
    issues,
    total: Number(data.total) || issues.length,
    page: Number(data.paging && data.paging.pageIndex) || p,
    pageSize: Number(data.paging && data.paging.pageSize) || ps,
  };
}

/** Quality-gate status for a project. Returns status NONE when SonarQube has not computed one. */
async function getQualityGate(projectKey) {
  const key = String(projectKey || '').trim();
  if (!key) throw badRequest('Project key is required');
  const res = await sonarGet('/api/qualitygates/project_status', { projectKey: key });
  const ps = (res.data && res.data.projectStatus) || {};
  const conditions = Array.isArray(ps.conditions) ? ps.conditions : [];
  return {
    projectKey: key,
    status: ps.status || 'NONE',
    conditions: conditions.map((c) => ({
      metricKey: c.metricKey,
      comparator: c.comparator,
      errorThreshold: c.errorThreshold,
      actualValue: c.actualValue,
      status: c.status,
    })),
    ignoredConditions: Boolean(ps.ignoredConditions),
  };
}

module.exports = {
  TIMEOUT,
  METRIC_KEYS,
  validateSonarQubeUrl,
  mapSonarError,
  verifyConnection,
  listProjects,
  getProjectMetrics,
  getIssues,
  getQualityGate,
};

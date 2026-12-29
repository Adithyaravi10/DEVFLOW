jest.mock('../database/pool', () => ({ query: jest.fn(async () => ({ rows: [] })) }));

jest.mock('../services/repositoryService', () => ({
  listRepositories: jest.fn(),
  getRepository: jest.fn(),
  getBranches: jest.fn(),
  connectRepository: jest.fn(),
  selectBranch: jest.fn(),
  reanalyze: jest.fn(),
  disconnectRepository: jest.fn(),
}));

jest.mock('../services/pipelineService', () => ({
  getRunWithDetails: jest.fn(),
  syncAllRepositories: jest.fn(),
  syncPipelineNow: jest.fn(),
  rerunPipeline: jest.fn(),
  runPipeline: jest.fn(),
  syncRepositoryRuns: jest.fn(),
}));

jest.mock('../services/monitoringService', () => ({
  getMonitoringOverview: jest.fn(),
  checkDeployment: jest.fn(),
  checkAllActiveDeployments: jest.fn(),
}));

jest.mock('../services/settingsService', () => ({
  getPublicSettings: jest.fn(),
  getGithubToken: jest.fn(),
  getDockerhubCredentials: jest.fn(),
  getGroqConfig: jest.fn(),
  getSonarQubeConfig: jest.fn(),
  saveGithubToken: jest.fn(),
  saveDockerhubCredentials: jest.fn(),
  saveGroqConfig: jest.fn(),
  saveUptimeRobotKey: jest.fn(),
  saveSonarQubeConfig: jest.fn(),
  removeGroqConfig: jest.fn(),
  removeUptimeRobotKey: jest.fn(),
  removeSonarQubeConfig: jest.fn(),
}));

jest.mock('../services/groqService', () => ({
  chat: jest.fn(),
  explainPipelineFailure: jest.fn(),
  analyzeLogs: jest.fn(),
  verifyConnection: jest.fn(),
}));

jest.mock('../services/uptimeRobotService', () => ({ verifyConnection: jest.fn(), listMonitors: jest.fn(), getMonitor: jest.fn() }));
jest.mock('../services/sonarQubeService', () => ({
  verifyConnection: jest.fn(),
  listProjects: jest.fn(),
  getProjectMetrics: jest.fn(),
  getIssues: jest.fn(),
  getQualityGate: jest.fn(),
}));
jest.mock('../services/dockerHubService', () => ({
  getAccountInfo: jest.fn(),
  listRepositories: jest.fn(),
  getRepository: jest.fn(),
  listTags: jest.fn(),
  getTag: jest.fn(),
}));

const request = require('supertest');
const { hashPassword } = require('../utils/adminPassword');
const { resetRateLimits } = require('../middleware/rateLimit');
const repositoryService = require('../services/repositoryService');
const pipelineService = require('../services/pipelineService');
const monitoringService = require('../services/monitoringService');
const settingsService = require('../services/settingsService');
const groqService = require('../services/groqService');
const { createApp } = require('../app');

const app = createApp();
const ORIGIN = 'http://localhost:5173';
const ADMIN_PASSWORD = 'test-admin-password-123';
let savedEnv;

function setHostedEnv() {
  process.env.DEVFLOW_HOSTED = '1';
  process.env.FRONTEND_ORIGIN = ORIGIN;
  process.env.ADMIN_PASSWORD_HASH = hashPassword(ADMIN_PASSWORD);
  process.env.SESSION_SECRET = 'test-session-secret-1234567890';
  delete process.env.VERCEL;
  delete process.env.VERCEL_ENV;
  delete process.env.VERCEL_URL;
}

function clearAuthEnv() {
  delete process.env.DEVFLOW_HOSTED;
  delete process.env.ADMIN_PASSWORD_HASH;
  delete process.env.SESSION_SECRET;
  delete process.env.CRON_SECRET;
  delete process.env.FRONTEND_ORIGIN;
}

async function getAdminCookie() {
  const res = await request(app)
    .post('/api/auth/login')
    .set('Origin', ORIGIN)
    .send({ password: ADMIN_PASSWORD });
  expect(res.status).toBe(200);
  expect(res.headers['set-cookie']).toBeTruthy();
  return res.headers['set-cookie'][0].split(';')[0];
}

beforeAll(() => {
  savedEnv = { ...process.env };
  setHostedEnv();
});

afterAll(() => {
  clearAuthEnv();
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) delete process.env[key];
  }
  Object.assign(process.env, savedEnv);
});

beforeEach(() => {
  jest.clearAllMocks();
  resetRateLimits();
  process.env.DEVFLOW_HOSTED = '1';
  process.env.FRONTEND_ORIGIN = ORIGIN;
  process.env.ADMIN_PASSWORD_HASH = hashPassword(ADMIN_PASSWORD);
  process.env.SESSION_SECRET = 'test-session-secret-1234567890';
  delete process.env.CRON_SECRET;
  delete process.env.VERCEL;
  delete process.env.VERCEL_ENV;
  delete process.env.VERCEL_URL;

  settingsService.getPublicSettings.mockResolvedValue({
    github: { configured: false, source: 'none', login: null, tokenMasked: null },
    dockerhub: { configured: false, username: null, tokenMasked: null },
    groq: { configured: true, source: 'settings', model: 'llama-3.3-70b-versatile', keyMasked: 'gsk_••••••••abcd' },
    uptimerobot: { configured: false, source: 'none', keyMasked: null },
    sonarqube: { configured: false, source: 'none', url: null, tokenMasked: null },
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('public vs admin access in hosted mode', () => {
  test('public visitors can read dashboard data while private fields are removed', async () => {
    repositoryService.listRepositories.mockResolvedValue([
      { id: 1, name: 'app', fullName: 'me/app', deploymentUrl: 'http://127.0.0.1:4100/', analysis: { secretNote: 'x' } },
    ]);
    repositoryService.getRepository.mockResolvedValue({
      id: 1,
      name: 'app',
      fullName: 'me/app',
      analysis: { internal: 'private-analysis' },
      recentRuns: [{ id: 5, status: 'completed', failure_reason: 'token=SECRET_LOG_VALUE' }],
      deployments: [{ id: 2, status: 'running', url: 'http://127.0.0.1:4100/', logs: 'deploy SECRET_LOG_VALUE', env_encrypted: 'v1:encrypted', compose_config: { secret: true } }],
      images: [{ id: 3, full_name: 'me/app:latest', logs: 'docker SECRET_LOG_VALUE' }],
      artifacts: [{ id: 4, name: 'artifact.zip' }],
      latestHealth: { status: 'healthy', error: 'SECRET_LOG_VALUE' },
    });
    pipelineService.getRunWithDetails.mockResolvedValue({
      id: 7,
      repository_name: 'app',
      status: 'completed',
      conclusion: 'failure',
      failure_reason: 'SECRET_LOG_VALUE',
      stages: [{ id: 1, display_name: 'Build', log_excerpt: 'SECRET_LOG_VALUE', steps: [{ number: 1, name: 'npm ci', status: 'completed', conclusion: 'failure' }] }],
      artifacts: [{ id: 9, name: 'build.zip' }],
      images: [{ id: 3, full_name: 'me/app:latest', logs: 'SECRET_LOG_VALUE' }],
      notifications: [{ id: 1, title: 'secret notification' }],
    });
    monitoringService.getMonitoringOverview.mockResolvedValue({
      docker: { available: true, version: '24.0.0' },
      counts: { healthy: 1, unhealthy: 0, unavailable: 0, pending: 0 },
      checkedAt: new Date().toISOString(),
      applications: [
        {
          deploymentId: 2,
          repositoryId: 1,
          repository: 'me/app',
          version: 1,
          status: 'running',
          url: 'http://127.0.0.1:4100/',
          imageRef: 'me/app:latest',
          health: 'healthy',
          error: 'SECRET_LOG_VALUE',
          httpStatus: 200,
          responseTimeMs: 10,
          checkedAt: new Date().toISOString(),
          uptimePercent: 100,
          history: [{ status: 'healthy', http_status: 200, response_time_ms: 10, error: 'SECRET_LOG_VALUE', checked_at: new Date().toISOString() }],
          containers: [{ id: 1, container_name: 'c', role: 'app', status: 'running', health: 'healthy', cpuPercent: 10 }],
        },
      ],
      containers: [{ containerId: 'c1', name: 'c', image: 'me/app', role: 'app', status: 'running', health: 'healthy', cpuPercent: 15 }],
    });

    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);

    const status = await request(app).get('/api/public/status');
    expect(status.status).toBe(200);
    expect(status.body.hosted).toBe(true);
    expect(status.body.docker.available).toBe(false);
    expect(status.body.docker.hosted).toBe(true);

    const repos = await request(app).get('/api/repositories');
    expect(repos.status).toBe(200);
    expect(repos.body.repositories[0].deploymentUrl).toBeNull();

    const repo = await request(app).get('/api/repositories/1');
    expect(repo.status).toBe(200);
    expect(repo.body.repository.analysis).toBeUndefined();
    expect(repo.body.repository.artifacts).toEqual([]);
    expect(repo.body.repository.recentRuns[0].failure_reason).toBeUndefined();
    expect(repo.body.repository.deployments[0].logs).toBeUndefined();
    expect(repo.body.repository.deployments[0].env_encrypted).toBeUndefined();
    expect(repo.body.repository.deployments[0].url).toBeNull();
    expect(repo.body.repository.images[0].logs).toBeUndefined();
    expect(JSON.stringify(repo.body)).not.toMatch(/SECRET_LOG_VALUE|private-analysis|v1:encrypted/);

    const pipelines = await request(app).get('/api/pipelines');
    expect(pipelines.status).toBe(200);
    expect(pipelines.body.pipelines).toEqual([]);

    const pipeline = await request(app).get('/api/pipelines/7');
    expect(pipeline.status).toBe(200);
    expect(pipeline.body.pipeline.failure_reason).toBeUndefined();
    expect(pipeline.body.pipeline.stages[0].log_excerpt).toBeNull();
    expect(pipeline.body.pipeline.artifacts).toEqual([]);
    expect(pipeline.body.pipeline.images[0].logs).toBeUndefined();
    expect(pipeline.body.pipeline.notifications).toEqual([]);
    expect(JSON.stringify(pipeline.body)).not.toMatch(/SECRET_LOG_VALUE|secret notification/);

    const overview = await request(app).get('/api/monitoring/overview');
    expect(overview.status).toBe(200);
    expect(overview.body.applications[0].url).toBeUndefined();
    expect(overview.body.applications[0].error).toBeUndefined();
    expect(overview.body.applications[0].imageRef).toBeUndefined();
    expect(JSON.stringify(overview.body)).not.toContain('SECRET_LOG_VALUE');
    expect(overview.body.applications[0].containers[0].cpuPercent).toBeUndefined();
  });

  test('sensitive and mutating endpoints require admin login', async () => {
    const checks = [
      ['get', '/api/settings'],
      ['put', '/api/settings/groq'],
      ['delete', '/api/settings/github'],
      ['get', '/api/integrations/status'],
      ['post', '/api/integrations/groq/verify'],
      ['get', '/api/integrations/uptimerobot/monitors'],
      ['post', '/api/groq/chat'],
      ['post', '/api/groq/analyze-logs'],
      ['post', '/api/repositories'],
      ['put', '/api/repositories/1/branch'],
      ['delete', '/api/repositories/1'],
      ['post', '/api/pipelines/7/sync'],
      ['post', '/api/pipelines/7/rerun'],
      ['post', '/api/pipelines/7/publish'],
      ['get', '/api/pipelines/7/artifacts/2/download'],
      ['get', '/api/images'],
      ['post', '/api/images/build'],
      ['get', '/api/containers'],
      ['get', '/api/logs'],
      ['get', '/api/deployments'],
      ['post', '/api/deployments'],
      ['post', '/api/notifications/read-all'],
      ['get', '/api/notifications'],
    ];
    for (const [method, path] of checks) {
      // eslint-disable-next-line no-await-in-loop
      const res = await request(app)[method](path).send({});
      expect(res.status).toBe(401);
      expect(res.body.error.message).toMatch(/Admin login is required/);
    }
    expect(repositoryService.connectRepository).not.toHaveBeenCalled();
    expect(pipelineService.rerunPipeline).not.toHaveBeenCalled();
    expect(groqService.chat).not.toHaveBeenCalled();
  });

  test('hosted mode without admin configuration denies admin endpoints and login', async () => {
    delete process.env.ADMIN_PASSWORD_HASH;
    delete process.env.SESSION_SECRET;
    const settings = await request(app).get('/api/settings');
    expect(settings.status).toBe(503);
    expect(settings.body.error.message).toMatch(/not configured/);

    const login = await request(app).post('/api/auth/login').set('Origin', ORIGIN).send({ password: 'anything' });
    expect(login.status).toBe(503);
  });

  test('local open mode keeps existing unauthenticated local behavior', async () => {
    delete process.env.DEVFLOW_HOSTED;
    delete process.env.ADMIN_PASSWORD_HASH;
    delete process.env.SESSION_SECRET;
    resetRateLimits();
    repositoryService.connectRepository.mockResolvedValue({ id: 5, fullName: 'me/app' });
    repositoryService.listRepositories.mockResolvedValue([{ id: 1, fullName: 'me/app', deploymentUrl: 'http://127.0.0.1:4100/' }]);

    const me = await request(app).get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ admin: true, localOpen: true, hosted: false });

    repositoryService.getBranches.mockResolvedValue({ branches: [], selectedBranch: 'main', defaultBranch: 'main' });
    const branches = await request(app).get('/api/repositories/1/branches');
    expect(branches.status).toBe(200);

    const repos = await request(app).get('/api/repositories');
    expect(repos.status).toBe(200);
    expect(repos.body.repositories[0].deploymentUrl).toBe('http://127.0.0.1:4100/');

    const created = await request(app).post('/api/repositories').send({ url: 'https://github.com/me/app' });
    expect(created.status).toBe(201);
  });
});

describe('admin login, session cookie and CSRF protection', () => {
  test('login rejects wrong origin, wrong password and returns a hardened cookie for the right password', async () => {
    const badOrigin = await request(app).post('/api/auth/login').set('Origin', 'https://evil.example').send({ password: ADMIN_PASSWORD });
    expect(badOrigin.status).toBe(403);

    const wrong = await request(app).post('/api/auth/login').set('Origin', ORIGIN).send({ password: 'wrong-password' });
    expect(wrong.status).toBe(401);
    expect(wrong.headers['set-cookie']).toBeUndefined();

    const ok = await request(app).post('/api/auth/login').set('Origin', ORIGIN).send({ password: ADMIN_PASSWORD });
    expect(ok.status).toBe(200);
    expect(ok.body.admin).toBe(true);
    const cookie = ok.headers['set-cookie'][0];
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).not.toContain(ADMIN_PASSWORD);
    expect(JSON.stringify(ok.body)).not.toContain(ADMIN_PASSWORD);
    expect(JSON.stringify(ok.body)).not.toContain(process.env.SESSION_SECRET);
  });

  test('admin session allows protected endpoints and blocks wrong-origin writes', async () => {
    const cookie = await getAdminCookie();

    const me = await request(app).get('/api/auth/me').set('Cookie', cookie);
    expect(me.body.admin).toBe(true);

    repositoryService.getBranches.mockResolvedValue({ branches: [], selectedBranch: 'main', defaultBranch: 'main' });
    const branches = await request(app).get('/api/repositories/1/branches').set('Cookie', cookie);
    expect(branches.status).toBe(200);

    const noOrigin = await request(app)
      .put('/api/settings/groq')
      .set('Cookie', cookie)
      .send({ apiKey: 'gsk_test_1234567890abcdefghijklmnop' });
    expect(noOrigin.status).toBe(403);
    expect(noOrigin.body.error.message).toMatch(/origin protection/i);

    const badOrigin = await request(app)
      .delete('/api/settings/github')
      .set('Cookie', cookie)
      .set('Origin', 'https://evil.example');
    expect(badOrigin.status).toBe(403);
    expect(settingsService.saveGithubToken).not.toHaveBeenCalled();

    const goodOrigin = await request(app)
      .delete('/api/settings/github')
      .set('Cookie', cookie)
      .set('Origin', ORIGIN);
    expect(goodOrigin.status).toBe(200);
    expect(settingsService.saveGithubToken).toHaveBeenCalledWith(null, null);
  });

  test('tampered and expired-looking cookies are rejected', async () => {
    const cookie = await getAdminCookie();
    const tampered = `${cookie}tampered`;
    const res = await request(app).get('/api/repositories/1/branches').set('Cookie', tampered);
    expect(res.status).toBe(401);
  });

  test('logout clears the admin cookie and blocks writes from other origins', async () => {
    const cookie = await getAdminCookie();
    const bad = await request(app).post('/api/auth/logout').set('Cookie', cookie).set('Origin', 'https://evil.example');
    expect(bad.status).toBe(403);

    const ok = await request(app).post('/api/auth/logout').set('Cookie', cookie).set('Origin', ORIGIN);
    expect(ok.status).toBe(200);
    expect(ok.headers['set-cookie'][0]).toMatch(/devflow_admin=;/);
    expect(ok.headers['set-cookie'][0]).toMatch(/Max-Age=0/);
  });

  test('cron secret only allows the scheduled endpoints', async () => {
    process.env.CRON_SECRET = 'cron-secret-value-123';
    pipelineService.syncAllRepositories.mockResolvedValue({ total: 0, newRuns: 0, updatedRuns: 0, errors: [] });
    monitoringService.checkAllActiveDeployments.mockResolvedValue(0);

    const noSecret = await request(app).post('/api/pipelines/sync').send({});
    expect(noSecret.status).toBe(401);

    const sync = await request(app).post('/api/pipelines/sync').set('x-cron-secret', process.env.CRON_SECRET).send({});
    expect(sync.status).toBe(200);
    expect(pipelineService.syncAllRepositories).toHaveBeenCalled();

    const check = await request(app).post('/api/monitoring/check').set('x-cron-secret', process.env.CRON_SECRET).send({});
    expect(check.status).toBe(200);

    const settings = await request(app).get('/api/settings').set('x-cron-secret', process.env.CRON_SECRET);
    expect(settings.status).toBe(401);
  });
});

describe('rate limiting and security headers', () => {
  test('login is rate limited after five attempts', async () => {
    for (let i = 0; i < 5; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const res = await request(app).post('/api/auth/login').set('Origin', ORIGIN).send({ password: 'wrong-password' });
      expect(res.status).toBe(401);
    }
    const blocked = await request(app).post('/api/auth/login').set('Origin', ORIGIN).send({ password: ADMIN_PASSWORD });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.message).toMatch(/Too many requests/);
    expect(blocked.headers['retry-after']).toBeTruthy();
  });

  test('Groq and integration verification routes have stricter limits than global', async () => {
    for (let i = 0; i < 30; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const res = await request(app).post('/api/groq/chat').send({ message: 'hi' });
      expect(res.status).toBe(401);
    }
    const groqBlocked = await request(app).post('/api/groq/chat').send({ message: 'hi' });
    expect(groqBlocked.status).toBe(429);

    resetRateLimits();
    for (let i = 0; i < 20; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const res = await request(app).post('/api/integrations/groq/verify').send({});
      expect(res.status).toBe(401);
    }
    const verifyBlocked = await request(app).post('/api/integrations/groq/verify').send({});
    expect(verifyBlocked.status).toBe(429);
  });

  test('global API limit applies and security headers are present', async () => {
    for (let i = 0; i < 300; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const res = await request(app).get('/api/health');
      expect(res.status).toBe(200);
    }
    const blocked = await request(app).get('/api/health');
    expect(blocked.status).toBe(429);

    resetRateLimits();
    const res = await request(app).get('/api/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  test('CORS allows only configured origins', async () => {
    const allowed = await request(app).get('/api/health').set('Origin', ORIGIN);
    expect(allowed.headers['access-control-allow-origin']).toBe(ORIGIN);
    const blocked = await request(app).get('/api/health').set('Origin', 'https://evil.example');
    expect(blocked.headers['access-control-allow-origin']).toBeUndefined();
  });

  test('secrets never appear in public responses, auth responses or error bodies', async () => {
    process.env.GITHUB_TOKEN = 'ghp_secret_value_1234567890abcdef';
    process.env.GROQ_API_KEY = 'gsk_secret_value_1234567890abcdef';
    process.env.DOCKERHUB_TOKEN = 'dckr_pat_secret_value_1234567890';
    process.env.SONARQUBE_TOKEN = 'squ_secret_value_1234567890';
    process.env.UPTIMEROBOT_API_KEY = 'ur_secret_value_1234567890';
    repositoryService.listRepositories.mockResolvedValue([]);
    pipelineService.getRunWithDetails.mockResolvedValue({
      id: 1,
      stages: [{ id: 1, log_excerpt: 'SECRET', steps: [] }],
      artifacts: [],
      images: [],
      notifications: [],
    });

    const publicCalls = [
      await request(app).get('/api/public/status'),
      await request(app).get('/api/repositories'),
      await request(app).get('/api/pipelines/1'),
      await request(app).get('/api/auth/me'),
      await request(app).get('/api/settings'),
      await request(app).post('/api/groq/chat').send({ message: 'hi' }),
    ];
    const text = JSON.stringify(publicCalls.map((r) => r.body));
    for (const secret of [
      process.env.GITHUB_TOKEN,
      process.env.GROQ_API_KEY,
      process.env.DOCKERHUB_TOKEN,
      process.env.SONARQUBE_TOKEN,
      process.env.UPTIMEROBOT_API_KEY,
      process.env.ADMIN_PASSWORD_HASH,
      process.env.SESSION_SECRET,
    ]) {
      expect(text).not.toContain(secret);
    }

    delete process.env.GITHUB_TOKEN;
    delete process.env.GROQ_API_KEY;
    delete process.env.DOCKERHUB_TOKEN;
    delete process.env.SONARQUBE_TOKEN;
    delete process.env.UPTIMEROBOT_API_KEY;
  });
});

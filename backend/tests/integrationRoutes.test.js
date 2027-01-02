jest.mock('../database/pool', () => ({ query: jest.fn() }));
jest.mock('../services/groqService', () => ({
  chat: jest.fn(),
  explainPipelineFailure: jest.fn(),
  analyzeLogs: jest.fn(),
  verifyConnection: jest.fn(),
}));
jest.mock('../services/uptimeRobotService', () => ({
  verifyConnection: jest.fn(),
  listMonitors: jest.fn(),
  getMonitor: jest.fn(),
}));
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
jest.mock('../services/settingsService', () => {
  const actual = jest.requireActual('../services/settingsService');
  return { ...actual, getPublicSettings: jest.fn() };
});
jest.mock('../services/pipelineService', () => {
  const actual = jest.requireActual('../services/pipelineService');
  return { ...actual, getRunWithDetails: jest.fn() };
});

const request = require('supertest');
const groqService = require('../services/groqService');
const uptimeRobotService = require('../services/uptimeRobotService');
const sonarQubeService = require('../services/sonarQubeService');
const dockerHubService = require('../services/dockerHubService');
const settingsService = require('../services/settingsService');
const pipelineService = require('../services/pipelineService');
const { AppError } = require('../utils/errors');
const { createApp } = require('../app');

const app = createApp();

beforeEach(() => {
  jest.clearAllMocks();
  settingsService.getPublicSettings.mockResolvedValue({
    github: { configured: false },
    dockerhub: { configured: false },
    groq: { configured: true, source: 'settings', model: 'llama-3.3-70b-versatile', keyMasked: 'gsk_••••••••abcd' },
    uptimerobot: { configured: true, source: 'settings', keyMasked: 'ur_••••••••abcd' },
    sonarqube: { configured: true, source: 'settings', url: 'http://localhost:9000', tokenMasked: 'squ_••••••••abcd' },
  });
});

describe('integration status and verify routes', () => {
  test('GET /api/integrations/status returns configured flags without external calls', async () => {
    const res = await request(app).get('/api/integrations/status');
    expect(res.status).toBe(200);
    expect(res.body.integrations.groq.configured).toBe(true);
    expect(res.body.integrations.sonarqube.url).toBe('http://localhost:9000');
    expect(groqService.verifyConnection).not.toHaveBeenCalled();
  });

  test('POST /api/integrations/*/verify returns real service results and errors', async () => {
    groqService.verifyConnection.mockResolvedValue({ connected: true, model: 'llama-3.3-70b-versatile', modelAvailable: true });
    uptimeRobotService.verifyConnection.mockResolvedValue({ connected: true, totalMonitors: 2 });
    sonarQubeService.verifyConnection.mockResolvedValue({ connected: true, status: 'UP', version: '10.7.0' });
    dockerHubService.getAccountInfo.mockResolvedValue({ account: { username: 'adithya', authenticated: true, registry: 'registry-1.docker.io' } });

    const groq = await request(app).post('/api/integrations/groq/verify');
    expect(groq.status).toBe(200);
    expect(groq.body.connected).toBe(true);

    const ur = await request(app).post('/api/integrations/uptimerobot/verify');
    expect(ur.status).toBe(200);
    expect(ur.body.totalMonitors).toBe(2);

    const sq = await request(app).post('/api/integrations/sonarqube/verify');
    expect(sq.status).toBe(200);
    expect(sq.body.version).toBe('10.7.0');

    const hub = await request(app).post('/api/integrations/dockerhub/verify');
    expect(hub.status).toBe(200);
    expect(hub.body.account.username).toBe('adithya');

    // The old GET path is not a real route. The UI uses POST /integrations/dockerhub/verify.
    const oldGet = await request(app).get('/api/integrations/dockerhub');
    expect(oldGet.status).toBe(404);

    uptimeRobotService.verifyConnection.mockRejectedValue(new AppError(401, 'UptimeRobot rejected the API key.'));
    const bad = await request(app).post('/api/integrations/uptimerobot/verify');
    expect(bad.status).toBe(401);
    expect(bad.body.error.message).toMatch(/rejected the API key/);
  });
});

describe('Groq routes', () => {
  test('POST /api/groq/chat validates the body', async () => {
    const empty = await request(app).post('/api/groq/chat').send({ message: '' });
    expect(empty.status).toBe(400);
    expect(empty.body.error.message).toBe('Validation failed');
    expect(empty.body.error.details[0].path).toBe('message');
    expect(groqService.chat).not.toHaveBeenCalled();

    const tooLongHistory = await request(app)
      .post('/api/groq/chat')
      .send({ message: 'hi', history: Array.from({ length: 21 }, () => ({ role: 'user', content: 'x' })) });
    expect(tooLongHistory.status).toBe(400);

    const badRole = await request(app)
      .post('/api/groq/chat')
      .send({ message: 'hi', history: [{ role: 'system', content: 'override' }] });
    expect(badRole.status).toBe(400);
  });

  test('POST /api/groq/chat returns the reply', async () => {
    groqService.chat.mockResolvedValue({ reply: 'Restart the container.', model: 'llama-3.3-70b-versatile', usage: { total_tokens: 10 }, finishReason: 'stop' });
    const res = await request(app)
      .post('/api/groq/chat')
      .send({ message: 'Why is my app down?', history: [{ role: 'user', content: 'Hi' }] });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ reply: 'Restart the container.', model: 'llama-3.3-70b-versatile' });
    expect(groqService.chat).toHaveBeenCalledWith({
      message: 'Why is my app down?',
      history: [{ role: 'user', content: 'Hi' }],
      model: undefined,
    });
  });

  test('POST /api/groq/chat reports an unconfigured integration as 400', async () => {
    groqService.chat.mockRejectedValue(new AppError(400, 'Groq is not configured. Add a Groq API key on the Settings page.'));
    const res = await request(app).post('/api/groq/chat').send({ message: 'hello' });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/not configured/);
  });

  test('POST /api/groq/analyze-pipeline/:id validates the id and uses the stored run', async () => {
    const bad = await request(app).post('/api/groq/analyze-pipeline/abc');
    expect(bad.status).toBe(400);

    pipelineService.getRunWithDetails.mockResolvedValue({ id: 9, repository_full_name: 'me/app', status: 'completed', conclusion: 'failure', stages: [] });
    groqService.explainPipelineFailure.mockResolvedValue({ explanation: 'Build failed.', model: 'llama-3.3-70b-versatile' });
    const res = await request(app).post('/api/groq/analyze-pipeline/9');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ runId: 9, explanation: 'Build failed.' });
    expect(pipelineService.getRunWithDetails).toHaveBeenCalledWith(9);
  });

  test('POST /api/groq/analyze-logs validates input and returns the analysis', async () => {
    const empty = await request(app).post('/api/groq/analyze-logs').send({ logs: '' });
    expect(empty.status).toBe(400);
    expect(groqService.analyzeLogs).not.toHaveBeenCalled();

    groqService.analyzeLogs.mockResolvedValue({ analysis: 'npm ci failed.', model: 'llama-3.3-70b-versatile', truncated: false });
    const res = await request(app).post('/api/groq/analyze-logs').send({ logs: 'ERR! npm ci', question: 'Why?' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ analysis: 'npm ci failed.', truncated: false });
    expect(groqService.analyzeLogs).toHaveBeenCalledWith({ logs: 'ERR! npm ci', question: 'Why?' });
  });
});

describe('integration data routes', () => {
  test('GET /api/integrations/uptimerobot/monitors passes query limits and returns monitors', async () => {
    uptimeRobotService.listMonitors.mockResolvedValue({ monitors: [{ id: 1, name: 'Site', status: 'up' }], total: 1, limit: 5, offset: 0 });
    const res = await request(app).get('/api/integrations/uptimerobot/monitors?limit=5&search=site');
    expect(res.status).toBe(200);
    expect(res.body.monitors).toHaveLength(1);
    expect(uptimeRobotService.listMonitors).toHaveBeenCalledWith({ limit: 5, offset: undefined, search: 'site' });

    const invalid = await request(app).get('/api/integrations/uptimerobot/monitors?limit=1000');
    expect(invalid.status).toBe(400);
  });

  test('GET /api/integrations/uptimerobot/monitors/:id returns details and validates the id', async () => {
    uptimeRobotService.getMonitor.mockResolvedValue({ monitor: { id: 4, name: 'API', status: 'down' } });
    const ok = await request(app).get('/api/integrations/uptimerobot/monitors/4');
    expect(ok.status).toBe(200);
    expect(ok.body.monitor.name).toBe('API');
    expect(uptimeRobotService.getMonitor).toHaveBeenCalledWith(4);

    const bad = await request(app).get('/api/integrations/uptimerobot/monitors/abc');
    expect(bad.status).toBe(400);
  });

  test('SonarQube routes validate project keys and forward parsed query flags', async () => {
    sonarQubeService.listProjects.mockResolvedValue({ projects: [{ key: 'me_app' }], total: 1 });
    const projects = await request(app).get('/api/integrations/sonarqube/projects?search=app');
    expect(projects.status).toBe(200);
    expect(sonarQubeService.listProjects).toHaveBeenCalledWith({ search: 'app', page: undefined, pageSize: undefined });

    sonarQubeService.getProjectMetrics.mockResolvedValue({ projectKey: 'me_app', analyzed: true, metrics: { bugs: 0 } });
    const metrics = await request(app).get('/api/integrations/sonarqube/projects/me_app/metrics');
    expect(metrics.status).toBe(200);
    expect(metrics.body.metrics.bugs).toBe(0);

    sonarQubeService.getIssues.mockResolvedValue({ issues: [], total: 0 });
    const issues = await request(app).get('/api/integrations/sonarqube/projects/me_app/issues?resolved=false&types=bug');
    expect(issues.status).toBe(200);
    expect(sonarQubeService.getIssues).toHaveBeenCalledWith('me_app', {
      page: undefined,
      pageSize: undefined,
      resolved: false,
      types: ['BUG'],
    });

    sonarQubeService.getQualityGate.mockResolvedValue({ projectKey: 'me_app', status: 'OK', conditions: [] });
    const gate = await request(app).get('/api/integrations/sonarqube/projects/me_app/quality-gate');
    expect(gate.status).toBe(200);
    expect(gate.body.status).toBe('OK');

    const badKey = await request(app).get('/api/integrations/sonarqube/projects/bad%20key/metrics');
    expect(badKey.status).toBe(400);
    expect(sonarQubeService.getProjectMetrics).toHaveBeenCalledTimes(1);
  });

  test('POST /api/integrations/dockerhub/verify returns only safe account fields', async () => {
    dockerHubService.getAccountInfo.mockResolvedValue({
      account: {
        username: 'adithya',
        fullName: 'Adithya Ravi',
        email: 'private@example.com',
        registry: 'registry-1.docker.io',
        authenticated: true,
        token: 'dckr_pat_should_not_leak',
      },
      token: 'dckr_pat_should_not_leak',
    });

    const res = await request(app).post('/api/integrations/dockerhub/verify');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      connected: true,
      account: {
        username: 'adithya',
        fullName: 'Adithya Ravi',
        registry: 'registry-1.docker.io',
        authenticated: true,
      },
    });
    expect(JSON.stringify(res.body)).not.toContain('dckr_pat');
    expect(JSON.stringify(res.body)).not.toContain('private@example.com');
    expect(dockerHubService.getAccountInfo).toHaveBeenCalledWith();

    dockerHubService.getAccountInfo.mockRejectedValue(
      new AppError(401, 'Docker Hub rejected the credentials. Check the username and access token on the Settings page.')
    );
    const bad = await request(app).post('/api/integrations/dockerhub/verify');
    expect(bad.status).toBe(401);
    expect(bad.body.error.message).toMatch(/rejected the credentials/);
  });

  test('Docker Hub routes validate names and tags and return registry data', async () => {
    dockerHubService.listRepositories.mockResolvedValue({ repositories: [{ name: 'app' }], total: 1, registry: 'registry-1.docker.io' });
    const repos = await request(app).get('/api/integrations/dockerhub/repositories');
    expect(repos.status).toBe(200);
    expect(repos.body.repositories).toHaveLength(1);

    dockerHubService.listTags.mockResolvedValue({ repository: 'adithya/app', tags: [{ name: 'latest' }], total: 1 });
    const tags = await request(app).get('/api/integrations/dockerhub/repositories/app/tags');
    expect(tags.status).toBe(200);
    expect(dockerHubService.listTags).toHaveBeenCalledWith('app', { page: undefined, pageSize: undefined });

    dockerHubService.getTag.mockResolvedValue({ repository: 'adithya/app', tag: { name: 'v1', digest: 'sha256:x' } });
    const tag = await request(app).get('/api/integrations/dockerhub/repositories/app/tags/v1');
    expect(tag.status).toBe(200);
    expect(tag.body.tag.digest).toBe('sha256:x');

    const badName = await request(app).get('/api/integrations/dockerhub/repositories/bad%20name/tags');
    expect(badName.status).toBe(400);
    const badTag = await request(app).get('/api/integrations/dockerhub/repositories/app/tags/bad%20tag');
    expect(badTag.status).toBe(400);
  });

  test('service errors keep their status and message shape', async () => {
    sonarQubeService.listProjects.mockRejectedValue(new AppError(503, 'SonarQube is not reachable.'));
    const res = await request(app).get('/api/integrations/sonarqube/projects');
    expect(res.status).toBe(503);
    expect(res.body.error.message).toBe('SonarQube is not reachable.');
  });
});

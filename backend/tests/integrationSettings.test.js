jest.mock('../database/pool', () => ({ query: jest.fn() }));
jest.mock('../services/groqService', () => ({
  verifyConnection: jest.fn(),
  DEFAULT_MODEL: 'llama-3.3-70b-versatile',
}));
jest.mock('../services/uptimeRobotService', () => ({ verifyConnection: jest.fn() }));
jest.mock('../services/sonarQubeService', () => ({ verifyConnection: jest.fn() }));
jest.mock('../services/dockerService', () => ({ getDockerStatus: jest.fn() }));
jest.mock('../services/githubService', () => ({ getAuthenticatedUser: jest.fn() }));
jest.mock('../services/remoteServerService', () => ({ testConnection: jest.fn(), checkDocker: jest.fn() }));

const request = require('supertest');
const { query } = require('../database/pool');
const groqService = require('../services/groqService');
const uptimeRobotService = require('../services/uptimeRobotService');
const sonarQubeService = require('../services/sonarQubeService');
const settingsService = require('../services/settingsService');
const { AppError } = require('../utils/errors');
const { createApp } = require('../app');

const app = createApp();
const store = new Map();

const GROQ_KEY = 'gsk_test_1234567890abcdefghijklmnop';
const UR_KEY = 'ur_test_1234567890abcdef';
const SQ_TOKEN = 'squ_abcdef1234567890abcdef1234567890';

function resetStore() {
  store.clear();
}

beforeAll(() => {
  process.env.APP_ENCRYPTION_KEY = 'b'.repeat(64);

});
beforeEach(() => {
  jest.clearAllMocks();
  resetStore();
  delete process.env.GROQ_API_KEY;
  delete process.env.GROQ_MODEL;
  delete process.env.UPTIMEROBOT_API_KEY;
  delete process.env.SONARQUBE_URL;
  delete process.env.SONARQUBE_TOKEN;

  query.mockImplementation(async (sql, params = []) => {
    const s = String(sql).replace(/\s+/g, ' ').trim();
    if (/^SELECT value FROM app_settings WHERE key = \$1$/i.test(s)) {
      return { rows: store.has(params[0]) ? [{ value: store.get(params[0]) }] : [] };
    }
    if (/^DELETE FROM app_settings WHERE key = \$1$/i.test(s)) {
      store.delete(params[0]);
      return { rows: [] };
    }
    if (/^INSERT INTO app_settings/i.test(s)) {
      store.set(params[0], params[1]);
      return { rows: [] };
    }
    throw new Error(`Unexpected SQL in settings test: ${s}`);
  });

  groqService.verifyConnection.mockResolvedValue({ connected: true, model: 'llama-3.3-70b-versatile', modelAvailable: true, models: [] });
  uptimeRobotService.verifyConnection.mockResolvedValue({ connected: true, totalMonitors: 2 });
  sonarQubeService.verifyConnection.mockResolvedValue({ connected: true, status: 'UP', version: '10.7.0' });

});
describe('settingsService credential storage', () => {
  test('stores Groq credentials encrypted and never returns the full key', async () => {
    await settingsService.saveGroqConfig({ apiKey: GROQ_KEY, model: 'llama-3.3-70b-versatile' });
    expect(store.get('groq_api_key')).not.toContain(GROQ_KEY);
    expect(store.get('groq_api_key').startsWith('v1:')).toBe(true);

    const config = await settingsService.getGroqConfig();
    expect(config.apiKey).toBe(GROQ_KEY);
    expect(config.model).toBe('llama-3.3-70b-versatile');
    expect(config.source).toBe('settings');

    const pub = await settingsService.getPublicSettings();
    expect(pub.groq.configured).toBe(true);
    expect(pub.groq.keyMasked).not.toBe(GROQ_KEY);
    expect(JSON.stringify(pub)).not.toContain(GROQ_KEY);
  });

  test('falls back to environment variables when nothing is stored', async () => {
    process.env.GROQ_API_KEY = GROQ_KEY;
    process.env.GROQ_MODEL = 'openai/gpt-oss-120b';
    process.env.UPTIMEROBOT_API_KEY = UR_KEY;
    process.env.SONARQUBE_URL = 'http://localhost:9000/';
    process.env.SONARQUBE_TOKEN = SQ_TOKEN;

    const groq = await settingsService.getGroqConfig();
    expect(groq.apiKey).toBe(GROQ_KEY);
    expect(groq.model).toBe('openai/gpt-oss-120b');
    expect(groq.source).toBe('env');

    const ur = await settingsService.getUptimeRobotKey();
    expect(ur.apiKey).toBe(UR_KEY);
    expect(ur.source).toBe('env');

    const sq = await settingsService.getSonarQubeConfig();
    expect(sq.url).toBe('http://localhost:9000');
    expect(sq.token).toBe(SQ_TOKEN);
    expect(sq.source).toBe('env');

    const pub = await settingsService.getPublicSettings();
    expect(pub.groq.configured).toBe(true);
    expect(pub.uptimerobot.configured).toBe(true);
    expect(pub.sonarqube.configured).toBe(true);
    expect(JSON.stringify(pub)).not.toContain(GROQ_KEY);
    expect(JSON.stringify(pub)).not.toContain(UR_KEY);
    expect(JSON.stringify(pub)).not.toContain(SQ_TOKEN);
  });

  test('stored secrets override environment values and support removal', async () => {
    process.env.GROQ_API_KEY = 'gsk_env_key_1234567890abcdef';
    await settingsService.saveGroqConfig({ apiKey: GROQ_KEY });
    const groq = await settingsService.getGroqConfig();
    expect(groq.apiKey).toBe(GROQ_KEY);
    expect(groq.source).toBe('settings');

    await settingsService.removeGroqConfig();
    const afterRemove = await settingsService.getGroqConfig();
    expect(afterRemove.apiKey).toBe('gsk_env_key_1234567890abcdef');
    expect(afterRemove.source).toBe('env');
    expect(afterRemove.model).toBe(settingsService.DEFAULT_GROQ_MODEL);

    await settingsService.saveUptimeRobotKey(UR_KEY);
    expect(store.get('uptimerobot_api_key')).not.toContain(UR_KEY);
    expect((await settingsService.getUptimeRobotKey()).apiKey).toBe(UR_KEY);
    await settingsService.removeUptimeRobotKey();
    expect(await settingsService.getUptimeRobotKey()).toEqual({ apiKey: null, source: 'none' });

    await settingsService.saveSonarQubeConfig({ url: 'http://localhost:9000/', token: SQ_TOKEN });
    expect(store.get('sonarqube_token')).not.toContain(SQ_TOKEN);
    expect(store.get('sonarqube_url')).toBe('http://localhost:9000/');
    const sq = await settingsService.getSonarQubeConfig();
    expect(sq.url).toBe('http://localhost:9000');
    expect(sq.token).toBe(SQ_TOKEN);
    await settingsService.removeSonarQubeConfig();
    expect(await settingsService.getSonarQubeConfig()).toEqual({ url: null, token: null, source: 'none' });
  });

});
describe('settings endpoints', () => {
  test('PUT /api/settings/dockerhub normalizes the username and never returns the token', async () => {
    const HUB_TOKEN = 'dckr_pat_secret_1234567890abcdef';
    const res = await request(app)
      .put('/api/settings/dockerhub')
      .send({ username: '  AdithyaRavi10  ', token: HUB_TOKEN });

    expect(res.status).toBe(200);
    expect(store.get('dockerhub_username')).toBe('adithyaravi10');
    expect(store.get('dockerhub_token')).not.toContain(HUB_TOKEN);
    expect(res.body.settings.dockerhub).toMatchObject({
      configured: true,
      username: 'adithyaravi10',
    });
    expect(res.body.settings.dockerhub.tokenMasked).not.toBe(HUB_TOKEN);
    expect(JSON.stringify(res.body)).not.toContain(HUB_TOKEN);

    process.env.DOCKERHUB_USERNAME = ' AdithyaRavi10 ';
    expect(await settingsService.getDockerhubCredentials()).toMatchObject({ username: 'adithyaravi10' });
    delete process.env.DOCKERHUB_USERNAME;
  });

  test('PUT /api/settings/dockerhub rejects a username with spaces or slashes', async () => {
    const token = 'dckr_pat_secret_1234567890abcdef';
    const slash = await request(app)
      .put('/api/settings/dockerhub')
      .send({ username: 'adithya/repo', token });
    expect(slash.status).toBe(400);
    expect(slash.body.error.message).toMatch(/without spaces or slashes/);
    expect(store.has('dockerhub_username')).toBe(false);
    expect(JSON.stringify(slash.body)).not.toContain(token);
  });

  test('PUT /api/settings/groq verifies, stores encrypted values and masks the response', async () => {
    const res = await request(app)
      .put('/api/settings/groq')
      .send({ apiKey: GROQ_KEY, model: 'llama-3.3-70b-versatile' });

    expect(res.status).toBe(200);
    expect(groqService.verifyConnection).toHaveBeenCalledWith({ apiKey: GROQ_KEY, model: 'llama-3.3-70b-versatile' });
    expect(res.body.settings.groq).toMatchObject({ configured: true, source: 'settings', model: 'llama-3.3-70b-versatile' });
    expect(res.body.settings.groq.keyMasked).not.toBe(GROQ_KEY);
    expect(JSON.stringify(res.body)).not.toContain(GROQ_KEY);
    expect(store.get('groq_api_key')).not.toContain(GROQ_KEY);

    const getRes = await request(app).get('/api/settings');
    expect(getRes.status).toBe(200);
    expect(JSON.stringify(getRes.body)).not.toContain(GROQ_KEY);
    expect(getRes.body.settings.groq.configured).toBe(true);
  });

  test('PUT /api/settings/groq rejects an empty body and an invalid key', async () => {
    const empty = await request(app).put('/api/settings/groq').send({});
    expect(empty.status).toBe(400);

    const short = await request(app).put('/api/settings/groq').send({ apiKey: 'short' });
    expect(short.status).toBe(400);
    expect(groqService.verifyConnection).not.toHaveBeenCalled();
  });

  test('PUT /api/settings/groq does not save a key that fails verification', async () => {
    groqService.verifyConnection.mockRejectedValue(new AppError(401, 'Groq rejected the API key.'));
    const res = await request(app).put('/api/settings/groq').send({ apiKey: GROQ_KEY });
    expect(res.status).toBe(401);
    expect(store.has('groq_api_key')).toBe(false);
  });

  test('PUT /api/settings/groq can update only the model when a key is saved', async () => {
    await settingsService.saveGroqConfig({ apiKey: GROQ_KEY });
    const res = await request(app).put('/api/settings/groq').send({ model: 'openai/gpt-oss-120b' });
    expect(res.status).toBe(200);
    expect(groqService.verifyConnection).toHaveBeenCalledWith({ apiKey: GROQ_KEY, model: 'openai/gpt-oss-120b' });
    expect(res.body.settings.groq.model).toBe('openai/gpt-oss-120b');
    expect((await settingsService.getGroqConfig()).apiKey).toBe(GROQ_KEY);
  });

  test('PUT /api/settings/groq rejects a model-only update when no key exists', async () => {
    const res = await request(app).put('/api/settings/groq').send({ model: 'openai/gpt-oss-120b' });
    expect(res.status).toBe(400);
    expect(groqService.verifyConnection).not.toHaveBeenCalled();
  });

  test('DELETE /api/settings/groq removes stored credentials', async () => {
    await settingsService.saveGroqConfig({ apiKey: GROQ_KEY, model: 'llama-3.3-70b-versatile' });
    const res = await request(app).delete('/api/settings/groq');
    expect(res.status).toBe(200);
    expect(res.body.settings.groq.configured).toBe(false);
    expect(store.has('groq_api_key')).toBe(false);
  });

  test('PUT /api/settings/uptimerobot verifies and stores the key encrypted', async () => {
    const res = await request(app).put('/api/settings/uptimerobot').send({ apiKey: UR_KEY });
    expect(res.status).toBe(200);
    expect(uptimeRobotService.verifyConnection).toHaveBeenCalledWith({ apiKey: UR_KEY });
    expect(res.body.settings.uptimerobot).toMatchObject({ configured: true, source: 'settings' });
    expect(JSON.stringify(res.body)).not.toContain(UR_KEY);
    expect(store.get('uptimerobot_api_key')).not.toContain(UR_KEY);

    const removed = await request(app).delete('/api/settings/uptimerobot');
    expect(removed.status).toBe(200);
    expect(removed.body.settings.uptimerobot.configured).toBe(false);
  });

  test('PUT /api/settings/uptimerobot rejects invalid credentials without saving', async () => {
    uptimeRobotService.verifyConnection.mockRejectedValue(new AppError(401, 'UptimeRobot rejected the API key.'));
    const res = await request(app).put('/api/settings/uptimerobot').send({ apiKey: UR_KEY });
    expect(res.status).toBe(401);
    expect(store.has('uptimerobot_api_key')).toBe(false);

    const short = await request(app).put('/api/settings/uptimerobot').send({ apiKey: 'abc' });
    expect(short.status).toBe(400);
  });

  test('PUT /api/settings/sonarqube validates the URL, verifies and stores encrypted values', async () => {
    const res = await request(app)
      .put('/api/settings/sonarqube')
      .send({ url: 'http://localhost:9000/', token: SQ_TOKEN });
    expect(res.status).toBe(200);
    expect(sonarQubeService.verifyConnection).toHaveBeenCalledWith({
      url: 'http://localhost:9000',
      token: SQ_TOKEN,
    });
    expect(res.body.settings.sonarqube).toMatchObject({
      configured: true,
      source: 'settings',
      url: 'http://localhost:9000',
    });
    expect(res.body.connection).toMatchObject({ status: 'UP', version: '10.7.0' });
    expect(JSON.stringify(res.body)).not.toContain(SQ_TOKEN);
    expect(store.get('sonarqube_token')).not.toContain(SQ_TOKEN);
  });

  test('PUT /api/settings/sonarqube rejects invalid URLs and incomplete credentials', async () => {
    const ftp = await request(app).put('/api/settings/sonarqube').send({ url: 'ftp://localhost:9000', token: SQ_TOKEN });
    expect(ftp.status).toBe(400);

    const creds = await request(app).put('/api/settings/sonarqube').send({ url: 'http://user:pass@localhost:9000', token: SQ_TOKEN });
    expect(creds.status).toBe(400);

    const metadata = await request(app).put('/api/settings/sonarqube').send({ url: 'http://169.254.169.254', token: SQ_TOKEN });
    expect(metadata.status).toBe(400);

    const query = await request(app).put('/api/settings/sonarqube').send({ url: 'http://localhost:9000?x=1', token: SQ_TOKEN });
    expect(query.status).toBe(400);

    const tokenOnly = await request(app).put('/api/settings/sonarqube').send({ token: SQ_TOKEN });
    expect(tokenOnly.status).toBe(400);

    expect(sonarQubeService.verifyConnection).not.toHaveBeenCalled();
  });

  test('PUT /api/settings/sonarqube can update the token while keeping the saved URL', async () => {
    await settingsService.saveSonarQubeConfig({ url: 'http://localhost:9000', token: SQ_TOKEN });
    const res = await request(app).put('/api/settings/sonarqube').send({ token: 'squ_newtoken1234567890abcdef' });
    expect(res.status).toBe(200);
    expect(sonarQubeService.verifyConnection).toHaveBeenCalledWith({
      url: 'http://localhost:9000',
      token: 'squ_newtoken1234567890abcdef',
    });
    const stored = await settingsService.getSonarQubeConfig();
    expect(stored.url).toBe('http://localhost:9000');
    expect(stored.token).toBe('squ_newtoken1234567890abcdef');
  });

  test('DELETE /api/settings/sonarqube removes stored credentials', async () => {
    await settingsService.saveSonarQubeConfig({ url: 'http://localhost:9000', token: SQ_TOKEN });
    const res = await request(app).delete('/api/settings/sonarqube');
    expect(res.status).toBe(200);
    expect(res.body.settings.sonarqube.configured).toBe(false);
    expect(store.has('sonarqube_url')).toBe(false);
    expect(store.has('sonarqube_token')).toBe(false);
  });

  test('PUT /api/settings/remote-server encrypts SSH private key and never exposes it', async () => {
    const privateKey = '-----BEGIN OPENSSH PRIVATE KEY-----test-private-data-----END OPENSSH PRIVATE KEY-----';
    const res = await request(app)
      .put('/api/settings/remote-server')
      .send({
        name: 'DevFlow Server',
        host: '203.0.113.10',
        port: 22,
        username: 'deploy',
        privateKey,
        hostFingerprint: 'SHA256:' + 'A'.repeat(43),
      });
    expect(res.status).toBe(200);
    expect(store.get('remote_server_private_key')).not.toContain(privateKey);
    expect(store.get('remote_server_private_key').startsWith('v1:')).toBe(true);
    expect(res.body.settings.remoteServer).toMatchObject({
      configured: true,
      name: 'DevFlow Server',
      username: 'deploy',
      port: 22,
    });
    expect(JSON.stringify(res.body)).not.toContain(privateKey);
    const saved = await settingsService.getRemoteServerConfig();
    expect(saved.privateKey).toBe(privateKey);
  });
  test('DELETE /api/settings/remote-server removes all saved configuration', async () => {
    await settingsService.saveRemoteServerConfig({
      name: 'DevFlow Server',
      host: '203.0.113.10',
      port: 22,
      username: 'deploy',
      privateKey: 'test-private-key',
      hostFingerprint: 'SHA256:' + 'A'.repeat(43),
    });
    const res = await request(app).delete('/api/settings/remote-server');
    expect(res.status).toBe(200);
    expect(res.body.settings.remoteServer.configured).toBe(false);
    expect(store.has('remote_server_private_key')).toBe(false);
    expect(store.has('remote_server_host')).toBe(false);
  });
});

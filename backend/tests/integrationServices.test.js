jest.mock('axios');
jest.mock('../services/settingsService', () => ({
  DEFAULT_GROQ_MODEL: 'llama-3.3-70b-versatile',
  getGroqConfig: jest.fn(),
  getUptimeRobotKey: jest.fn(),
  getSonarQubeConfig: jest.fn(),
  getDockerhubCredentials: jest.fn(),
}));

const axios = require('axios');
const settingsService = require('../services/settingsService');
const groqService = require('../services/groqService');
const uptimeRobotService = require('../services/uptimeRobotService');
const sonarQubeService = require('../services/sonarQubeService');
const dockerHubService = require('../services/dockerHubService');
const { validateSonarQubeUrl } = require('../utils/urlValidation');

const GROQ_KEY = 'gsk_test_1234567890abcdefghijklmnop';
const UR_KEY = 'ur_test_1234567890abcdef';
const SQ_TOKEN = 'squ_abcdef1234567890abcdef1234567890';

beforeEach(() => {
  jest.clearAllMocks();
  settingsService.getGroqConfig.mockResolvedValue({ apiKey: GROQ_KEY, model: 'llama-3.3-70b-versatile', source: 'settings', defaultModel: 'llama-3.3-70b-versatile' });
  settingsService.getUptimeRobotKey.mockResolvedValue({ apiKey: UR_KEY, source: 'settings' });
  settingsService.getSonarQubeConfig.mockResolvedValue({ url: 'http://localhost:9000', token: SQ_TOKEN, source: 'settings' });
  settingsService.getDockerhubCredentials.mockResolvedValue({ username: 'adithya', token: 'dckr_pat_abcdefghijklmnop' });
});

describe('Groq service', () => {
  test('redacts obvious secrets from text', () => {
    const text = [
      `github token ghp_${'a'.repeat(36)}`,
      `groq key gsk_${'b'.repeat(30)}`,
      `docker dckr_pat_${'c'.repeat(20)}`,
      `sonar squ_${'d'.repeat(32)}`,
      'password=hunter2',
      'Authorization: Bearer abcdef123456',
    ].join('\n');
    const out = groqService.redactSecrets(text);
    expect(out).not.toContain('ghp_');
    expect(out).not.toContain('gsk_');
    expect(out).not.toContain('dckr_pat_');
    expect(out).not.toContain('squ_');
    expect(out).not.toContain('hunter2');
    expect(out).not.toContain('abcdef123456');
    expect(out).toContain('[REDACTED]');
  });

  test('verifyConnection calls the Groq models endpoint with Bearer auth', async () => {
    axios.get.mockResolvedValue({ data: { data: [{ id: 'llama-3.3-70b-versatile' }, { id: 'openai/gpt-oss-120b' }] } });
    const result = await groqService.verifyConnection();
    expect(axios.get).toHaveBeenCalledWith(
      'https://api.groq.com/openai/v1/models',
      expect.objectContaining({ headers: { Authorization: `Bearer ${GROQ_KEY}` } })
    );
    expect(result).toMatchObject({ connected: true, model: 'llama-3.3-70b-versatile', modelAvailable: true });
  });

  test('verifyConnection reports an unknown model and maps API errors', async () => {
    axios.get.mockResolvedValue({ data: { data: [{ id: 'other-model' }] } });
    const unknown = await groqService.verifyConnection({ model: 'missing-model' });
    expect(unknown.connected).toBe(true);
    expect(unknown.modelAvailable).toBe(false);

    axios.get.mockRejectedValue({ response: { status: 401 } });
    await expect(groqService.verifyConnection()).rejects.toMatchObject({ status: 401 });

    axios.get.mockRejectedValue({ response: { status: 429 } });
    await expect(groqService.verifyConnection()).rejects.toMatchObject({ status: 429 });
  });

  test('fails with 400 when Groq is not configured', async () => {
    settingsService.getGroqConfig.mockResolvedValue({ apiKey: null, model: 'llama-3.3-70b-versatile', source: 'none' });
    await expect(groqService.chat({ message: 'hello' })).rejects.toMatchObject({ status: 400 });
    expect(axios.post).not.toHaveBeenCalled();
  });

  test('chat sends system prompt, history and redacted message with a bounded response size', async () => {
    axios.post.mockResolvedValue({
      data: {
        model: 'llama-3.3-70b-versatile',
        choices: [{ message: { content: 'Check the tests step.' }, finish_reason: 'stop' }],
        usage: { total_tokens: 42 },
      },
    });
    const result = await groqService.chat({
      message: `My build fails with token ghp_${'x'.repeat(36)}`,
      history: [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello' }],
    });
    expect(result.reply).toBe('Check the tests step.');
    expect(result.model).toBe('llama-3.3-70b-versatile');

    const [url, body, config] = axios.post.mock.calls[0];
    expect(url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(config.headers.Authorization).toBe(`Bearer ${GROQ_KEY}`);
    expect(config.timeout).toBe(45000);
    expect(body.max_tokens).toBeLessThanOrEqual(1200);
    expect(body.messages).toHaveLength(4);
    expect(body.messages[0].role).toBe('system');
    expect(body.messages[3].content).not.toContain('ghp_');
    expect(body.messages[3].content).toContain('[REDACTED]');
  });

  test('chat maps invalid keys, rate limits and decommissioned models', async () => {
    axios.post.mockRejectedValue({ response: { status: 401 } });
    await expect(groqService.chat({ message: 'hi' })).rejects.toMatchObject({ status: 401 });

    axios.post.mockRejectedValue({ response: { status: 429 } });
    await expect(groqService.chat({ message: 'hi' })).rejects.toMatchObject({ status: 429 });

    axios.post.mockRejectedValue({ response: { status: 400, data: { error: { message: 'model has been decommissioned', code: 'model_decommissioned' } } } });
    await expect(groqService.chat({ message: 'hi' })).rejects.toMatchObject({ status: 400 });
  });

  test('analyzeLogs redacts secrets, truncates long logs and rejects empty input', async () => {
    axios.post.mockResolvedValue({ data: { choices: [{ message: { content: 'npm ci failed.' } }] } });
    const longLog = `${'line\n'.repeat(4000)}password=supersecret ghp_${'y'.repeat(36)} tail error`;
    const result = await groqService.analyzeLogs({ logs: longLog, question: 'Why?' });
    expect(result.analysis).toBe('npm ci failed.');
    expect(result.truncated).toBe(true);
    const prompt = axios.post.mock.calls[0][1].messages[1].content;
    expect(prompt).not.toContain('supersecret');
    expect(prompt).not.toContain('ghp_');
    expect(prompt).toContain('tail error');

    await expect(groqService.analyzeLogs({ logs: '   ' })).rejects.toMatchObject({ status: 400 });
  });

  test('explainPipelineFailure sends the real run status, stages and failed steps', async () => {
    axios.post.mockResolvedValue({ data: { choices: [{ message: { content: 'The tests stage failed.' } }] } });
    const pipeline = {
      id: 7,
      run_number: 12,
      run_attempt: 2,
      repository_full_name: 'me/app',
      branch: 'main',
      status: 'completed',
      conclusion: 'failure',
      failure_reason: 'Process completed with exit code 1.',
      stages: [
        { display_name: 'Test', stage_key: 'test', status: 'completed', conclusion: 'failure', log_excerpt: 'FAIL src/app.test.js', steps: [{ name: 'Run tests', conclusion: 'failure' }] },
      ],
      images: [],
    };
    const result = await groqService.explainPipelineFailure(pipeline);
    expect(result.explanation).toBe('The tests stage failed.');
    const prompt = axios.post.mock.calls[0][1].messages[1].content;
    expect(prompt).toContain('me/app');
    expect(prompt).toContain('attempt 2');
    expect(prompt).toContain('Test: completed / failure');
    expect(prompt).toContain('Run tests');
    expect(prompt).toContain('FAIL src/app.test.js');
  });
});

describe('UptimeRobot service', () => {
  test('maps UptimeRobot v3 monitor fields and normalizes status', async () => {
    axios.get.mockResolvedValue({
      data: {
        data: [
          { id: 1, friendlyName: 'Main site', url: 'https://example.com', type: 'HTTP', status: 'UP', interval: 300, responseTime: 142 },
          { id: 2, friendlyName: 'API', url: 'https://api.example.com', type: 4, status: 'SEEMS_DOWN', interval: 60 },
        ],
        pagination: { total: 2 },
      },
    });
    const result = await uptimeRobotService.listMonitors({ limit: 10 });
    expect(axios.get).toHaveBeenCalledWith(
      'https://api.uptimerobot.com/v3/monitors',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: `Bearer ${UR_KEY}` }),
        params: { limit: 10, offset: 0 },
      })
    );
    expect(result.total).toBe(2);
    expect(result.monitors[0]).toMatchObject({
      id: 1,
      name: 'Main site',
      url: 'https://example.com',
      type: 'http',
      status: 'up',
      intervalSeconds: 300,
      responseTimeMs: 142,
    });
    expect(result.monitors[1]).toMatchObject({ type: 'port', status: 'seems_down', responseTimeMs: null });
  });

  test('getMonitor returns normalized monitor details and rejects invalid ids', async () => {
    axios.get.mockResolvedValue({ data: { id: 5, friendlyName: 'Docs', url: 'https://docs.example.com', type: 'HTTP', status: 'DOWN', interval: 900 } });
    const result = await uptimeRobotService.getMonitor(5);
    expect(axios.get.mock.calls[0][0]).toBe('https://api.uptimerobot.com/v3/monitors/5');
    expect(result.monitor).toMatchObject({ id: 5, name: 'Docs', status: 'down', intervalSeconds: 900 });
    await expect(uptimeRobotService.getMonitor('abc')).rejects.toMatchObject({ status: 400 });
  });

  test('verifyConnection uses a single-monitor request and handles auth errors', async () => {
    axios.get.mockResolvedValue({ data: { data: [{ id: 1 }], pagination: { total: 3 } } });
    const verify = await uptimeRobotService.verifyConnection();
    expect(verify).toEqual({ connected: true, totalMonitors: 3 });
    expect(axios.get.mock.calls[0][1].params.limit).toBe(1);

    axios.get.mockRejectedValue({ response: { status: 401 } });
    await expect(uptimeRobotService.listMonitors()).rejects.toMatchObject({ status: 401 });

    axios.get.mockRejectedValue({ response: { status: 429 } });
    await expect(uptimeRobotService.listMonitors()).rejects.toMatchObject({ status: 429 });
  });

  test('fails with 400 when UptimeRobot is not configured', async () => {
    settingsService.getUptimeRobotKey.mockResolvedValue({ apiKey: null, source: 'none' });
    await expect(uptimeRobotService.listMonitors()).rejects.toMatchObject({ status: 400 });
    expect(axios.get).not.toHaveBeenCalled();
  });
});

describe('SonarQube service', () => {
  test('validateSonarQubeUrl accepts local servers and rejects unsafe URLs', () => {
    expect(validateSonarQubeUrl('http://localhost:9000/')).toBe('http://localhost:9000');
    expect(validateSonarQubeUrl('https://sonar.example.com/sonar/')).toBe('https://sonar.example.com/sonar');
    expect(() => validateSonarQubeUrl('ftp://localhost:9000')).toThrow();
    expect(() => validateSonarQubeUrl('http://user:pass@localhost:9000')).toThrow();
    expect(() => validateSonarQubeUrl('http://localhost:9000?x=1')).toThrow();
    expect(() => validateSonarQubeUrl('http://169.254.169.254')).toThrow();
    expect(() => validateSonarQubeUrl('http://169.254.10.20:9000')).toThrow();
    expect(() => validateSonarQubeUrl('http://[fd00:ec2::254]')).toThrow();
    expect(() => validateSonarQubeUrl('')).toThrow();
  });

  test('rejects an unsafe stored or environment SonarQube URL and does not follow redirects', async () => {
    settingsService.getSonarQubeConfig.mockResolvedValue({ url: 'http://169.254.169.254', token: SQ_TOKEN, source: 'env' });
    await expect(sonarQubeService.listProjects()).rejects.toMatchObject({ status: 400 });
    expect(axios.get).not.toHaveBeenCalled();

    settingsService.getSonarQubeConfig.mockResolvedValue({ url: 'http://localhost:9000', token: SQ_TOKEN, source: 'settings' });
    axios.get.mockResolvedValue({ data: { components: [], paging: { total: 0 } } });
    await sonarQubeService.listProjects();
    expect(axios.get.mock.calls[0][1].maxRedirects).toBe(0);
  });

  test('verifyConnection returns server status and version', async () => {
    axios.get.mockImplementation(async (url) => {
      if (url.endsWith('/api/system/status')) return { data: { status: 'UP', version: '10.7.0' } };
      if (url.endsWith('/api/server/version')) return { data: '10.7.0.96327' };
      throw new Error(`Unexpected URL ${url}`);
    });
    const result = await sonarQubeService.verifyConnection();
    expect(result).toEqual({ connected: true, status: 'UP', version: '10.7.0.96327' });
    expect(axios.get.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${SQ_TOKEN}`);
  });

  test('fails with 400 when SonarQube is not configured', async () => {
    settingsService.getSonarQubeConfig.mockResolvedValue({ url: null, token: null, source: 'none' });
    await expect(sonarQubeService.listProjects()).rejects.toMatchObject({ status: 400 });
    expect(axios.get).not.toHaveBeenCalled();
  });

  test('lists analyzed projects', async () => {
    axios.get.mockResolvedValue({
      data: {
        paging: { pageIndex: 1, pageSize: 50, total: 1 },
        components: [{ key: 'me_app', name: 'App', qualifier: 'TRK', visibility: 'private', lastAnalysisDate: '2026-12-28T10:00:00Z' }],
      },
    });
    const result = await sonarQubeService.listProjects({ search: 'App' });
    expect(axios.get.mock.calls[0][1].params).toMatchObject({ qualifiers: 'TRK', q: 'App', p: 1, ps: 50 });
    expect(result.projects[0]).toMatchObject({ key: 'me_app', name: 'App', analysisDate: '2026-12-28T10:00:00Z' });
    expect(result.total).toBe(1);
  });

  test('returns metrics and quality gate for an analyzed project', async () => {
    axios.get.mockImplementation(async (url) => {
      if (url.endsWith('/api/measures/component')) {
        return {
          data: {
            component: {
              key: 'me_app',
              name: 'App',
              measures: [
                { metric: 'bugs', value: '2' },
                { metric: 'vulnerabilities', value: '0' },
                { metric: 'code_smells', value: '5' },
                { metric: 'coverage', value: '81.5' },
              ],
            },
          },
        };
      }
      if (url.endsWith('/api/qualitygates/project_status')) {
        return { data: { projectStatus: { status: 'ERROR', conditions: [{ metricKey: 'new_bugs', comparator: 'GT', errorThreshold: '0', actualValue: '1', status: 'ERROR' }] } } };
      }
      throw new Error(`Unexpected URL ${url}`);
    });
    const result = await sonarQubeService.getProjectMetrics('me_app');
    expect(result.analyzed).toBe(true);
    expect(result.qualityGate).toBe('ERROR');
    expect(result.metrics).toMatchObject({ bugs: 2, vulnerabilities: 0, code_smells: 5, coverage: 81.5 });
  });

  test('reports analyzed: false and does not claim a quality gate when there is no analysis', async () => {
    axios.get.mockResolvedValue({ data: { component: { key: 'empty', name: 'Empty', measures: [] } } });
    const result = await sonarQubeService.getProjectMetrics('empty');
    expect(result.analyzed).toBe(false);
    expect(result.qualityGate).toBeNull();
    expect(result.metrics).toEqual({});
    expect(result.message).toMatch(/No SonarQube analysis/);
    expect(axios.get).toHaveBeenCalledTimes(1);
  });

  test('maps issues and quality-gate conditions', async () => {
    axios.get.mockResolvedValueOnce({
      data: {
        total: 2,
        paging: { pageIndex: 1, pageSize: 50 },
        issues: [
          { key: 'i1', rule: 'js:S1', type: 'BUG', severity: 'MAJOR', message: 'Fix me', component: 'me_app:src/a.js', line: 12, status: 'OPEN' },
          { key: 'i2', rule: 'js:S2', type: 'VULNERABILITY', severity: 'CRITICAL', message: 'Secure me', component: 'me_app:src/b.js', status: 'OPEN' },
        ],
      },
    });
    const issues = await sonarQubeService.getIssues('me_app');
    expect(axios.get.mock.calls[0][1].params).toMatchObject({
      componentKeys: 'me_app',
      types: 'BUG,VULNERABILITY,CODE_SMELL',
      resolved: 'false',
    });
    expect(issues.issues).toHaveLength(2);
    expect(issues.issues[0]).toMatchObject({ type: 'BUG', severity: 'MAJOR', line: 12 });

    axios.get.mockResolvedValueOnce({
      data: { projectStatus: { status: 'OK', conditions: [{ metricKey: 'bugs', comparator: 'GT', errorThreshold: '0', actualValue: '0', status: 'OK' }] } },
    });
    const gate = await sonarQubeService.getQualityGate('me_app');
    expect(gate.status).toBe('OK');
    expect(gate.conditions[0]).toMatchObject({ metricKey: 'bugs', status: 'OK' });
  });

  test('maps auth, not-found and connection errors', async () => {
    axios.get.mockRejectedValue({ response: { status: 401 } });
    await expect(sonarQubeService.listProjects()).rejects.toMatchObject({ status: 401 });

    axios.get.mockRejectedValue({ response: { status: 404 } });
    await expect(sonarQubeService.getProjectMetrics('missing')).rejects.toMatchObject({ status: 404 });

    axios.get.mockRejectedValue({ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED' });
    await expect(sonarQubeService.listProjects()).rejects.toMatchObject({ status: 503 });
  });
});

describe('Docker Hub service', () => {
  test('authenticates and returns account information', async () => {
    axios.post.mockResolvedValue({ data: { token: 'jwt-token' } });
    axios.get.mockResolvedValue({ data: { username: 'adithya', full_name: 'Adithya R', email: 'a@example.com', profile_url: 'https://hub.docker.com/u/adithya' } });
    const result = await dockerHubService.getAccountInfo();
    expect(axios.post).toHaveBeenCalledWith(
      'https://hub.docker.com/v2/users/login',
      { username: 'adithya', password: 'dckr_pat_abcdefghijklmnop' },
      expect.any(Object)
    );
    expect(axios.get.mock.calls[0][1].headers.Authorization).toBe('Bearer jwt-token');
    expect(result.account).toMatchObject({ username: 'adithya', fullName: 'Adithya R', authenticated: true, registry: 'registry-1.docker.io' });
  });

  test('lists repositories with registry details', async () => {
    axios.post.mockResolvedValue({ data: { token: 'jwt-token' } });
    axios.get.mockResolvedValue({
      data: {
        count: 1,
        results: [{ name: 'devflow-app', namespace: 'adithya', description: 'Demo', is_private: true, repository_type: 'image', last_updated: '2026-12-28T10:00:00Z', pull_count: 4, star_count: 0 }],
      },
    });
    const result = await dockerHubService.listRepositories({ search: 'devflow' });
    expect(axios.get.mock.calls[0][0]).toBe('https://hub.docker.com/v2/repositories/adithya/');
    expect(result.repositories[0]).toMatchObject({ fullName: 'adithya/devflow-app', isPrivate: true, pullCount: 4 });
    expect(result.registry).toBe('registry-1.docker.io');
  });

  test('lists tags and returns image metadata', async () => {
    axios.post.mockResolvedValue({ data: { token: 'jwt-token' } });
    axios.get.mockResolvedValueOnce({
      data: {
        count: 1,
        results: [
          {
            name: 'latest',
            digest: 'sha256:abc',
            full_size: 2048,
            last_updated: '2026-12-28T10:00:00Z',
            tag_status: 'active',
            images: [{ architecture: 'amd64', os: 'linux', size: 2048, digest: 'sha256:abc' }],
          },
        ],
      },
    });
    const tags = await dockerHubService.listTags('devflow-app');
    expect(axios.get.mock.calls[0][0]).toBe('https://hub.docker.com/v2/repositories/adithya/devflow-app/tags');
    expect(tags.tags[0]).toMatchObject({ name: 'latest', fullName: 'adithya/devflow-app:latest', architecture: 'amd64', os: 'linux', digest: 'sha256:abc' });

    axios.get.mockResolvedValueOnce({ data: { name: 'v1', digest: 'sha256:def', full_size: 4096, images: [] } });
    const tag = await dockerHubService.getTag('devflow-app', 'v1');
    expect(axios.get.mock.calls[1][0]).toBe('https://hub.docker.com/v2/repositories/adithya/devflow-app/tags/v1');
    expect(tag.tag).toMatchObject({ name: 'v1', digest: 'sha256:def', fullSize: 4096 });
  });

  test('maps invalid credentials and reports missing configuration', async () => {
    axios.post.mockRejectedValue({ response: { status: 401 } });
    await expect(dockerHubService.getAccountInfo()).rejects.toMatchObject({ status: 401 });

    settingsService.getDockerhubCredentials.mockResolvedValue({ username: null, token: null });
    await expect(dockerHubService.listRepositories()).rejects.toMatchObject({ status: 400 });
    expect(axios.post).toHaveBeenCalledTimes(1);
  });
});

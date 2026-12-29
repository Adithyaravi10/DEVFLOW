jest.mock('../database/pool', () => ({ query: jest.fn(async () => ({ rows: [] })) }));

const request = require('supertest');
const runtime = require('../utils/runtime');
const dockerService = require('../services/dockerService');
const workspaceService = require('../services/workspaceService');
const monitoringService = require('../services/monitoringService');
const { createApp } = require('../app');

let savedEnv;

beforeAll(() => {
  savedEnv = { ...process.env };
  process.env.DEVFLOW_HOSTED = '1';
  delete process.env.VERCEL;
  delete process.env.VERCEL_ENV;
  delete process.env.VERCEL_URL;
});

afterAll(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) delete process.env[key];
  }
  Object.assign(process.env, savedEnv);
});

describe('hosted mode guards local services', () => {
  test('runtime detects hosted mode and builds strict allowed origins', () => {
    expect(runtime.isHosted()).toBe(true);
    delete process.env.DEVFLOW_HOSTED;
    process.env.VERCEL = '1';
    process.env.FRONTEND_ORIGIN = 'https://devflow.example';
    expect(runtime.isHosted()).toBe(true);
    expect(runtime.getAllowedOrigins()).toEqual(['https://devflow.example']);
    delete process.env.VERCEL;
    process.env.DEVFLOW_HOSTED = '1';
    process.env.FRONTEND_ORIGIN = 'http://localhost:5173';
  });

  test('Docker Engine status is unavailable and Docker commands never run in hosted mode', async () => {
    const status = await dockerService.getDockerStatus({ force: true });
    expect(status).toMatchObject({ available: false, hosted: true });
    expect(status.reason).toMatch(/hosted mode/);

    const run = await dockerService._runDocker(['version']);
    expect(run.ok).toBe(false);
    expect(run.stderr).toMatch(/hosted mode/);

    await expect(dockerService.requireDocker()).rejects.toMatchObject({ status: 503 });
    const compose = await dockerService.composeStream('test', 'compose.yml', ['up', '-d']);
    expect(compose.ok).toBe(false);
    expect(compose.logs).toMatch(/hosted mode/);
  });

  test('local workspace checkout is disabled in hosted mode', async () => {
    await expect(workspaceService.prepareWorkspace({ owner: 'me', name: 'app' }, 'main')).rejects.toMatchObject({ status: 503 });
  });

  test('local deployment health checks are disabled in hosted mode', async () => {
    expect(await monitoringService.checkAllActiveDeployments()).toBe(0);
    await expect(monitoringService.checkDeployment({ id: 1, url: 'http://127.0.0.1:4100/' })).rejects.toMatchObject({ status: 503 });
  });

  test('Vercel entry point exports the Express app without starting timers or a listener', async () => {
    const handler = require('../../api/index');
    expect(typeof handler).toBe('function');
    const res = await request(handler).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });
});

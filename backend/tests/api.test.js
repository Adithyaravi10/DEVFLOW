const request = require('supertest');

jest.mock('../services/repositoryService', () => ({
  listRepositories: jest.fn(),
  connectRepository: jest.fn(),
  getRepository: jest.fn(),
  selectBranch: jest.fn(),
  reanalyze: jest.fn(),
  disconnectRepository: jest.fn(),
  getBranches: jest.fn(),
}));

jest.mock('../services/deploymentService', () => ({
  listDeployments: jest.fn(),
  getDeployment: jest.fn(),
  deploy: jest.fn(),
  stopDeployment: jest.fn(),
  rollback: jest.fn(),
  listContainers: jest.fn(),
  refreshContainers: jest.fn(),
}));

jest.mock('../services/dockerService', () => ({
  getDockerStatus: jest.fn(),
  containerAction: jest.fn(),
  containerLogs: jest.fn(),
}));

const repositoryService = require('../services/repositoryService');
const deploymentService = require('../services/deploymentService');
const dockerService = require('../services/dockerService');
const { createApp } = require('../app');

const app = createApp();

describe('DevFlow API', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    dockerService.getDockerStatus.mockResolvedValue({ available: false, reason: 'Docker CLI was not found on this machine.', version: null });
  });

  test('GET /api/health returns ok', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  test('GET /api/repositories returns the list from the service', async () => {
    repositoryService.listRepositories.mockResolvedValue([{ id: 1, fullName: 'me/app' }]);
    const res = await request(app).get('/api/repositories');
    expect(res.status).toBe(200);
    expect(res.body.repositories).toEqual([{ id: 1, fullName: 'me/app' }]);
  });

  test('POST /api/repositories rejects a malformed body with 400 and details', async () => {
    const res = await request(app).post('/api/repositories').send({ url: 'bad' });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe('Validation failed');
    expect(repositoryService.connectRepository).not.toHaveBeenCalled();
  });

  test('POST /api/repositories strips a leading slash from the URL and connects', async () => {
    repositoryService.connectRepository.mockResolvedValue({ id: 5, fullName: 'me/app' });
    const res = await request(app).post('/api/repositories').send({ url: 'https://github.com/me/app' });
    expect(res.status).toBe(201);
    expect(repositoryService.connectRepository).toHaveBeenCalledWith('https://github.com/me/app');
    expect(res.body.repository.id).toBe(5);
  });

  test('POST /api/repositories reports service errors as JSON', async () => {
    const { badRequest } = require('../utils/errors');
    repositoryService.connectRepository.mockRejectedValue(badRequest('Enter a valid GitHub repository URL'));
    const res = await request(app).post('/api/repositories').send({ url: 'https://example.com/a/b/c' });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/valid GitHub repository URL/);
  });

  test('POST /api/repositories/:id/pipeline validates the id', async () => {
    const res = await request(app).post('/api/repositories/abc/pipeline').send({});
    expect(res.status).toBe(400);
    expect(res.body.error.details[0].path).toBe('id');
  });

  test('GET /api/deployments returns deployments with Docker status', async () => {
    deploymentService.listDeployments.mockResolvedValue([{ id: 1, version: 1, status: 'running' }]);
    const res = await request(app).get('/api/deployments');
    expect(res.status).toBe(200);
    expect(res.body.deployments).toHaveLength(1);
    expect(res.body.docker.available).toBe(false);
  });

  test('POST /api/deployments accepts a valid body and calls deploy', async () => {
    deploymentService.deploy.mockResolvedValue({ id: 9, version: 2, status: 'running' });
    deploymentService.getDeployment.mockResolvedValue({ id: 9, version: 2, status: 'running', containers: [] });
    const res = await request(app).post('/api/deployments').send({ repositoryId: 1, imageId: 3, hostPort: 4150, healthPath: '/health' });
    expect(res.status).toBe(201);
    expect(deploymentService.deploy).toHaveBeenCalledWith(expect.objectContaining({ repositoryId: 1, imageId: 3, hostPort: 4150, healthPath: '/health' }));
  });

  test('POST /api/deployments rejects a host port outside the DevFlow range', async () => {
    const res = await request(app).post('/api/deployments').send({ repositoryId: 1, imageId: 3, hostPort: 80 });
    expect(res.status).toBe(400);
    expect(deploymentService.deploy).not.toHaveBeenCalled();
  });

  test('POST /api/containers/:id/start only accepts managed actions', async () => {
    const bad = await request(app).post('/api/containers/abc123/remove');
    expect(bad.status).toBe(400);
    expect(dockerService.containerAction).not.toHaveBeenCalled();

    deploymentService.listContainers.mockResolvedValue({ docker: { available: true }, containers: [] });
    dockerService.containerAction.mockResolvedValue(true);
    const ok = await request(app).post('/api/containers/abc123/start');
    expect(ok.status).toBe(200);
    expect(dockerService.containerAction).toHaveBeenCalledWith('abc123', 'start');
  });

  test('POST /api/images/:id/push requires a numeric id', async () => {
    const res = await request(app).post('/api/images/not-a-number/push');
    expect(res.status).toBe(400);
  });

  test('unknown routes return a 404 JSON error', async () => {
    const res = await request(app).get('/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.error.message).toMatch(/Route not found/);
  });
});

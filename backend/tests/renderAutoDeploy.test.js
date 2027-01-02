jest.mock('axios');
jest.mock('../database/pool', () => ({ query: jest.fn() }));
jest.mock('../services/settingsService', () => ({
  getRenderApiKey: jest.fn(),
  getRenderServiceConfig: jest.fn(),
}));
jest.mock('../services/renderService', () => ({
  triggerDeploy: jest.fn(),
  getService: jest.fn(),
  getDeploy: jest.fn(),
}));
jest.mock('../services/pipelineService', () => ({
  addNotification: jest.fn(),
}));

const axios = require('axios');
const { query } = require('../database/pool');
const settingsService = require('../services/settingsService');
const renderService = require('../services/renderService');
const pipelineService = require('../services/pipelineService');
const renderAutoDeploy = require('../services/renderAutoDeployService');

const API_KEY = 'rnd_test_1234567890abcdefghijklmnop';
const SERVICE_ID = 'srv-123';

function configureRender({ autoDeploy = true } = {}) {
  settingsService.getRenderApiKey.mockResolvedValue({ apiKey: API_KEY, source: 'settings' });
  settingsService.getRenderServiceConfig.mockResolvedValue({ serviceId: SERVICE_ID, autoDeploy });
}

function mockQuery(overrides = {}) {
  query.mockImplementation(async (sql) => {
    const s = String(sql);
    if (s.includes('FROM pipeline_runs WHERE id')) {
      return { rows: overrides.pipelineRun || [{ id: 1, conclusion: 'success', status: 'completed', commit_sha: 'abc123' }] };
    }
    if (s.includes('FROM docker_images WHERE id')) {
      return { rows: overrides.image || [{ id: 2, full_name: 'docker.io/org/app:v1', push_status: 'pushed', publish_status: 'success', repository_id: 5 }] };
    }
    if (s.includes('FROM docker_images WHERE repository_id')) {
      return { rows: overrides.images || [{ id: 2, full_name: 'docker.io/org/app:v1', push_status: 'pushed', publish_status: 'success' }] };
    }
    if (s.includes("FROM deployments") && s.includes("status IN ('deploying', 'pending')")) {
      return { rows: overrides.renderDeployments || [] };
    }
    if (s.includes("FROM deployments") && s.includes("kind = 'render'")) {
      return { rows: overrides.existingDeployment ? [overrides.existingDeployment] : [] };
    }
    if (s.includes('COALESCE(MAX(version)')) {
      return { rows: [{ next: overrides.nextVersion || 1 }] };
    }
    if (s.includes('INSERT INTO deployments')) {
      return { rows: [overrides.inserted || { id: 99, version: 1, repository_id: 5, status: 'deploying', kind: 'render' }] };
    }
    if (s.includes('FROM repositories WHERE id')) {
      return { rows: [{ selected_branch: 'main', default_branch: 'main', latest_commit_sha: 'abc123' }] };
    }
    if (s.includes('UPDATE deployments SET branch')) {
      return { rows: [{ id: 99, version: 1, repository_id: 5, status: 'deploying', kind: 'render' }] };
    }
    if (s.includes('UPDATE deployments SET render_deploy_id')) {
      return { rows: [{ id: 99, version: 1, repository_id: 5, status: 'deploying', kind: 'render', render_deploy_id: 'dep-1' }] };
    }
    if (s.includes('UPDATE deployments SET status = \'failed\'')) {
      return { rows: [{ id: 99, status: 'failed' }] };
    }
    if (s.includes("UPDATE deployments SET status = $2, render_status = $3")) {
      return { rows: [{ id: 99, status: 'running', render_status: 'live' }] };
    }
    if (s.includes("UPDATE deployments SET render_status = $2")) {
      return { rows: [{ id: 99, status: 'deploying', render_status: 'building' }] };
    }
    return { rows: [] };
  });
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('renderAutoDeployService', () => {
  test('skips when Render is not configured', async () => {
    settingsService.getRenderApiKey.mockResolvedValue({ apiKey: null, source: 'none' });
    settingsService.getRenderServiceConfig.mockResolvedValue({ serviceId: null, autoDeploy: false });
    const result = await renderAutoDeploy.maybeAutoDeploy({ repositoryId: 5, pipelineRunId: 1, dockerImageId: 2 });
    expect(result.skipped).toBe(true);
    expect(renderService.triggerDeploy).not.toHaveBeenCalled();
  });

  test('skips when auto-deploy is disabled', async () => {
    configureRender({ autoDeploy: false });
    const result = await renderAutoDeploy.maybeAutoDeploy({ repositoryId: 5, pipelineRunId: 1, dockerImageId: 2 });
    expect(result.skipped).toBe(true);
    expect(renderService.triggerDeploy).not.toHaveBeenCalled();
  });

  test('prevents deployment when pipeline did not succeed', async () => {
    configureRender();
    mockQuery({ pipelineRun: [{ id: 1, conclusion: 'failure', status: 'completed' }] });
    const result = await renderAutoDeploy.maybeAutoDeploy({ repositoryId: 5, pipelineRunId: 1, dockerImageId: 2 });
    expect(result.skipped).toBe(true);
    expect(result.reason).toMatch(/did not complete/i);
    expect(renderService.triggerDeploy).not.toHaveBeenCalled();
  });

  test('prevents deployment when image is not published', async () => {
    configureRender();
    mockQuery({ image: [{ id: 2, full_name: 'docker.io/org/app:v1', push_status: 'not_pushed', publish_status: 'pending' }] });
    const result = await renderAutoDeploy.maybeAutoDeploy({ repositoryId: 5, pipelineRunId: 1, dockerImageId: 2 });
    expect(result.skipped).toBe(true);
    expect(result.reason).toMatch(/not published/i);
    expect(renderService.triggerDeploy).not.toHaveBeenCalled();
  });

  test('prevents duplicate deployments for the same pipeline run', async () => {
    configureRender();
    mockQuery({ existingDeployment: { id: 7, version: 1, repository_id: 5, pipeline_run_id: 1, kind: 'render' } });
    const result = await renderAutoDeploy.maybeAutoDeploy({ repositoryId: 5, pipelineRunId: 1, dockerImageId: 2 });
    expect(result.skipped).toBe(true);
    expect(result.reason).toMatch(/already exists/i);
    expect(renderService.triggerDeploy).not.toHaveBeenCalled();
  });

  test('successfully triggers Render deployment for a published image', async () => {
    configureRender();
    mockQuery({});
    renderService.triggerDeploy.mockResolvedValue({ deploy: { id: 'dep-1', status: 'created' } });
    const result = await renderAutoDeploy.maybeAutoDeploy({ repositoryId: 5, pipelineRunId: 1, dockerImageId: 2 });
    expect(renderService.triggerDeploy).toHaveBeenCalledWith(SERVICE_ID, expect.objectContaining({ imageUrl: 'docker.io/org/app:v1', apiKey: API_KEY }));
    expect(result.deployment).toBeDefined();
    expect(result.error).toBeUndefined();
  });

  test('records Render deployment failure correctly', async () => {
    configureRender();
    mockQuery({});
    renderService.triggerDeploy.mockRejectedValue(new Error('Render rejected the request'));
    const result = await renderAutoDeploy.maybeAutoDeploy({ repositoryId: 5, pipelineRunId: 1, dockerImageId: 2 });
    expect(result.error).toMatch(/Render rejected/i);
    expect(result.deployment).toBeDefined();
  });

  test('refreshRenderDeployments verifies health for live deployment', async () => {
    configureRender();
    mockQuery({
      renderDeployments: [{ id: 99, version: 1, repository_id: 5, render_service_id: SERVICE_ID, render_deploy_id: 'dep-1', url: 'https://app.onrender.com', logs: '', status: 'deploying' }],
    });
    renderService.getDeploy.mockResolvedValue({ deploy: { id: 'dep-1', status: 'live' } });
    renderService.getService.mockResolvedValue({ service: { id: SERVICE_ID, url: 'https://app.onrender.com' } });
    axios.get = jest.fn().mockResolvedValue({ status: 200 });
    const count = await renderAutoDeploy.refreshRenderDeployments({ limit: 5 });
    expect(count).toBe(1);
    expect(axios.get).toHaveBeenCalled();
  });
});

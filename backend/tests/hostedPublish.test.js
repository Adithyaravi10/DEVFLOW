jest.mock('../database/pool', () => ({ query: jest.fn() }));
jest.mock('../services/githubService', () => ({
  getFileContent: jest.fn(),
  createOrUpdateFileContents: jest.fn(),
  listRepoSecretNames: jest.fn(),
  triggerWorkflowDispatch: jest.fn(),
  listWorkflowRuns: jest.fn(),
  getWorkflowRun: jest.fn(),
  listRunJobs: jest.fn(),
  listRunArtifacts: jest.fn(),
  downloadArtifact: jest.fn(),
}));
jest.mock('../services/settingsService', () => ({ getDockerhubCredentials: jest.fn() }));
jest.mock('../services/realtime', () => ({ emit: jest.fn() }));
jest.mock('../services/pipelineService', () => ({ addNotification: jest.fn() }));

const request = require('supertest');
const { query } = require('../database/pool');
const github = require('../services/githubService');
const settingsService = require('../services/settingsService');
const pipelineService = require('../services/pipelineService');
const hostedPublish = require('../services/hostedPublishService');
const { AppError } = require('../utils/errors');
const { DOCKER_PUBLISH_WORKFLOW, DOCKER_PUBLISH_WORKFLOW_PATH, DOCKER_PUBLISH_WORKFLOW_NAME } = require('../utils/dockerPublishWorkflow');
const { normalizeDockerHubUsername, dockerImageRepoName, dockerImageBaseName } = require('../utils/dockerHubNaming');

const TOKEN = 'dckr_pat_super_secret_token';
const SHA = 'a'.repeat(40);

const repo = {
  id: 5,
  owner: 'Adithyaravi10',
  name: 'RENTX-AI',
  full_name: 'Adithyaravi10/RENTX-AI',
  default_branch: 'main',
  selected_branch: 'main',
  analysis: { dockerfilePath: 'Dockerfile' },
};

const runRow = {
  id: 3,
  repository_id: 5,
  github_run_id: 55,
  status: 'completed',
  conclusion: 'success',
  branch: 'main',
  commit_sha: SHA,
  default_branch: 'main',
  selected_branch: 'main',
  analysis: {},
};

function setupDb() {
  const state = { images: [], nextId: 1 };
  query.mockImplementation(async (sql, params = []) => {
    const s = sql.replace(/\s+/g, ' ').trim();

    if (/^SELECT pr\.\*, r\.owner, r\.name AS repo_name, r\.full_name AS repo_full_name, r\.analysis/.test(s)) {
      return { rows: [{ ...runRow }] };
    }
    if (/^SELECT owner, name FROM repositories WHERE id = \$1/.test(s)) {
      return { rows: [{ owner: repo.owner, name: repo.name }] };
    }
    if (/^SELECT \* FROM repositories WHERE id = \$1/.test(s)) {
      return { rows: Number(params[0]) === repo.id ? [{ ...repo }] : [] };
    }
    if (/^SELECT \* FROM docker_images WHERE pipeline_run_id = \$1 AND source = 'github-actions'/.test(s)) {
      const row = state.images.find(
        (img) => Number(img.pipeline_run_id) === Number(params[0]) && img.source === 'github-actions' && img.image_name === params[1]
      );
      return { rows: row ? [{ ...row }] : [] };
    }
    if (/^INSERT INTO docker_images/.test(s)) {
      const row = {
        id: state.nextId++,
        repository_id: params[0],
        pipeline_run_id: params[1],
        image_name: params[2],
        tag: params[3],
        full_name: params[4],
        registry: 'docker.io',
        source: 'github-actions',
        build_status: 'building',
        push_status: 'pushing',
        tags: JSON.parse(params[5]),
        publish_run_id: params[6],
        publish_status: 'pending',
        publish_url: params[7],
        publish_error: null,
        digest: null,
        image_id: null,
        logs: null,
        publish_synced_at: new Date().toISOString(),
      };
      state.images.push(row);
      return { rows: [{ ...row }] };
    }
    if (/^UPDATE docker_images SET pipeline_run_id = COALESCE/.test(s)) {
      const row = state.images.find((img) => img.id === Number(params[0]));
      Object.assign(row, {
        pipeline_run_id: params[1] ?? row.pipeline_run_id,
        image_name: params[2],
        tag: params[3],
        full_name: params[4],
        source: 'github-actions',
        build_status: 'building',
        push_status: 'pushing',
        tags: JSON.parse(params[5]),
        publish_run_id: params[6],
        publish_status: 'pending',
        publish_url: params[7],
        publish_error: null,
      });
      return { rows: [{ ...row }] };
    }
    if (/^SELECT \* FROM docker_images WHERE publish_run_id IS NOT NULL AND publish_status IN \('pending', 'running'\)/.test(s)) {
      return { rows: state.images.filter((img) => ['pending', 'running'].includes(img.publish_status)).map((img) => ({ ...img })) };
    }
    if (/^UPDATE docker_images SET publish_status = \$2/.test(s)) {
      const row = state.images.find((img) => img.id === Number(params[0]));
      Object.assign(row, {
        publish_status: params[1],
        build_status: params[2],
        push_status: params[3],
        publish_url: params[4] || row.publish_url,
        publish_error: params[5],
        digest: params[6] || row.digest,
        image_id: params[7] || row.image_id,
        tags: params[8] ? JSON.parse(params[8]) : row.tags,
        logs: params[9],
        publish_synced_at: new Date().toISOString(),
      });
      return { rows: [{ ...row }] };
    }
    return { rows: [] };
  });
  return state;
}

function ghRun(overrides = {}) {
  return {
    id: 999,
    status: 'completed',
    conclusion: 'success',
    html_url: 'https://github.com/Adithyaravi10/RENTX-AI/actions/runs/999',
    ...overrides,
  };
}

describe('hosted Docker image publishing', () => {
  let db;

  beforeEach(() => {
    jest.clearAllMocks();
    db = setupDb();
    settingsService.getDockerhubCredentials.mockResolvedValue({ username: 'adithya', token: TOKEN });
    github.getFileContent.mockImplementation(async (_owner, _repo, filePath) => {
      if (filePath === DOCKER_PUBLISH_WORKFLOW_PATH) return { content: DOCKER_PUBLISH_WORKFLOW };
      if (filePath === 'Dockerfile') return { content: 'FROM node:20-alpine' };
      return null;
    });
    github.listRepoSecretNames.mockResolvedValue(['DOCKERHUB_USERNAME', 'DOCKERHUB_TOKEN']);
    github.triggerWorkflowDispatch.mockResolvedValue({
      workflowRunId: 999,
      htmlUrl: 'https://github.com/Adithyaravi10/RENTX-AI/actions/runs/999',
    });
    github.createOrUpdateFileContents.mockResolvedValue('commit-sha');
    github.listWorkflowRuns.mockResolvedValue([]);
    github.getWorkflowRun.mockResolvedValue(ghRun({ status: 'queued', conclusion: null }));
    github.listRunJobs.mockResolvedValue([]);
    github.listRunArtifacts.mockResolvedValue([]);
    github.downloadArtifact.mockResolvedValue(null);
  });

  test('maps GitHub workflow statuses to Pending, Running, Success and Failed', () => {
    expect(hostedPublish.mapPublishStatus({ status: 'queued', conclusion: null })).toBe('pending');
    expect(hostedPublish.mapPublishStatus({ status: 'in_progress', conclusion: null })).toBe('running');
    expect(hostedPublish.mapPublishStatus({ status: 'completed', conclusion: 'success' })).toBe('success');
    expect(hostedPublish.mapPublishStatus({ status: 'completed', conclusion: 'failure' })).toBe('failed');
    expect(hostedPublish.mapPublishStatus({ status: 'completed', conclusion: 'cancelled' })).toBe('failed');
  });

  test('workflow template is named DevFlow Docker Publish, supports workflow_dispatch and has no token value', () => {
    expect(DOCKER_PUBLISH_WORKFLOW_NAME).toBe('DevFlow Docker Publish');
    expect(DOCKER_PUBLISH_WORKFLOW).toContain('name: DevFlow Docker Publish');
    expect(DOCKER_PUBLISH_WORKFLOW).toContain('workflow_dispatch:');
    expect(DOCKER_PUBLISH_WORKFLOW).toContain('secrets.DOCKERHUB_USERNAME');
    expect(DOCKER_PUBLISH_WORKFLOW).toContain('secrets.DOCKERHUB_TOKEN');
    expect(DOCKER_PUBLISH_WORKFLOW).toContain('docker/build-push-action');
    expect(DOCKER_PUBLISH_WORKFLOW).toContain('push: true');
    expect(DOCKER_PUBLISH_WORKFLOW).not.toContain(TOKEN);
  });

  test('dispatches the publish workflow and stores the run ID without exposing the token', async () => {
    const result = await hostedPublish.dispatchHostedPublish({ repositoryId: 5, tag: 'v1' });

    expect(result.ok).toBe(true);
    expect(result.hosted).toBe(true);
    expect(result.workflowRunId).toBe(999);
    expect(result.image).toMatchObject({
      repository_id: 5,
      image_name: 'adithya/rentx-ai',
      tag: 'v1',
      full_name: 'adithya/rentx-ai:v1',
      registry: 'docker.io',
      source: 'github-actions',
      publish_run_id: 999,
      publish_status: 'pending',
    });
    expect(result.image.tags).toEqual(['v1', 'latest']);

    const dispatchCall = github.triggerWorkflowDispatch.mock.calls[0][0];
    expect(dispatchCall.workflowFile).toBe(DOCKER_PUBLISH_WORKFLOW_PATH);
    expect(dispatchCall.ref).toBe('main');
    expect(dispatchCall.inputs).toEqual({
      image_name: 'adithya/rentx-ai',
      tag: 'v1',
      dockerfile: 'Dockerfile',
      context: '.',
    });
    expect(JSON.stringify(dispatchCall)).not.toContain(TOKEN);
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  test('normalizes an uppercase Docker Hub username consistently in image names', async () => {
    settingsService.getDockerhubCredentials.mockResolvedValue({ username: '  AdithyaRavi10 ', token: TOKEN });

    const result = await hostedPublish.dispatchHostedPublish({ repositoryId: 5, tag: 'v1' });

    expect(result.image.image_name).toBe('adithyaravi10/rentx-ai');
    expect(result.image.full_name).toBe('adithyaravi10/rentx-ai:v1');
    expect(github.triggerWorkflowDispatch.mock.calls[0][0].inputs.image_name).toBe('adithyaravi10/rentx-ai');
    expect(github.triggerWorkflowDispatch.mock.calls[0][0].inputs.image_name.startsWith('adithyaravi10/')).toBe(true);
  });

  test('workflow normalizes the Docker Hub secret username before the namespace check', () => {
    // The old error "Image name must start with the Docker Hub user" happened when the
    // secret had uppercase letters or spaces, because only the image name was lowercased.
    expect(DOCKER_PUBLISH_WORKFLOW).toContain(
      "DOCKERHUB_USER=$(printf '%s' \"\${DOCKERHUB_USERNAME}\" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
    );
    expect(DOCKER_PUBLISH_WORKFLOW).toContain('"\${DOCKERHUB_USER}"/*) ;;');
    expect(DOCKER_PUBLISH_WORKFLOW).toContain('echo "username=\${DOCKERHUB_USER}" >> "$GITHUB_OUTPUT"');
    expect(DOCKER_PUBLISH_WORKFLOW).toContain('username: \${{ steps.meta.outputs.username }}');
    expect(DOCKER_PUBLISH_WORKFLOW).not.toContain('"\${DOCKERHUB_USERNAME}"/*) ;;');
  });

  test('username and image namespace rules are consistent for local and hosted builds', () => {
    expect(normalizeDockerHubUsername('  AdithyaRavi10  ')).toBe('adithyaravi10');
    expect(normalizeDockerHubUsername('')).toBeNull();
    expect(dockerImageRepoName('RENTX-AI')).toBe('rentx-ai');
    expect(dockerImageRepoName('My App!!')).toBe('my-app');
    expect(dockerImageRepoName('')).toBe('image');
    expect(dockerImageBaseName('Adithya', 'RENTX-AI')).toBe('adithya/rentx-ai');
    expect(dockerImageBaseName(null, 'RENTX-AI')).toBe('devflow/rentx-ai');
  });

  test('derives the build context from the Dockerfile parent directory', () => {
    expect(hostedPublish.deriveDockerBuildContext('Dockerfile')).toBe('.');
    expect(hostedPublish.deriveDockerBuildContext('./Dockerfile')).toBe('.');
    expect(hostedPublish.deriveDockerBuildContext('ai-service/Dockerfile')).toBe('ai-service');
    expect(hostedPublish.deriveDockerBuildContext('backend/Dockerfile')).toBe('backend');
    expect(hostedPublish.deriveDockerBuildContext('frontend/Dockerfile')).toBe('frontend');
    expect(hostedPublish.deriveDockerBuildContext('apps/ai-service/Dockerfile')).toBe('apps/ai-service');
    expect(hostedPublish.deriveDockerBuildContext('ai-service\\Dockerfile')).toBe('ai-service');
  });

  test('uses the Dockerfile parent directory as context for a nested Dockerfile', async () => {
    github.getFileContent.mockImplementation(async (_owner, _repo, filePath) => {
      if (filePath === DOCKER_PUBLISH_WORKFLOW_PATH) return { content: DOCKER_PUBLISH_WORKFLOW };
      if (filePath === 'ai-service/Dockerfile') return { content: 'FROM python:3.12-slim' };
      return null;
    });

    await hostedPublish.dispatchHostedPublish({ repositoryId: 5, tag: 'v1', dockerfile: 'ai-service/Dockerfile' });

    const inputs = github.triggerWorkflowDispatch.mock.calls[0][0].inputs;
    expect(inputs.dockerfile).toBe('ai-service/Dockerfile');
    expect(inputs.context).toBe('ai-service');
  });

  test('derives context from the analyzed repository Dockerfile when dockerfile is omitted', async () => {
    repo.analysis = { dockerfilePath: 'backend/Dockerfile' };
    github.getFileContent.mockImplementation(async (_owner, _repo, filePath) => {
      if (filePath === DOCKER_PUBLISH_WORKFLOW_PATH) return { content: DOCKER_PUBLISH_WORKFLOW };
      if (filePath === 'backend/Dockerfile') return { content: 'FROM node:20-alpine' };
      return null;
    });

    await hostedPublish.dispatchHostedPublish({ repositoryId: 5, tag: 'v1' });

    const inputs = github.triggerWorkflowDispatch.mock.calls[0][0].inputs;
    expect(inputs.dockerfile).toBe('backend/Dockerfile');
    expect(inputs.context).toBe('backend');
    repo.analysis = { dockerfilePath: 'Dockerfile' };
  });

  test('publish controller passes an omitted context as missing and keeps explicit contexts', async () => {
    const imageController = require('../controllers/imageController');
    const dispatchSpy = jest
      .spyOn(hostedPublish, 'dispatchHostedPublish')
      .mockResolvedValue({ image: { id: 1 } });
    const prevHosted = process.env.DEVFLOW_HOSTED;
    process.env.DEVFLOW_HOSTED = '1';
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const body = { repositoryId: 5, tag: 'v1', dockerfile: 'ai-service/Dockerfile' };
    try {
      await imageController.publish({ body }, res);
      expect(dispatchSpy.mock.calls[0][0].context).toBeUndefined();

      await imageController.publish({ body: { ...body, context: '.' } }, res);
      expect(dispatchSpy.mock.calls[1][0].context).toBe('.');

      await imageController.publish({ body: { ...body, context: 'custom-context' } }, res);
      expect(dispatchSpy.mock.calls[2][0].context).toBe('custom-context');
    } finally {
      dispatchSpy.mockRestore();
      if (prevHosted === undefined) delete process.env.DEVFLOW_HOSTED;
      else process.env.DEVFLOW_HOSTED = prevHosted;
    }
  });

  test('keeps an explicitly supplied build context', async () => {
    github.getFileContent.mockImplementation(async (_owner, _repo, filePath) => {
      if (filePath === DOCKER_PUBLISH_WORKFLOW_PATH) return { content: DOCKER_PUBLISH_WORKFLOW };
      if (filePath === 'ai-service/Dockerfile') return { content: 'FROM python:3.12-slim' };
      return null;
    });

    await hostedPublish.dispatchHostedPublish({
      repositoryId: 5,
      tag: 'v1',
      dockerfile: 'ai-service/Dockerfile',
      context: 'custom-context',
    });
    expect(github.triggerWorkflowDispatch.mock.calls[0][0].inputs.context).toBe('custom-context');

    github.triggerWorkflowDispatch.mockClear();
    await hostedPublish.dispatchHostedPublish({
      repositoryId: 5,
      tag: 'v1',
      dockerfile: 'ai-service/Dockerfile',
      context: '.',
    });
    expect(github.triggerWorkflowDispatch.mock.calls[0][0].inputs.context).toBe('.');
  });

  test('workflow template never turns a missing context into "." and derives it from the Dockerfile folder', () => {
    expect(DOCKER_PUBLISH_WORKFLOW).not.toContain("default: '.'");
    expect(DOCKER_PUBLISH_WORKFLOW).not.toContain('INPUT_CONTEXT:-.');
    expect(DOCKER_PUBLISH_WORKFLOW).toContain('CONTEXT=$(dirname "${DOCKERFILE}")');
    const contextBlock = DOCKER_PUBLISH_WORKFLOW.split('context:')[1] || '';
    expect(contextBlock).toContain("default: ''");
  });

  test('updates an outdated DevFlow-managed workflow file so the current template is used', async () => {
    const stale = '# devflow-docker-publish\nname: DevFlow Docker Publish\n# old template\n';
    github.getFileContent.mockImplementation(async (_owner, _repo, filePath) => {
      if (filePath === DOCKER_PUBLISH_WORKFLOW_PATH) return { content: stale, sha: 'old-sha' };
      if (filePath === 'Dockerfile') return { content: 'FROM node:20-alpine' };
      return null;
    });

    const result = await hostedPublish.dispatchHostedPublish({ repositoryId: 5, tag: 'v1' });

    expect(result.ok).toBe(true);
    expect(github.createOrUpdateFileContents).toHaveBeenCalledWith(
      expect.objectContaining({
        path: DOCKER_PUBLISH_WORKFLOW_PATH,
        content: DOCKER_PUBLISH_WORKFLOW,
        sha: 'old-sha',
      })
    );
  });

  test('HTTP publish request with no context derives the Dockerfile folder through to workflow_dispatch inputs', async () => {
    const { createApp } = require('../app');
    const { createSessionToken } = require('../middleware/auth');
    const saved = {
      DEVFLOW_HOSTED: process.env.DEVFLOW_HOSTED,
      ADMIN_PASSWORD_HASH: process.env.ADMIN_PASSWORD_HASH,
      SESSION_SECRET: process.env.SESSION_SECRET,
      FRONTEND_ORIGIN: process.env.FRONTEND_ORIGIN,
    };
    process.env.DEVFLOW_HOSTED = '1';
    process.env.ADMIN_PASSWORD_HASH = 'test-hash';
    process.env.SESSION_SECRET = 'test-session-secret-1234567890';
    process.env.FRONTEND_ORIGIN = 'https://devflow.test';
    repo.analysis = { dockerfilePath: 'ai-service/Dockerfile' };
    github.getFileContent.mockImplementation(async (_owner, _repo, filePath) => {
      if (filePath === DOCKER_PUBLISH_WORKFLOW_PATH) return { content: DOCKER_PUBLISH_WORKFLOW };
      if (filePath === 'ai-service/Dockerfile') return { content: 'FROM python:3.12-slim' };
      if (filePath === 'Dockerfile') return { content: 'FROM node:20-alpine' };
      return null;
    });
    try {
      const app = createApp();
      const cookie = `devflow_admin=${encodeURIComponent(createSessionToken())}`;
      const postPublish = (body) =>
        request(app)
          .post('/api/images/publish')
          .set('Cookie', cookie)
          .set('Origin', 'https://devflow.test')
          .send(body);

      // Context is not selected: it must arrive as missing and become ai-service.
      const derived = await postPublish({ repositoryId: 5, tag: 'v1', dockerfile: 'ai-service/Dockerfile' });
      expect(derived.status).toBe(202);
      expect(github.triggerWorkflowDispatch.mock.calls[0][0].inputs).toEqual({
        image_name: 'adithya/rentx-ai',
        tag: 'v1',
        dockerfile: 'ai-service/Dockerfile',
        context: 'ai-service',
      });

      // Empty string context must also derive from the Dockerfile folder.
      const empty = await postPublish({ repositoryId: 5, tag: 'v1', dockerfile: 'ai-service/Dockerfile', context: '   ' });
      expect(empty.status).toBe(202);
      expect(github.triggerWorkflowDispatch.mock.calls[1][0].inputs.context).toBe('ai-service');

      // Explicit "." stays ".".
      const root = await postPublish({ repositoryId: 5, tag: 'v1', dockerfile: 'ai-service/Dockerfile', context: '.' });
      expect(root.status).toBe(202);
      expect(github.triggerWorkflowDispatch.mock.calls[2][0].inputs.context).toBe('.');

      // Explicit custom context stays unchanged.
      const custom = await postPublish({ repositoryId: 5, tag: 'v1', dockerfile: 'ai-service/Dockerfile', context: 'custom-context' });
      expect(custom.status).toBe(202);
      expect(github.triggerWorkflowDispatch.mock.calls[3][0].inputs.context).toBe('custom-context');

      // Dockerfile omitted: backend uses the analyzed Dockerfile and derives its folder.
      const analyzed = await postPublish({ repositoryId: 5, tag: 'v1' });
      expect(analyzed.status).toBe(202);
      expect(github.triggerWorkflowDispatch.mock.calls[4][0].inputs.dockerfile).toBe('ai-service/Dockerfile');
      expect(github.triggerWorkflowDispatch.mock.calls[4][0].inputs.context).toBe('ai-service');
    } finally {
      repo.analysis = { dockerfilePath: 'Dockerfile' };
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  test('auto-installs the workflow when it is missing on the default branch', async () => {
    github.getFileContent.mockImplementation(async (_owner, _repo, filePath) => {
      if (filePath === DOCKER_PUBLISH_WORKFLOW_PATH) return null;
      if (filePath === 'Dockerfile') return { content: 'FROM node:20-alpine' };
      return null;
    });

    const result = await hostedPublish.dispatchHostedPublish({ repositoryId: 5, tag: 'latest' });

    expect(github.createOrUpdateFileContents).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: repo.owner,
        repo: repo.name,
        path: DOCKER_PUBLISH_WORKFLOW_PATH,
        content: DOCKER_PUBLISH_WORKFLOW,
      })
    );
    expect(result.workflowRunId).toBe(999);
  });

  test('reports a missing Dockerfile clearly before dispatching', async () => {
    github.getFileContent.mockImplementation(async (_owner, _repo, filePath) => {
      if (filePath === DOCKER_PUBLISH_WORKFLOW_PATH) return { content: DOCKER_PUBLISH_WORKFLOW };
      return null;
    });

    await expect(hostedPublish.dispatchHostedPublish({ repositoryId: 5 })).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/No Dockerfile found at "Dockerfile"/),
    });
    expect(github.triggerWorkflowDispatch).not.toHaveBeenCalled();
  });

  test('reports missing Docker Hub credentials clearly', async () => {
    settingsService.getDockerhubCredentials.mockResolvedValue({ username: null, token: null });
    await expect(hostedPublish.dispatchHostedPublish({ repositoryId: 5 })).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/Docker Hub credentials are not configured/),
    });
    expect(github.triggerWorkflowDispatch).not.toHaveBeenCalled();
  });

  test('reports missing repository secrets clearly', async () => {
    github.listRepoSecretNames.mockResolvedValue(['DOCKERHUB_USERNAME']);
    await expect(hostedPublish.dispatchHostedPublish({ repositoryId: 5 })).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/DOCKERHUB_TOKEN/),
    });
    expect(github.triggerWorkflowDispatch).not.toHaveBeenCalled();
  });

  test('reports insufficient GitHub permissions for repository secrets', async () => {
    github.listRepoSecretNames.mockRejectedValue(
      new AppError(403, 'GitHub refused access to the repository secrets. The GitHub token needs repository admin access.')
    );
    await expect(hostedPublish.dispatchHostedPublish({ repositoryId: 5 })).rejects.toMatchObject({
      status: 403,
      message: expect.stringMatching(/repository secrets|admin access/),
    });
    expect(github.triggerWorkflowDispatch).not.toHaveBeenCalled();
  });

  test('reports insufficient GitHub Actions permissions when dispatch is refused', async () => {
    github.triggerWorkflowDispatch.mockRejectedValue(new AppError(403, 'GitHub refused the request: forbidden'));
    await expect(hostedPublish.dispatchHostedPublish({ repositoryId: 5 })).rejects.toMatchObject({
      status: 403,
      message: expect.stringMatching(/Actions write|workflow/),
    });
  });

  test('syncs queued to running to success, stores published image details and stops polling', async () => {
    await hostedPublish.dispatchHostedPublish({ repositoryId: 5, tag: 'v1' });
    const row = db.images[0];
    github.getWorkflowRun.mockClear();

    github.getWorkflowRun.mockResolvedValue(ghRun({ status: 'queued', conclusion: null }));
    let updated = await hostedPublish.refreshPublishImage(row, { force: true });
    expect(updated.publish_status).toBe('pending');
    expect(updated.push_status).toBe('pushing');

    github.getWorkflowRun.mockResolvedValue(ghRun({ status: 'in_progress', conclusion: null }));
    updated = await hostedPublish.refreshPublishImage(db.images[0], { force: true });
    expect(updated.publish_status).toBe('running');
    expect(updated.build_status).toBe('building');

    github.getWorkflowRun.mockResolvedValue(ghRun({ status: 'completed', conclusion: 'success' }));
    github.listRunArtifacts.mockResolvedValue([
      { name: 'devflow-publish-info', expired: false, archive_download_url: 'https://api.github.com/artifact' },
    ]);
    github.downloadArtifact.mockResolvedValue({
      'image.txt': Buffer.from('image=adithya/rentx-ai:v1\ntag=v1\ndigest=sha256:abcdef\nimage_id=sha256:1234\n'),
    });
    updated = await hostedPublish.refreshPublishImage(db.images[0], { force: true });
    expect(updated.publish_status).toBe('success');
    expect(updated.push_status).toBe('pushed');
    expect(updated.build_status).toBe('success');
    expect(updated.digest).toBe('sha256:abcdef');
    expect(updated.image_id).toBe('sha256:1234');
    expect(JSON.stringify(updated)).not.toContain(TOKEN);
    expect(pipelineService.addNotification).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'docker', level: 'success', title: 'Docker image published' })
    );

    const callsBefore = github.getWorkflowRun.mock.calls.length;
    await hostedPublish.refreshPublishImage(db.images[0], { force: true });
    expect(github.getWorkflowRun.mock.calls.length).toBe(callsBefore);
  });

  test('marks a failed workflow run as failed with a clear error', async () => {
    await hostedPublish.dispatchHostedPublish({ repositoryId: 5 });
    github.getWorkflowRun.mockResolvedValue(ghRun({ status: 'completed', conclusion: 'failure' }));
    github.listRunJobs.mockResolvedValue([
      {
        name: 'Build and publish Docker image',
        conclusion: 'failure',
        steps: [{ name: 'Build and push Docker image', conclusion: 'failure' }],
      },
    ]);

    const updated = await hostedPublish.refreshPublishImage(db.images[0], { force: true });

    expect(updated.publish_status).toBe('failed');
    expect(updated.push_status).toBe('failed');
    expect(updated.publish_error).toMatch(/Publish workflow failed at Build and publish Docker image/);
    expect(JSON.stringify(updated)).not.toContain(TOKEN);
  });

  test('throttles status sync and refreshes stale active publishes', async () => {
    await hostedPublish.dispatchHostedPublish({ repositoryId: 5 });
    db.images[0].publish_synced_at = new Date().toISOString();
    github.getWorkflowRun.mockClear();

    const throttled = await hostedPublish.refreshPublishImage(db.images[0]);
    expect(throttled.publish_status).toBe('pending');
    expect(github.getWorkflowRun).not.toHaveBeenCalled();

    github.getWorkflowRun.mockResolvedValue(ghRun({ status: 'in_progress', conclusion: null }));
    const count = await hostedPublish.refreshStalePublishImages({ limit: 5, force: true });
    expect(count).toBe(1);
    expect(db.images[0].publish_status).toBe('running');
  });

  test('publishes a pipeline run through GitHub Actions with a commit tag', async () => {
    const result = await hostedPublish.publishPipelineImages(3);

    expect(result.ok).toBe(true);
    expect(result.hosted).toBe(true);
    expect(result.workflowRunId).toBe(999);
    expect(result.images).toHaveLength(1);
    expect(result.images[0].pending).toBe(true);
    expect(result.images[0].publishStatus).toBe('pending');
    expect(result.shaTag).toBe(SHA.slice(0, 12));
    expect(result.tags).toEqual([SHA.slice(0, 12), 'latest']);
    expect(github.triggerWorkflowDispatch.mock.calls[0][0].inputs.tag).toBe(SHA.slice(0, 12));
  });
});

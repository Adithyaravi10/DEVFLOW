const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseImageInfo } = require('../utils/pipelineStages');
const { isImageDeployable } = require('../utils/imageAccess');

jest.mock('../database/pool', () => ({ query: jest.fn() }));
jest.mock('../services/dockerService', () => ({
  requireDocker: jest.fn(),
  composeConfig: jest.fn(),
  buildImage: jest.fn(),
  tagImage: jest.fn(),
  imageInspect: jest.fn(),
  dockerLogin: jest.fn(),
  dockerLogout: jest.fn(),
  pushImage: jest.fn(),
  verifyDockerHubTag: jest.fn(),
  sanitizeSecret: jest.fn((text, secret) => (secret ? String(text || '').split(secret).join('***') : String(text || ''))),
}));
jest.mock('../services/settingsService', () => ({ getDockerhubCredentials: jest.fn() }));
jest.mock('../services/workspaceService', () => ({ prepareWorkspace: jest.fn() }));
jest.mock('../services/pipelineService', () => ({ addNotification: jest.fn() }));
jest.mock('../services/realtime', () => ({ emit: jest.fn() }));

const { query } = require('../database/pool');
const docker = require('../services/dockerService');
const settingsService = require('../services/settingsService');
const workspaceService = require('../services/workspaceService');
const { publishPipelineImages } = require('../services/publishService');

const COMMIT = 'a'.repeat(40);
const TOKEN = 'dckr_pat_secret_token_value';

const runRow = {
  id: 3,
  repository_id: 5,
  github_run_id: 51982756548,
  run_number: 5,
  status: 'completed',
  conclusion: 'success',
  branch: 'main',
  commit_sha: COMMIT,
  owner: 'Adithyaravi10',
  repo_name: 'RENTX-AI',
  repo_full_name: 'Adithyaravi10/RENTX-AI',
  analysis: {},
};

function installDb() {
  const calls = [];
  let nextId = 100;
  const images = [
    { id: 1, pipeline_run_id: 3, image_name: 'rentx-ai-server', tag: 'latest', full_name: 'rentx-ai-server:latest', source: 'pipeline', build_status: 'success', push_status: 'not_pushed', tags: [] },
    { id: 2, pipeline_run_id: 3, image_name: 'rentx-ai-ai-service', tag: 'latest', full_name: 'rentx-ai-ai-service:latest', source: 'pipeline', build_status: 'success', push_status: 'not_pushed', tags: [] },
    { id: 3, pipeline_run_id: 3, image_name: 'rentx-ai-client', tag: 'latest', full_name: 'rentx-ai-client:latest', source: 'pipeline', build_status: 'success', push_status: 'not_pushed', tags: [] },
  ];
  query.mockImplementation(async (sql, params = []) => {
    calls.push({ sql, params });
    if (/^SELECT pr\.\*/.test(sql)) return { rows: [runRow] };
    if (/^SELECT \* FROM docker_images WHERE pipeline_run_id/.test(sql)) return { rows: images.map((i) => ({ ...i })) };
    if (/^UPDATE docker_images SET image_name/.test(sql)) {
      const row = images.find((i) => i.id === params[0]);
      Object.assign(row, { image_name: params[1], tag: params[2], full_name: params[3], tags: JSON.parse(params[4]), build_status: 'building', push_status: 'not_pushed', digest: null });
      return { rows: [{ ...row }] };
    }
    if (/^INSERT INTO docker_images/.test(sql)) {
      const row = { id: nextId++, repository_id: params[0], pipeline_run_id: params[1], image_name: params[2], tag: params[3], full_name: params[4], tags: JSON.parse(params[5]), build_status: 'building', push_status: 'not_pushed' };
      images.push(row);
      return { rows: [{ ...row }] };
    }
    if (/^UPDATE docker_images SET build_status = 'success'/.test(sql)) {
      const row = images.find((i) => i.id === params[0]);
      Object.assign(row, { build_status: 'success', image_id: params[1], size_bytes: params[2], logs: params[3] });
      return { rows: [{ ...row }] };
    }
    if (/^UPDATE docker_images SET build_status = 'failed'/.test(sql)) {
      const row = images.find((i) => i.id === params[0]);
      Object.assign(row, { build_status: 'failed', logs: params[1] });
      return { rows: [{ ...row }] };
    }
    if (/^UPDATE docker_images SET push_status = 'pushing'/.test(sql)) {
      const row = images.find((i) => i.id === params[0]);
      Object.assign(row, { push_status: 'pushing' });
      return { rows: [{ ...row }] };
    }
    if (/^UPDATE docker_images SET push_status/.test(sql)) {
      const row = images.find((i) => i.id === params[0]);
      Object.assign(row, { push_status: params[1], digest: params[2], tags: JSON.parse(params[3]), logs: params[4] });
      return { rows: [{ ...row }] };
    }
    if (/^INSERT INTO notifications/.test(sql)) return { rows: [{ id: 1 }] };
    return { rows: [] };
  });
  return { calls, images };
}

describe('Docker Hub publishing', () => {
  let tmpDir;

  beforeEach(() => {
    jest.clearAllMocks();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-publish-'));
    fs.writeFileSync(path.join(tmpDir, 'docker-compose.yml'), 'services: {}\n');
    workspaceService.prepareWorkspace.mockResolvedValue({ dir: tmpDir, logs: '' });
    settingsService.getDockerhubCredentials.mockResolvedValue({ username: 'adithya', token: TOKEN });
    docker.requireDocker.mockResolvedValue({ available: true });
    docker.composeConfig.mockResolvedValue({
      ok: true,
      config: {
        services: {
          postgres: { image: 'postgres:15-alpine' },
          server: { build: { context: path.join(tmpDir, 'server'), dockerfile: 'Dockerfile' } },
          'ai-service': { build: { context: path.join(tmpDir, 'ai-service'), dockerfile: 'Dockerfile' } },
          client: { build: { context: path.join(tmpDir, 'client'), dockerfile: 'Dockerfile' } },
        },
      },
    });
    docker.buildImage.mockResolvedValue({ ok: true, logs: 'build ok' });
    docker.tagImage.mockResolvedValue();
    docker.imageInspect.mockResolvedValue({ id: 'sha256:image', size: 1234 });
    docker.dockerLogin.mockResolvedValue();
    docker.dockerLogout.mockResolvedValue(true);
    docker.pushImage.mockResolvedValue({ ok: true, logs: 'pushed', digest: `sha256:${'b'.repeat(64)}` });
    docker.verifyDockerHubTag.mockResolvedValue({ confirmed: true, digest: `sha256:${'b'.repeat(64)}`, reason: null });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('builds, tags and pushes all three images with commit SHA and latest tags', async () => {
    const { calls, images } = installDb();
    const result = await publishPipelineImages(3);

    expect(result.ok).toBe(true);
    expect(result.images).toHaveLength(3);
    expect(result.tags).toEqual([COMMIT, 'latest']);

    const builtRefs = docker.buildImage.mock.calls.map(([arg]) => arg.tag);
    expect(builtRefs).toEqual([
      `adithya/rentx-ai-server:${COMMIT}`,
      `adithya/rentx-ai-ai-service:${COMMIT}`,
      `adithya/rentx-ai-client:${COMMIT}`,
    ]);
    // Each built image is also tagged with "latest".
    expect(docker.tagImage).toHaveBeenCalledWith(`adithya/rentx-ai-server:${COMMIT}`, 'adithya/rentx-ai-server:latest');
    expect(docker.tagImage).toHaveBeenCalledTimes(3);

    // Both tags of all three images are pushed.
    const pushedRefs = docker.pushImage.mock.calls.map(([ref]) => ref);
    expect(pushedRefs).toEqual([
      `adithya/rentx-ai-server:${COMMIT}`,
      'adithya/rentx-ai-server:latest',
      `adithya/rentx-ai-ai-service:${COMMIT}`,
      'adithya/rentx-ai-ai-service:latest',
      `adithya/rentx-ai-client:${COMMIT}`,
      'adithya/rentx-ai-client:latest',
    ]);
    expect(docker.pushImage).toHaveBeenCalledWith(expect.any(String), { login: false });
    expect(docker.verifyDockerHubTag).toHaveBeenCalledTimes(6);

    // Push status is set to pushed only after registry confirmation.
    expect(images.map((i) => i.push_status)).toEqual(['pushed', 'pushed', 'pushed']);
    expect(images.every((i) => JSON.stringify(i.tags) === JSON.stringify([COMMIT, 'latest']))).toBe(true);
    expect(images.every((i) => i.digest === `sha256:${'b'.repeat(64)}`)).toBe(true);

    // Credentials never appear in database logs.
    const storedText = JSON.stringify(calls.map((c) => c.params));
    expect(storedText).not.toContain(TOKEN);
  });

  test('does not report a successful push when Docker Hub does not confirm it', async () => {
    docker.verifyDockerHubTag
      .mockResolvedValueOnce({ confirmed: true, digest: `sha256:${'b'.repeat(64)}`, reason: null })
      .mockResolvedValueOnce({ confirmed: true, digest: `sha256:${'b'.repeat(64)}`, reason: null })
      .mockResolvedValue({ confirmed: false, digest: null, reason: 'Docker Hub returned HTTP 404' });

    const { images } = installDb();
    const result = await publishPipelineImages(3);

    expect(result.ok).toBe(false);
    expect(result.failed.length).toBeGreaterThan(0);
    expect(images[0].push_status).toBe('pushed');
    expect(images.some((i) => i.push_status === 'failed')).toBe(true);
    expect(images[2].push_status).toBe('failed');
  });

  test('refuses to publish when Docker Hub credentials are missing', async () => {
    settingsService.getDockerhubCredentials.mockResolvedValue({ username: null, token: null });
    await expect(publishPipelineImages(3)).rejects.toMatchObject({ status: 400 });
    expect(docker.buildImage).not.toHaveBeenCalled();
  });

  test('prevents duplicate publish requests for the same run', async () => {
    installDb();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const originalBuild = docker.buildImage.getMockImplementation();
    docker.buildImage.mockImplementationOnce(async (...args) => {
      await gate;
      return { ok: true, logs: 'build ok' };
    });
    const first = publishPipelineImages(3);
    await expect(publishPipelineImages(3)).rejects.toMatchObject({ status: 409 });
    release();
    await first;
    if (originalBuild) docker.buildImage.mockImplementation(originalBuild);
  });
});

describe('multi-image artifact parsing and deployment gating', () => {
  test('parses three named images without duplicating the primary image', () => {
    const info = parseImageInfo([
      'image=rentx-ai-server:latest',
      'image_id=sha256:server',
      'image_server=rentx-ai-server:latest',
      'image_ai_service=rentx-ai-ai-service:latest',
      'image_client=rentx-ai-client:latest',
    ].join('\n'));
    expect(info.images).toHaveLength(3);
    expect(info.images.map((i) => i.key)).toEqual(['primary', 'ai_service', 'client']);
  });

  test('enables deployment only for pushed images or verified local images', () => {
    const built = { build_status: 'success', push_status: 'not_pushed' };
    expect(isImageDeployable(built, { localAvailable: false })).toBe(false);
    expect(isImageDeployable(built, { localAvailable: true })).toBe(true);
    expect(isImageDeployable({ ...built, push_status: 'pushed' }, { localAvailable: false })).toBe(true);
    expect(isImageDeployable({ build_status: 'failed', push_status: 'pushed' }, { localAvailable: true })).toBe(false);
  });
});

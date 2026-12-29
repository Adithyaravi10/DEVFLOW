const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');

jest.mock('../database/pool', () => ({ query: jest.fn() }));
jest.mock('../services/dockerService', () => ({
  requireDocker: jest.fn(),
  getDockerStatus: jest.fn(),
  composeConfig: jest.fn(),
  imageInspect: jest.fn(),
  verifyDockerHubTag: jest.fn(),
  composeStream: jest.fn(),
  compose: jest.fn(),
  sanitizeSecret: jest.fn((text, secret) => (secret ? String(text || '').split(secret).join('***') : String(text || ''))),
}));
jest.mock('../services/settingsService', () => ({ getDockerhubCredentials: jest.fn() }));
jest.mock('../services/workspaceService', () => ({ prepareWorkspace: jest.fn() }));
jest.mock('../services/deploymentService', () => {
  const pathActual = require('path');
  const osActual = require('os');
  return {
    WORKSPACE_DIR: pathActual.join(osActual.tmpdir(), 'devflow-test-project-deploys'),
    refreshContainers: jest.fn(),
    getDeployment: jest.fn(),
    stopDeployment: jest.fn(),
    deriveAccessUrls: jest.fn(() => []),
    pickPrimaryUrl: jest.fn((urls, fallback) => (urls[0] && urls[0].url) || fallback),
  };
});
jest.mock('../services/publishService', () => {
  const fsActual = require('fs');
  const pathActual = require('path');
  return {
    matchExistingRow: (serviceName, rows, usedIds) => {
      const svc = String(serviceName || '').toLowerCase();
      for (const row of rows) {
        if (!row || usedIds.has(row.id)) continue;
        const base = String(row.image_name || '').split('/').pop().split(':')[0].toLowerCase();
        if (!base) continue;
        if (base === svc || base.endsWith(`-${svc}`) || base.includes(svc)) {
          usedIds.add(row.id);
          return row;
        }
      }
      return null;
    },
    findComposeFile: (dir) => {
      for (const name of ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml']) {
        const candidate = pathActual.join(dir, name);
        if (fsActual.existsSync(candidate)) return candidate;
      }
      return null;
    },
  };
});
jest.mock('../services/pipelineService', () => ({ addNotification: jest.fn() }));
jest.mock('../services/realtime', () => ({ emit: jest.fn() }));
jest.mock('../utils/crypto', () => ({
  encryptSecret: (value) => `enc:${Buffer.from(String(value)).toString('base64')}`,
  decryptSecret: (value) => Buffer.from(String(value).replace(/^enc:/, ''), 'base64').toString('utf8'),
}));

const { query } = require('../database/pool');
const docker = require('../services/dockerService');
const settingsService = require('../services/settingsService');
const workspaceService = require('../services/workspaceService');
const deploymentService = require('../services/deploymentService');
const {
  buildProjectPlan,
  saveProjectEnv,
  deployProject,
  parseComposeVariableUsage,
  buildProjectComposeConfig,
  toYaml,
} = require('../services/projectDeployService');

const COMMIT = 'a'.repeat(40);
const TOKEN = 'dckr_pat_secret_token_value';
const repoRow = {
  id: 5,
  owner: 'Adithyaravi10',
  name: 'RENTX-AI',
  full_name: 'Adithyaravi10/RENTX-AI',
  default_branch: 'main',
  selected_branch: 'main',
  latest_commit_sha: COMMIT,
  analysis: {},
};
const runRow = { id: 3, repository_id: 5, run_number: 5, branch: 'main', commit_sha: COMMIT, status: 'completed', conclusion: 'success' };

function makeImages() {
  return [
    { id: 1, pipeline_run_id: 3, image_name: 'rentx-ai-server', tag: COMMIT, full_name: `adithya/rentx-ai-server:${COMMIT}`, tags: [COMMIT, 'latest'], build_status: 'success', push_status: 'pushed' },
    { id: 2, pipeline_run_id: 3, image_name: 'rentx-ai-ai-service', tag: COMMIT, full_name: `adithya/rentx-ai-ai-service:${COMMIT}`, tags: [COMMIT, 'latest'], build_status: 'success', push_status: 'pushed' },
    { id: 3, pipeline_run_id: 3, image_name: 'rentx-ai-client', tag: COMMIT, full_name: `adithya/rentx-ai-client:${COMMIT}`, tags: [COMMIT, 'latest'], build_status: 'success', push_status: 'pushed' },
  ];
}

let tmpDir;
const COMPOSE_TEXT = `version: '3.8'
services:
  postgres:
    image: postgres:15-alpine
    ports:
      - '49321:5432'
    environment:
      POSTGRES_PASSWORD: password
    volumes:
      - postgres_data:/var/lib/postgresql/data
    healthcheck:
      test: ['CMD-SHELL', 'pg_isready -U user']
  redis:
    image: redis:7-alpine
    ports:
      - '49322:6379'
    volumes:
      - redis_data:/data
  server:
    build:
      context: ./server
    ports:
      - '49323:5000'
    environment:
      JWT_SECRET: docker_jwt_secret_change_in_prod
    depends_on:
      postgres:
        condition: service_healthy
  ai-service:
    build:
      context: ./ai-service
    ports:
      - '49324:8000'
    environment:
      OPENAI_API_KEY: \${OPENAI_API_KEY}
      GEMINI_API_KEY: \${GEMINI_API_KEY}
    depends_on:
      - server
  client:
    build:
      context: ./client
    ports:
      - '49325:3000'
    environment:
      VITE_GOOGLE_MAPS_KEY: \${GOOGLE_MAPS_API_KEY}
    depends_on:
      - server
volumes:
  postgres_data:
  redis_data:
`;

function makeConfig() {
  return {
    name: 'adithyaravi10-rentx-ai',
    networks: { default: { name: 'adithyaravi10-rentx-ai_default', ipam: {} } },
    volumes: {
      postgres_data: { name: 'adithyaravi10-rentx-ai_postgres_data' },
      redis_data: { name: 'adithyaravi10-rentx-ai_redis_data' },
    },
    services: {
      postgres: {
        image: 'postgres:15-alpine',
        container_name: 'rentx-postgres',
        environment: { POSTGRES_PASSWORD: 'password' },
        networks: { default: null },
        volumes: [{ type: 'volume', source: 'postgres_data', target: '/var/lib/postgresql/data' }],
        healthcheck: { test: ['CMD-SHELL', 'pg_isready -U user'], interval: '5s', timeout: '5s', retries: 5 },
        ports: [{ mode: 'ingress', target: 5432, published: '49321', protocol: 'tcp' }],
      },
      redis: {
        image: 'redis:7-alpine',
        container_name: 'rentx-redis',
        networks: { default: null },
        volumes: [{ type: 'volume', source: 'redis_data', target: '/data' }],
        ports: [{ mode: 'ingress', target: 6379, published: '49322', protocol: 'tcp' }],
      },
      server: {
        build: { context: './server', dockerfile: 'Dockerfile' },
        container_name: 'rentx-server',
        environment: { JWT_SECRET: 'docker_jwt_secret_change_in_prod' },
        networks: { default: null },
        depends_on: { postgres: { condition: 'service_healthy', required: true } },
        ports: [{ mode: 'ingress', target: 5000, published: '49323', protocol: 'tcp' }],
      },
      'ai-service': {
        build: { context: './ai-service', dockerfile: 'Dockerfile' },
        container_name: 'rentx-ai',
        environment: { OPENAI_API_KEY: '', GEMINI_API_KEY: '' },
        networks: { default: null },
        depends_on: { server: { condition: 'service_started', required: true } },
        ports: [{ mode: 'ingress', target: 8000, published: '49324', protocol: 'tcp' }],
      },
      client: {
        build: { context: './client', dockerfile: 'Dockerfile' },
        container_name: 'rentx-client',
        environment: { VITE_GOOGLE_MAPS_KEY: '' },
        networks: { default: null },
        depends_on: { server: { condition: 'service_started', required: true } },
        ports: [{ mode: 'ingress', target: 3000, published: '49325', protocol: 'tcp' }],
      },
    },
  };
}

function installDb({ images = makeImages(), activeProject = [], activeDeployments = [] } = {}) {
  const calls = [];
  let deploymentRow = null;
  const envRows = [];
  query.mockImplementation(async (sql, params = []) => {
    calls.push({ sql, params });
    if (/^SELECT id FROM repositories WHERE id/.test(sql)) return { rows: [{ id: repoRow.id }] };
    if (/^SELECT \* FROM repositories WHERE id/.test(sql)) return { rows: [repoRow] };
    if (/^SELECT pr\.\* FROM pipeline_runs/.test(sql)) return { rows: [runRow] };
    if (/^SELECT \* FROM docker_images WHERE repository_id/.test(sql)) return { rows: images.map((i) => ({ ...i })) };
    if (/^SELECT name, value_encrypted FROM project_env_vars/.test(sql)) return { rows: envRows.map((r) => ({ ...r })) };
    if (/INSERT INTO project_env_vars/.test(sql)) {
      envRows.push({ name: params[1], value_encrypted: params[2] });
      return { rows: [] };
    }
    if (/SELECT d\.id, d\.version, d\.host_port, r\.full_name AS repo_name/.test(sql)) return { rows: activeDeployments };
    if (/SELECT cr\.\* FROM container_records cr/.test(sql)) return { rows: [] };
    if (/SELECT id, version, status, url, commit_sha, project_name FROM deployments/.test(sql)) return { rows: activeProject };
    if (/SELECT id, version, status FROM deployments/.test(sql)) return { rows: activeProject };
    if (/SELECT COALESCE\(MAX\(version\), 0\) \+ 1/.test(sql)) return { rows: [{ next: 1 }] };
    if (/^INSERT INTO deployments/.test(sql)) {
      deploymentRow = {
        id: 10,
        repository_id: params[0],
        version: params[1],
        status: 'deploying',
        image_ref: params[2],
        branch: params[3],
        commit_sha: params[4],
        project_name: params[5],
        host_port: params[6],
        app_port: params[7],
        url: params[8],
        kind: 'project',
        compose_config: JSON.parse(params[9]),
        env_encrypted: params[10],
        logs: params[11],
      };
      return { rows: [{ ...deploymentRow }] };
    }
    if (/^UPDATE deployments SET logs = \$2/.test(sql)) {
      if (deploymentRow) deploymentRow.logs = params[1];
      return { rows: [{ ...(deploymentRow || { id: params[0] }) }] };
    }
    if (/^UPDATE deployments SET status = 'failed'/.test(sql)) {
      if (deploymentRow) Object.assign(deploymentRow, { status: 'failed', logs: params[1], error_message: params[2] });
      return { rows: [{ ...(deploymentRow || { id: params[0] }) }] };
    }
    if (/^UPDATE deployments SET status = 'running'/.test(sql)) {
      if (deploymentRow) Object.assign(deploymentRow, { status: 'running', logs: params[1], url: params[2], error_message: null });
      return { rows: [{ ...(deploymentRow || { id: params[0] }) }] };
    }
    if (/^SELECT \* FROM deployments WHERE id/.test(sql)) return { rows: deploymentRow ? [{ ...deploymentRow }] : [] };
    if (/^SELECT \* FROM container_records WHERE deployment_id/.test(sql)) return { rows: [] };
    if (/INSERT INTO notifications/.test(sql)) return { rows: [{ id: 1 }] };
    return { rows: [] };
  });
  return { calls, envRows, getDeploymentRow: () => deploymentRow };
}

describe('project deployment plan and compose rewrite', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.DEVFLOW_CONTAINER_WAIT_MS = '0';
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-project-'));
    fs.writeFileSync(path.join(tmpDir, 'docker-compose.yml'), COMPOSE_TEXT, 'utf8');
    fs.mkdirSync(path.join(tmpDir, 'server'), { recursive: true });
    workspaceService.prepareWorkspace.mockResolvedValue({ dir: tmpDir, logs: '' });
    settingsService.getDockerhubCredentials.mockResolvedValue({ username: 'adithya', token: TOKEN });
    docker.requireDocker.mockResolvedValue({ available: true });
    docker.getDockerStatus.mockResolvedValue({ available: true });
    docker.composeConfig.mockResolvedValue({ ok: true, config: makeConfig() });
    docker.imageInspect.mockResolvedValue(null);
    docker.verifyDockerHubTag.mockResolvedValue({ confirmed: true, digest: `sha256:${'c'.repeat(64)}`, reason: null });
    docker.composeStream.mockResolvedValue({ ok: true, logs: 'Creating network\nCreating container\n' });
    deploymentService.getDeployment.mockImplementation(async (id) => ({ id, version: 1, status: 'running', kind: 'project', containers: [], accessUrls: [] }));
    jest.spyOn(net, 'createServer').mockImplementation(() => {
      const ee = {
        once(evt, fn) {
          if (evt === 'listening') setImmediate(fn);
          return ee;
        },
        listen() {
          return ee;
        },
        close(cb) {
          if (cb) cb();
        },
      };
      return ee;
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('replaces build services with verified commit-SHA Docker Hub images and preserves compose settings', async () => {
    installDb();
    const { plan, internal } = await buildProjectPlan({ repositoryId: 5 });

    expect(plan.canDeploy).toBe(true);
    expect(plan.commitSha).toBe(COMMIT);
    expect(plan.composeFile).toBe('docker-compose.yml');
    expect(plan.services).toHaveLength(5);

    const byName = Object.fromEntries(plan.services.map((s) => [s.name, s]));
    expect(byName.server.role).toBe('application');
    expect(byName.server.resolvedImage).toBe(`adithya/rentx-ai-server:${COMMIT}`);
    expect(byName.server.verified).toBe(true);
    expect(byName['ai-service'].resolvedImage).toBe(`adithya/rentx-ai-ai-service:${COMMIT}`);
    expect(byName.client.resolvedImage).toBe(`adithya/rentx-ai-client:${COMMIT}`);
    expect(byName.postgres.role).toBe('infrastructure');
    expect(byName.postgres.resolvedImage).toBe('postgres:15-alpine');
    expect(byName.redis.resolvedImage).toBe('redis:7-alpine');
    expect(byName.redis.verified).toBe(true);
    expect(byName.server.dependsOn).toEqual(['postgres']);
    expect(byName.postgres.healthcheck.test).toEqual(['CMD-SHELL', 'pg_isready -U user']);
    expect(byName.postgres.ports).toEqual([{ host: 49321, container: 5432, protocol: 'tcp' }]);
    expect(byName.postgres.volumes[0]).toMatchObject({ source: 'postgres_data', target: '/var/lib/postgresql/data' });
    expect(byName.client.networks).toEqual(['default']);

    // Runtime environment variables are listed by name only; secret values are never in the plan.
    const openai = plan.envVars.find((v) => v.name === 'OPENAI_API_KEY');
    expect(openai).toMatchObject({ required: true, secret: true, services: ['ai-service'], configured: false });
    expect(plan.envVars.map((v) => v.name)).toEqual(
      expect.arrayContaining(['OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_MAPS_API_KEY'])
    );
    const planJson = JSON.stringify(plan);
    expect(planJson).not.toContain(TOKEN);
    expect(planJson).not.toContain('docker_jwt_secret_change_in_prod');

    // Generated compose config uses published images and drops build sections.
    const generated = buildProjectComposeConfig({
      config: internal.config,
      projectName: 'devflow-rentx-ai-5-project',
      deploymentId: 10,
      repositoryFullName: 'Adithyaravi10/RENTX-AI',
      imageOverrides: internal.imageOverrides,
      serviceVars: internal.serviceVars,
      runtimeValues: { OPENAI_API_KEY: 'sk-runtime', GEMINI_API_KEY: 'gm-runtime', GOOGLE_MAPS_API_KEY: 'maps-runtime' },
    });
    expect(generated.services.server.build).toBeUndefined();
    expect(generated.services.server.image).toBe(`adithya/rentx-ai-server:${COMMIT}`);
    expect(generated.services.server.container_name).toBe('devflow-rentx-ai-5-project-server');
    expect(generated.services.server.labels['devflow.managed']).toBe('true');
    expect(generated.services['ai-service'].environment.OPENAI_API_KEY).toBe('sk-runtime');
    expect(generated.services.client.environment.VITE_GOOGLE_MAPS_KEY).toBe('maps-runtime');
    // Explicit production volume names are removed so the deployment gets its own volumes.
    expect(generated.volumes.postgres_data.name).toBeUndefined();
    expect(generated.networks.default.name).toBeUndefined();
    const yaml = toYaml(generated);
    expect(yaml).toContain(`adithya/rentx-ai-server:${COMMIT}`);
    expect(yaml).not.toContain('build:');
  });

  test('disables deployment when an application image is not verified at the commit SHA', async () => {
    const images = makeImages();
    images[1].push_status = 'failed';
    images[2].tags = ['latest'];
    images[2].tag = 'latest';
    installDb({ images });
    const { plan } = await buildProjectPlan({ repositoryId: 5 });
    expect(plan.canDeploy).toBe(false);
    expect(plan.allImagesVerified).toBe(false);
    const checks = Object.fromEntries(plan.imageChecks.map((c) => [c.service, c]));
    expect(checks['ai-service'].verified).toBe(false);
    expect(checks.client.verified).toBe(false);
    expect(plan.blockers.length).toBeGreaterThan(0);
  });

  test('extracts compose variable references with required flags', () => {
    const usage = parseComposeVariableUsage(COMPOSE_TEXT);
    expect(usage['ai-service']).toEqual(
      expect.arrayContaining([
        { envKey: 'OPENAI_API_KEY', variable: 'OPENAI_API_KEY', required: true },
        { envKey: 'GEMINI_API_KEY', variable: 'GEMINI_API_KEY', required: true },
      ])
    );
    expect(usage.client).toEqual(
      expect.arrayContaining([{ envKey: 'VITE_GOOGLE_MAPS_KEY', variable: 'GOOGLE_MAPS_API_KEY', required: true }])
    );
  });

  test('reports port conflicts and blocks deployment', async () => {
    installDb({ activeDeployments: [{ id: 8, version: 2, host_port: 49323, repo_name: 'x/y' }] });
    const { plan } = await buildProjectPlan({ repositoryId: 5 });
    expect(plan.portConflicts.find((c) => c.port === 49323)).toBeTruthy();
    expect(plan.canDeploy).toBe(false);
    await expect(deployProject({ repositoryId: 5 })).rejects.toMatchObject({ status: 400 });
    expect(docker.composeStream).not.toHaveBeenCalled();
  });

  test('resolves port conflicts with explicit host port overrides while keeping container ports', async () => {
    installDb({ activeDeployments: [{ id: 8, version: 2, host_port: 49323, repo_name: 'x/y' }] });
    const { plan, internal } = await buildProjectPlan({ repositoryId: 5, portOverrides: { 49323: 49333 } });
    expect(plan.portConflicts.find((c) => c.port === 49323)).toBeFalsy();
    const server = plan.services.find((s) => s.name === 'server');
    expect(server.ports[0]).toEqual({ host: 49333, container: 5000, protocol: 'tcp', originalHost: 49323 });
    const generated = buildProjectComposeConfig({
      config: internal.config,
      projectName: 'devflow-rentx-ai-5-project',
      deploymentId: 10,
      repositoryFullName: 'Adithyaravi10/RENTX-AI',
      imageOverrides: internal.imageOverrides,
      serviceVars: internal.serviceVars,
      runtimeValues: {},
      portOverrides: internal.portOverrides,
    });
    expect(generated.services.server.ports[0].published).toBe('49333');
    expect(generated.services.server.ports[0].target).toBe(5000);
  });

  test('prevents duplicate active project deployments', async () => {
    installDb({ activeProject: [{ id: 9, version: 1, status: 'running' }] });
    await expect(deployProject({ repositoryId: 5 })).rejects.toMatchObject({ status: 409 });
    expect(docker.composeStream).not.toHaveBeenCalled();
  });

  test('saves encrypted environment variables and never returns the secret value', async () => {
    const { envRows } = installDb();
    const result = await saveProjectEnv(5, { OPENAI_API_KEY: 'sk-super-secret' });
    expect(envRows[0].name).toBe('OPENAI_API_KEY');
    expect(envRows[0].value_encrypted).toMatch(/^enc:/);
    expect(envRows[0].value_encrypted).not.toContain('sk-super-secret');
    expect(JSON.stringify(result)).not.toContain('sk-super-secret');
    expect(result.env).toEqual([{ name: 'OPENAI_API_KEY', configured: true, masked: '••••••••' }]);
  });

  test('requires missing runtime variables before starting compose', async () => {
    installDb();
    await expect(deployProject({ repositoryId: 5 })).rejects.toMatchObject({ status: 400, message: expect.stringContaining('OPENAI_API_KEY') });
    expect(docker.composeStream).not.toHaveBeenCalled();
  });

  test('deploys the compose project with published images, writes compose file and streams real logs', async () => {
    const { calls, getDeploymentRow } = installDb();
    const result = await deployProject({
      repositoryId: 5,
      values: { OPENAI_API_KEY: 'sk-test', GEMINI_API_KEY: 'gem-test', GOOGLE_MAPS_API_KEY: 'maps-test' },
    });

    expect(result.id).toBe(10);
    expect(docker.composeStream).toHaveBeenCalledTimes(1);
    const [projectName, composeFile, args] = docker.composeStream.mock.calls[0];
    expect(projectName).toBe('devflow-rentx-ai-5-project');
    expect(composeFile.endsWith('docker-compose.yml')).toBe(true);
    expect(args).toEqual(['up', '-d', '--remove-orphans']);

    const written = fs.readFileSync(composeFile, 'utf8');
    expect(written).toContain(`adithya/rentx-ai-server:${COMMIT}`);
    expect(written).toContain(`adithya/rentx-ai-ai-service:${COMMIT}`);
    expect(written).toContain(`adithya/rentx-ai-client:${COMMIT}`);
    expect(written).toContain('postgres:15-alpine');
    expect(written).not.toContain('build:');
    expect(written).toContain('devflow-rentx-ai-5-project-server');
    expect(written).toContain('"sk-test"');
    expect(written).toContain('depends_on');
    expect(written).toContain('healthcheck');

    const row = getDeploymentRow();
    expect(row.status).toBe('running');
    expect(row.kind).toBe('project');
    expect(row.logs).toContain('Creating network');
    expect(row.host_port).toBe(49325);

    // Secret values are stored encrypted and never appear in plain text in stored deployment or logs.
    expect(row.env_encrypted).not.toContain('sk-test');
    const storedText = JSON.stringify(calls.map((c) => c.params));
    expect(storedText).not.toContain('sk-test');
  });
});

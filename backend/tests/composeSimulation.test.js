jest.mock('../database/pool', () => ({ query: jest.fn() }));
jest.mock('../services/githubService', () => ({
  getTree: jest.fn(),
  getFileContent: jest.fn(),
  getLatestCommit: jest.fn(),
}));
jest.mock('../services/dockerService', () => ({
  requireDocker: jest.fn(),
  getDockerStatus: jest.fn(),
  compose: jest.fn(),
  composeStream: jest.fn(),
  composeConfig: jest.fn(),
}));

const { query } = require('../database/pool');
const github = require('../services/githubService');
const docker = require('../services/dockerService');
const runtime = require('../utils/runtime');
const service = require('../services/composeSimulationService');

const COMPOSE_TEXT = `version: '3.8'
services:
  postgres:
    image: postgres:15-alpine
    ports:
      - '49321:5432'
    environment:
      POSTGRES_PASSWORD: super-secret-value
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
      dockerfile: Dockerfile
    ports:
      - '49323:5000'
    environment:
      JWT_SECRET: literal-jwt-secret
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
      VITE_GOOGLE_MAPS_KEY: \${GOOGLE_MAPS_API_KEY:-default-key}
    depends_on:
      - server
    networks:
      - frontend
volumes:
  postgres_data:
  redis_data:
networks:
  frontend:
`;

const repoRow = {
  id: 5,
  owner: 'Adithyaravi10',
  name: 'RENTX-AI',
  full_name: 'Adithyaravi10/RENTX-AI',
  default_branch: 'main',
  selected_branch: 'main',
  latest_commit_sha: 'b'.repeat(40),
  analysis: {},
};

function installDb({ simulations = [] } = {}) {
  const state = {
    simulations: new Map(),
    logs: [],
    nextSimId: 1,
    nextLogId: 1,
  };
  const withRepoName = (row) => (row ? { ...row, repository_full_name: repoRow.full_name } : row);

  for (const sim of simulations) state.simulations.set(sim.id, { ...sim });
  state.nextSimId = Math.max(0, ...simulations.map((s) => s.id)) + 1;

  query.mockImplementation(async (sql, params = []) => {
    const text = String(sql).replace(/\s+/g, ' ').trim();

    if (/^SELECT \* FROM repositories WHERE id = \$1/.test(text)) {
      return { rows: params[0] === repoRow.id ? [{ ...repoRow }] : [] };
    }

    if (/^INSERT INTO compose_simulations/.test(text)) {
      const id = state.nextSimId++;
      const failedInsert = params.length === 11;
      const now = new Date().toISOString();
      let row;
      if (failedInsert) {
        const [repositoryId, branch, commitSha, composeFile, config, stages, validation, logs, errorMessage, startedAt, finishedAt] = params;
        row = {
          id,
          repository_id: repositoryId,
          mode: 'simulation',
          branch,
          commit_sha: commitSha,
          compose_file: composeFile,
          status: 'failed',
          config: JSON.parse(config),
          stages: JSON.parse(stages),
          services: [],
          validation: JSON.parse(validation),
          env_requirements: [],
          logs,
          error_message: errorMessage,
          started_at: startedAt,
          finished_at: finishedAt,
          created_at: now,
          updated_at: now,
        };
      } else {
        const [repositoryId, branch, commitSha, composeFile, config, stages, services, validation, envReq, logs, startedAt, finishedAt] = params;
        row = {
          id,
          repository_id: repositoryId,
          mode: 'simulation',
          branch,
          commit_sha: commitSha,
          compose_file: composeFile,
          status: 'running',
          config: JSON.parse(config),
          stages: JSON.parse(stages),
          services: JSON.parse(services),
          validation: JSON.parse(validation),
          env_requirements: JSON.parse(envReq),
          logs,
          error_message: null,
          started_at: startedAt,
          finished_at: finishedAt,
          created_at: now,
          updated_at: now,
        };
      }
      state.simulations.set(id, row);
      return { rows: [{ ...row }] };
    }

    if (/^UPDATE compose_simulations SET services = \$2::jsonb, logs = \$3/.test(text)) {
      const row = state.simulations.get(params[0]);
      if (row) {
        row.services = JSON.parse(params[1]);
        row.logs = params[2];
        row.updated_at = new Date().toISOString();
      }
      return { rows: row ? [{ ...row }] : [] };
    }

    if (/^UPDATE compose_simulations SET status = 'stopped'/.test(text)) {
      const row = state.simulations.get(params[0]);
      if (row) {
        row.status = 'stopped';
        row.services = JSON.parse(params[1]);
        row.logs = params[2];
        row.finished_at = params[3];
        row.updated_at = new Date().toISOString();
      }
      return { rows: row ? [{ ...row }] : [] };
    }

    if (/^UPDATE compose_simulations SET status = 'running'/.test(text)) {
      const row = state.simulations.get(params[0]);
      if (row) {
        row.status = 'running';
        row.services = JSON.parse(params[1]);
        row.logs = params[2];
        row.error_message = null;
        row.finished_at = params[3];
        row.updated_at = new Date().toISOString();
      }
      return { rows: row ? [{ ...row }] : [] };
    }

    if (/^UPDATE compose_simulations SET status = 'failed'/.test(text)) {
      const row = state.simulations.get(params[0]);
      if (row) {
        row.status = 'failed';
        row.error_message = params[1];
        row.logs = params[2];
        row.finished_at = params[3];
        row.updated_at = new Date().toISOString();
      }
      return { rows: row ? [{ ...row }] : [] };
    }

    if (/^SELECT cs\.\*, r\.full_name AS repository_full_name FROM compose_simulations cs JOIN repositories r ON r\.id = cs\.repository_id WHERE cs\.id = \$1/.test(text)) {
      const row = state.simulations.get(params[0]);
      return { rows: row ? [withRepoName(row)] : [] };
    }

    if (/^SELECT id, stage_key, level, message, created_at FROM compose_simulation_logs WHERE simulation_id = \$1/.test(text)) {
      return { rows: state.logs.filter((l) => l.simulation_id === params[0]).map((l) => ({ ...l })) };
    }

    if (/^INSERT INTO compose_simulation_logs/.test(text)) {
      state.logs.push({
        id: state.nextLogId++,
        simulation_id: params[0],
        stage_key: params[1],
        level: params[2],
        message: params[3],
        created_at: params[4],
      });
      return { rows: [] };
    }

    if (/^SELECT cs\.\*, r\.full_name AS repository_full_name FROM compose_simulations cs JOIN repositories r ON r\.id = cs\.repository_id WHERE/.test(text)) {
      let rows = Array.from(state.simulations.values());
      if (/cs\.repository_id = \$1/.test(text) && params.length > 1) {
        rows = rows.filter((r) => r.repository_id === params[0]);
      }
      rows.sort((a, b) => b.id - a.id);
      const limit = Number(params[params.length - 1]) || 30;
      return { rows: rows.slice(0, limit).map(withRepoName) };
    }

    return { rows: [] };
  });

  return state;
}

function mockComposeGithub({ files = { 'docker-compose.yml': COMPOSE_TEXT }, tree = null } = {}) {
  const treeEntries = tree || Object.keys(files).map((p) => ({ path: p, type: 'blob' }));
  github.getTree.mockResolvedValue(treeEntries);
  github.getFileContent.mockImplementation(async (_owner, _repo, filePath) => {
    if (Object.prototype.hasOwnProperty.call(files, filePath)) {
      return { content: files[filePath], sha: 'f'.repeat(40), path: filePath, size: files[filePath].length };
    }
    return null;
  });
  github.getLatestCommit.mockResolvedValue({ sha: 'c'.repeat(40), message: 'test', author: 'tester', date: new Date().toISOString() });
}

let savedEnv;

beforeAll(() => {
  savedEnv = { ...process.env };
});

beforeEach(() => {
  jest.clearAllMocks();
  process.env.DEVFLOW_HOSTED = '1';
  delete process.env.VERCEL;
  delete process.env.VERCEL_ENV;
  delete process.env.VERCEL_URL;
  docker.requireDocker.mockResolvedValue({ available: true });
  docker.getDockerStatus.mockResolvedValue({ available: true, hosted: false });
  installDb();
});

afterAll(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) delete process.env[key];
  }
  Object.assign(process.env, savedEnv);
});

describe('compose file detection and retrieval', () => {
  test('detects docker-compose.yml and retrieves its content from the selected branch', async () => {
    mockComposeGithub();
    const plan = await service.getComposePlan({ repositoryId: 5 });
    expect(plan.found).toBe(true);
    expect(plan.composeFile).toBe('docker-compose.yml');
    expect(plan.branch).toBe('main');
    expect(plan.valid).toBe(true);
    expect(github.getFileContent).toHaveBeenCalledWith('Adithyaravi10', 'RENTX-AI', 'docker-compose.yml', 'main');
    expect(github.getTree).toHaveBeenCalledWith('Adithyaravi10', 'RENTX-AI', 'main');
  });

  test('detects compose.yaml and compose alternative names at the repository root', async () => {
    mockComposeGithub({ files: { 'compose.yaml': COMPOSE_TEXT } });
    const plan = await service.getComposePlan({ repositoryId: 5 });
    expect(plan.found).toBe(true);
    expect(plan.composeFile).toBe('compose.yaml');

    mockComposeGithub({ files: { 'docker-compose.dev.yaml': COMPOSE_TEXT } });
    const altPlan = await service.getComposePlan({ repositoryId: 5 });
    expect(altPlan.found).toBe(true);
    expect(altPlan.composeFile).toBe('docker-compose.dev.yaml');
  });

  test('reports a clear error when no Compose file exists and never claims it was found', async () => {
    mockComposeGithub({ files: { 'README.md': '# repo' } });
    const plan = await service.getComposePlan({ repositoryId: 5 });
    expect(plan.found).toBe(false);
    expect(plan.composeFile).toBeNull();
    expect(plan.valid).toBe(false);
    expect(plan.errors[0].code).toBe('compose_file_missing');
    expect(plan.errors[0].message).toMatch(/No Docker Compose file/);
  });

  test('does not claim the file was found when its content cannot be retrieved', async () => {
    mockComposeGithub({ files: {} });
    github.getTree.mockResolvedValue([{ path: 'docker-compose.yml', type: 'blob' }]);
    github.getFileContent.mockResolvedValue(null);
    const plan = await service.getComposePlan({ repositoryId: 5 });
    expect(plan.found).toBe(false);
    expect(plan.composeFile).toBeNull();
    expect(plan.errors[0].code).toBe('compose_file_missing');
  });

  test('returns a clear GitHub error when repository access fails', async () => {
    const { AppError } = require('../utils/errors');
    github.getTree.mockRejectedValue(new AppError(403, 'GitHub refused the request: Forbidden'));
    await expect(service.getComposePlan({ repositoryId: 5 })).rejects.toMatchObject({
      status: 403,
      message: expect.stringContaining('GitHub refused'),
    });
  });
});

describe('compose parsing and validation', () => {
  test('parses YAML and identifies services, images, builds, ports, networks, volumes, env refs and dependencies', () => {
    const parsed = service.parseComposeText(COMPOSE_TEXT, 'docker-compose.yml');
    expect(parsed.ok).toBe(true);
    const validation = service.validateComposeConfig(parsed.config, 'docker-compose.yml');
    expect(validation.valid).toBe(true);
    expect(validation.errors).toEqual([]);
    expect(validation.networks).toEqual(['frontend']);
    expect(validation.volumes).toEqual(['postgres_data', 'redis_data']);
    expect(validation.summary).toMatchObject({
      serviceCount: 5,
      imageCount: 2,
      buildCount: 3,
      healthcheckCount: 1,
      networkCount: 1,
      volumeCount: 2,
    });

    const byName = Object.fromEntries(validation.services.map((s) => [s.name, s]));
    expect(byName.postgres.image).toBe('postgres:15-alpine');
    expect(byName.postgres.ports).toEqual([{ host: 49321, container: 5432, protocol: 'tcp' }]);
    expect(byName.postgres.healthcheckConfigured).toBe(true);
    expect(byName.server.build).toMatchObject({ context: './server', dockerfile: 'Dockerfile' });
    expect(byName.server.dependsOn).toEqual(['postgres']);
    expect(byName.client.networks).toEqual(['frontend']);
    expect(byName.client.volumes).toEqual([]);

    // Environment values are never part of the validation result.
    const json = JSON.stringify(validation);
    expect(json).not.toContain('super-secret-value');
    expect(json).not.toContain('literal-jwt-secret');

    const refs = Object.fromEntries(validation.environmentReferences.map((r) => [r.name, r]));
    expect(refs.OPENAI_API_KEY).toMatchObject({ required: true, services: ['ai-service'] });
    expect(refs.GEMINI_API_KEY).toMatchObject({ required: true });
    expect(refs.GOOGLE_MAPS_API_KEY).toMatchObject({ required: false, services: ['client'] });
    expect(validation.missingEnvVars).toEqual(['GEMINI_API_KEY', 'OPENAI_API_KEY']);

    expect(validation.dependencyOrder.indexOf('postgres')).toBeLessThan(validation.dependencyOrder.indexOf('server'));
    expect(validation.dependencyOrder.indexOf('server')).toBeLessThan(validation.dependencyOrder.indexOf('client'));
  });

  test('reports invalid YAML and empty files as validation errors', () => {
    const bad = service.parseComposeText('services:\n  web:\n    image: [unclosed', 'docker-compose.yml');
    expect(bad.ok).toBe(false);
    expect(bad.errors[0].code).toBe('invalid_yaml');
    expect(bad.errors[0].message).toMatch(/Invalid YAML/);

    const empty = service.parseComposeText('', 'compose.yaml');
    expect(empty.ok).toBe(false);
    expect(empty.errors[0].message).toMatch(/empty/);
  });

  test('reports missing services, missing image/build and unknown dependencies', () => {
    const noServices = service.validateComposeConfig({ version: '3' });
    expect(noServices.valid).toBe(false);
    expect(noServices.errors[0].code).toBe('missing_services');

    const badConfig = {
      services: {
        web: { ports: ['8080:80'] },
        api: { image: 'node:20', depends_on: ['db'] },
      },
    };
    const result = service.validateComposeConfig(badConfig);
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'missing_image_or_build', service: 'web' }),
        expect.objectContaining({ code: 'unknown_dependency', service: 'api' }),
      ])
    );
  });

  test('warns about missing required environment variables and invalid ports without failing validation', () => {
    const result = service.validateComposeConfig({
      services: {
        app: {
          image: 'nginx:alpine',
          ports: ['bad-port'],
          environment: { SECRET_KEY: '${SECRET_KEY}' },
        },
      },
    });
    expect(result.valid).toBe(true);
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'missing_env_vars' }),
        expect.objectContaining({ code: 'invalid_port' }),
      ])
    );
    expect(result.missingEnvVars).toEqual(['SECRET_KEY']);
  });
});

describe('simulation lifecycle and persistence', () => {
  test('start simulates every stage and service without calling Docker Engine', async () => {
    mockComposeGithub();
    const sim = await service.startSimulation({ repositoryId: 5 });

    expect(sim.id).toBe(1);
    expect(sim.simulated).toBe(true);
    expect(sim.label).toBe('SIMULATED');
    expect(sim.status).toBe('running');
    expect(sim.composeFile).toBe('docker-compose.yml');
    expect(sim.branch).toBe('main');
    expect(sim.commitSha).toBe('b'.repeat(40));

    expect(sim.stages.map((s) => s.key)).toEqual([
      'repository',
      'compose-detection',
      'validation',
      'service-discovery',
      'image-checks',
      'network-prep',
      'service-startup',
      'health-check',
      'completion',
    ]);
    for (const stage of sim.stages) {
      expect(stage.startedAt).toBeTruthy();
      expect(stage.completedAt).toBeTruthy();
      expect(new Date(stage.completedAt).getTime()).toBeGreaterThanOrEqual(new Date(stage.startedAt).getTime());
      expect(['success', 'warning']).toContain(stage.status);
    }
    const imageStage = sim.stages.find((s) => s.key === 'image-checks');
    expect(imageStage.simulated).toBe(true);
    expect(imageStage.message).toMatch(/SIMULATED/);
    expect(sim.stages.find((s) => s.key === 'validation').status).toBe('warning');
    expect(sim.stages.find((s) => s.key === 'validation').message).toMatch(/Missing required environment variables/);

    expect(sim.services).toHaveLength(5);
    for (const svc of sim.services) {
      expect(svc.simulated).toBe(true);
      expect(svc.label).toBe('SIMULATED');
      expect(svc.containerId).toMatch(/^sim-[a-f0-9]{12}$/);
      expect(svc.status).toBe('running');
      expect(svc.imageCheck.simulated).toBe(true);
      expect(svc.ports.length).toBeGreaterThan(0);
    }
    const postgres = sim.services.find((s) => s.name === 'postgres');
    expect(postgres.health).toBe('healthy');
    expect(postgres.healthcheckConfigured).toBe(true);
    expect(postgres.dependsOn).toEqual([]);
    const server = sim.services.find((s) => s.name === 'server');
    expect(server.image).toBe('build:./server');
    expect(server.dependsOn).toEqual(['postgres']);
    expect(server.health).toBe('none');
    const client = sim.services.find((s) => s.name === 'client');
    expect(client.networks).toEqual(['frontend']);

    expect(sim.logs).toContain('[SIMULATED]');
    expect(sim.logs).toContain('No actual containers are running');
    expect(sim.logEntries.length).toBeGreaterThan(0);

    // No secret values and no GitHub token ever appear in stored logs or the response.
    const allText = JSON.stringify(sim);
    expect(allText).not.toContain('super-secret-value');
    expect(allText).not.toContain('literal-jwt-secret');
    expect(allText).not.toContain('default-key');

    // Simulation never calls Docker Engine or Docker Compose.
    expect(docker.requireDocker).not.toHaveBeenCalled();
    expect(docker.getDockerStatus).not.toHaveBeenCalled();
    expect(docker.compose).not.toHaveBeenCalled();
    expect(docker.composeStream).not.toHaveBeenCalled();
    expect(docker.composeConfig).not.toHaveBeenCalled();
  });

  test('start persists a failed run for missing Compose file and invalid YAML', async () => {
    mockComposeGithub({ files: { 'README.md': 'x' } });
    await expect(service.startSimulation({ repositoryId: 5 })).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('No Docker Compose file'),
    });
    const failed = await service.getSimulation(1);
    expect(failed.status).toBe('failed');
    expect(failed.errorMessage).toMatch(/No Docker Compose file/);
    expect(failed.stages.find((s) => s.key === 'compose-detection').status).toBe('failed');
    expect(failed.services).toEqual([]);

    mockComposeGithub({ files: { 'docker-compose.yml': 'services:\n  web:\n    image: [broken' } });
    await expect(service.startSimulation({ repositoryId: 5 })).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('Invalid YAML'),
    });
    const history = await service.listSimulations({ repositoryId: 5 });
    expect(history).toHaveLength(2);
    expect(history[0].status).toBe('failed');
  });

  test('stop and restart update simulation state and logs', async () => {
    mockComposeGithub();
    const started = await service.startSimulation({ repositoryId: 5 });

    const stopped = await service.stopSimulation(started.id);
    expect(stopped.status).toBe('stopped');
    expect(stopped.services.every((s) => s.status === 'stopped')).toBe(true);
    expect(stopped.services.every((s) => s.health === 'stopped')).toBe(true);
    expect(stopped.logs).toMatch(/Simulation stopped/);
    expect(stopped.finishedAt).toBeTruthy();
    expect(docker.compose).not.toHaveBeenCalled();

    // Stopping again is idempotent.
    const stoppedAgain = await service.stopSimulation(started.id);
    expect(stoppedAgain.status).toBe('stopped');

    const restarted = await service.restartSimulation(started.id);
    expect(restarted.status).toBe('running');
    expect(restarted.services.every((s) => s.status === 'running')).toBe(true);
    expect(restarted.services.find((s) => s.name === 'postgres').health).toBe('healthy');
    expect(restarted.services.find((s) => s.name === 'server').health).toBe('none');
    expect(restarted.logs).toMatch(/Simulation restarted/);
    expect(restarted.logEntries.some((l) => l.stageKey === 'restart')).toBe(true);
    expect(docker.requireDocker).not.toHaveBeenCalled();
    expect(docker.composeStream).not.toHaveBeenCalled();
  });

  test('failed simulations cannot be stopped or restarted', async () => {
    mockComposeGithub({ files: { 'README.md': 'x' } });
    await expect(service.startSimulation({ repositoryId: 5 })).rejects.toMatchObject({ status: 400 });
    await expect(service.stopSimulation(1)).rejects.toMatchObject({ status: 400 });
    await expect(service.restartSimulation(1)).rejects.toMatchObject({ status: 400 });
  });

  test('persists deployment history, logs and service details across reads', async () => {
    mockComposeGithub();
    const first = await service.startSimulation({ repositoryId: 5 });
    await service.stopSimulation(first.id);
    const second = await service.startSimulation({ repositoryId: 5 });

    const history = await service.listSimulations({ repositoryId: 5, limit: 10 });
    expect(history).toHaveLength(2);
    expect(history[0].id).toBe(second.id);
    expect(history[0].status).toBe('running');
    expect(history[1].id).toBe(first.id);
    expect(history[1].status).toBe('stopped');
    expect(history.every((h) => h.simulated === true && h.repositoryFullName === 'Adithyaravi10/RENTX-AI')).toBe(true);

    const logs = await service.getSimulationLogs(second.id);
    expect(logs.simulated).toBe(true);
    expect(logs.logs).toMatch(/SIMULATED deployment complete/);
    expect(logs.logEntries.length).toBeGreaterThan(0);

    const svc = await service.getSimulationService(second.id, 'redis');
    expect(svc.simulated).toBe(true);
    expect(svc.service.name).toBe('redis');
    expect(svc.service.containerId).toMatch(/^sim-/);
    await expect(service.getSimulationService(second.id, 'missing')).rejects.toMatchObject({ status: 404 });
  });

  test('marks stale interrupted simulations as failed when read', async () => {
    const old = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    installDb({
      simulations: [
        {
          id: 7,
          repository_id: 5,
          mode: 'simulation',
          branch: 'main',
          commit_sha: 'b'.repeat(40),
          compose_file: 'docker-compose.yml',
          status: 'deploying',
          config: {},
          stages: [],
          services: [],
          validation: {},
          env_requirements: [],
          logs: 'existing log',
          error_message: null,
          started_at: old,
          finished_at: null,
          created_at: old,
          updated_at: old,
        },
      ],
    });
    const recovered = await service.getSimulation(7);
    expect(recovered.status).toBe('failed');
    expect(recovered.errorMessage).toMatch(/interrupted/i);
    expect(recovered.logs).toMatch(/existing log/);
  });
});

describe('hosted versus local mode separation', () => {
  test('simulation is rejected in local mode and real Docker Compose is left untouched', async () => {
    delete process.env.DEVFLOW_HOSTED;
    delete process.env.VERCEL;
    delete process.env.VERCEL_ENV;
    delete process.env.VERCEL_URL;
    expect(runtime.isHosted()).toBe(false);

    await expect(service.startSimulation({ repositoryId: 5 })).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('hosted mode'),
    });
    await expect(service.getComposePlan({ repositoryId: 5 })).rejects.toMatchObject({ status: 409 });
    await expect(service.listSimulations()).rejects.toMatchObject({ status: 409 });
    expect(github.getTree).not.toHaveBeenCalled();
    expect(docker.requireDocker).not.toHaveBeenCalled();
    expect(docker.composeStream).not.toHaveBeenCalled();

    process.env.DEVFLOW_HOSTED = '1';
    expect(runtime.isHosted()).toBe(true);
    mockComposeGithub();
    const plan = await service.getComposePlan({ repositoryId: 5 });
    expect(plan.hosted).toBe(true);
    expect(plan.status).toBe('ready');
  });
});

jest.mock('../database/pool', () => ({ query: jest.fn() }));
jest.mock('../services/githubService', () => ({
  listWorkflowRuns: jest.fn(),
  getWorkflowRun: jest.fn(),
  rerunWorkflowRun: jest.fn(),
  listRunJobs: jest.fn(),
  listRunArtifacts: jest.fn(),
  downloadRunLogs: jest.fn(),
  downloadArtifact: jest.fn(),
  inspectDevflowWorkflow: jest.fn(),
  triggerWorkflowDispatch: jest.fn(),
}));
jest.mock('../services/realtime', () => ({ emit: jest.fn() }));

const { query } = require('../database/pool');
const github = require('../services/githubService');
const pipelineService = require('../services/pipelineService');

const repo = {
  id: 5,
  owner: 'me',
  name: 'app',
  full_name: 'me/app',
  default_branch: 'main',
  selected_branch: 'main',
  workflow_file: '.github/workflows/devflow.yml',
  analysis: { supported: true },
};

function ghRun(overrides = {}) {
  return {
    id: 500,
    run_number: 12,
    run_attempt: 1,
    status: 'completed',
    conclusion: 'success',
    created_at: '2026-12-26T20:00:00Z',
    run_started_at: '2026-12-26T20:00:00Z',
    updated_at: '2026-12-26T20:00:20Z',
    html_url: 'https://github.com/me/app/actions/runs/500',
    head_sha: 'abc1234',
    head_branch: 'main',
    head_commit: { message: 'test' },
    actor: { login: 'me' },
    event: 'push',
    ...overrides,
  };
}

const validateJob = {
  id: 160707305024,
  name: 'validate',
  status: 'completed',
  conclusion: 'success',
  started_at: '2026-12-26T20:00:01Z',
  completed_at: '2026-12-26T20:00:10Z',
  steps: [
    { number: 1, name: 'Set up job', status: 'completed', conclusion: 'success' },
    { number: 2, name: 'Checkout repository', status: 'completed', conclusion: 'success' },
    { number: 3, name: 'Validate Docker Compose', status: 'completed', conclusion: 'success' },
    { number: 4, name: 'Complete job', status: 'completed', conclusion: 'success' },
  ],
};

const dockerJob = {
  id: 55,
  name: 'docker',
  status: 'completed',
  conclusion: 'success',
  started_at: '2026-12-26T20:00:10Z',
  completed_at: '2026-12-26T20:00:18Z',
  steps: [{ number: 1, name: 'Build and push Docker image', status: 'completed', conclusion: 'success' }],
};

function setupGithub({ runs = [], jobsById = {}, artifactsById = {}, logsById = {}, artifactFilesById = {} }) {
  const byId = new Map(runs.map((run) => [Number(run.id), run]));
  github.listWorkflowRuns.mockResolvedValue(runs);
  github.getWorkflowRun.mockImplementation(async ({ runId }) => byId.get(Number(runId)));
  github.listRunJobs.mockImplementation(async ({ runId }) => jobsById[runId] || jobsById.default || [validateJob]);
  github.listRunArtifacts.mockImplementation(async ({ runId }) => artifactsById[runId] || artifactsById.default || []);
  github.downloadRunLogs.mockImplementation(async ({ runId }) => logsById[runId] || logsById.default || null);
  github.downloadArtifact.mockImplementation(async (url) => artifactFilesById[url] || artifactFilesById.default || null);
}

/** In-memory stand-in for the SQL used by pipeline sync. */
function createFakeDb(seed = {}) {
  const state = {
    runs: new Map(),
    stages: [],
    artifacts: new Map(),
    images: [],
    notifications: [],
    sqlLog: [],
    nextRunId: 1,
    nextStageId: 1,
    nextArtifactId: 1,
    nextImageId: 100,
  };
  for (const run of seed.runs || []) {
    state.runs.set(Number(run.id), { ...run });
    state.nextRunId = Math.max(state.nextRunId, Number(run.id) + 1);
  }
  for (const stage of seed.stages || []) state.stages.push({ ...stage });
  for (const artifact of seed.artifacts || []) {
    state.artifacts.set(String(artifact.github_artifact_id), { ...artifact });
  }
  for (const image of seed.images || []) {
    state.images.push({ ...image });
    state.nextImageId = Math.max(state.nextImageId, Number(image.id) + 1);
  }

  const clone = (row) => (row ? { ...row } : row);
  const findRunByGhId = (githubRunId) =>
    [...state.runs.values()].find(
      (run) => run.github_run_id !== null && run.github_run_id !== undefined && String(run.github_run_id) === String(githubRunId)
    );

  query.mockImplementation(async (sql, params = []) => {
    const s = sql.replace(/\s+/g, ' ').trim();
    state.sqlLog.push({ sql: s, params });

    if (/^SELECT \* FROM repositories WHERE id = \$1/.test(s)) {
      return { rows: Number(params[0]) === repo.id ? [{ ...repo }] : [] };
    }
    if (/^SELECT \* FROM repositories WHERE workflow_file IS NOT NULL/.test(s)) {
      return { rows: [{ ...repo }] };
    }
    if (/^SELECT pr\.\*, r\.owner, r\.name AS repo_name, r\.full_name AS repo_full_name, r\.workflow_file FROM pipeline_runs pr JOIN repositories r/.test(s)) {
      const run = state.runs.get(Number(params[0]));
      if (!run) return { rows: [] };
      return {
        rows: [{
          ...run,
          owner: repo.owner,
          repo_name: repo.name,
          repo_full_name: repo.full_name,
          workflow_file: repo.workflow_file,
        }],
      };
    }
    if (/^SELECT pr\.\*, r\.owner, r\.name AS repo_name FROM pipeline_runs pr JOIN repositories r/.test(s)) {
      if (/pr\.github_run_id IS NULL/.test(s)) {
        return {
          rows: [...state.runs.values()]
            .filter((run) => !run.github_run_id && ['queued', 'dispatched'].includes(run.status))
            .map((run) => ({ ...run, owner: repo.owner, repo_name: repo.name, workflow_file: repo.workflow_file })),
        };
      }
      return {
        rows: [...state.runs.values()]
          .filter((run) => run.github_run_id && run.status !== 'completed')
          .map((run) => ({ ...run, owner: repo.owner, repo_name: repo.name })),
      };
    }
    if (/^SELECT \* FROM pipeline_runs WHERE github_run_id = \$1/.test(s)) {
      const run = findRunByGhId(params[0]);
      return { rows: run ? [clone(run)] : [] };
    }
    if (/^SELECT \* FROM pipeline_runs WHERE repository_id = \$1 AND github_run_id IS NULL/.test(s)) {
      return {
        rows: [...state.runs.values()]
          .filter((run) => Number(run.repository_id) === Number(params[0])
            && (run.github_run_id === null || run.github_run_id === undefined)
            && ['queued', 'dispatched'].includes(run.status)
            && run.branch === params[1])
          .sort((a, b) => b.id - a.id)
          .slice(0, 5)
          .map(clone),
      };
    }
    if (/^SELECT \* FROM pipeline_runs WHERE id = \$1/.test(s)) {
      const run = state.runs.get(Number(params[0]));
      return { rows: run ? [clone(run)] : [] };
    }
    if (/^INSERT INTO pipeline_runs/.test(s)) {
      if (findRunByGhId(params[1])) return { rows: [] };
      const id = state.nextRunId++;
      const run = {
        id,
        repository_id: params[0],
        github_run_id: params[1],
        run_number: params[2],
        branch: params[3],
        commit_sha: params[4],
        commit_message: params[5],
        event: params[6],
        status: params[7],
        conclusion: params[8],
        html_url: params[9],
        actor: params[10],
        started_at: params[11],
        completed_at: params[12],
        duration_ms: params[13],
        run_attempt: params[14],
        github_updated_at: params[15],
        created_at: params[16] || new Date().toISOString(),
        dispatched_at: null,
        failure_reason: null,
        logs_fetched: false,
        last_synced_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      state.runs.set(id, run);
      return { rows: [clone(run)] };
    }
    if (/^UPDATE pipeline_runs SET run_number = \$2/.test(s)) {
      const run = state.runs.get(Number(params[0]));
      if (!run) return { rows: [] };
      Object.assign(run, {
        run_number: params[1],
        commit_sha: params[2],
        commit_message: params[3],
        status: params[4],
        conclusion: params[5],
        html_url: params[6],
        actor: params[7],
        started_at: params[8],
        completed_at: params[9],
        duration_ms: params[10],
        event: params[11] || run.event,
        run_attempt: params[12],
        github_updated_at: params[13],
        logs_fetched: params[14] ? false : run.logs_fetched,
        last_synced_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      return { rows: [clone(run)] };
    }
    if (/^UPDATE pipeline_runs SET github_run_id = \$2/.test(s)) {
      const run = state.runs.get(Number(params[0]));
      if (!run) return { rows: [] };
      const oldAttempt = Number(run.run_attempt) || 1;
      Object.assign(run, {
        github_run_id: params[1],
        run_number: params[2],
        commit_sha: params[3],
        commit_message: params[4],
        status: params[5],
        conclusion: params[6],
        html_url: params[7],
        actor: params[8],
        started_at: params[9],
        completed_at: params[10],
        duration_ms: params[11],
        event: params[12] || run.event,
        branch: params[13] || run.branch,
        run_attempt: params[14],
        github_updated_at: params[15],
        logs_fetched: oldAttempt !== params[14] ? false : run.logs_fetched,
        last_synced_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      return { rows: [clone(run)] };
    }
    if (/^UPDATE pipeline_runs SET failure_reason = \$2/.test(s)) {
      const run = state.runs.get(Number(params[0]));
      if (!run) return { rows: [] };
      run.failure_reason = params[1];
      return { rows: [clone(run)] };
    }
    if (/^UPDATE pipeline_runs SET logs_fetched = true WHERE id = \$1/.test(s)) {
      const run = state.runs.get(Number(params[0]));
      if (run) run.logs_fetched = true;
      return { rows: [] };
    }
    if (/^UPDATE pipeline_runs SET dispatched_at = COALESCE/.test(s)) {
      const run = state.runs.get(Number(params[0]));
      if (!run) return { rows: [] };
      if (!run.dispatched_at) run.dispatched_at = params[1];
      if (!run.branch) run.branch = params[2];
      run.updated_at = new Date().toISOString();
      return { rows: [clone(run)] };
    }
    if (/^DELETE FROM pipeline_runs WHERE id = \$1/.test(s)) {
      state.runs.delete(Number(params[0]));
      return { rows: [] };
    }
    if (/^INSERT INTO pipeline_stages/.test(s)) {
      const [runId, githubJobId, key, displayName, position, status, conclusion, startedAt, completedAt, durationMs, stepsJson, logExcerpt, htmlUrl, replaceLogs] = params;
      const steps = JSON.parse(stepsJson);
      const existing = state.stages.find(
        (stage) => Number(stage.pipeline_run_id) === Number(runId) && stage.stage_key === key
      );
      if (existing) {
        Object.assign(existing, {
          github_job_id: githubJobId,
          display_name: displayName,
          position,
          status,
          conclusion,
          started_at: startedAt,
          completed_at: completedAt,
          duration_ms: durationMs,
          steps,
          log_excerpt: replaceLogs ? logExcerpt : (logExcerpt ?? existing.log_excerpt),
          html_url: htmlUrl,
        });
        return { rows: [clone(existing)] };
      }
      const row = {
        id: state.nextStageId++,
        pipeline_run_id: Number(runId),
        github_job_id: githubJobId,
        stage_key: key,
        display_name: displayName,
        position,
        status,
        conclusion,
        started_at: startedAt,
        completed_at: completedAt,
        duration_ms: durationMs,
        steps,
        log_excerpt: logExcerpt,
        html_url: htmlUrl,
      };
      state.stages.push(row);
      return { rows: [clone(row)] };
    }
    if (/^DELETE FROM pipeline_stages WHERE pipeline_run_id = \$1 AND NOT/.test(s)) {
      const [runId, keys] = params;
      for (let i = state.stages.length - 1; i >= 0; i -= 1) {
        const stage = state.stages[i];
        if (Number(stage.pipeline_run_id) === Number(runId) && !keys.includes(stage.stage_key)) {
          state.stages.splice(i, 1);
        }
      }
      return { rows: [] };
    }
    if (/^DELETE FROM pipeline_stages ps WHERE ps\.pipeline_run_id = \$1 AND EXISTS/.test(s)) {
      const [pendingId, existingId] = params;
      const existingKeys = new Set(
        state.stages
          .filter((stage) => Number(stage.pipeline_run_id) === Number(existingId))
          .map((stage) => stage.stage_key)
      );
      for (let i = state.stages.length - 1; i >= 0; i -= 1) {
        const stage = state.stages[i];
        if (Number(stage.pipeline_run_id) === Number(pendingId) && existingKeys.has(stage.stage_key)) {
          state.stages.splice(i, 1);
        }
      }
      return { rows: [] };
    }
    if (/^UPDATE pipeline_stages SET pipeline_run_id = \$2 WHERE pipeline_run_id = \$1/.test(s)) {
      state.stages.forEach((stage) => {
        if (Number(stage.pipeline_run_id) === Number(params[0])) stage.pipeline_run_id = Number(params[1]);
      });
      return { rows: [] };
    }
    if (/^SELECT \* FROM pipeline_stages WHERE pipeline_run_id = \$1 ORDER BY position/.test(s)) {
      return {
        rows: state.stages
          .filter((stage) => Number(stage.pipeline_run_id) === Number(params[0]))
          .sort((a, b) => a.position - b.position)
          .map(clone),
      };
    }
    if (/^INSERT INTO build_artifacts/.test(s)) {
      const row = {
        id: state.nextArtifactId++,
        repository_id: params[0],
        pipeline_run_id: params[1],
        github_artifact_id: params[2],
        name: params[3],
        size_bytes: params[4],
        expired: params[5],
        archive_download_url: params[6],
        created_at: params[7],
        expires_at: params[8],
      };
      state.artifacts.set(String(params[2]), row);
      return { rows: [clone(row)] };
    }
    if (/^DELETE FROM build_artifacts WHERE pipeline_run_id = \$1 AND github_artifact_id IS NOT NULL AND NOT/.test(s)) {
      const keep = new Set(params[1].map((id) => String(id)));
      for (const [key, artifact] of state.artifacts) {
        if (Number(artifact.pipeline_run_id) === Number(params[0]) && !keep.has(String(artifact.github_artifact_id))) {
          state.artifacts.delete(key);
        }
      }
      return { rows: [] };
    }
    if (/^DELETE FROM build_artifacts WHERE pipeline_run_id = \$1 AND github_artifact_id IS NOT NULL/.test(s)) {
      for (const [key, artifact] of state.artifacts) {
        if (Number(artifact.pipeline_run_id) === Number(params[0])) state.artifacts.delete(key);
      }
      return { rows: [] };
    }
    if (/^UPDATE build_artifacts SET pipeline_run_id = \$2 WHERE pipeline_run_id = \$1/.test(s)) {
      for (const artifact of state.artifacts.values()) {
        if (Number(artifact.pipeline_run_id) === Number(params[0])) artifact.pipeline_run_id = Number(params[1]);
      }
      return { rows: [] };
    }
    if (/^SELECT \* FROM docker_images WHERE pipeline_run_id = \$1 AND source = 'pipeline' ORDER BY id/.test(s)) {
      return {
        rows: state.images
          .filter((image) => Number(image.pipeline_run_id) === Number(params[0]) && image.source === 'pipeline')
          .sort((a, b) => a.id - b.id)
          .map(clone),
      };
    }
    if (/^UPDATE docker_images SET image_id = \$2/.test(s)) {
      const image = state.images.find((row) => Number(row.id) === Number(params[0]));
      if (!image) return { rows: [] };
      Object.assign(image, {
        image_id: params[1],
        size_bytes: params[2],
        digest: params[3],
        registry: params[4],
        build_status: 'success',
        push_status: params[5],
        pushed_at: params[5] === 'pushed' && !image.pushed_at ? new Date().toISOString() : image.pushed_at,
        updated_at: new Date().toISOString(),
      });
      return { rows: [clone(image)] };
    }
    if (/^INSERT INTO docker_images/.test(s)) {
      const row = {
        id: state.nextImageId++,
        repository_id: params[0],
        pipeline_run_id: params[1],
        image_name: params[2],
        tag: params[3],
        full_name: params[4],
        image_id: params[5],
        size_bytes: params[6],
        digest: params[7],
        registry: params[8],
        source: 'pipeline',
        build_status: 'success',
        push_status: params[9],
        tags: [],
        logs: null,
        pushed_at: params[9] === 'pushed' ? new Date().toISOString() : null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      state.images.push(row);
      return { rows: [clone(row)] };
    }
    if (/^UPDATE docker_images SET pipeline_run_id = \$2 WHERE pipeline_run_id = \$1/.test(s)) {
      state.images.forEach((image) => {
        if (Number(image.pipeline_run_id) === Number(params[0])) image.pipeline_run_id = Number(params[1]);
      });
      return { rows: [] };
    }
    if (/^INSERT INTO notifications/.test(s)) {
      const row = {
        id: state.notifications.length + 1,
        repository_id: params[0],
        type: params[1],
        level: params[2],
        title: params[3],
        message: params[4],
      };
      state.notifications.push(row);
      return { rows: [clone(row)] };
    }
    throw new Error(`Unhandled SQL in test fake: ${s}`);
  });

  return state;
}

describe('GitHub Actions synchronization', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('imports a new workflow run and does not duplicate it on the next sync', async () => {
    const pushRun = ghRun({
      id: 700,
      run_number: 8,
      event: 'push',
      created_at: '2026-12-26T19:33:04Z',
      updated_at: '2026-12-26T19:34:30Z',
    });
    const db = createFakeDb();
    setupGithub({ runs: [pushRun] });

    const first = await pipelineService.syncRepositoryRuns(repo, { perPage: 10, importLimit: 5 });
    expect(first.newRuns).toBe(1);
    expect(first.updatedRuns).toBe(0);
    expect(first.total).toBe(1);
    expect(db.runs.size).toBe(1);

    const stored = [...db.runs.values()][0];
    expect(String(stored.github_run_id)).toBe('700');
    expect(stored.event).toBe('push');
    expect(stored.status).toBe('completed');
    expect(stored.conclusion).toBe('success');
    expect(stored.run_attempt).toBe(1);
    expect(db.stages.length).toBeGreaterThan(0);

    const second = await pipelineService.syncRepositoryRuns(repo, { perPage: 10, importLimit: 5 });
    expect(second.newRuns).toBe(0);
    expect(second.updatedRuns).toBe(0);
    expect(second.unchangedRuns).toBe(1);
    expect(db.runs.size).toBe(1);
  });

  test('detects a rerun attempt and refreshes status, logs, artifacts and images while preserving published records', async () => {
    const oldRun = {
      id: 1,
      repository_id: 5,
      github_run_id: 800,
      run_number: 9,
      branch: 'main',
      commit_sha: 'oldsha',
      commit_message: 'old commit',
      event: 'workflow_dispatch',
      status: 'completed',
      conclusion: 'failure',
      html_url: 'https://github.com/me/app/actions/runs/800',
      actor: 'me',
      dispatched_at: '2026-12-26T20:00:00Z',
      started_at: '2026-12-26T20:00:01Z',
      completed_at: '2026-12-26T20:05:00Z',
      duration_ms: 10000,
      failure_reason: 'Old failure',
      logs_fetched: true,
      run_attempt: 1,
      github_updated_at: '2026-12-26T20:05:00Z',
      created_at: '2026-12-26T20:00:00Z',
      updated_at: '2026-12-26T20:05:00Z',
    };
    const oldStage = {
      id: 1,
      pipeline_run_id: 1,
      stage_key: 'checkout',
      display_name: 'Repository Checkout',
      position: 1,
      status: 'completed',
      conclusion: 'failure',
      steps: [],
      log_excerpt: 'OLD FAILURE LOG',
      html_url: null,
    };
    const oldArtifact = {
      id: 11,
      repository_id: 5,
      pipeline_run_id: 1,
      github_artifact_id: 111,
      name: 'devflow-image-info',
      size_bytes: 10,
      expired: false,
      archive_download_url: 'https://example.test/old',
      created_at: '2026-12-26T20:04:00Z',
      expires_at: '2027-01-09T20:04:00Z',
    };
    const publishedImage = {
      id: 50,
      repository_id: 5,
      pipeline_run_id: 1,
      image_name: 'rentx-ai-server',
      tag: 'oldsha',
      full_name: 'user/rentx-ai-server:oldsha',
      image_id: 'sha256:old',
      size_bytes: 100,
      digest: 'sha256:old',
      registry: 'docker.io',
      source: 'pipeline',
      build_status: 'success',
      push_status: 'pushed',
      tags: ['oldsha', 'latest'],
      pushed_at: '2026-12-26T20:06:00Z',
      logs: 'publish logs',
      created_at: '2026-12-26T20:04:00Z',
      updated_at: '2026-12-26T20:06:00Z',
    };
    const rerun = ghRun({
      id: 800,
      run_number: 9,
      run_attempt: 2,
      status: 'completed',
      conclusion: 'success',
      event: 'workflow_dispatch',
      head_sha: 'newsha',
      updated_at: '2026-12-26T20:10:00Z',
    });
    const newArtifact = {
      id: 222,
      name: 'devflow-image-info',
      size_in_bytes: 310,
      expired: false,
      archive_download_url: 'https://example.test/new',
      created_at: '2026-12-26T20:10:00Z',
      expires_at: '2027-01-09T20:10:00Z',
    };
    const imageText = [
      'image=rentx-ai-server:latest',
      'registry=local',
      'pushed=false',
      'built=true',
      'image_id=sha256:new',
      'size_bytes=999',
      'image_ai_service=rentx-ai-ai-service:latest',
    ].join('\n');

    const db = createFakeDb({
      runs: [oldRun],
      stages: [oldStage],
      artifacts: [oldArtifact],
      images: [publishedImage],
    });
    setupGithub({
      runs: [rerun],
      jobsById: { 800: [validateJob, dockerJob] },
      artifactsById: { 800: [newArtifact] },
      logsById: {
        800: {
          'validate/2_Checkout repository.txt': '2026-12-26T20:09:00Z Checkout ok',
          'validate/3_Validate Docker Compose.txt': '2026-12-26T20:09:05Z Compose valid',
          'docker/1_Build and push Docker image.txt': '2026-12-26T20:09:10Z Built image',
        },
      },
      artifactFilesById: { 'https://example.test/new': { 'image.txt': Buffer.from(imageText) } },
    });

    const summary = await pipelineService.syncRepositoryRuns(repo, { perPage: 10, importLimit: 5 });

    expect(summary.newRuns).toBe(0);
    expect(summary.updatedRuns).toBe(1);
    expect(summary.unchangedRuns).toBe(0);
    expect(github.downloadRunLogs).toHaveBeenCalledWith({ owner: 'me', repo: 'app', runId: 800 });
    expect(github.downloadArtifact).toHaveBeenCalledWith('https://example.test/new');

    const run = db.runs.get(1);
    expect(run.run_attempt).toBe(2);
    expect(run.commit_sha).toBe('newsha');
    expect(run.status).toBe('completed');
    expect(run.conclusion).toBe('success');
    expect(run.failure_reason).toBeNull();
    expect(run.logs_fetched).toBe(true);

    const checkout = db.stages.find((stage) => Number(stage.pipeline_run_id) === 1 && stage.stage_key === 'checkout');
    expect(checkout.log_excerpt).toContain('Checkout ok');
    expect(checkout.log_excerpt).not.toContain('OLD FAILURE LOG');
    const dockerStage = db.stages.find((stage) => stage.stage_key === 'docker');
    expect(dockerStage.conclusion).toBe('success');

    expect(db.artifacts.has('111')).toBe(false);
    expect(db.artifacts.get('222').pipeline_run_id).toBe(1);

    const preserved = db.images.find((image) => image.id === 50);
    expect(preserved.full_name).toBe('user/rentx-ai-server:oldsha');
    expect(preserved.push_status).toBe('pushed');
    expect(preserved.digest).toBe('sha256:old');
    expect(preserved.tags).toEqual(['oldsha', 'latest']);
    expect(preserved.image_id).toBe('sha256:new');
    expect(preserved.size_bytes).toBe(999);
    expect(preserved.build_status).toBe('success');

    const serverImages = db.images.filter((image) => image.image_name === 'rentx-ai-server');
    expect(serverImages).toHaveLength(1);
    const aiImage = db.images.find((image) => image.image_name === 'rentx-ai-ai-service');
    expect(aiImage.full_name).toBe('rentx-ai-ai-service:latest');
    expect(aiImage.push_status).toBe('not_pushed');

    expect(db.notifications).toHaveLength(1);
    expect(db.notifications[0].title).toMatch(/succeeded/);
    expect(db.sqlLog.some((entry) => /DELETE FROM docker_images|DELETE FROM deployments/i.test(entry.sql))).toBe(false);
  });

  test('manual Sync Now force-refreshes the run and imports new runs for its repository', async () => {
    const linkedRun = {
      id: 1,
      repository_id: 5,
      github_run_id: 900,
      run_number: 11,
      branch: 'main',
      commit_sha: 'abc1234',
      event: 'workflow_dispatch',
      status: 'completed',
      conclusion: 'success',
      logs_fetched: true,
      run_attempt: 1,
      github_updated_at: '2026-12-26T21:00:20Z',
      created_at: '2026-12-26T21:00:00Z',
      updated_at: '2026-12-26T21:00:20Z',
    };
    const currentRun = ghRun({
      id: 900,
      run_number: 11,
      event: 'workflow_dispatch',
      updated_at: '2026-12-26T21:00:20Z',
    });
    const newPushRun = ghRun({
      id: 901,
      run_number: 10,
      event: 'push',
      created_at: '2026-12-26T20:45:30Z',
      updated_at: '2026-12-26T20:46:57Z',
    });
    const db = createFakeDb({ runs: [linkedRun] });
    setupGithub({ runs: [currentRun, newPushRun] });

    const result = await pipelineService.syncPipelineNow(1);

    expect(result.runId).toBe(1);
    expect(result.summary.targetSynced).toBe(true);
    expect(result.summary.targetResolvedRunId).toBe(1);
    expect(result.summary.updatedRuns).toBe(1);
    expect(result.summary.newRuns).toBe(1);
    expect(result.summary.total).toBe(2);
    expect(result.summary.runAttempt).toBe(1);
    expect(result.summary.githubRunId).toBe(900);
    expect(result.summary.pending).toBe(false);
    expect(db.runs.size).toBe(2);
    expect(github.downloadRunLogs.mock.calls.some(([args]) => Number(args.runId) === 900)).toBe(true);
    expect([...db.runs.values()].some((run) => String(run.github_run_id) === '901')).toBe(true);
  });

  test('manual Sync Now links a pending dispatch and merges a duplicate placeholder instead of duplicating records', async () => {
    const existing = {
      id: 1,
      repository_id: 5,
      github_run_id: 300,
      run_number: 5,
      branch: 'main',
      event: 'workflow_dispatch',
      status: 'completed',
      conclusion: 'success',
      logs_fetched: true,
      run_attempt: 1,
      github_updated_at: '2026-12-26T22:00:10Z',
      created_at: '2026-12-26T22:00:05Z',
      updated_at: '2026-12-26T22:00:10Z',
    };
    const pendingPlaceholder = {
      id: 2,
      repository_id: 5,
      github_run_id: null,
      branch: 'main',
      event: 'workflow_dispatch',
      status: 'queued',
      conclusion: null,
      logs_fetched: false,
      run_attempt: 1,
      dispatched_at: '2026-12-26T22:00:00Z',
      created_at: '2026-12-26T22:00:00Z',
      updated_at: '2026-12-26T22:00:00Z',
    };
    const workflowRun = ghRun({
      id: 300,
      run_number: 5,
      event: 'workflow_dispatch',
      created_at: '2026-12-26T22:00:05Z',
      updated_at: '2026-12-26T22:00:10Z',
    });
    const db = createFakeDb({ runs: [existing, pendingPlaceholder] });
    setupGithub({ runs: [workflowRun] });

    const result = await pipelineService.syncPipelineNow(2);

    expect(result.runId).toBe(1);
    expect(result.summary.targetSynced).toBe(true);
    expect(result.summary.pending).toBe(false);
    expect(result.summary.githubRunId).toBe(300);
    expect(db.runs.size).toBe(1);
    expect(db.runs.has(2)).toBe(false);
    expect(db.runs.has(1)).toBe(true);
    expect([...db.runs.values()].filter((run) => String(run.github_run_id) === '300')).toHaveLength(1);
  });

  test('manual Sync Now attaches a pending dispatch when no record exists yet', async () => {
    const pendingPlaceholder = {
      id: 5,
      repository_id: 5,
      github_run_id: null,
      branch: 'main',
      event: 'workflow_dispatch',
      status: 'queued',
      conclusion: null,
      logs_fetched: false,
      run_attempt: 1,
      dispatched_at: '2026-12-26T23:00:00Z',
      created_at: '2026-12-26T23:00:00Z',
      updated_at: '2026-12-26T23:00:00Z',
    };
    const workflowRun = ghRun({
      id: 400,
      run_number: 6,
      event: 'workflow_dispatch',
      created_at: '2026-12-26T23:00:03Z',
      updated_at: '2026-12-26T23:00:15Z',
    });
    const db = createFakeDb({ runs: [pendingPlaceholder] });
    setupGithub({ runs: [workflowRun] });

    const result = await pipelineService.syncPipelineNow(5);

    expect(result.runId).toBe(5);
    expect(result.summary.targetSynced).toBe(true);
    expect(result.summary.newRuns).toBe(1);
    expect(result.summary.pending).toBe(false);
    expect(result.summary.githubRunId).toBe(400);
    expect(db.runs.size).toBe(1);
    expect(String(db.runs.get(5).github_run_id)).toBe('400');
  });

  test('dashboard Sync Now scans repositories and reports new runs', async () => {
    const pushRun = ghRun({ id: 1001, run_number: 14, event: 'push' });
    const db = createFakeDb();
    setupGithub({ runs: [pushRun] });

    const summary = await pipelineService.syncAllRepositories({ perPage: 10, importLimit: 5 });

    expect(summary.repositories).toBe(1);
    expect(summary.newRuns).toBe(1);
    expect(summary.updatedRuns).toBe(0);
    expect(summary.errors).toEqual([]);
    expect(db.runs.size).toBe(1);
  });

  test('rerun triggers GitHub rerun all jobs, syncs the new attempt and preserves published images without duplicates', async () => {
    const oldRun = {
      id: 1,
      repository_id: 5,
      github_run_id: 800,
      run_number: 9,
      branch: 'main',
      commit_sha: 'oldsha',
      commit_message: 'old commit',
      event: 'workflow_dispatch',
      status: 'completed',
      conclusion: 'failure',
      html_url: 'https://github.com/me/app/actions/runs/800',
      actor: 'me',
      started_at: '2026-12-26T20:00:01Z',
      completed_at: '2026-12-26T20:05:00Z',
      duration_ms: 10000,
      failure_reason: 'Old failure',
      logs_fetched: true,
      run_attempt: 1,
      github_updated_at: '2026-12-26T20:05:00Z',
      created_at: '2026-12-26T20:00:00Z',
      updated_at: '2026-12-26T20:05:00Z',
    };
    const oldStage = {
      id: 1,
      pipeline_run_id: 1,
      stage_key: 'checkout',
      display_name: 'Repository Checkout',
      position: 1,
      status: 'completed',
      conclusion: 'failure',
      steps: [],
      log_excerpt: 'OLD FAILURE LOG',
      html_url: null,
    };
    const oldArtifact = {
      id: 11,
      repository_id: 5,
      pipeline_run_id: 1,
      github_artifact_id: 111,
      name: 'devflow-image-info',
      size_bytes: 10,
      expired: false,
      archive_download_url: 'https://example.test/old',
      created_at: '2026-12-26T20:04:00Z',
      expires_at: '2027-01-09T20:04:00Z',
    };
    const publishedImage = {
      id: 50,
      repository_id: 5,
      pipeline_run_id: 1,
      image_name: 'rentx-ai-server',
      tag: 'oldsha',
      full_name: 'user/rentx-ai-server:oldsha',
      image_id: 'sha256:old',
      size_bytes: 100,
      digest: 'sha256:old',
      registry: 'docker.io',
      source: 'pipeline',
      build_status: 'success',
      push_status: 'pushed',
      tags: ['oldsha', 'latest'],
      pushed_at: '2026-12-26T20:06:00Z',
      logs: 'publish logs',
      created_at: '2026-12-26T20:04:00Z',
      updated_at: '2026-12-26T20:06:00Z',
    };
    const attempt1 = ghRun({
      id: 800,
      run_number: 9,
      run_attempt: 1,
      status: 'completed',
      conclusion: 'failure',
      event: 'workflow_dispatch',
      head_sha: 'oldsha',
      updated_at: '2026-12-26T20:05:00Z',
    });
    const attempt2 = ghRun({
      id: 800,
      run_number: 9,
      run_attempt: 2,
      status: 'completed',
      conclusion: 'success',
      event: 'workflow_dispatch',
      head_sha: 'newsha',
      updated_at: '2026-12-26T20:10:00Z',
    });
    const newArtifact = {
      id: 222,
      name: 'devflow-image-info',
      size_in_bytes: 310,
      expired: false,
      archive_download_url: 'https://example.test/new',
      created_at: '2026-12-26T20:10:00Z',
      expires_at: '2027-01-09T20:10:00Z',
    };
    const imageText = [
      'image=rentx-ai-server:latest',
      'registry=local',
      'pushed=false',
      'built=true',
      'image_id=sha256:new',
      'size_bytes=999',
      'image_ai_service=rentx-ai-ai-service:latest',
    ].join('\n');

    let rerunTriggered = false;
    const db = createFakeDb({
      runs: [oldRun],
      stages: [oldStage],
      artifacts: [oldArtifact],
      images: [publishedImage],
    });
    setupGithub({
      runs: [attempt2],
      jobsById: { 800: [validateJob, dockerJob] },
      artifactsById: { 800: [newArtifact] },
      logsById: {
        800: {
          'validate/2_Checkout repository.txt': '2026-12-26T20:09:00Z Checkout ok',
          'docker/1_Build and push Docker image.txt': '2026-12-26T20:09:10Z Built image',
        },
      },
      artifactFilesById: { 'https://example.test/new': { 'image.txt': Buffer.from(imageText) } },
    });
    github.getWorkflowRun.mockImplementation(async ({ runId }) => {
      if (Number(runId) !== 800) return undefined;
      return rerunTriggered ? attempt2 : attempt1;
    });
    github.rerunWorkflowRun.mockImplementation(async () => {
      rerunTriggered = true;
    });

    const result = await pipelineService.rerunPipeline(1);

    expect(github.rerunWorkflowRun).toHaveBeenCalledTimes(1);
    expect(github.rerunWorkflowRun).toHaveBeenCalledWith({ owner: 'me', repo: 'app', runId: 800 });
    expect(result.runId).toBe(1);
    expect(result.rerun.triggered).toBe(true);
    expect(result.rerun.attemptBefore).toBe(1);
    expect(result.rerun.runAttempt).toBe(2);
    expect(result.rerun.status).toBe('completed');
    expect(result.rerun.conclusion).toBe('success');
    expect(db.runs.size).toBe(1);

    const run = db.runs.get(1);
    expect(run.run_attempt).toBe(2);
    expect(run.conclusion).toBe('success');
    expect(run.failure_reason).toBeNull();
    expect(run.logs_fetched).toBe(true);

    const checkout = db.stages.find((stage) => Number(stage.pipeline_run_id) === 1 && stage.stage_key === 'checkout');
    expect(checkout.log_excerpt).toContain('Checkout ok');
    expect(checkout.log_excerpt).not.toContain('OLD FAILURE LOG');
    expect(db.stages.find((stage) => stage.stage_key === 'docker').conclusion).toBe('success');

    expect(db.artifacts.has('111')).toBe(false);
    expect(db.artifacts.get('222').pipeline_run_id).toBe(1);

    const preserved = db.images.find((image) => image.id === 50);
    expect(preserved.full_name).toBe('user/rentx-ai-server:oldsha');
    expect(preserved.push_status).toBe('pushed');
    expect(preserved.digest).toBe('sha256:old');
    expect(preserved.tags).toEqual(['oldsha', 'latest']);
    expect(preserved.image_id).toBe('sha256:new');
    expect(db.images.filter((image) => image.image_name === 'rentx-ai-server')).toHaveLength(1);
    expect(db.sqlLog.some((entry) => /DELETE FROM docker_images|DELETE FROM deployments/i.test(entry.sql))).toBe(false);
  });

  test('rerun rejects while the workflow is still running', async () => {
    const linkedRun = {
      id: 1,
      repository_id: 5,
      github_run_id: 950,
      status: 'in_progress',
      conclusion: null,
      run_attempt: 1,
    };
    createFakeDb({ runs: [linkedRun] });
    setupGithub({ runs: [ghRun({ id: 950, status: 'in_progress', conclusion: null })] });

    await expect(pipelineService.rerunPipeline(1)).rejects.toThrow('still running');
    expect(github.rerunWorkflowRun).not.toHaveBeenCalled();
  });

  test('rerun rejects a run that is not linked to GitHub Actions yet', async () => {
    const pendingRun = {
      id: 2,
      repository_id: 5,
      github_run_id: null,
      status: 'queued',
      conclusion: null,
      run_attempt: 1,
    };
    createFakeDb({ runs: [pendingRun] });

    await expect(pipelineService.rerunPipeline(2)).rejects.toThrow('not linked');
    expect(github.rerunWorkflowRun).not.toHaveBeenCalled();
  });

  test('manual Sync Now reports GitHub errors', async () => {
    const linkedRun = {
      id: 1,
      repository_id: 5,
      github_run_id: 555,
      status: 'completed',
      conclusion: 'success',
      run_attempt: 1,
    };
    createFakeDb({ runs: [linkedRun] });
    github.listWorkflowRuns.mockRejectedValue(new Error('GitHub API rate limit reached'));

    await expect(pipelineService.syncPipelineNow(1)).rejects.toThrow('GitHub API rate limit reached');
  });
});

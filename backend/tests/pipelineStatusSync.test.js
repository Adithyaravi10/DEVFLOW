jest.mock('../database/pool', () => ({ query: jest.fn() }));
jest.mock('../services/githubService', () => ({
  inspectDevflowWorkflow: jest.fn(),
  triggerWorkflowDispatch: jest.fn(),
  listWorkflowRuns: jest.fn(),
  getWorkflowRun: jest.fn(),
  listRunJobs: jest.fn(),
  listRunArtifacts: jest.fn(),
  downloadRunLogs: jest.fn(),
  downloadArtifact: jest.fn(),
}));
jest.mock('../services/settingsService', () => ({ getGithubToken: jest.fn() }));
jest.mock('../services/realtime', () => ({ emit: jest.fn() }));

const { query } = require('../database/pool');
const github = require('../services/githubService');
const settingsService = require('../services/settingsService');
const pipelineService = require('../services/pipelineService');
const { mapGithubRunStatus } = require('../utils/pipelineStages');

const repo = {
  id: 5,
  owner: 'RENTX-AI',
  name: 'rentx-ai',
  full_name: 'RENTX-AI/rentx-ai',
  default_branch: 'main',
  selected_branch: 'main',
  branches: [{ name: 'main' }],
  workflow_file: '.github/workflows/devflow.yml',
  workflow_name: 'DevFlow CI/CD',
  ci_ready: true,
  analysis: { supported: true },
};

function ghRun(overrides = {}) {
  return {
    id: 51977870883,
    run_number: 2,
    run_attempt: 1,
    status: 'completed',
    conclusion: 'success',
    created_at: '2026-12-26T16:48:57Z',
    run_started_at: '2026-12-26T16:48:57Z',
    updated_at: '2026-12-26T16:50:29Z',
    completed_at: '2026-12-26T16:50:29Z',
    html_url: 'https://github.com/RENTX-AI/rentx-ai/actions/runs/51977870883',
    head_sha: 'abc1234',
    head_branch: 'main',
    head_commit: { message: 'test' },
    actor: { login: 'RENTX-AI' },
    event: 'workflow_dispatch',
    ...overrides,
  };
}

function setupDb(seedRuns = []) {
  const state = {
    runs: new Map(),
    notifications: [],
    nextRunId: 100,
  };
  for (const run of seedRuns) {
    state.runs.set(Number(run.id), {
      conclusion: null,
      run_attempt: 1,
      logs_fetched: false,
      failure_reason: null,
      last_synced_at: null,
      ...run,
    });
  }

  query.mockImplementation(async (sql, params = []) => {
    const s = sql.replace(/\s+/g, ' ').trim();

    if (/^SELECT \* FROM repositories WHERE id = \$1/.test(s)) {
      return { rows: Number(params[0]) === repo.id ? [{ ...repo }] : [] };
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
    if (/^SELECT pr\.id FROM pipeline_runs pr/.test(s)) {
      return { rows: [...state.runs.values()].filter((run) => run.status !== 'completed').map((run) => ({ id: run.id })) };
    }
    if (/^SELECT \* FROM pipeline_runs WHERE github_run_id = \$1/.test(s)) {
      const found = [...state.runs.values()].find((run) => String(run.github_run_id) === String(params[0]));
      return { rows: found ? [{ ...found }] : [] };
    }
    if (/^SELECT \* FROM pipeline_runs WHERE id = \$1/.test(s)) {
      const run = state.runs.get(Number(params[0]));
      return { rows: run ? [{ ...run }] : [] };
    }
    if (/^INSERT INTO pipeline_runs/.test(s)) {
      const id = state.nextRunId++;
      const run = {
        id,
        repository_id: params[0],
        branch: params[1],
        event: 'workflow_dispatch',
        status: 'queued',
        conclusion: null,
        github_run_id: null,
        dispatched_at: params[2],
        created_at: params[2],
        updated_at: params[2],
        run_attempt: 1,
        logs_fetched: false,
        failure_reason: null,
        last_synced_at: null,
      };
      state.runs.set(id, run);
      return { rows: [{ ...run }] };
    }
    if (/^UPDATE pipeline_runs SET github_run_id = \$2/.test(s)) {
      const run = state.runs.get(Number(params[0]));
      if (!run) return { rows: [] };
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
        last_synced_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      return { rows: [{ ...run }] };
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
        last_synced_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      return { rows: [{ ...run }] };
    }
    if (/^UPDATE pipeline_runs SET failure_reason = \$2/.test(s)) {
      const run = state.runs.get(Number(params[0]));
      if (!run) return { rows: [] };
      run.failure_reason = params[1];
      return { rows: [{ ...run }] };
    }
    if (/^UPDATE pipeline_runs SET last_synced_at = now\(\) WHERE id = \$1/.test(s)) {
      const run = state.runs.get(Number(params[0]));
      if (run) run.last_synced_at = new Date().toISOString();
      return { rows: [] };
    }
    if (/^UPDATE pipeline_runs SET updated_at = now\(\) WHERE id = \$1/.test(s)) {
      return { rows: [] };
    }
    if (/^SELECT \* FROM pipeline_stages WHERE pipeline_run_id = \$1 ORDER BY position/.test(s)) {
      return { rows: [] };
    }
    if (/^INSERT INTO pipeline_stages/.test(s)) {
      return { rows: [{ id: 1 }] };
    }
    if (/^DELETE FROM pipeline_stages/.test(s)) return { rows: [] };
    if (/^DELETE FROM build_artifacts/.test(s)) return { rows: [] };
    if (/^INSERT INTO notifications/.test(s)) {
      const row = { id: state.notifications.length + 1, repository_id: params[0], type: params[1], level: params[2], title: params[3], message: params[4] };
      state.notifications.push(row);
      return { rows: [row] };
    }
    throw new Error(`Unhandled SQL in test fake: ${s}`);
  });

  return state;
}

describe('GitHub Actions run status mapping', () => {
  test('maps queued, in_progress and completed conclusions', () => {
    expect(mapGithubRunStatus({ status: 'queued', conclusion: null })).toBe('pending');
    expect(mapGithubRunStatus({ status: 'in_progress', conclusion: null })).toBe('running');
    expect(mapGithubRunStatus({ status: 'completed', conclusion: 'success' })).toBe('success');
    expect(mapGithubRunStatus({ status: 'completed', conclusion: 'failure' })).toBe('failure');
    expect(mapGithubRunStatus({ status: 'completed', conclusion: 'cancelled' })).toBe('cancelled');
  });
});

describe('pipeline run status synchronization', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    github.listRunJobs.mockResolvedValue([]);
    github.listRunArtifacts.mockResolvedValue([]);
    github.downloadRunLogs.mockResolvedValue(null);
  });

  test('persists a queued workflow run as pending and not completed', async () => {
    const db = setupDb([{ id: 1, repository_id: 5, github_run_id: 51977870883, status: 'queued' }]);
    github.getWorkflowRun.mockResolvedValue(ghRun({ status: 'queued', conclusion: null, completed_at: null, updated_at: '2026-12-26T16:49:00Z' }));

    const run = await pipelineService.syncRun({ ...db.runs.get(1) });

    expect(run.status).toBe('queued');
    expect(run.conclusion).toBeNull();
    expect(run.completed_at).toBeNull();
    expect(mapGithubRunStatus(run)).toBe('pending');
  });

  test('persists a successful workflow run as completed success', async () => {
    const db = setupDb([{ id: 1, repository_id: 5, github_run_id: 51977870883, status: 'in_progress' }]);
    github.getWorkflowRun.mockResolvedValue(ghRun({ status: 'completed', conclusion: 'success' }));

    const run = await pipelineService.syncRun({ ...db.runs.get(1) });

    expect(run.status).toBe('completed');
    expect(run.conclusion).toBe('success');
    expect(run.completed_at).toBe('2026-12-26T16:50:29.000Z');
    expect(db.notifications).toHaveLength(1);
    expect(db.notifications[0].title).toMatch(/succeeded/);
    expect(mapGithubRunStatus(run)).toBe('success');
  });

  test('persists a failed workflow run as completed failure and stores the reason', async () => {
    const db = setupDb([{ id: 1, repository_id: 5, github_run_id: 51977870883, status: 'in_progress' }]);
    github.getWorkflowRun.mockResolvedValue(ghRun({ status: 'completed', conclusion: 'failure' }));

    const run = await pipelineService.syncRun({ ...db.runs.get(1) });

    expect(run.status).toBe('completed');
    expect(run.conclusion).toBe('failure');
    expect(run.failure_reason).toMatch(/Workflow finished with conclusion: failure/);
    expect(db.notifications[0].title).toMatch(/failed/);
    expect(mapGithubRunStatus(run)).toBe('failure');
  });

  test('persists a cancelled workflow run as completed cancelled', async () => {
    const db = setupDb([{ id: 1, repository_id: 5, github_run_id: 51977870883, status: 'in_progress' }]);
    github.getWorkflowRun.mockResolvedValue(ghRun({ status: 'completed', conclusion: 'cancelled' }));

    const run = await pipelineService.syncRun({ ...db.runs.get(1) });

    expect(run.status).toBe('completed');
    expect(run.conclusion).toBe('cancelled');
    expect(run.failure_reason).toBe('The workflow run was cancelled.');
    expect(mapGithubRunStatus(run)).toBe('cancelled');
  });

  test('on-demand refresh polls an active run, persists completion and stops polling', async () => {
    const db = setupDb([{ id: 1, repository_id: 5, github_run_id: 51977870883, status: 'in_progress', last_synced_at: null }]);
    github.getWorkflowRun.mockResolvedValue(ghRun({ status: 'completed', conclusion: 'success' }));

    const run = await pipelineService.refreshRunIfActive(1);

    expect(github.getWorkflowRun).toHaveBeenCalledWith({ owner: repo.owner, repo: repo.name, runId: 51977870883 });
    expect(run.status).toBe('completed');
    expect(run.conclusion).toBe('success');
    expect(db.runs.get(1).status).toBe('completed');

    const callsAfterComplete = github.getWorkflowRun.mock.calls.length;
    await pipelineService.refreshRunIfActive(1);
    expect(github.getWorkflowRun.mock.calls.length).toBe(callsAfterComplete);
  });

  test('on-demand refresh skips GitHub when the run was synced recently', async () => {
    setupDb([{
      id: 1,
      repository_id: 5,
      github_run_id: 51977870883,
      status: 'in_progress',
      last_synced_at: new Date().toISOString(),
    }]);

    const run = await pipelineService.refreshRunIfActive(1);

    expect(run.status).toBe('in_progress');
    expect(github.getWorkflowRun).not.toHaveBeenCalled();
  });

  test('on-demand refresh links a pending dispatch to the closest matching workflow run id', async () => {
    const dispatchedAt = '2026-12-26T10:00:00Z';
    const db = setupDb([{
      id: 42,
      repository_id: 5,
      github_run_id: null,
      branch: 'main',
      status: 'queued',
      dispatched_at: dispatchedAt,
      created_at: dispatchedAt,
      last_synced_at: null,
    }]);
    github.listWorkflowRuns.mockResolvedValue([
      ghRun({ id: 901, status: 'completed', conclusion: 'success', created_at: '2026-12-26T10:00:03Z' }),
      ghRun({ id: 902, status: 'queued', conclusion: null, created_at: '2026-12-26T10:00:20Z' }),
    ]);
    github.getWorkflowRun.mockImplementation(async ({ runId }) => (Number(runId) === 901
      ? ghRun({ id: 901, status: 'completed', conclusion: 'success', created_at: '2026-12-26T10:00:03Z' })
      : ghRun({ id: 902, status: 'queued', conclusion: null, created_at: '2026-12-26T10:00:20Z' })));

    const run = await pipelineService.refreshRunIfActive(42);

    expect(run.github_run_id).toBe(901);
    expect(run.status).toBe('completed');
    expect(run.conclusion).toBe('success');
    expect(db.runs.get(42).github_run_id).toBe(901);
  });

  test('dispatch uses the exact workflow run id returned by GitHub without polling the list', async () => {
    jest.useFakeTimers();
    try {
      setupDb();
      settingsService.getGithubToken.mockResolvedValue({ token: 'ghp_test_token' });
      github.inspectDevflowWorkflow.mockResolvedValue({
        workflow: { file: '.github/workflows/devflow.yml', name: 'DevFlow CI/CD' },
        problem: null,
      });
      github.triggerWorkflowDispatch.mockResolvedValue({ workflowRunId: 777 });
      github.getWorkflowRun.mockResolvedValue(ghRun({ id: 777, status: 'queued', conclusion: null, completed_at: null }));
      github.listWorkflowRuns.mockResolvedValue([]);

      const run = await pipelineService.runPipeline(5, 'main');

      expect(github.triggerWorkflowDispatch).toHaveBeenCalledWith({
        owner: repo.owner,
        repo: repo.name,
        workflowFile: '.github/workflows/devflow.yml',
        ref: 'main',
      });
      expect(github.getWorkflowRun).toHaveBeenCalledWith({ owner: repo.owner, repo: repo.name, runId: 777 });
      expect(github.listWorkflowRuns).not.toHaveBeenCalled();
      expect(run.github_run_id).toBe(777);
      expect(run.status).toBe('queued');
    } finally {
      jest.useRealTimers();
    }
  });
});

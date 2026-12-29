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

const repoRow = {
  id: 5,
  owner: 'me',
  name: 'app',
  full_name: 'me/app',
  default_branch: 'main',
  selected_branch: 'main',
  branches: [{ name: 'main' }, { name: 'feature/login' }],
  workflow_file: '.github/workflows/devflow.yml',
  workflow_name: 'DevFlow CI/CD',
  ci_ready: true,
  analysis: { supported: true, hasDevflowWorkflow: true },
};

function installQueryMock(overrides = {}) {
  const repo = { ...repoRow, ...overrides };
  query.mockImplementation(async (sql, params) => {
    if (/^SELECT \* FROM repositories WHERE id = \$1/.test(sql) && params[0] === repo.id) {
      return { rows: [{ ...repo }] };
    }
    if (/^INSERT INTO pipeline_runs/.test(sql)) {
      return { rows: [{ id: 42, repository_id: repo.id, branch: params[1], status: 'queued' }] };
    }
    return { rows: [] };
  });
}

const workflow = { file: '.github/workflows/devflow.yml', name: 'DevFlow CI/CD', hasWorkflowDispatch: true };

describe('pipeline dispatch', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    installQueryMock();
    settingsService.getGithubToken.mockResolvedValue({ token: 'ghp_test_token' });
    github.inspectDevflowWorkflow.mockResolvedValue({ workflow, problem: null });
    github.triggerWorkflowDispatch.mockResolvedValue();
    github.listWorkflowRuns.mockResolvedValue([]);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test('dispatches the workflow on the selected branch', async () => {
    const promise = pipelineService.runPipeline(5, 'feature/login');
    await jest.advanceTimersByTimeAsync(16000);
    const run = await promise;

    expect(github.inspectDevflowWorkflow).toHaveBeenCalledWith('me', 'app', 'feature/login');
    expect(github.triggerWorkflowDispatch).toHaveBeenCalledWith({
      owner: 'me',
      repo: 'app',
      workflowFile: '.github/workflows/devflow.yml',
      ref: 'feature/login',
    });
    const insert = query.mock.calls.find(([sql]) => /INSERT INTO pipeline_runs/.test(sql));
    expect(insert[1][1]).toBe('feature/login');
    expect(run.id).toBe(42);
  });

  test('uses the saved selected branch when no branch argument is sent', async () => {
    installQueryMock({ selected_branch: 'feature/login' });
    const promise = pipelineService.runPipeline(5);
    await jest.advanceTimersByTimeAsync(16000);
    await promise;

    expect(github.triggerWorkflowDispatch).toHaveBeenCalledWith(expect.objectContaining({ ref: 'feature/login' }));
  });

  test('rejects an unknown branch before dispatching', async () => {
    await expect(pipelineService.runPipeline(5, 'does-not-exist')).rejects.toMatchObject({ status: 400 });
    expect(github.triggerWorkflowDispatch).not.toHaveBeenCalled();
  });

  test('rejects a workflow that lacks workflow_dispatch', async () => {
    github.inspectDevflowWorkflow.mockResolvedValue({
      workflow: null,
      problem: 'Workflow file .github/workflows/devflow.yml does not define the workflow_dispatch trigger.',
    });
    await expect(pipelineService.runPipeline(5, 'main')).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/workflow_dispatch/),
    });
    expect(github.triggerWorkflowDispatch).not.toHaveBeenCalled();
  });

  test('rejects a branch without a DevFlow workflow', async () => {
    github.inspectDevflowWorkflow.mockResolvedValue({ workflow: null, problem: null });
    await expect(pipelineService.runPipeline(5, 'feature/login')).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/No valid DevFlow workflow/),
    });
    expect(github.triggerWorkflowDispatch).not.toHaveBeenCalled();
  });

  test('finds and saves a workflow that was added after the last analysis', async () => {
    installQueryMock({ workflow_file: null, workflow_name: null, ci_ready: false });
    const promise = pipelineService.runPipeline(5, 'main');
    await jest.advanceTimersByTimeAsync(16000);
    await promise;

    const update = query.mock.calls.find(([sql]) => /UPDATE repositories SET workflow_file/.test(sql));
    expect(update).toBeTruthy();
    expect(update[1]).toEqual([5, '.github/workflows/devflow.yml', 'DevFlow CI/CD', true]);
    expect(github.triggerWorkflowDispatch).toHaveBeenCalledWith(expect.objectContaining({ workflowFile: '.github/workflows/devflow.yml' }));
  });
});

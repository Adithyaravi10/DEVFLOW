jest.mock('../database/pool', () => ({ query: jest.fn() }));
jest.mock('../services/githubService', () => ({
  getWorkflowRun: jest.fn(),
  listRunJobs: jest.fn(),
  listRunArtifacts: jest.fn(),
  downloadRunLogs: jest.fn(),
  downloadArtifact: jest.fn(),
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
  analysis: { supported: true },
};

// Real shape of the RENTX-AI validation run: no completed_at, one validate job.
const ghRun = {
  id: 51977870883,
  run_number: 2,
  status: 'completed',
  conclusion: 'success',
  created_at: '2026-12-26T16:48:57Z',
  run_started_at: '2026-12-26T16:48:57Z',
  updated_at: '2026-12-26T16:49:08Z',
  html_url: 'https://github.com/me/app/actions/runs/51977870883',
  head_sha: 'abc1234',
  head_commit: { message: 'test' },
  actor: { login: 'me' },
  event: 'workflow_dispatch',
};

const validateJob = {
  id: 160707305024,
  name: 'validate',
  status: 'completed',
  conclusion: 'success',
  started_at: '2026-12-26T16:49:04Z',
  completed_at: '2026-12-26T16:49:08Z',
  steps: [
    { number: 1, name: 'Set up job', status: 'completed', conclusion: 'success' },
    { number: 2, name: 'Checkout repository', status: 'completed', conclusion: 'success' },
    { number: 3, name: 'Validate Docker Compose', status: 'completed', conclusion: 'success' },
    { number: 4, name: 'Display pipeline status', status: 'completed', conclusion: 'success' },
    { number: 5, name: 'Post Checkout repository', status: 'completed', conclusion: 'success' },
    { number: 6, name: 'Complete job', status: 'completed', conclusion: 'success' },
  ],
};

function installMocks({ artifacts = [], imageFiles = null } = {}) {
  const calls = [];
  let runRow = {
    id: 1,
    repository_id: 5,
    github_run_id: 51977870883,
    status: 'in_progress',
    conclusion: null,
    logs_fetched: false,
    failure_reason: null,
  };
  const stages = [];

  query.mockImplementation(async (sql, params = []) => {
    calls.push({ sql, params });
    if (/^SELECT \* FROM repositories WHERE id = \$1/.test(sql)) return { rows: [repo] };
    if (/^UPDATE pipeline_runs SET\s+run_number/.test(sql)) {
      runRow = {
        ...runRow,
        run_number: params[1],
        commit_sha: params[2],
        commit_message: params[3],
        status: params[4],
        conclusion: params[5],
        started_at: params[8],
        completed_at: params[9],
        duration_ms: params[10],
      };
      return { rows: [{ ...runRow }] };
    }
    if (/^UPDATE pipeline_runs SET failure_reason/.test(sql)) {
      runRow = { ...runRow, failure_reason: params[1] };
      return { rows: [{ ...runRow }] };
    }
    if (/^INSERT INTO pipeline_stages/.test(sql)) {
      const row = {
        pipeline_run_id: params[0],
        github_job_id: params[1],
        stage_key: params[2],
        display_name: params[3],
        position: params[4],
        status: params[5],
        conclusion: params[6],
        started_at: params[7],
        completed_at: params[8],
        duration_ms: params[9],
        steps: JSON.parse(params[10]),
      };
      const index = stages.findIndex((s) => s.stage_key === row.stage_key);
      if (index >= 0) stages[index] = row;
      else stages.push(row);
      return { rows: [row] };
    }
    if (/^DELETE FROM pipeline_stages WHERE pipeline_run_id = \$1 AND NOT/.test(sql)) {
      const keys = params[1];
      for (let i = stages.length - 1; i >= 0; i -= 1) {
        if (!keys.includes(stages[i].stage_key)) stages.splice(i, 1);
      }
      return { rows: [] };
    }
    if (/^SELECT \* FROM pipeline_stages WHERE pipeline_run_id = \$1 ORDER BY position/.test(sql)) {
      return { rows: [...stages].sort((a, b) => a.position - b.position) };
    }
    if (/^SELECT id FROM docker_images/.test(sql)) return { rows: [] };
    if (/^INSERT INTO docker_images/.test(sql)) return { rows: [{ id: 1 }] };
    if (/^INSERT INTO notifications/.test(sql)) return { rows: [{ id: 1 }] };
    return { rows: [] };
  });

  github.getWorkflowRun.mockResolvedValue(ghRun);
  github.listRunJobs.mockResolvedValue([validateJob]);
  github.listRunArtifacts.mockResolvedValue(artifacts);
  github.downloadRunLogs.mockResolvedValue(null);
  github.downloadArtifact.mockResolvedValue(imageFiles);

  return { calls, getStages: () => stages, getRun: () => runRow };
}

describe('pipeline sync maps actual jobs and steps', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('stores checkout as success, removes placeholder stages, fixes duration and creates no image', async () => {
    const { calls, getStages } = installMocks();
    const run = await pipelineService.syncRun({ id: 1, repository_id: 5, github_run_id: 51977870883, status: 'in_progress' });

    // Run timing: completed_at is missing from GitHub, so updated_at is used.
    const runUpdate = calls.find((c) => /^UPDATE pipeline_runs SET\s+run_number/.test(c.sql));
    expect(runUpdate.params[8]).toBe('2026-12-26T16:48:57.000Z');
    expect(runUpdate.params[9]).toBe('2026-12-26T16:49:08.000Z');
    expect(runUpdate.params[10]).toBe(11000);
    expect(String(run.completed_at)).toBe('2026-12-26T16:49:08.000Z');
    expect(run.duration_ms).toBe(11000);

    // Stages come from the validate job steps only.
    const stages = getStages();
    expect(stages.map((s) => s.stage_key)).toEqual(['checkout', 'step-validate-docker-compose', 'step-display-pipeline-status']);
    const checkout = stages.find((s) => s.stage_key === 'checkout');
    expect(checkout.display_name).toBe('Repository Checkout');
    expect(checkout.status).toBe('completed');
    expect(checkout.conclusion).toBe('success');
    expect(stages.every((s) => s.status !== 'queued')).toBe(true);

    // Placeholder keys were explicitly removed and never reported as successful.
    const staleDelete = calls.find((c) => /^DELETE FROM pipeline_stages/.test(c.sql));
    expect(staleDelete).toBeTruthy();
    expect(staleDelete.params[1]).toEqual(['checkout', 'step-validate-docker-compose', 'step-display-pipeline-status']);

    // No Docker image record and no artifacts for this validation-only workflow.
    expect(calls.some((c) => /^INSERT INTO docker_images/.test(c.sql))).toBe(false);
    expect(calls.some((c) => /^INSERT INTO build_artifacts/.test(c.sql))).toBe(false);
  });

  test('creates no image record when the Docker image details exist but the run has no Docker build stage', async () => {
    const { calls } = installMocks({
      artifacts: [{ id: 1, name: 'devflow-image-info', size_in_bytes: 10, expired: false, archive_download_url: 'https://example.test/a', created_at: null, expires_at: null }],
      imageFiles: { 'image.txt': Buffer.from('image=me/app:main-abc\npushed=true\nbuilt=false\n') },
    });
    await pipelineService.syncRun({ id: 1, repository_id: 5, github_run_id: 51977870883, status: 'in_progress' });
    expect(calls.some((c) => /^INSERT INTO docker_images/.test(c.sql))).toBe(false);
  });

  test('creates an image record when the workflow built and uploaded a Docker image', async () => {
    const dockerJob = {
      id: 55,
      name: 'docker',
      status: 'completed',
      conclusion: 'success',
      started_at: '2026-12-26T16:49:00Z',
      completed_at: '2026-12-26T16:49:30Z',
      steps: [{ number: 1, name: 'Build and push Docker image', status: 'completed', conclusion: 'success' }],
    };
    const { calls } = installMocks({
      artifacts: [{ id: 2, name: 'devflow-image-info', size_in_bytes: 10, expired: false, archive_download_url: 'https://example.test/a', created_at: null, expires_at: null }],
      imageFiles: { 'image.txt': Buffer.from('image=me/app:main-abc\npushed=true\nsize_bytes=1234\n') },
    });
    github.listRunJobs.mockResolvedValue([validateJob, dockerJob]);

    await pipelineService.syncRun({ id: 1, repository_id: 5, github_run_id: 51977870883, status: 'in_progress' });

    const imageInsert = calls.find((c) => /^INSERT INTO docker_images/.test(c.sql));
    expect(imageInsert).toBeTruthy();
    expect(imageInsert.params[2]).toBe('me/app');
    expect(imageInsert.params[3]).toBe('main-abc');
    expect(imageInsert.params[4]).toBe('me/app:main-abc');
    expect(imageInsert.params[9]).toBe('pushed');
  });

  test('stores the devflow-image-info artifact and creates all three image records', async () => {
    const dockerJob = {
      id: 55,
      name: 'docker',
      status: 'completed',
      conclusion: 'success',
      started_at: '2026-12-26T16:49:00Z',
      completed_at: '2026-12-26T16:49:30Z',
      steps: [{ number: 1, name: 'Build Docker images', status: 'completed', conclusion: 'success' }],
    };
    const text = [
      'image=rentx-ai-server:latest',
      'registry=local',
      'pushed=false',
      'built=true',
      'image_id=sha256:server',
      'size_bytes=100',
      'image_server=rentx-ai-server:latest',
      'image_ai_service=rentx-ai-ai-service:latest',
      'image_client=rentx-ai-client:latest',
    ].join('\n');
    const { calls } = installMocks({
      artifacts: [{ id: 2, name: 'devflow-image-info', size_in_bytes: 310, expired: false, archive_download_url: 'https://example.test/a', created_at: '2026-12-26T17:32:02Z', expires_at: '2027-01-09T17:32:01Z' }],
      imageFiles: { 'image.txt': Buffer.from(text) },
    });
    github.listRunJobs.mockResolvedValue([validateJob, dockerJob]);

    await pipelineService.syncRun({ id: 1, repository_id: 5, github_run_id: 51977870883, status: 'in_progress' });

    // The artifact itself is stored, so the UI can show it and offer a download.
    const artifactInsert = calls.find((c) => /^INSERT INTO build_artifacts/.test(c.sql));
    expect(artifactInsert).toBeTruthy();
    expect(artifactInsert.params[3]).toBe('devflow-image-info');
    expect(artifactInsert.params[4]).toBe(310);
    expect(artifactInsert.params[5]).toBe(false);

    // All three images from the real artifact become image records.
    const imageInserts = calls.filter((c) => /^INSERT INTO docker_images/.test(c.sql));
    expect(imageInserts.map((c) => c.params[4])).toEqual([
      'rentx-ai-server:latest',
      'rentx-ai-ai-service:latest',
      'rentx-ai-client:latest',
    ]);
    expect(imageInserts[0].params[9]).toBe('not_pushed');
  });

  test('keeps an expired artifact visible but skips its download and creates no image', async () => {
    const dockerJob = {
      id: 55,
      name: 'docker',
      status: 'completed',
      conclusion: 'success',
      steps: [{ number: 1, name: 'Build and push Docker image', status: 'completed', conclusion: 'success' }],
    };
    const { calls } = installMocks({
      artifacts: [{ id: 3, name: 'devflow-image-info', size_in_bytes: 310, expired: true, archive_download_url: 'https://example.test/a', created_at: null, expires_at: null }],
      imageFiles: { 'image.txt': Buffer.from('image=me/app:main-abc\nbuilt=true\n') },
    });
    github.listRunJobs.mockResolvedValue([validateJob, dockerJob]);

    await pipelineService.syncRun({ id: 1, repository_id: 5, github_run_id: 51977870883, status: 'in_progress' });

    expect(github.downloadArtifact).not.toHaveBeenCalled();
    const artifactInsert = calls.find((c) => /^INSERT INTO build_artifacts/.test(c.sql));
    expect(artifactInsert).toBeTruthy();
    expect(artifactInsert.params[5]).toBe(true);
    expect(calls.some((c) => /^INSERT INTO docker_images/.test(c.sql))).toBe(false);
  });

  test('removes artifact records that GitHub no longer lists for the run', async () => {
    const { calls } = installMocks({ artifacts: [] });
    await pipelineService.syncRun({ id: 1, repository_id: 5, github_run_id: 51977870883, status: 'in_progress' });
    const cleanup = calls.find((c) => /^DELETE FROM build_artifacts/.test(c.sql));
    expect(cleanup).toBeTruthy();
  });
});

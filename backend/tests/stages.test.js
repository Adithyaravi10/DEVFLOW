const {
  stageKeyForJob,
  stageKeyForStep,
  deriveStages,
  computeRunTiming,
  parseImageInfo,
  detectBuiltImage,
  summarizeRun,
} = require('../utils/pipelineStages');

function step(number, name, status, conclusion, startedAt, completedAt) {
  return {
    number,
    name,
    status,
    conclusion,
    started_at: startedAt || null,
    completed_at: completedAt || null,
  };
}

// Jobs and steps copied from the real RENTX-AI validation workflow run.
const validationJob = {
  id: 160707305024,
  name: 'validate',
  status: 'completed',
  conclusion: 'success',
  started_at: '2026-12-26T16:49:04Z',
  completed_at: '2026-12-26T16:49:08Z',
  html_url: 'https://github.com/example/app/actions/runs/1/job/1',
  steps: [
    step(1, 'Set up job', 'completed', 'success', '2026-12-26T16:49:04Z', '2026-12-26T16:49:05Z'),
    step(2, 'Checkout repository', 'completed', 'success', '2026-12-26T16:49:05Z', '2026-12-26T16:49:06Z'),
    step(3, 'Validate Docker Compose', 'completed', 'success', '2026-12-26T16:49:06Z', '2026-12-26T16:49:07Z'),
    step(4, 'Display pipeline status', 'completed', 'success', '2026-12-26T16:49:07Z', '2026-12-26T16:49:08Z'),
    step(5, 'Post Checkout repository', 'completed', 'success', '2026-12-26T16:49:08Z', '2026-12-26T16:49:08Z'),
    step(6, 'Complete job', 'completed', 'success', '2026-12-26T16:49:08Z', '2026-12-26T16:49:08Z'),
  ],
};

const fullWorkflowJobs = [
  { id: 1, name: 'checkout', status: 'completed', conclusion: 'success', started_at: '2026-01-01T10:00:00Z', completed_at: '2026-01-01T10:00:10Z', steps: [step(1, 'Checkout repository', 'completed', 'success')] },
  { id: 2, name: 'install', status: 'completed', conclusion: 'success', started_at: '2026-01-01T10:00:11Z', completed_at: '2026-01-01T10:01:11Z', steps: [step(1, 'Install dependencies', 'completed', 'success')] },
  { id: 3, name: 'build', status: 'completed', conclusion: 'success', started_at: '2026-01-01T10:01:12Z', completed_at: '2026-01-01T10:02:12Z', steps: [step(1, 'Build application', 'completed', 'success')] },
  { id: 4, name: 'test', status: 'completed', conclusion: 'success', started_at: '2026-01-01T10:02:13Z', completed_at: '2026-01-01T10:03:13Z', steps: [step(1, 'Run automated tests', 'completed', 'success')] },
  { id: 5, name: 'artifact', status: 'completed', conclusion: 'success', started_at: '2026-01-01T10:03:14Z', completed_at: '2026-01-01T10:04:14Z', steps: [step(1, 'Upload build artifacts', 'completed', 'success')] },
  { id: 6, name: 'docker', status: 'completed', conclusion: 'success', started_at: '2026-01-01T10:04:15Z', completed_at: '2026-01-01T10:05:15Z', steps: [step(1, 'Build and push Docker image', 'completed', 'success')] },
];

describe('stage key mapping for steps and jobs', () => {
  test('maps real workflow step names to canonical stages', () => {
    expect(stageKeyForStep('Checkout repository')).toBe('checkout');
    expect(stageKeyForStep('Install dependencies')).toBe('install');
    expect(stageKeyForStep('Run automated tests')).toBe('test');
    expect(stageKeyForStep('Build application')).toBe('build');
    expect(stageKeyForStep('Upload build artifacts')).toBe('artifact');
    expect(stageKeyForStep('Build and push Docker image')).toBe('docker');
  });

  test('does not map Docker Compose validation or runner steps to image stages', () => {
    expect(stageKeyForStep('Validate Docker Compose')).toBeNull();
    expect(stageKeyForStep('Set up job')).toBeNull();
    expect(stageKeyForStep('Post Checkout repository')).toBeNull();
    expect(stageKeyForStep('Complete job')).toBeNull();
    expect(stageKeyForJob('validate')).toBeNull();
    expect(stageKeyForJob('Validate Docker Compose')).toBeNull();
  });
});

describe('stage derivation from real GitHub Actions jobs and steps', () => {
  test('maps a validation workflow without queued placeholder stages', () => {
    const stages = deriveStages([validationJob]);
    expect(stages.map((s) => s.key)).toEqual(['checkout', 'step-validate-docker-compose', 'step-display-pipeline-status']);

    const checkout = stages.find((s) => s.key === 'checkout');
    expect(checkout.displayName).toBe('Repository Checkout');
    expect(checkout.status).toBe('completed');
    expect(checkout.conclusion).toBe('success');
    expect(checkout.steps.map((s) => s.name)).toEqual(['Checkout repository']);

    const compose = stages.find((s) => s.key === 'step-validate-docker-compose');
    expect(compose.displayName).toBe('Validate Docker Compose');
    expect(compose.conclusion).toBe('success');

    // No stage exists for work that did not run.
    for (const absent of ['install', 'build', 'test', 'artifact', 'docker']) {
      expect(stages.find((s) => s.key === absent)).toBeUndefined();
    }
    expect(stages.every((s) => s.status === 'completed' && s.conclusion === 'success')).toBe(true);
  });

  test('maps a complete CI/CD workflow to the six stages in order', () => {
    const stages = deriveStages(fullWorkflowJobs);
    expect(stages.map((s) => s.key)).toEqual(['checkout', 'install', 'build', 'test', 'artifact', 'docker']);
    expect(stages.map((s) => s.position)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(stages.every((s) => s.status === 'completed' && s.conclusion === 'success')).toBe(true);
    expect(stages[5].displayName).toBe('Docker Image Creation');
  });

  test('keeps failed and skipped steps accurate and never success', () => {
    const jobs = [
      { ...fullWorkflowJobs[0] },
      {
        id: 7,
        name: 'ci',
        status: 'completed',
        conclusion: 'failure',
        started_at: '2026-01-01T10:00:00Z',
        completed_at: '2026-01-01T10:00:30Z',
        steps: [
          step(1, 'Checkout repository', 'completed', 'success'),
          step(2, 'Run tests', 'completed', 'failure'),
          step(3, 'Build application', 'completed', 'skipped'),
        ],
      },
    ];
    const stages = deriveStages(jobs);
    const test = stages.find((s) => s.key === 'test');
    const build = stages.find((s) => s.key === 'build');
    expect(test.status).toBe('completed');
    expect(test.conclusion).toBe('failure');
    expect(build.conclusion).toBe('skipped');
    expect(build.conclusion).not.toBe('success');
  });

  test('keeps a queued job with no steps as a single queued stage', () => {
    const stages = deriveStages([{ id: 99, name: 'validate', status: 'queued', conclusion: null, steps: [] }]);
    expect(stages).toHaveLength(1);
    expect(stages[0].status).toBe('queued');
    expect(stages[0].conclusion).toBeNull();
    expect(stages[0].displayName).toBe('Validate');
  });
});

describe('pipeline timing', () => {
  // Real GitHub run shape: completed_at is missing, updated_at holds the end time.
  const ghRun = {
    status: 'completed',
    conclusion: 'success',
    created_at: '2026-12-26T16:48:57Z',
    run_started_at: '2026-12-26T16:48:57Z',
    updated_at: '2026-12-26T16:49:08Z',
  };

  test('uses updated_at when GitHub omits completed_at', () => {
    const timing = computeRunTiming(ghRun, [validationJob]);
    expect(timing.startedAt).toBe('2026-12-26T16:48:57.000Z');
    expect(timing.completedAt).toBe('2026-12-26T16:49:08.000Z');
    expect(timing.durationMs).toBe(11000);
  });

  test('prefers an explicit completed_at and falls back to job end time', () => {
    expect(computeRunTiming({ ...ghRun, completed_at: '2026-12-26T16:49:03Z' }, []).durationMs).toBe(6000);
    const { completed_at, updated_at, ...noEnd } = ghRun;
    const timing = computeRunTiming(noEnd, [validationJob]);
    expect(timing.completedAt).toBe('2026-12-26T16:49:08.000Z');
    expect(timing.durationMs).toBe(11000);
  });

  test('returns no duration while the run is still active', () => {
    const timing = computeRunTiming({ status: 'in_progress', run_started_at: '2026-12-26T16:48:57Z' }, []);
    expect(timing.completedAt).toBeNull();
    expect(timing.durationMs).toBeNull();
  });
});

describe('Docker image detection', () => {
  const info = parseImageInfo('image=me/app:main-abc\npushed=true\nsize_bytes=1234\n');
  const dockerStage = { key: 'docker', conclusion: 'success', steps: [] };

  test('parses image details from the artifact text', () => {
    expect(info.image).toBe('me/app:main-abc');
    expect(info.images.map((i) => i.name)).toEqual(['me/app:main-abc']);
    expect(parseImageInfo('pushed=false\n')).toBeNull();
    expect(parseImageInfo('')).toBeNull();
  });

  test('parses all three application images from the devflow-image-info artifact', () => {
    const text = [
      'image=rentx-ai-server:latest',
      'registry=local',
      'pushed=false',
      'built=true',
      'image_id=sha256:server',
      'size_bytes=184240060',
      'digest=',
      'image_server=rentx-ai-server:latest',
      'image_ai_service=rentx-ai-ai-service:latest',
      'image_client=rentx-ai-client:latest',
    ].join('\n');
    const parsed = parseImageInfo(text);
    expect(parsed.images.map((i) => i.name)).toEqual([
      'rentx-ai-server:latest',
      'rentx-ai-ai-service:latest',
      'rentx-ai-client:latest',
    ]);
    expect(parsed.images[0].image_id).toBe('sha256:server');
    expect(parsed.images[0].size_bytes).toBe('184240060');
    expect(parsed.images[1].registry).toBe('local');
  });

  test('detects an image only when a build succeeded', () => {
    expect(detectBuiltImage({ info, stages: [dockerStage] })).toBe(true);
    expect(detectBuiltImage({ info: { ...info, built: 'false' }, stages: [dockerStage] })).toBe(false);
    expect(detectBuiltImage({ info, stages: [{ key: 'docker', conclusion: 'failure' }] })).toBe(false);
    expect(detectBuiltImage({ info: null, stages: [dockerStage] })).toBe(false);
  });

  test('detects an image from a successful Docker build step in an unmapped job', () => {
    const stages = deriveStages([
      {
        id: 10,
        name: 'ship',
        status: 'completed',
        conclusion: 'success',
        steps: [step(1, 'Build and push Docker image', 'completed', 'success')],
      },
    ]);
    expect(stages[0].key).toBe('docker');
    expect(detectBuiltImage({ info, stages })).toBe(true);
  });
});

describe('dynamic pipeline summary', () => {
  test('describes only the stages that ran for a validation workflow', () => {
    const stages = deriveStages([validationJob]);
    const summary = summarizeRun({ status: 'completed', conclusion: 'success', stages, images: [], artifacts: [] });
    expect(summary).toContain('Repository Checkout');
    expect(summary).toContain('Validate Docker Compose');
    expect(summary).toContain('No Docker image was built');
    expect(summary).not.toMatch(/Dependency Installation|Application Build|Automated Testing|Artifact Generation|Docker Image Creation/);
    expect(summary).not.toMatch(/tests? passed/i);
  });

  test('mentions the Docker image only when an image record exists', () => {
    const stages = deriveStages(fullWorkflowJobs);
    const summary = summarizeRun({
      status: 'completed',
      conclusion: 'success',
      stages,
      images: [{ full_name: 'me/app:main-abc' }],
      artifacts: [{ name: 'build-output' }],
    });
    expect(summary).toContain('Docker image me/app:main-abc was built');
    expect(summary).toContain('Artifacts uploaded: 1');
  });

  test('reports the failed stage without marking later stages successful', () => {
    const stages = [
      { stage_key: 'checkout', display_name: 'Repository Checkout', status: 'completed', conclusion: 'success' },
      { stage_key: 'test', display_name: 'Automated Testing', status: 'completed', conclusion: 'failure' },
    ];
    const summary = summarizeRun({ status: 'completed', conclusion: 'failure', stages });
    expect(summary).toContain('Failed at Automated Testing');
    expect(summary).toContain('Passed: Repository Checkout');
    expect(summary).not.toContain('Docker image');
  });

  test('waits for GitHub when no jobs have been reported yet', () => {
    expect(summarizeRun({ status: 'queued', stages: [] })).toContain('Waiting for GitHub Actions');
  });
});

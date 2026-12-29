const { stageKeyForJob, extractFailureExcerpt } = require('../services/pipelineService');
const { extractDigest } = require('../services/dockerService');

describe('pipeline stage mapping', () => {
  test('maps the six DevFlow stage names', () => {
    expect(stageKeyForJob('checkout')).toBe('checkout');
    expect(stageKeyForJob('install')).toBe('install');
    expect(stageKeyForJob('build')).toBe('build');
    expect(stageKeyForJob('test')).toBe('test');
    expect(stageKeyForJob('artifact')).toBe('artifact');
    expect(stageKeyForJob('docker')).toBe('docker');
  });

  test('maps descriptive GitHub Actions job names', () => {
    expect(stageKeyForJob('Install dependencies')).toBe('install');
    expect(stageKeyForJob('Run tests')).toBe('test');
    expect(stageKeyForJob('Build Docker image')).toBe('docker'); // docker is checked before build
    expect(stageKeyForJob('Upload artifacts')).toBe('artifact');
    expect(stageKeyForJob('Application build')).toBe('build');
  });

  test('returns null for unrelated jobs', () => {
    expect(stageKeyForJob('deploy-preview')).toBeNull();
    expect(stageKeyForJob('')).toBeNull();
  });
});

describe('failure and digest extraction', () => {
  test('extracts the lines around the first error from a log', () => {
    const log = [
      '2026-01-01T10:00:00.000Z npm WARN config production',
      '2026-01-01T10:00:01.000Z > jest',
      '2026-01-01T10:00:02.000Z setup line 1',
      '2026-01-01T10:00:02.100Z setup line 2',
      '2026-01-01T10:00:02.200Z setup line 3',
      '2026-01-01T10:00:02.300Z setup line 4',
      '2026-01-01T10:00:02.400Z setup line 5',
      '2026-01-01T10:00:02.500Z setup line 6',
      '2026-01-01T10:00:02.600Z setup line 7',
      '2026-01-01T10:00:03.000Z FAIL src/app.test.js',
      '2026-01-01T10:00:03.100Z   ● adds two numbers',
      '2026-01-01T10:00:04.000Z     Expected: 3 Received: 4',
      '2026-01-01T10:00:05.000Z ##[error]Process completed with exit code 1.',
    ].join('\n');
    const excerpt = extractFailureExcerpt(log);
    expect(excerpt).toContain('FAIL src/app.test.js');
    expect(excerpt).toContain('Expected: 3 Received: 4');
    expect(excerpt).not.toContain('npm WARN');
  });

  test('returns null for an empty log', () => {
    expect(extractFailureExcerpt('')).toBeNull();
  });

  test('extracts a Docker digest from push output', () => {
    const logs = 'latest: digest: sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa size: 1234';
    expect(extractDigest(logs)).toBe(`sha256:${'a'.repeat(64)}`);
    expect(extractDigest('nothing here')).toBeNull();
  });
});

const {
  workflowFileName,
  isDevflowWorkflowPath,
  supportsWorkflowDispatch,
  selectDevflowWorkflow,
} = require('../utils/workflow');
const { inspectProject } = require('../services/analysisService');

describe('DevFlow workflow path recognition', () => {
  test('accepts devflow.yml, devflow.yaml and the generated template names', () => {
    expect(isDevflowWorkflowPath('.github/workflows/devflow.yml')).toBe(true);
    expect(isDevflowWorkflowPath('.github/workflows/devflow.yaml')).toBe(true);
    expect(isDevflowWorkflowPath('.github/workflows/devflow-pipeline.yml')).toBe(true);
    expect(isDevflowWorkflowPath('.github/workflows/devflow-pipeline.yaml')).toBe(true);
    expect(isDevflowWorkflowPath('.github/workflows/DevFlow.YML')).toBe(true);
  });

  test('rejects other workflow files and nested paths', () => {
    expect(isDevflowWorkflowPath('.github/workflows/ci.yml')).toBe(false);
    expect(isDevflowWorkflowPath('.github/workflows/deploy.yaml')).toBe(false);
    expect(isDevflowWorkflowPath('.github/workflows/nested/devflow.yml')).toBe(false);
    expect(isDevflowWorkflowPath('devflow.yml')).toBe(false);
  });

  test('returns the file name used for the GitHub workflow_id', () => {
    expect(workflowFileName('.github/workflows/devflow.yml')).toBe('devflow.yml');
    expect(workflowFileName('.github/workflows/devflow-pipeline.yaml')).toBe('devflow-pipeline.yaml');
    expect(workflowFileName('devflow.yml')).toBe('devflow.yml');
  });
});

describe('workflow_dispatch validation', () => {
  test('accepts a block trigger', () => {
    const yaml = ['name: DevFlow CI/CD', '', 'on:', '  push:', '    branches: [main]', '  workflow_dispatch:', '', 'jobs: {}'].join('\n');
    expect(supportsWorkflowDispatch(yaml)).toBe(true);
  });

  test('accepts inline and list forms', () => {
    expect(supportsWorkflowDispatch('on: workflow_dispatch\njobs: {}')).toBe(true);
    expect(supportsWorkflowDispatch('on: [push, workflow_dispatch]\njobs: {}')).toBe(true);
    expect(supportsWorkflowDispatch('"on":\n  workflow_dispatch: {}\njobs: {}')).toBe(true);
    expect(supportsWorkflowDispatch("on:\n  - push\n  - workflow_dispatch\n")).toBe(true);
    expect(supportsWorkflowDispatch('on: { push: {}, workflow_dispatch: {} }\n')).toBe(true);
  });

  test('rejects workflows without workflow_dispatch', () => {
    expect(supportsWorkflowDispatch('name: CI\non:\n  push:\n    branches: [main]\n')).toBe(false);
    expect(supportsWorkflowDispatch('name: CI\non: push\n')).toBe(false);
    expect(supportsWorkflowDispatch('name: CI\non:\n  push:\n    branches: [workflow_dispatch]\n')).toBe(false);
    expect(supportsWorkflowDispatch('name: CI\n# on:\n#   workflow_dispatch:\n')).toBe(false);
    expect(supportsWorkflowDispatch('')).toBe(false);
  });

  test('handles CRLF line endings and a quoted "on" key', () => {
    const yaml = 'name: DevFlow\r\n"on":\r\n  workflow_dispatch:\r\njobs: {}\r\n';
    expect(supportsWorkflowDispatch(yaml)).toBe(true);
  });
});

describe('DevFlow workflow selection', () => {
  const manualYaml = 'name: DevFlow CI/CD\n\non:\n  push:\n    branches: [main]\n  workflow_dispatch:\n\njobs:\n  validate:\n    runs-on: ubuntu-latest\n';
  const generatedYaml = '# devflow-pipeline\nname: DevFlow Pipeline\non:\n  workflow_dispatch:\njobs: {}\n';

  test('recognizes a manually added devflow.yml without the marker', () => {
    const { workflow, problem } = selectDevflowWorkflow([{ path: '.github/workflows/devflow.yml', content: manualYaml }]);
    expect(problem).toBeNull();
    expect(workflow).toMatchObject({
      file: '.github/workflows/devflow.yml',
      fileName: 'devflow.yml',
      name: 'DevFlow CI/CD',
      hasWorkflowDispatch: true,
      source: 'filename',
    });
  });

  test('recognizes devflow.yaml', () => {
    const { workflow } = selectDevflowWorkflow([{ path: '.github/workflows/devflow.yaml', content: manualYaml }]);
    expect(workflow.file).toBe('.github/workflows/devflow.yaml');
    expect(workflow.fileName).toBe('devflow.yaml');
  });

  test('recognizes a DevFlow-generated workflow by its marker, even with another file name', () => {
    const { workflow } = selectDevflowWorkflow([{ path: '.github/workflows/pipeline.yml', content: generatedYaml }]);
    expect(workflow).toMatchObject({ file: '.github/workflows/pipeline.yml', name: 'DevFlow Pipeline', source: 'marker' });
  });

  test('rejects a devflow.yml that does not support workflow_dispatch', () => {
    const noDispatch = 'name: DevFlow CI\non:\n  push:\n    branches: [main]\njobs: {}';
    const { workflow, problem } = selectDevflowWorkflow([{ path: '.github/workflows/devflow.yml', content: noDispatch }]);
    expect(workflow).toBeNull();
    expect(problem).toMatch(/workflow_dispatch/);
  });

  test('ignores unrelated workflows', () => {
    const { workflow, problem } = selectDevflowWorkflow([
      { path: '.github/workflows/ci.yml', content: 'name: CI\non: [push, workflow_dispatch]\njobs: {}' },
      { path: 'README.md', content: 'devflow-pipeline' },
    ]);
    expect(workflow).toBeNull();
    expect(problem).toBeNull();
  });

  test('prefers devflow.yml when several valid files exist', () => {
    const { workflow } = selectDevflowWorkflow([
      { path: '.github/workflows/devflow-pipeline.yml', content: generatedYaml },
      { path: '.github/workflows/devflow.yml', content: manualYaml },
    ]);
    expect(workflow.file).toBe('.github/workflows/devflow.yml');
  });
});

describe('repository analysis uses workflow validation', () => {
  test('exposes the workflow path when valid and a problem when dispatch is missing', () => {
    const valid = inspectProject({
      files: ['package.json'],
      packages: [{ path: 'package.json', json: { name: 'app', dependencies: { express: '^5.0.0' } } }],
      workflowFiles: ['.github/workflows/devflow.yml'],
      devflowWorkflow: { file: '.github/workflows/devflow.yml', path: '.github/workflows/devflow.yml', name: 'DevFlow CI/CD' },
    });
    expect(valid.hasDevflowWorkflow).toBe(true);
    expect(valid.devflowWorkflow.file).toBe('.github/workflows/devflow.yml');
    expect(valid.devflowWorkflowProblem).toBeNull();

    const invalid = inspectProject({
      files: ['package.json'],
      packages: [{ path: 'package.json', json: { name: 'app', dependencies: { express: '^5.0.0' } } }],
      workflowFiles: ['.github/workflows/devflow.yml'],
      devflowWorkflowProblem: 'Workflow file .github/workflows/devflow.yml does not define the workflow_dispatch trigger.',
    });
    expect(invalid.hasDevflowWorkflow).toBe(false);
    expect(invalid.devflowWorkflowProblem).toMatch(/workflow_dispatch/);
  });
});

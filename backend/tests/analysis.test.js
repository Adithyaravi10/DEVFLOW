const { inspectProject } = require('../services/analysisService');

const workflow = { file: 'devflow-pipeline', path: '.github/workflows/devflow-pipeline.yml', name: 'DevFlow Pipeline', workflowId: 1 };

describe('repository structure analysis', () => {
  test('detects a Node.js API project', () => {
    const result = inspectProject({
      files: ['package.json', 'package-lock.json', 'src/index.js', 'Dockerfile'],
      packages: [
        {
          path: 'package.json',
          json: {
            name: 'api',
            scripts: { start: 'node src/index.js', test: 'jest', build: 'tsc' },
            dependencies: { express: '^5.0.0', pg: '^8.0.0' },
            devDependencies: { jest: '^30.0.0' },
          },
        },
      ],
      dockerfileContent: 'FROM node:20-alpine\nEXPOSE 8080\nCMD ["npm","start"]',
      workflowFiles: ['.github/workflows/devflow-pipeline.yml'],
      devflowWorkflow: workflow,
      branch: 'main',
    });

    expect(result.projectKind).toBe('Node.js');
    expect(result.supported).toBe(true);
    expect(result.packageManager).toBe('npm');
    expect(result.hasTestScript).toBe(true);
    expect(result.hasBuildScript).toBe(true);
    expect(result.hasDockerfile).toBe(true);
    expect(result.dockerfilePath).toBe('Dockerfile');
    expect(result.appPort).toBe(8080);
    expect(result.hasDevflowWorkflow).toBe(true);
    expect(result.dependencies).toEqual(expect.arrayContaining(['express', 'pg', 'jest']));
  });

  test('detects a React project and uses the Vite port when no Dockerfile exists', () => {
    const result = inspectProject({
      files: ['package.json', 'vite.config.js', 'src/main.jsx', '.github/workflows/ci.yml'],
      packages: [
        {
          path: 'package.json',
          json: {
            name: 'web',
            scripts: { dev: 'vite', build: 'vite build', test: 'vitest' },
            dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0' },
            devDependencies: { vite: '^7.0.0' },
          },
        },
      ],
      workflowFiles: ['.github/workflows/ci.yml'],
    });

    expect(result.projectKind).toBe('React');
    expect(result.hasDockerfile).toBe(false);
    expect(result.appPort).toBe(5173);
    expect(result.hasDevflowWorkflow).toBe(false);
  });

  test('detects a Node.js + React project', () => {
    const result = inspectProject({
      files: ['package.json', 'server/package.json', 'client/package.json'],
      packages: [
        { path: 'server/package.json', json: { name: 'server', dependencies: { express: '^5.0.0' }, scripts: { start: 'node index.js' } } },
        { path: 'client/package.json', json: { name: 'client', dependencies: { react: '^19.0.0' }, scripts: { build: 'vite build' } } },
      ],
    });
    expect(result.projectKind).toBe('Node.js + React');
    expect(result.dependencies).toEqual(expect.arrayContaining(['express', 'react']));
  });

  test('detects a Dockerfile-only project', () => {
    const result = inspectProject({
      files: ['Dockerfile', 'docker-compose.yml', 'README.md'],
      dockerfileContent: 'FROM nginx:alpine\nEXPOSE 80',
    });
    expect(result.projectKind).toBe('Dockerfile project');
    expect(result.supported).toBe(true);
    expect(result.hasDockerCompose).toBe(true);
    expect(result.appPort).toBe(80);
  });

  test('marks a repository without package.json or Dockerfile as unsupported', () => {
    const result = inspectProject({ files: ['README.md', 'notes.txt'] });
    expect(result.projectKind).toBe('Unknown');
    expect(result.supported).toBe(false);
  });
});

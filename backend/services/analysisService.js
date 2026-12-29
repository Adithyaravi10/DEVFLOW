const github = require('./githubService');

const SUPPORTED_KINDS = ['Node.js', 'React', 'Node.js + React', 'Dockerfile project'];

/** Pure project inspection so it can be unit-tested without GitHub. */
function inspectProject({ files = [], packages = [], dockerfileContent = null, workflowFiles = [], devflowWorkflow = null, devflowWorkflowProblem = null, branch }) {
  const paths = files.map((f) => (typeof f === 'string' ? f : f.path)).filter(Boolean);
  const hasPackageJson = packages.length > 0;
  const mainPkgPath = packages.find((p) => p.path === 'package.json') || packages[0] || null;
  const mainPkg = (mainPkgPath && mainPkgPath.json) || {};

  const dependencies = { ...(mainPkg.dependencies || {}) };
  const devDependencies = { ...(mainPkg.devDependencies || {}) };
  for (const extra of packages) {
    if (extra === mainPkgPath) continue;
    Object.assign(dependencies, extra.json.dependencies || {});
    Object.assign(devDependencies, extra.json.devDependencies || {});
  }
  const allDeps = { ...dependencies, ...devDependencies };
  const depNames = Object.keys(allDeps);

  const hasReact = Boolean(allDeps.react || allDeps['react-dom'] || allDeps['next'] || allDeps['gatsby']);
  const hasServerFramework = depNames.some((d) =>
    ['express', 'fastify', 'koa', '@nestjs/core', 'hapi', '@hapi/hapi', 'restify'].includes(d)
  );
  const scripts = {
    build: mainPkg.scripts && mainPkg.scripts.build ? mainPkg.scripts.build : null,
    test: mainPkg.scripts && mainPkg.scripts.test ? mainPkg.scripts.test : null,
    start: mainPkg.scripts && mainPkg.scripts.start ? mainPkg.scripts.start : null,
    lint: mainPkg.scripts && mainPkg.scripts.lint ? mainPkg.scripts.lint : null,
    dev: mainPkg.scripts && mainPkg.scripts.dev ? mainPkg.scripts.dev : null,
  };

  let projectKind = 'Unknown';
  if (hasPackageJson) {
    if (hasReact && (hasServerFramework || packages.length > 1)) projectKind = 'Node.js + React';
    else if (hasReact) projectKind = 'React';
    else projectKind = 'Node.js';
  } else if (dockerfileContent) {
    projectKind = 'Dockerfile project';
  }

  let packageManager = null;
  if (paths.includes('pnpm-lock.yaml')) packageManager = 'pnpm';
  else if (paths.includes('yarn.lock')) packageManager = 'yarn';
  else if (paths.includes('package-lock.json')) packageManager = 'npm';
  else if (hasPackageJson) packageManager = 'npm';

  let existingDockerfile = null;
  const dockerCandidates = paths.filter((p) => /(^|\/)(dockerfile|dockerfile\.[a-z0-9._-]+)$/i.test(p) || /(^|\/)dockerfile$/i.test(p));
  existingDockerfile = dockerCandidates.find((p) => /^dockerfile$/i.test(p)) || dockerCandidates[0] || null;

  let exposedPort = null;
  if (dockerfileContent) {
    const match = dockerfileContent.match(/^\s*EXPOSE\s+(\d{2,5})/im);
    if (match) exposedPort = Number(match[1]);
  }
  // Vite and CRA dev/preview servers default to 5173 / 3000; production Node apps usually listen on PORT or 3000.
  const appPort = exposedPort || (allDeps.vite ? 5173 : 3000);

  const topLevel = Array.from(new Set(paths.filter((p) => !p.includes('/')).map((p) => p))).sort();
  const structure = paths
    .filter((p) => p.split('/').length <= 3)
    .slice(0, 80)
    .sort();

  return {
    projectKind,
    supported: SUPPORTED_KINDS.includes(projectKind),
    hasPackageJson,
    packageJsonPaths: packages.map((p) => p.path),
    packageName: mainPkg.name || null,
    packageManager,
    scripts,
    hasBuildScript: Boolean(scripts.build),
    hasTestScript: Boolean(scripts.test),
    dependencies: depNames.sort(),
    dependencyCount: depNames.length,
    hasDockerfile: Boolean(existingDockerfile),
    dockerfilePath: existingDockerfile,
    hasDockerCompose: paths.some((p) => /^(docker-)?compose\.ya?ml$/i.test(p)),
    workflows: workflowFiles,
    devflowWorkflow: devflowWorkflow || null,
    hasDevflowWorkflow: Boolean(devflowWorkflow),
    devflowWorkflowProblem: devflowWorkflow ? null : devflowWorkflowProblem || null,
    appPort,
    branch: branch || null,
    topLevel,
    structure,
    analyzedAt: new Date().toISOString(),
  };
}

function parseJsonSafe(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Fetch repository data from GitHub and produce the analysis summary.
 * Read-only: nothing is written to the repository.
 */
async function analyzeRepository({ owner, repo, branch, repoData = null }) {
  const data = repoData || (await github.getRepository(owner, repo));
  const ref = branch || data.default_branch;
  const tree = await github.getTree(owner, repo, ref);
  const files = tree.map((t) => ({ path: t.path, type: t.type, size: t.size }));

  const packagePaths = files
    .filter((f) => f.type === 'blob' && /(^|\/)package\.json$/.test(f.path) && f.path.split('/').length <= 3)
    .map((f) => f.path)
    .slice(0, 4);

  const packages = [];
  for (const pkgPath of packagePaths) {
    const file = await github.getFileContent(owner, repo, pkgPath, ref);
    const json = file ? parseJsonSafe(file.content) : null;
    if (json) packages.push({ path: pkgPath, json });
  }

  const hasRootDockerfile = files.find((f) => /^dockerfile$/i.test(f.path));
  const anyDockerfile = files.find((f) => /(^|\/)(dockerfile|dockerfile\.[a-z0-9._-]+)$/i.test(f.path));
  const dockerfilePath = hasRootDockerfile ? hasRootDockerfile.path : anyDockerfile ? anyDockerfile.path : null;
  const dockerfileContent = dockerfilePath ? (await github.getFileContent(owner, repo, dockerfilePath, ref))?.content || null : null;

  const workflowFiles = files
    .filter((f) => /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(f.path))
    .map((f) => f.path);

  // Detect the workflow on the analyzed branch; pipeline dispatch uses this same branch.
  let devflowWorkflow = null;
  let devflowWorkflowProblem = null;
  try {
    const detected = await github.inspectDevflowWorkflow(owner, repo, ref, workflowFiles);
    devflowWorkflow = detected.workflow;
    devflowWorkflowProblem = detected.problem;
  } catch {
    devflowWorkflow = null;
    devflowWorkflowProblem = null;
  }

  const analysis = inspectProject({
    files,
    packages,
    dockerfileContent,
    workflowFiles,
    devflowWorkflow,
    devflowWorkflowProblem,
    branch: ref,
  });
  analysis.analyzedAt = new Date().toISOString();
  return analysis;
}

module.exports = { inspectProject, analyzeRepository, SUPPORTED_KINDS };

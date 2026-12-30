const fs = require('fs');
const path = require('path');
const repositoryService = require('../services/repositoryService');
const pipelineService = require('../services/pipelineService');

async function connect(req, res) {
  const repository = await repositoryService.connectRepository(req.body.url);
  res.status(201).json({ repository });
}

async function list(req, res) {
  const repositories = await repositoryService.listRepositories();
  if (req.isAdmin) return res.json({ repositories });
  const safe = repositories.map((r) => {
    const { deploymentUrl, ...rest } = r;
    return { ...rest, deploymentUrl: null };
  });
  return res.json({ repositories: safe });
}

function publicRepository(repo) {
  if (!repo) return repo;
  const safe = { ...repo };
  delete safe.analysis;
  safe.recentRuns = (repo.recentRuns || []).map((run) => {
    const { failure_reason, logs_fetched, ...rest } = run;
    return rest;
  });
  safe.deployments = (repo.deployments || []).map((d) => {
    const { logs, error_message, env_encrypted, compose_config, ...rest } = d;
    return { ...rest, url: null, image_ref: d.kind === 'project' ? null : d.image_ref };
  });
  safe.images = (repo.images || []).map((img) => {
    const { logs, ...rest } = img;
    return rest;
  });
  safe.artifacts = [];
  if (safe.latestHealth) {
    const { error, ...health } = safe.latestHealth;
    safe.latestHealth = health;
  }
  return safe;
}

async function get(req, res) {
  const id = Number(res.locals.params.id);
  try {
    await pipelineService.refreshStaleActiveRuns({ repositoryId: id, limit: 5 });
  } catch {
    // Keep cached data if GitHub is temporarily unavailable.
  }
  const repository = await repositoryService.getRepository(id);
  res.json({ repository: req.isAdmin ? repository : publicRepository(repository) });
}

async function branches(req, res) {
  const id = Number(res.locals.params.id);
  res.json(await repositoryService.getBranches(id));
}

async function selectBranch(req, res) {
  const id = Number(res.locals.params.id);
  const repository = await repositoryService.selectBranch(id, req.body.branch);
  res.json({ repository });
}

async function reanalyze(req, res) {
  const id = Number(res.locals.params.id);
  res.json({ repository: await repositoryService.reanalyze(id) });
}

async function disconnect(req, res) {
  const id = Number(res.locals.params.id);
  res.json(await repositoryService.disconnectRepository(id));
}

/** Serve the workflow template that users add to their own repositories. */
async function workflowTemplate(_req, res) {
  const file = path.join(__dirname, '..', '..', 'docs', 'workflow-template.yml');
  if (!fs.existsSync(file)) {
    return res.status(404).json({ error: { message: 'Workflow template not found' } });
  }
  const content = fs.readFileSync(file, 'utf8');
  res.json({ fileName: 'devflow-pipeline.yml', path: '.github/workflows/devflow-pipeline.yml', content });
}

module.exports = { connect, list, get, branches, selectBranch, reanalyze, disconnect, workflowTemplate };

const deploymentService = require('../services/deploymentService');
const projectDeployService = require('../services/projectDeployService');
const monitoringService = require('../services/monitoringService');
const { query } = require('../database/pool');
const { notFound } = require('../utils/errors');

async function list(req, res) {
  const { repositoryId, status, limit } = res.locals.query;
  try {
    const renderAutoDeploy = require('../services/renderAutoDeployService');
    await renderAutoDeploy.refreshRenderDeployments({ limit: 10 });
  } catch {
    // ignore
  }
  const deployments = await deploymentService.listDeployments({ repositoryId, status, limit });
  res.json({ deployments, docker: await projectDeployService.getRuntimeDockerStatus() });
}

async function get(req, res) {
  const deployment = await deploymentService.getDeployment(Number(res.locals.params.id));
  res.json({ deployment });
}

async function create(req, res) {
  const deployment = await deploymentService.deploy({
    repositoryId: req.body.repositoryId,
    imageId: req.body.imageId,
    hostPort: req.body.hostPort,
    appPort: req.body.appPort,
    healthPath: req.body.healthPath || '/',
  });
  // Run the first health check right after a successful deployment.
  try {
    await monitoringService.checkDeployment(deployment);
  } catch {
    // Health check failures are stored, not thrown.
  }
  res.status(201).json({ deployment: await deploymentService.getDeployment(deployment.id) });
}

async function stop(req, res) {
  const deployment = await deploymentService.stopDeployment(Number(res.locals.params.id));
  res.json({ deployment });
}

async function rollback(req, res) {
  const deployment = await deploymentService.rollback(Number(res.locals.params.id));
  res.json({ deployment });
}

async function logs(req, res) {
  const id = Number(res.locals.params.id);
  const { rows } = await query('SELECT id, logs FROM deployments WHERE id = $1', [id]);
  if (!rows[0]) throw notFound('Deployment not found');
  res.json({ id, logs: rows[0].logs || '' });
}

function parsePortOverrides(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

async function projectPlan(req, res) {
  const commitSha = res.locals.query && res.locals.query.commitSha ? res.locals.query.commitSha : null;
  const rawOverrides = res.locals.query && res.locals.query.portOverrides ? res.locals.query.portOverrides : null;
  const data = await projectDeployService.getProjectPlan(Number(res.locals.params.id), {
    commitSha,
    portOverrides: parsePortOverrides(rawOverrides),
  });
  res.json(data);
}

async function saveProjectEnv(req, res) {
  const data = await projectDeployService.saveProjectEnv(Number(res.locals.params.id), req.body.values);
  res.json(data);
}

async function deployProject(req, res) {
  const deployment = await projectDeployService.deployProject({
    repositoryId: Number(res.locals.params.id),
    branch: req.body.branch,
    commitSha: req.body.commitSha,
    values: req.body.values || {},
    portOverrides: req.body.portOverrides || {},
  });
  try {
    await monitoringService.checkDeployment(deployment);
  } catch {
    // Health check failures are stored, not thrown.
  }
  res.status(201).json({ deployment: await deploymentService.getDeployment(deployment.id) });
}

async function restart(req, res) {
  const deployment = await projectDeployService.restartDeployment(Number(res.locals.params.id));
  res.json({ deployment });
}

async function redeploy(req, res) {
  const deployment = await projectDeployService.redeployDeployment(Number(res.locals.params.id));
  try {
    await monitoringService.checkDeployment(deployment);
  } catch {
    // Health check failures are stored, not thrown.
  }
  res.status(201).json({ deployment });
}

module.exports = { list, get, create, stop, rollback, logs, projectPlan, saveProjectEnv, deployProject, restart, redeploy };

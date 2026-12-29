const deploymentService = require('../services/deploymentService');
const docker = require('../services/dockerService');
const { badRequest } = require('../utils/errors');

async function list(_req, res) {
  res.json(await deploymentService.listContainers());
}

async function refresh(_req, res) {
  await deploymentService.refreshContainers();
  res.json(await deploymentService.listContainers());
}

async function action(req, res) {
  const id = String(res.locals.params.id);
  const map = { start: 'start', stop: 'stop', restart: 'restart' };
  const command = map[res.locals.params.action];
  if (!command) throw badRequest('Unsupported container action');
  await docker.containerAction(id, command);
  await deploymentService.refreshContainers();
  res.json(await deploymentService.listContainers());
}

async function logs(req, res) {
  const id = String(res.locals.params.id);
  const tail = Number(res.locals.query.tail) || 200;
  const text = await docker.containerLogs(id, tail);
  res.json({ containerId: id, logs: text });
}

module.exports = { list, refresh, action, logs };

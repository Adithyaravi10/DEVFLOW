const renderService = require('../services/renderService');
const { badRequest } = require('../utils/errors');

async function createService(req, res) {
  const name = String(req.body.name || '').trim();
  const image = String(req.body.image || '').trim();
  if (!name) throw badRequest('Service name is required.');
  if (!image) throw badRequest('Docker image is required.');

  const result = await renderService.createWebService({
    name,
    image,
    plan: 'free',
    region: req.body.region,
    healthCheckPath: req.body.healthCheckPath || '/',
    startCommand: req.body.startCommand,
    envVars: req.body.envVars,
  });
  res.status(201).json(result);
}

async function deploy(req, res) {
  const serviceId = String(req.params.id || req.body.serviceId || '').trim();
  if (!serviceId) throw badRequest('Service id is required.');
  const result = await renderService.triggerDeploy(serviceId, {
    imageUrl: req.body.imageUrl || req.body.image,
    clearCache: req.body.clearCache,
    deployMode: req.body.deployMode,
  });
  res.status(201).json(result);
}

async function getService(req, res) {
  const result = await renderService.getService(req.params.id);
  res.json(result);
}

async function listDeploys(req, res) {
  const result = await renderService.listDeploys(req.params.id, { limit: req.query.limit });
  res.json(result);
}

async function getDeploy(req, res) {
  const result = await renderService.getDeploy(req.params.id, req.params.deployId);
  res.json(result);
}

async function getLogs(req, res) {
  const result = await renderService.listLogs({ resourceId: req.params.id, limit: req.query.limit });
  res.json(result);
}

async function deleteService(req, res) {
  const result = await renderService.deleteService(req.params.id);
  res.json(result);
}

module.exports = {
  createService,
  deploy,
  getService,
  listDeploys,
  getDeploy,
  getLogs,
  deleteService,
};

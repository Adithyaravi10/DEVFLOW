const composeSimulationService = require('../services/composeSimulationService');

async function plan(req, res) {
  const repositoryId = Number(res.locals.params.id);
  const branch = res.locals.query && res.locals.query.branch ? res.locals.query.branch : null;
  const plan = await composeSimulationService.getComposePlan({ repositoryId, branch });
  res.json({ plan });
}

async function list(req, res) {
  const repositoryId = res.locals.query && res.locals.query.repositoryId ? Number(res.locals.query.repositoryId) : null;
  const limit = res.locals.query && res.locals.query.limit ? Number(res.locals.query.limit) : 30;
  const simulations = await composeSimulationService.listSimulations({ repositoryId, limit });
  res.json({ simulations });
}

async function start(req, res) {
  const repositoryId = Number(res.locals.params.id);
  const branch = req.body && req.body.branch ? req.body.branch : null;
  const simulation = await composeSimulationService.startSimulation({ repositoryId, branch });
  res.status(201).json({ simulation });
}

async function get(req, res) {
  const simulation = await composeSimulationService.getSimulation(Number(res.locals.params.id));
  res.json({ simulation });
}

async function stop(req, res) {
  const simulation = await composeSimulationService.stopSimulation(Number(res.locals.params.id));
  res.json({ simulation });
}

async function restart(req, res) {
  const simulation = await composeSimulationService.restartSimulation(Number(res.locals.params.id));
  res.json({ simulation });
}

async function logs(req, res) {
  const data = await composeSimulationService.getSimulationLogs(Number(res.locals.params.id));
  res.json(data);
}

async function service(req, res) {
  const data = await composeSimulationService.getSimulationService(
    Number(res.locals.params.id),
    res.locals.params.name
  );
  res.json(data);
}

module.exports = { plan, list, start, get, stop, restart, logs, service };

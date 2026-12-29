const { query } = require('../database/pool');
const monitoringService = require('../services/monitoringService');
const { notFound } = require('../utils/errors');

async function overview(req, res) {
  const { repositoryId } = res.locals.query;
  res.json(await monitoringService.getMonitoringOverview({ repositoryId }));
}

async function checkOne(req, res) {
  const id = Number(res.locals.params.id);
  const { rows } = await query('SELECT * FROM deployments WHERE id = $1', [id]);
  if (!rows[0]) throw notFound('Deployment not found');
  const check = await monitoringService.checkDeployment(rows[0]);
  res.json({ check, overview: await monitoringService.getMonitoringOverview({}) });
}

async function checkAll(req, res) {
  const count = await monitoringService.checkAllActiveDeployments();
  res.json({ checked: count, overview: await monitoringService.getMonitoringOverview({}) });
}

module.exports = { overview, checkOne, checkAll };

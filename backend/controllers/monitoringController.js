const { query } = require('../database/pool');
const monitoringService = require('../services/monitoringService');
const { notFound } = require('../utils/errors');

function publicOverview(overview) {
  if (!overview) return overview;
  return {
    docker: overview.docker,
    counts: overview.counts,
    checkedAt: overview.checkedAt,
    applications: (overview.applications || []).map((app) => ({
      deploymentId: app.deploymentId,
      repositoryId: app.repositoryId,
      repository: app.repository,
      version: app.version,
      status: app.status,
      health: app.health,
      httpStatus: app.httpStatus,
      responseTimeMs: app.responseTimeMs,
      checkedAt: app.checkedAt,
      uptimePercent: app.uptimePercent,
      history: (app.history || []).map((h) => ({
        status: h.status,
        http_status: h.http_status,
        response_time_ms: h.response_time_ms,
        checked_at: h.checked_at,
      })),
      containers: (app.containers || []).map((c) => ({
        id: c.id,
        container_name: c.container_name,
        role: c.role,
        status: c.status,
        health: c.health,
      })),
    })),
    containers: (overview.containers || []).map((c) => ({
      containerId: c.containerId,
      name: c.name,
      role: c.role,
      status: c.status,
      health: c.health,
    })),
  };
}

async function overview(req, res) {
  const { repositoryId } = res.locals.query;
  const data = await monitoringService.getMonitoringOverview({ repositoryId });
  res.json(req.isAdmin ? data : publicOverview(data));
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
  try {
    const renderAutoDeploy = require('../services/renderAutoDeployService');
    await renderAutoDeploy.refreshRenderDeployments({ limit: 10 });
  } catch {
    // ignore
  }
  res.json({ checked: count, overview: await monitoringService.getMonitoringOverview({}) });
}

module.exports = { overview, checkOne, checkAll };

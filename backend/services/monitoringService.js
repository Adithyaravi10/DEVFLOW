const axios = require('axios');
const { query } = require('../database/pool');
const docker = require('./dockerService');
const { emit } = require('./realtime');
const { AppError } = require('../utils/errors');
const { isHosted } = require('../utils/runtime');

const HEALTH_TIMEOUT_MS = 6000;

/**
 * Run one real HTTP health check against a deployment URL.
 * healthy = 2xx/3xx response, unhealthy = other HTTP status or timeout, unavailable = connection failed.
 */
async function checkDeployment(deployment) {
  if (isHosted()) {
    throw new AppError(503, 'Health checks for local deployments are not available in hosted mode.');
  }
  if (!deployment || !deployment.url) return null;
  const started = Date.now();
  let status = 'unavailable';
  let httpStatus = null;
  let error = null;
  try {
    const res = await axios.get(deployment.url, {
      timeout: HEALTH_TIMEOUT_MS,
      validateStatus: () => true,
      maxRedirects: 3,
      headers: { 'User-Agent': 'DevFlow-HealthCheck/1.0' },
    });
    httpStatus = res.status;
    status = res.status >= 200 && res.status < 400 ? 'healthy' : 'unhealthy';
    if (status === 'unhealthy') error = `HTTP ${res.status}`;
  } catch (err) {
    status = 'unavailable';
    error = err.code === 'ECONNABORTED' ? `Timed out after ${HEALTH_TIMEOUT_MS} ms` : err.code || err.message;
  }
  const responseTimeMs = Date.now() - started;

  const { rows } = await query(
    `INSERT INTO health_checks (deployment_id, repository_id, status, http_status, response_time_ms, error)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [deployment.id, deployment.repository_id, status, httpStatus, responseTimeMs, error]
  );

  emit('health:update', {
    deploymentId: deployment.id,
    repositoryId: deployment.repository_id,
    check: rows[0],
  });
  return rows[0];
}

async function checkAllActiveDeployments() {
  if (isHosted()) return 0;
  const { rows } = await query(`SELECT * FROM deployments WHERE status = 'running' AND url IS NOT NULL`);
  for (const dep of rows) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await checkDeployment(dep);
    } catch (err) {
      console.error(`[monitor] health check failed for deployment ${dep.id}: ${err.message}`);
    }
  }
  return rows.length;
}

function summarizeHealth(latestCheck) {
  if (!latestCheck) return 'pending';
  return latestCheck.status;
}

/** Aggregated monitoring data for the Monitoring page and dashboard. */
async function getMonitoringOverview({ repositoryId } = {}) {
  const params = [];
  let repoFilter = '';
  if (repositoryId) {
    params.push(Number(repositoryId));
    repoFilter = ` AND d.repository_id = $${params.length}`;
  }

  const { rows: active } = await query(
    `SELECT d.*, r.full_name AS repository_full_name
     FROM deployments d JOIN repositories r ON r.id = d.repository_id
     WHERE d.status IN ('running', 'deploying')${repoFilter}
     ORDER BY d.id DESC`,
    params
  );

  const dockerStatus = await docker.getDockerStatus();

  // Container stats need Docker; fetch only for running managed containers.
  const { rows: containers } = await query(
    `SELECT cr.*, d.url AS deployment_url, d.status AS deployment_status
     FROM container_records cr LEFT JOIN deployments d ON d.id = cr.deployment_id
     WHERE cr.managed = true AND cr.status = 'running'`
  );
  const stats = dockerStatus.available ? await docker.containerStats(containers.map((c) => c.container_id)) : {};

  const apps = [];
  for (const dep of active) {
    // eslint-disable-next-line no-await-in-loop
    const { rows: history } = await query(
      `SELECT status, http_status, response_time_ms, error, checked_at
       FROM health_checks WHERE deployment_id = $1 ORDER BY checked_at DESC LIMIT 30`,
      [dep.id]
    );
    // eslint-disable-next-line no-await-in-loop
    const { rows: depContainers } = await query(
      `SELECT * FROM container_records WHERE deployment_id = $1 ORDER BY role`,
      [dep.id]
    );
    const latest = history[0] || null;
    const upCount = history.filter((h) => h.status === 'healthy').length;
    apps.push({
      deploymentId: dep.id,
      repositoryId: dep.repository_id,
      repository: dep.repository_full_name,
      version: dep.version,
      status: dep.status,
      url: dep.url,
      imageRef: dep.image_ref,
      health: summarizeHealth(latest),
      httpStatus: latest ? latest.http_status : null,
      responseTimeMs: latest ? latest.response_time_ms : null,
      error: latest ? latest.error : null,
      checkedAt: latest ? latest.checked_at : null,
      uptimePercent: history.length ? Math.round((upCount / history.length) * 100) : null,
      history: history.reverse(),
      containers: depContainers.map((c) => {
        const stat = stats[c.container_id] || stats[c.container_name] || null;
        return {
          ...c,
          cpuPercent: stat ? stat.cpuPercent : null,
          memPercent: stat ? stat.memPercent : null,
          memUsage: stat ? stat.memUsage : null,
        };
      }),
    });
  }

  // Container-level summary even when no deployment is active.
  const containerSummary = containers.map((c) => {
    const stat = stats[c.container_id] || stats[c.container_name] || stats[c.container_name?.replace(/^\//, '')] || null;
    return {
      containerId: c.container_id,
      name: c.container_name,
      image: c.image,
      role: c.role,
      status: c.status,
      health: c.health,
      cpuPercent: stat ? stat.cpuPercent : null,
      memPercent: stat ? stat.memPercent : null,
      memUsage: stat ? stat.memUsage : null,
    };
  });

  const counts = {
    healthy: apps.filter((a) => a.health === 'healthy').length,
    unhealthy: apps.filter((a) => a.health === 'unhealthy').length,
    unavailable: apps.filter((a) => a.health === 'unavailable').length,
    pending: apps.filter((a) => a.health === 'pending').length,
  };

  return {
    docker: dockerStatus,
    counts,
    applications: apps,
    containers: containerSummary,
    checkedAt: new Date().toISOString(),
  };
}

module.exports = { checkDeployment, checkAllActiveDeployments, getMonitoringOverview };

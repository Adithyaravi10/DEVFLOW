const axios = require('axios');
const { query } = require('../database/pool');
const settingsService = require('./settingsService');
const renderService = require('./renderService');
const { emit } = require('./realtime');
const { AppError, badRequest } = require('../utils/errors');
const { addNotification } = require('./pipelineService');

const RENDER_DEPLOY_TIMEOUT_MS = Number(process.env.RENDER_DEPLOY_TIMEOUT_MS) || 15000;
const RENDER_POLL_ATTEMPTS = Number(process.env.RENDER_POLL_ATTEMPTS) || 3;
const RENDER_POLL_INTERVAL_MS = Number(process.env.RENDER_POLL_INTERVAL_MS) || 2000;
const HEALTH_TIMEOUT_MS = Number(process.env.RENDER_HEALTH_TIMEOUT_MS) || 8000;

async function getRenderConfig() {
  const { apiKey } = await settingsService.getRenderApiKey();
  const { serviceId, autoDeploy } = await settingsService.getRenderServiceConfig();
  return { apiKey, serviceId, autoDeploy };
}

async function isConfigured() {
  const { apiKey, serviceId, autoDeploy } = await getRenderConfig();
  return Boolean(apiKey && serviceId && autoDeploy);
}

async function findExistingDeployment(repositoryId, pipelineRunId) {
  if (!pipelineRunId) return null;
  const { rows } = await query(
    `SELECT * FROM deployments WHERE repository_id = $1 AND pipeline_run_id = $2 AND kind = 'render' LIMIT 1`,
    [repositoryId, pipelineRunId]
  );
  return rows[0] || null;
}

async function maybeAutoDeploy({ repositoryId, pipelineRunId = null, dockerImageId = null, imageRef = null } = {}) {
  const { apiKey, serviceId, autoDeploy } = await getRenderConfig();
  if (!apiKey || !serviceId || !autoDeploy) {
    return { skipped: true, reason: 'Render auto-deploy is not configured or disabled.' };
  }

  const repoId = Number(repositoryId);
  if (!Number.isFinite(repoId)) return { skipped: true, reason: 'Invalid repository id.' };

  // Verify pipeline success when a pipeline run is known.
  if (pipelineRunId) {
    const { rows: runRows } = await query(
      `SELECT id, conclusion, status FROM pipeline_runs WHERE id = $1`,
      [pipelineRunId]
    );
    const run = runRows[0];
    if (!run) return { skipped: true, reason: 'Pipeline run not found.' };
    if (run.status !== 'completed' || run.conclusion !== 'success') {
      return { skipped: true, reason: 'Pipeline did not complete successfully.' };
    }
  }

  // Resolve the image reference.
  let resolvedImage = imageRef;
  let imageRow = null;
  if (dockerImageId) {
    const { rows } = await query(`SELECT * FROM docker_images WHERE id = $1`, [dockerImageId]);
    imageRow = rows[0] || null;
  }
  if (!resolvedImage && imageRow) resolvedImage = imageRow.full_name;
  if (!resolvedImage) {
    // Try to find a published image for this run/repository.
    const params = [repoId];
    let extra = '';
    if (pipelineRunId) {
      params.push(pipelineRunId);
      extra = ` AND pipeline_run_id = $${params.length}`;
    }
    const { rows } = await query(
      `SELECT * FROM docker_images WHERE repository_id = $1${extra} ORDER BY id DESC LIMIT 1`,
      params
    );
    imageRow = rows[0] || null;
    if (imageRow) resolvedImage = imageRow.full_name;
  }

  if (!resolvedImage) {
    return { skipped: true, reason: 'No Docker image is available for deployment.' };
  }

  // Verify the image was actually published.
  if (imageRow) {
    const pushed = imageRow.push_status === 'pushed' || imageRow.publish_status === 'success';
    if (!pushed) {
      return { skipped: true, reason: 'Docker image is not published yet.' };
    }
  }

  // Duplicate prevention.
  const existing = await findExistingDeployment(repoId, pipelineRunId);
  if (existing) {
    return { skipped: true, reason: 'Render deployment already exists for this pipeline run.', deployment: existing };
  }

  // Create deployment record.
  const { rows: versionRows } = await query(
    `SELECT COALESCE(MAX(version), 0) + 1 AS next FROM deployments WHERE repository_id = $1`,
    [repoId]
  );
  const version = versionRows[0].next;

  const { rows: inserted } = await query(
    `INSERT INTO deployments
       (repository_id, image_id, version, status, image_ref, branch, commit_sha, project_name,
        host_port, app_port, url, health_path, kind, pipeline_run_id, render_service_id, logs, started_at)
     VALUES ($1, $2, $3, 'deploying', $4, $5, $6, $7, NULL, NULL, NULL, '/', 'render', $8, $9, $10, now())
     RETURNING *`,
    [
      repoId,
      imageRow ? imageRow.id : null,
      version,
      resolvedImage,
      null,
      pipelineRunId ? (await getPipelineCommit(pipelineRunId)) : null,
      `render:${serviceId}`,
      pipelineRunId,
      serviceId,
      `[render] Triggering deployment of ${resolvedImage} to Render service ${serviceId}.\n`,
    ]
  );
  let deployment = inserted[0];

  // Fetch repo branch/commit if missing.
  if (!deployment.branch || !deployment.commit_sha) {
    const { rows: repoRows } = await query(`SELECT selected_branch, default_branch, latest_commit_sha FROM repositories WHERE id = $1`, [repoId]);
    const repo = repoRows[0];
    if (repo) {
      const { rows: upd } = await query(
        `UPDATE deployments SET branch = COALESCE(branch, $2), commit_sha = COALESCE(commit_sha, $3), updated_at = now() WHERE id = $1 RETURNING *`,
        [deployment.id, repo.selected_branch || repo.default_branch, repo.latest_commit_sha]
      );
      deployment = upd[0] || deployment;
    }
  }

  emit('deployment:update', deployment);

  // Trigger Render deploy.
  let renderDeployId = null;
  let renderError = null;
  try {
    const result = await renderService.triggerDeploy(serviceId, { imageUrl: resolvedImage, apiKey });
    renderDeployId = result.deploy && result.deploy.id ? result.deploy.id : null;
  } catch (err) {
    renderError = err.message || 'Render deploy trigger failed';
  }

  if (renderError) {
    const { rows } = await query(
      `UPDATE deployments SET status = 'failed', render_status = 'failed', error_message = $2, logs = $3, finished_at = now(), updated_at = now()
       WHERE id = $1 RETURNING *`,
      [deployment.id, renderError, `${deployment.logs || ''}[render] ${renderError}\n`]
    );
    deployment = rows[0];
    emit('deployment:update', deployment);
    await addNotification({ repositoryId: repoId, type: 'deployment', level: 'error', title: `Render deployment v${version} failed`, message: renderError });
    return { deployment, error: renderError };
  }

  const { rows: upd } = await query(
    `UPDATE deployments SET render_deploy_id = $2, render_status = 'deploying', logs = $3, updated_at = now() WHERE id = $1 RETURNING *`,
    [deployment.id, renderDeployId, `${deployment.logs || ''}[render] Deploy triggered: ${renderDeployId || 'pending'}.\n`]
  );
  deployment = upd[0];
  emit('deployment:update', deployment);

  await addNotification({ repositoryId: repoId, type: 'deployment', level: 'info', title: `Render deployment v${version} started`, message: `Image ${resolvedImage} is deploying to Render.` });

  return { deployment };
}

async function getPipelineCommit(pipelineRunId) {
  const { rows } = await query(`SELECT commit_sha FROM pipeline_runs WHERE id = $1`, [pipelineRunId]);
  return rows[0] ? rows[0].commit_sha : null;
}

async function refreshRenderDeployments({ limit = 10 } = {}) {
  const { apiKey, serviceId } = await getRenderConfig();
  if (!apiKey || !serviceId) return 0;

  const { rows } = await query(
    `SELECT * FROM deployments WHERE kind = 'render' AND status IN ('deploying', 'pending') ORDER BY updated_at DESC LIMIT $1`,
    [Math.max(1, Number(limit) || 10)]
  );
  if (!rows || rows.length === 0) return 0;

  let refreshed = 0;
  for (const dep of rows) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await refreshOne(dep, apiKey, serviceId);
      refreshed += 1;
    } catch (err) {
      // Keep stored status on transient failures.
    }
  }
  return refreshed;
}

async function refreshOne(dep, apiKey, serviceId) {
  const svcId = dep.render_service_id || serviceId;
  let renderDeploy = null;
  if (dep.render_deploy_id) {
    try {
      const res = await renderService.getDeploy(svcId, dep.render_deploy_id, { apiKey });
      renderDeploy = res.deploy;
    } catch (err) {
      renderDeploy = null;
    }
  }

  const renderStatus = renderDeploy ? String(renderDeploy.status || '').toLowerCase() : null;
  const isLive = renderStatus === 'live' || renderStatus === 'succeeded' || renderStatus === 'success';
  const isFailed = renderStatus === 'build_failed' || renderStatus === 'failed' || renderStatus === 'canceled' || renderStatus === 'cancelled';

  // Fetch service URL.
  let serviceUrl = dep.url;
  try {
    const svc = await renderService.getService(svcId, { apiKey });
    if (svc && svc.service && svc.service.url) serviceUrl = svc.service.url;
  } catch (err) {
    // ignore
  }

  if (isFailed) {
    const msg = `Render deployment ${dep.render_deploy_id || ''} failed (${renderStatus}).`;
    const { rows } = await query(
      `UPDATE deployments SET status = 'failed', render_status = $2, error_message = $3, url = COALESCE($4, url), logs = $5, finished_at = now(), updated_at = now()
       WHERE id = $1 RETURNING *`,
      [dep.id, renderStatus, msg, serviceUrl, `${dep.logs || ''}[render] ${msg}\n`.slice(-120000)]
    );
    emit('deployment:update', rows[0]);
    await addNotification({ repositoryId: dep.repository_id, type: 'deployment', level: 'error', title: `Render deployment v${dep.version} failed`, message: msg });
    return;
  }

  if (!isLive) {
    // Still deploying; update status/logs.
    const { rows } = await query(
      `UPDATE deployments SET render_status = $2, url = COALESCE($3, url), updated_at = now() WHERE id = $1 RETURNING *`,
      [dep.id, renderStatus || dep.render_status, serviceUrl]
    );
    emit('deployment:update', rows[0]);
    return;
  }

  // Live: verify health with bounded HTTP check.
  let healthStatus = 'pending';
  let httpStatus = null;
  let error = null;
  let responseTimeMs = null;
  if (serviceUrl) {
    const started = Date.now();
    try {
      const res = await axios.get(serviceUrl, { timeout: HEALTH_TIMEOUT_MS, validateStatus: () => true, maxRedirects: 3 });
      httpStatus = res.status;
      healthStatus = res.status >= 200 && res.status < 400 ? 'healthy' : 'unhealthy';
      if (healthStatus === 'unhealthy') error = `HTTP ${res.status}`;
    } catch (err) {
      healthStatus = 'unavailable';
      error = err.code === 'ECONNABORTED' ? `Timed out after ${HEALTH_TIMEOUT_MS} ms` : (err.code || err.message);
    }
    responseTimeMs = Date.now() - started;
  }

  const finalStatus = healthStatus === 'healthy' ? 'running' : 'running';
  // Keep running even if health check is unhealthy/unavailable; record health check separately.
  const { rows } = await query(
    `UPDATE deployments SET status = $2, render_status = $3, url = COALESCE($4, url), error_message = $5, logs = $6, finished_at = now(), updated_at = now()
     WHERE id = $1 RETURNING *`,
    [
      dep.id,
      finalStatus,
      renderStatus,
      serviceUrl,
      healthStatus === 'healthy' ? null : (error || 'Health check did not pass'),
      `${dep.logs || ''}[render] Deployment live. Health: ${healthStatus}${httpStatus ? ` (HTTP ${httpStatus})` : ''}.\n`.slice(-120000),
    ]
  );
  const updated = rows[0];
  await query(
    `INSERT INTO health_checks (deployment_id, repository_id, status, http_status, response_time_ms, error)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [dep.id, dep.repository_id, healthStatus, httpStatus, responseTimeMs, error]
  );
  emit('deployment:update', updated);
  emit('health:update', { deploymentId: dep.id, repositoryId: dep.repository_id, status: healthStatus });

  await addNotification({
    repositoryId: dep.repository_id,
    type: 'deployment',
    level: healthStatus === 'healthy' ? 'success' : 'warning',
    title: `Render deployment v${dep.version} is live`,
    message: `${healthStatus === 'healthy' ? 'Healthy' : 'Live but health check: ' + healthStatus}${serviceUrl ? ` · ${serviceUrl}` : ''}`,
  });
}

module.exports = {
  isConfigured,
  getRenderConfig,
  maybeAutoDeploy,
  refreshRenderDeployments,
};

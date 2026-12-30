const { query } = require('../database/pool');
const docker = require('../services/dockerService');
const pipelineService = require('../services/pipelineService');

/** All dashboard numbers are read from the database and the Docker Engine; nothing is hardcoded. */
async function getSummary() {
  try {
    await pipelineService.refreshStaleActiveRuns({ limit: 5 });
  } catch {
    // Keep cached data if GitHub is temporarily unavailable.
  }
  const dockerStatus = await docker.getDockerStatus();
  const [
    repoCount,
    pipelineStats,
    deploymentStats,
    containerStats,
    recentRepos,
    recentRuns,
    recentDeployments,
    notifications,
    chartRows,
    healthRows,
  ] = await Promise.all([
    query('SELECT COUNT(*)::int AS count FROM repositories'),
    query(`SELECT
             COUNT(*) FILTER (WHERE status = 'completed' AND conclusion = 'success')::int AS successful,
             COUNT(*) FILTER (WHERE status = 'completed' AND conclusion = 'failure')::int AS failed,
             COUNT(*) FILTER (WHERE status <> 'completed')::int AS active,
             COUNT(*)::int AS total
           FROM pipeline_runs`),
    query(`SELECT
             COUNT(*) FILTER (WHERE status = 'running')::int AS active,
             COUNT(*) FILTER (WHERE status = 'failed')::int AS failed,
             COUNT(*)::int AS total
           FROM deployments`),
    query(`SELECT
             COUNT(*) FILTER (WHERE status = 'running')::int AS running,
             COUNT(*) FILTER (WHERE status = 'exited')::int AS stopped,
             COUNT(*)::int AS total
           FROM container_records WHERE managed = true`),
    query(
      `SELECT r.id, r.name, r.full_name, r.description, r.language, r.visibility, r.selected_branch, r.default_branch,
              r.ci_ready, r.updated_at,
              (SELECT status FROM deployments d WHERE d.repository_id = r.id ORDER BY d.id DESC LIMIT 1) AS deployment_status,
              (SELECT COUNT(*) FROM pipeline_runs pr WHERE pr.repository_id = r.id)::int AS run_count
       FROM repositories r ORDER BY r.updated_at DESC LIMIT 5`
    ),
    query(
      `SELECT pr.*, r.name AS repository_name, r.full_name AS repository_full_name
       FROM pipeline_runs pr JOIN repositories r ON r.id = pr.repository_id
       ORDER BY pr.created_at DESC LIMIT 6`
    ),
    query(
      `SELECT d.*, r.full_name AS repository_full_name,
              (SELECT status FROM health_checks hc WHERE hc.deployment_id = d.id ORDER BY checked_at DESC LIMIT 1) AS health_status
       FROM deployments d JOIN repositories r ON r.id = d.repository_id
       ORDER BY d.created_at DESC LIMIT 5`
    ),
    query('SELECT * FROM notifications ORDER BY created_at DESC LIMIT 8'),
    query(
      `SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day,
              COUNT(*) FILTER (WHERE conclusion = 'success')::int AS success,
              COUNT(*) FILTER (WHERE conclusion = 'failure')::int AS failed
       FROM pipeline_runs
       WHERE created_at >= now() - interval '7 days'
       GROUP BY 1 ORDER BY 1`
    ),
    query(
      `SELECT DISTINCT ON (d.id) d.id AS deployment_id, hc.status, hc.response_time_ms, hc.checked_at
       FROM deployments d JOIN health_checks hc ON hc.deployment_id = d.id
       WHERE d.status = 'running' ORDER BY d.id, hc.checked_at DESC`
    ),
  ]);

  // Build a 7-day series, filling missing days with zero.
  const days = [];
  for (let i = 6; i >= 0; i -= 1) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    const row = chartRows.rows.find((r) => r.day === key);
    days.push({ day: key, success: row ? row.success : 0, failed: row ? row.failed : 0 });
  }

  const health = { healthy: 0, unhealthy: 0, unavailable: 0, pending: 0 };
  for (const h of healthRows.rows) {
    if (h.status === 'healthy') health.healthy += 1;
    else if (h.status === 'unhealthy') health.unhealthy += 1;
    else if (h.status === 'unavailable') health.unavailable += 1;
    else health.pending += 1;
  }

  return {
    docker: dockerStatus,
    stats: {
      repositories: repoCount.rows[0].count,
      pipelines: pipelineStats.rows[0],
      deployments: deploymentStats.rows[0],
      containers: containerStats.rows[0],
      health: { ...health, activeDeployments: deploymentStats.rows[0].active },
    },
    recentRepositories: recentRepos.rows,
    recentPipelines: recentRuns.rows,
    recentDeployments: recentDeployments.rows,
    notifications: notifications.rows,
    unreadNotifications: notifications.rows.filter((n) => !n.read).length,
    pipelineSeries: days,
  };
}

/** Public dashboard view: keep counts and basic project info, remove private logs and secrets. */
async function getSummaryForViewer(isAdminViewer) {
  const full = await getSummary();
  if (isAdminViewer) return full;
  const safePipelines = (full.recentPipelines || []).map((run) => ({
    id: run.id,
    repository_name: run.repository_name,
    repository_full_name: run.repository_full_name,
    run_number: run.run_number,
    branch: run.branch,
    commit_sha: run.commit_sha,
    commit_message: run.commit_message,
    event: run.event,
    status: run.status,
    conclusion: run.conclusion,
    created_at: run.created_at,
    completed_at: run.completed_at,
    duration_ms: run.duration_ms,
    run_attempt: run.run_attempt,
  }));
  const safeDeployments = (full.recentDeployments || []).map((d) => ({
    id: d.id,
    repository_full_name: d.repository_full_name,
    version: d.version,
    image_ref: d.kind === 'project' ? null : d.image_ref,
    status: d.status,
    health_status: d.health_status,
    created_at: d.created_at,
  }));
  const safeRepos = (full.recentRepositories || []).map((r) => ({
    id: r.id,
    name: r.name,
    full_name: r.full_name,
    description: r.description,
    language: r.language,
    visibility: r.visibility,
    selected_branch: r.selected_branch,
    default_branch: r.default_branch,
    ci_ready: r.ci_ready,
    updated_at: r.updated_at,
    deployment_status: r.deployment_status,
    run_count: r.run_count,
  }));
  return {
    ...full,
    notifications: [],
    unreadNotifications: 0,
    recentPipelines: safePipelines,
    recentDeployments: safeDeployments,
    recentRepositories: safeRepos,
  };
}

module.exports = { getSummary, getSummaryForViewer };

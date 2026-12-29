const { query } = require('../database/pool');
const docker = require('../services/dockerService');

/** All dashboard numbers are read from the database and the Docker Engine; nothing is hardcoded. */
async function getSummary() {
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

module.exports = { getSummary };

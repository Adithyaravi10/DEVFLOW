const { query } = require('../database/pool');

/**
 * Central log feed. Sources:
 *  - pipeline: build output, test output and CI/CD stage logs (stored from GitHub Actions)
 *  - docker: image build / push logs
 *  - deployment: Docker Compose deploy, rollback and stop logs
 *  - application: live container logs (fetched from the Docker Engine when available)
 */
async function getLogs(filters = {}) {
  const { repositoryId, type, status, from, to, pipelineRunId, limit = 100, search } = filters;
  const max = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const entries = [];

  const wantsPipeline = !type || type === 'all' || ['pipeline', 'build', 'test'].includes(type);
  if (wantsPipeline) {
    const params = [];
    const where = [];
    if (repositoryId) {
      params.push(Number(repositoryId));
      where.push(`pr.repository_id = $${params.length}`);
    }
    if (pipelineRunId) {
      params.push(Number(pipelineRunId));
      where.push(`pr.id = $${params.length}`);
    }
    if (from) {
      params.push(from);
      where.push(`pr.created_at >= $${params.length}`);
    }
    if (to) {
      params.push(to);
      where.push(`pr.created_at <= $${params.length}`);
    }
    if (status) {
      params.push(status);
      where.push(`COALESCE(pr.conclusion, pr.status) = $${params.length}`);
    }
    params.push(max);
    const { rows } = await query(
      `SELECT ps.id, ps.stage_key, ps.display_name, ps.status AS stage_status, ps.conclusion AS stage_conclusion,
              ps.started_at, ps.completed_at, ps.log_excerpt, ps.html_url AS stage_url,
              pr.id AS pipeline_run_id, pr.run_number, pr.branch, pr.commit_sha, pr.status AS run_status,
              pr.conclusion AS run_conclusion, pr.html_url, pr.created_at,
              r.id AS repository_id, r.full_name AS repository_full_name,
              COALESCE(ps.log_excerpt, '') AS body
       FROM pipeline_stages ps
       JOIN pipeline_runs pr ON pr.id = ps.pipeline_run_id
       JOIN repositories r ON r.id = pr.repository_id
       WHERE ${where.length ? where.join(' AND ') : 'TRUE'}
         AND ps.log_excerpt IS NOT NULL
       ORDER BY ps.completed_at DESC NULLS LAST, pr.created_at DESC
       LIMIT $${params.length}`,
      params
    );
    for (const r of rows) {
      const kind = r.stage_key === 'test' ? 'test' : ['checkout', 'install', 'build'].includes(r.stage_key) ? 'build' : 'pipeline';
      if (type && type !== 'all' && type !== 'pipeline' && type !== kind) continue;
      entries.push({
        id: `pipeline-${r.id}`,
        source: kind,
        title: `${r.repository_full_name} · ${r.display_name}`,
        subtitle: `Pipeline #${r.run_number || r.pipeline_run_id} · ${r.branch || 'unknown branch'}${r.commit_sha ? ` · ${r.commit_sha.slice(0, 7)}` : ''}`,
        status: r.stage_conclusion || r.stage_status,
        repositoryId: r.repository_id,
        repository: r.repository_full_name,
        pipelineRunId: r.pipeline_run_id,
        timestamp: r.completed_at || r.started_at || r.created_at,
        body: r.body,
        url: r.stage_url || r.html_url,
      });
    }
  }

  if (!type || type === 'all' || type === 'docker') {
    const params = [];
    const where = [];
    if (repositoryId) {
      params.push(Number(repositoryId));
      where.push(`di.repository_id = $${params.length}`);
    }
    if (from) {
      params.push(from);
      where.push(`di.created_at >= $${params.length}`);
    }
    if (to) {
      params.push(to);
      where.push(`di.created_at <= $${params.length}`);
    }
    if (status) {
      params.push(status);
      where.push(`di.build_status = $${params.length}`);
    }
    params.push(max);
    const { rows } = await query(
      `SELECT di.*, r.full_name AS repository_full_name, pr.html_url AS run_url
       FROM docker_images di
       JOIN repositories r ON r.id = di.repository_id
       LEFT JOIN pipeline_runs pr ON pr.id = di.pipeline_run_id
       WHERE ${where.length ? where.join(' AND ') : 'TRUE'} AND di.logs IS NOT NULL
       ORDER BY di.created_at DESC LIMIT $${params.length}`,
      params
    );
    for (const r of rows) {
      entries.push({
        id: `docker-${r.id}`,
        source: 'docker',
        title: `Docker image · ${r.full_name}`,
        subtitle: `Build: ${r.build_status} · Push: ${r.push_status}`,
        status: r.build_status,
        repositoryId: r.repository_id,
        repository: r.repository_full_name,
        timestamp: r.updated_at || r.created_at,
        body: r.logs,
        url: r.run_url,
      });
    }
  }

  if (!type || type === 'all' || type === 'deployment' || type === 'application') {
    const params = [];
    const where = [];
    if (repositoryId) {
      params.push(Number(repositoryId));
      where.push(`d.repository_id = $${params.length}`);
    }
    if (from) {
      params.push(from);
      where.push(`d.created_at >= $${params.length}`);
    }
    if (to) {
      params.push(to);
      where.push(`d.created_at <= $${params.length}`);
    }
    if (status) {
      params.push(status);
      where.push(`d.status = $${params.length}`);
    }
    params.push(max);
    const { rows } = await query(
      `SELECT d.*, r.full_name AS repository_full_name
       FROM deployments d JOIN repositories r ON r.id = d.repository_id
       WHERE ${where.length ? where.join(' AND ') : 'TRUE'} AND d.logs IS NOT NULL
       ORDER BY d.created_at DESC LIMIT $${params.length}`,
      params
    );
    for (const r of rows) {
      const source = type === 'application' ? 'application' : 'deployment';
      if (type === 'application') continue; // application logs come from live containers
      entries.push({
        id: `deployment-${r.id}`,
        source,
        title: `Deployment v${r.version} · ${r.repository_full_name}`,
        subtitle: `${r.image_ref || 'no image'} · ${r.status}${r.error_message ? ` · ${r.error_message}` : ''}`,
        status: r.status,
        repositoryId: r.repository_id,
        repository: r.repository_full_name,
        deploymentId: r.id,
        timestamp: r.finished_at || r.created_at,
        body: r.logs,
      });
    }
  }

  let filtered = entries;
  if (search) {
    const needle = String(search).toLowerCase();
    filtered = filtered.filter(
      (e) => e.title.toLowerCase().includes(needle) || (e.body || '').toLowerCase().includes(needle)
    );
  }
  if (from) filtered = filtered.filter((e) => new Date(e.timestamp) >= new Date(from));
  if (to) filtered = filtered.filter((e) => new Date(e.timestamp) <= new Date(to));
  filtered.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
  return filtered.slice(0, max);
}

module.exports = { getLogs };

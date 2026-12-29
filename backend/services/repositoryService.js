const { query } = require('../database/pool');
const github = require('./githubService');
const analysisService = require('./analysisService');
const docker = require('./dockerService');
const { notFound, badRequest } = require('../utils/errors');
const { emit } = require('./realtime');

function mapRepository(row) {
  if (!row) return null;
  return {
    id: row.id,
    githubId: row.github_id,
    owner: row.owner,
    name: row.name,
    fullName: row.full_name,
    htmlUrl: row.html_url,
    description: row.description,
    language: row.language,
    visibility: row.visibility,
    defaultBranch: row.default_branch,
    selectedBranch: row.selected_branch,
    latestCommit: {
      sha: row.latest_commit_sha,
      message: row.latest_commit_message,
      author: row.latest_commit_author,
      date: row.latest_commit_at,
    },
    branches: row.branches || [],
    analysis: row.analysis || {},
    workflowFile: row.workflow_file,
    workflowName: row.workflow_name,
    ciReady: row.ci_ready,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function getRepositoryRow(id) {
  const { rows } = await query('SELECT * FROM repositories WHERE id = $1', [id]);
  if (!rows[0]) throw notFound('Repository not connected');
  return rows[0];
}

/** Connect a GitHub repository: fetch real metadata, branches, commit and structure analysis. */
async function connectRepository(repoUrl) {
  const { owner, repo } = github.parseRepoUrl(repoUrl);
  const data = await github.getRepository(owner, repo);
  const branches = await github.listBranches(owner, repo);
  const defaultBranch = data.default_branch;
  const latestCommit = await github.getLatestCommit(owner, repo, defaultBranch);
  const analysis = await analysisService.analyzeRepository({ owner, repo, branch: defaultBranch, repoData: data });

  const branchNames = branches.map((b) => b.name);
  if (!branchNames.includes(defaultBranch)) branchNames.unshift(defaultBranch);

  const { rows } = await query(
    `INSERT INTO repositories
       (github_id, owner, name, full_name, html_url, description, language, visibility, default_branch, selected_branch,
        latest_commit_sha, latest_commit_message, latest_commit_author, latest_commit_at, branches, analysis,
        workflow_file, workflow_name, ci_ready, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,$11,$12,$13,$14::jsonb,$15::jsonb,$16,$17,$18, now())
     ON CONFLICT (full_name) DO UPDATE SET
       github_id = EXCLUDED.github_id, html_url = EXCLUDED.html_url, description = EXCLUDED.description,
       language = EXCLUDED.language, visibility = EXCLUDED.visibility, default_branch = EXCLUDED.default_branch,
       latest_commit_sha = EXCLUDED.latest_commit_sha, latest_commit_message = EXCLUDED.latest_commit_message,
       latest_commit_author = EXCLUDED.latest_commit_author, latest_commit_at = EXCLUDED.latest_commit_at,
       branches = EXCLUDED.branches, analysis = EXCLUDED.analysis, workflow_file = EXCLUDED.workflow_file,
       workflow_name = EXCLUDED.workflow_name, ci_ready = EXCLUDED.ci_ready, updated_at = now()
     RETURNING *`,
    [
      data.id,
      data.owner.login,
      data.name,
      data.full_name,
      data.html_url,
      data.description,
      data.language,
      data.private ? 'private' : 'public',
      defaultBranch,
      latestCommit.sha,
      latestCommit.message,
      latestCommit.author,
      latestCommit.date,
      JSON.stringify(branches.length ? branches : [{ name: defaultBranch, sha: latestCommit.sha }]),
      JSON.stringify(analysis),
      analysis.devflowWorkflow ? analysis.devflowWorkflow.file : null,
      analysis.devflowWorkflow ? analysis.devflowWorkflow.name : null,
      analysis.supported && analysis.hasDevflowWorkflow,
    ]
  );

  const mapped = mapRepository(rows[0]);
  emit('repository:update', mapped);
  return mapped;
}

async function listRepositories() {
  const { rows } = await query(
    `SELECT r.*,
       (SELECT COUNT(*) FROM pipeline_runs pr WHERE pr.repository_id = r.id)::int AS pipeline_count,
       (SELECT COUNT(*) FROM pipeline_runs pr WHERE pr.repository_id = r.id AND pr.conclusion = 'success')::int AS success_count,
       (SELECT COUNT(*) FROM pipeline_runs pr WHERE pr.repository_id = r.id AND pr.conclusion = 'failure')::int AS failure_count,
       (SELECT status FROM deployments d WHERE d.repository_id = r.id ORDER BY d.id DESC LIMIT 1) AS deployment_status,
       (SELECT url FROM deployments d WHERE d.repository_id = r.id AND d.status = 'running' ORDER BY d.id DESC LIMIT 1) AS deployment_url,
       (SELECT jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name) ORDER BY b.created_at DESC) FROM build_artifacts b WHERE b.repository_id = r.id AND b.expired = false) AS active_artifacts
     FROM repositories r ORDER BY r.updated_at DESC`
  );
  return rows.map((row) => ({
    ...mapRepository(row),
    pipelineCount: row.pipeline_count,
    successCount: row.success_count,
    failureCount: row.failure_count,
    deploymentStatus: row.deployment_status,
    deploymentUrl: row.deployment_url,
    artifactCount: Array.isArray(row.active_artifacts) ? row.active_artifacts.length : 0,
  }));
}

async function getRepository(id) {
  const row = await getRepositoryRow(id);
  const [runs, deployments, images, artifacts, lastHealth] = await Promise.all([
    query(
      `SELECT * FROM pipeline_runs WHERE repository_id = $1 ORDER BY created_at DESC LIMIT 10`,
      [id]
    ),
    query(`SELECT * FROM deployments WHERE repository_id = $1 ORDER BY id DESC LIMIT 5`, [id]),
    query(`SELECT * FROM docker_images WHERE repository_id = $1 ORDER BY created_at DESC LIMIT 10`, [id]),
    query(`SELECT id, name, size_bytes, expired, created_at, expires_at FROM build_artifacts WHERE repository_id = $1 ORDER BY created_at DESC LIMIT 20`, [id]),
    query(
      `SELECT hc.* FROM health_checks hc JOIN deployments d ON d.id = hc.deployment_id
       WHERE d.repository_id = $1 ORDER BY hc.checked_at DESC LIMIT 1`,
      [id]
    ),
  ]);
  return {
    ...mapRepository(row),
    recentRuns: runs.rows,
    deployments: deployments.rows,
    images: await docker.annotateImageAccess(images.rows),
    artifacts: artifacts.rows,
    latestHealth: lastHealth.rows[0] || null,
  };
}

async function selectBranch(id, branch) {
  const row = await getRepositoryRow(id);
  const branches = row.branches || [];
  if (!branches.some((b) => b.name === branch)) {
    throw badRequest(`Branch "${branch}" is not available on ${row.full_name}`);
  }
  const latestCommit = await github.getLatestCommit(row.owner, row.name, branch);
  // Re-run the read-only structure analysis for the selected branch.
  const analysis = await analysisService.analyzeRepository({ owner: row.owner, repo: row.name, branch });

  const { rows } = await query(
    `UPDATE repositories SET selected_branch = $2, latest_commit_sha = $3, latest_commit_message = $4,
       latest_commit_author = $5, latest_commit_at = $6, analysis = $7::jsonb,
       workflow_file = $8, workflow_name = $9, ci_ready = $10, updated_at = now()
     WHERE id = $1 RETURNING *`,
    [
      id,
      branch,
      latestCommit.sha,
      latestCommit.message,
      latestCommit.author,
      latestCommit.date,
      JSON.stringify(analysis),
      analysis.devflowWorkflow ? analysis.devflowWorkflow.file : null,
      analysis.devflowWorkflow ? analysis.devflowWorkflow.name : null,
      analysis.supported && analysis.hasDevflowWorkflow,
    ]
  );
  const mapped = mapRepository(rows[0]);
  emit('repository:update', mapped);
  return mapped;
}

async function reanalyze(id) {
  const row = await getRepositoryRow(id);
  const branch = row.selected_branch || row.default_branch;
  const [branches, latestCommit, analysis] = await Promise.all([
    github.listBranches(row.owner, row.name),
    github.getLatestCommit(row.owner, row.name, branch),
    analysisService.analyzeRepository({ owner: row.owner, repo: row.name, branch }),
  ]);
  const { rows } = await query(
    `UPDATE repositories SET branches = $2::jsonb, latest_commit_sha = $3, latest_commit_message = $4,
       latest_commit_author = $5, latest_commit_at = $6, analysis = $7::jsonb,
       workflow_file = $8, workflow_name = $9, ci_ready = $10, updated_at = now()
     WHERE id = $1 RETURNING *`,
    [
      id,
      JSON.stringify(branches.length ? branches : row.branches),
      latestCommit.sha,
      latestCommit.message,
      latestCommit.author,
      latestCommit.date,
      JSON.stringify(analysis),
      analysis.devflowWorkflow ? analysis.devflowWorkflow.file : null,
      analysis.devflowWorkflow ? analysis.devflowWorkflow.name : null,
      analysis.supported && analysis.hasDevflowWorkflow,
    ]
  );
  const mapped = mapRepository(rows[0]);
  emit('repository:update', mapped);
  return mapped;
}

async function disconnectRepository(id) {
  const row = await getRepositoryRow(id);
  await query('DELETE FROM repositories WHERE id = $1', [id]);
  emit('repository:update', { id, disconnected: true });
  return { id: row.id, fullName: row.full_name };
}

async function getBranches(id) {
  const row = await getRepositoryRow(id);
  const branches = await github.listBranches(row.owner, row.name);
  return { branches, selectedBranch: row.selected_branch || row.default_branch, defaultBranch: row.default_branch };
}

module.exports = {
  mapRepository,
  getRepositoryRow,
  connectRepository,
  listRepositories,
  getRepository,
  selectBranch,
  reanalyze,
  disconnectRepository,
  getBranches,
};

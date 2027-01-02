const { query } = require('../database/pool');
const pipelineService = require('../services/pipelineService');
const publishService = require('../services/publishService');
const github = require('../services/githubService');
const { AppError, notFound, badRequest } = require('../utils/errors');
const { emit } = require('../services/realtime');
const { isHosted } = require('../utils/runtime');
const hostedPublishService = require('../services/hostedPublishService');

async function run(req, res) {
  const id = Number(res.locals.params.id);
  const row = await pipelineService.runPipeline(id, req.body.branch);
  res.status(202).json({ pipeline: await pipelineService.getRunWithDetails(row.id) });
}

async function list(req, res) {
  const { repositoryId, status, conclusion, limit = 50 } = res.locals.query;
  const params = [];
  const where = [];
  if (repositoryId) {
    params.push(Number(repositoryId));
    where.push(`pr.repository_id = $${params.length}`);
  }
  if (status) {
    params.push(status);
    where.push(`pr.status = $${params.length}`);
  }
  if (conclusion) {
    params.push(conclusion);
    where.push(`pr.conclusion = $${params.length}`);
  }
  params.push(Math.min(Number(limit) || 50, 200));

  // On serverless hosting there is no background timer. Refresh active runs while the list is requested.
  try {
    await pipelineService.refreshStaleActiveRuns({ repositoryId: repositoryId ? Number(repositoryId) : null, limit: 5 });
  } catch {
    // Keep cached data if GitHub is temporarily unavailable.
  }

  const { rows } = await query(
    `SELECT pr.*, r.full_name AS repository_full_name, r.name AS repository_name, r.owner AS repository_owner,
            (SELECT COUNT(*) FROM pipeline_stages ps WHERE ps.pipeline_run_id = pr.id)::int AS stage_count
     FROM pipeline_runs pr JOIN repositories r ON r.id = pr.repository_id
     WHERE ${where.length ? where.join(' AND ') : 'TRUE'}
     ORDER BY pr.created_at DESC LIMIT $${params.length}`,
    params
  );
  const pipelines = req.isAdmin
    ? rows
    : rows.map((run) => {
        const { failure_reason, logs_fetched, ...rest } = run;
        return rest;
      });
  res.json({ pipelines });
}

function publicPipeline(pipeline) {
  if (!pipeline) return pipeline;
  const { failure_reason, logs_fetched, notifications, stages, artifacts, images, ...rest } = pipeline;
  return {
    ...rest,
    stages: (stages || []).map((stage) => {
      const { log_excerpt, steps, ...stageRest } = stage;
      return {
        ...stageRest,
        log_excerpt: null,
        steps: (steps || []).map((s) => ({
          number: s.number,
          name: s.name,
          status: s.status,
          conclusion: s.conclusion,
          startedAt: s.startedAt,
          completedAt: s.completedAt,
        })),
      };
    }),
    artifacts: [],
    images: (images || []).map((img) => {
      const { logs, ...imgRest } = img;
      return imgRest;
    }),
    notifications: [],
  };
}

async function get(req, res) {
  const id = Number(res.locals.params.id);
  // Poll GitHub while the run is active so serverless deployments update without a background job.
  try {
    await pipelineService.refreshRunIfActive(id);
  } catch {
    // Keep cached data if GitHub is temporarily unavailable.
  }
  if (isHosted()) {
    try {
      await hostedPublishService.refreshStalePublishImages({ pipelineRunId: id });
    } catch {
      // Keep cached data if GitHub is temporarily unavailable.
    }
  }
  const pipeline = await pipelineService.getRunWithDetails(id);
  res.json({ pipeline: req.isAdmin ? pipeline : publicPipeline(pipeline) });
}

async function sync(req, res) {
  const id = Number(res.locals.params.id);
  const result = await pipelineService.syncPipelineNow(id);
  res.json({ pipeline: await pipelineService.getRunWithDetails(result.runId), sync: result.summary });
}

/** Rerun all jobs of the selected workflow run on GitHub Actions, then sync it. */
async function rerun(req, res) {
  const id = Number(res.locals.params.id);
  const result = await pipelineService.rerunPipeline(id);
  res.json({ pipeline: await pipelineService.getRunWithDetails(result.runId), rerun: result.rerun, sync: result.sync });
}

/** Manual Sync Now for all repositories: new runs, reruns and changed run attempts. */
async function syncAll(req, res) {
  const syncResult = await pipelineService.syncAllRepositories();
  res.json({ sync: syncResult });
}

/** Import and refresh workflow runs from GitHub Actions so the history is complete. */
async function importFromGithub(req, res) {
  const repositoryId = Number(res.locals.params.id);
  const repo = (await query('SELECT * FROM repositories WHERE id = $1', [repositoryId])).rows[0];
  if (!repo) throw notFound('Repository not connected');
  if (!repo.workflow_file) throw badRequest('No DevFlow workflow is configured for this repository');

  const summary = await pipelineService.syncRepositoryRuns(repo, { perPage: 20, importLimit: 20 });
  emit('pipeline:update', { repositoryId: repo.id, imported: summary.newRuns, updated: summary.updatedRuns });
  res.json({
    imported: summary.newRuns,
    updated: summary.updatedRuns,
    synced: summary.syncedRuns,
    total: summary.total,
    errors: summary.errors,
  });
}

/**
 * Publish the run images to Docker Hub.
 * Local mode uses Docker Engine. Hosted mode dispatches the DevFlow Docker Publish workflow.
 */
async function publish(req, res) {
  const id = Number(res.locals.params.id);
  const result = isHosted()
    ? await hostedPublishService.publishPipelineImages(id)
    : await publishService.publishPipelineImages(id);
  res.json({ pipeline: await pipelineService.getRunWithDetails(id), publish: result });
}

/** Stream a GitHub Actions artifact zip through the backend so the GitHub token stays private. */
async function downloadArtifact(req, res) {
  const runId = Number(res.locals.params.id);
  const artifactId = Number(res.locals.params.artifactId);
  const { rows } = await query(
    'SELECT * FROM build_artifacts WHERE id = $1 AND pipeline_run_id = $2',
    [artifactId, runId]
  );
  const artifact = rows[0];
  if (!artifact) throw notFound('Artifact not found for this pipeline run');
  if (artifact.expired) throw new AppError(410, 'This artifact has expired and is no longer available on GitHub.');
  if (!artifact.archive_download_url) throw notFound('This artifact has no download URL');
  const buffer = await github.downloadArtifactBuffer(artifact.archive_download_url);
  if (!buffer) {
    throw new AppError(410, 'GitHub did not return this artifact. It may have expired or been deleted.');
  }
  const safeName = String(artifact.name || 'artifact').replace(/[^A-Za-z0-9._-]+/g, '-') || 'artifact';
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}.zip"`);
  res.send(buffer);
}

module.exports = { run, list, get, sync, rerun, syncAll, importFromGithub, publish, downloadArtifact };

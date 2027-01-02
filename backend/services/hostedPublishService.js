/**
 * Hosted Docker image publishing through GitHub Actions.
 *
 * Vercel has no Docker Engine, so DevFlow dispatches the "DevFlow Docker Publish"
 * workflow in the connected GitHub repository. The workflow reads Docker Hub
 * credentials from GitHub Actions repository secrets. DevFlow never receives the
 * secret values and never puts a Docker Hub token in workflow inputs, responses or logs.
 */

const { query } = require('../database/pool');
const github = require('./githubService');
const settingsService = require('./settingsService');
const { emit } = require('./realtime');
const { AppError, badRequest, notFound } = require('../utils/errors');
const { normalizeDockerHubUsername, dockerImageBaseName } = require('../utils/dockerHubNaming');
const {
  DOCKER_PUBLISH_WORKFLOW_PATH,
  DOCKER_PUBLISH_WORKFLOW_NAME,
  DOCKER_PUBLISH_INFO_ARTIFACT,
  DOCKER_PUBLISH_WORKFLOW,
} = require('../utils/dockerPublishWorkflow');

const PUBLISH_SYNC_MIN_INTERVAL_MS = Number(process.env.HOSTED_PUBLISH_SYNC_INTERVAL_MS) || 5000;
const PUBLISH_POLL_ATTEMPTS = Number(process.env.HOSTED_PUBLISH_POLL_ATTEMPTS) || 6;
const PUBLISH_POLL_INTERVAL_MS = Number(process.env.HOSTED_PUBLISH_POLL_INTERVAL_MS) || 2000;
const REQUIRED_SECRETS = ['DOCKERHUB_USERNAME', 'DOCKERHUB_TOKEN'];
const pubsInFlight = new Map();

function slug(value, fallback = 'image') {
  const clean = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 80);
  return clean || fallback;
}

function safeTag(value) {
  const clean = String(value || 'latest').replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 64);
  return clean || 'latest';
}

/** Derive the Docker build context from the Dockerfile parent directory. */
function deriveDockerBuildContext(dockerfilePath) {
  const normalized = String(dockerfilePath || 'Dockerfile')
    .replace(/\\/g, '/')
    .replace(/^\.?\/+/, '')
    .replace(/\/+$/, '');
  const slash = normalized.lastIndexOf('/');
  if (slash <= 0) return '.';
  const dir = normalized.slice(0, slash).replace(/^\.?\/+/, '').replace(/\/+$/, '');
  return dir || '.';
}

/** Map a GitHub Actions workflow run to a publish status: pending, running, success or failed. */
function mapPublishStatus(ghRun = {}) {
  const status = String((ghRun && ghRun.status) || '').toLowerCase();
  const conclusion = String((ghRun && ghRun.conclusion) || '').toLowerCase();
  if (status === 'completed') return conclusion === 'success' ? 'success' : 'failed';
  if (status === 'in_progress') return 'running';
  return 'pending';
}

function pickClosestDispatchRun(runs, dispatchedAtMs) {
  if (!Number.isFinite(dispatchedAtMs)) return null;
  const candidates = (runs || [])
    .filter((run) => run && run.event === 'workflow_dispatch')
    .map((run) => ({ run, t: new Date(run.created_at).getTime() }))
    .filter(({ t }) => Number.isFinite(t) && t >= dispatchedAtMs - 60000 && t <= dispatchedAtMs + 30 * 60 * 1000)
    .sort((a, b) => Math.abs(a.t - dispatchedAtMs) - Math.abs(b.t - dispatchedAtMs));
  return candidates.length > 0 ? candidates[0].run : null;
}

function parsePublishInfo(text) {
  if (!text) return null;
  const info = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^([a-z0-9_]+)=(.*)$/i);
    if (m) info[m[1].trim()] = m[2].trim();
  }
  return Object.keys(info).length > 0 ? info : null;
}

/** Check that both Docker Hub repository secrets exist. Secret values are never read. */
async function checkDockerHubSecrets(owner, repo) {
  const names = await github.listRepoSecretNames({ owner, repo });
  const missing = REQUIRED_SECRETS.filter((name) => !names.includes(name));
  if (missing.length > 0) {
    throw badRequest(
      `Docker Hub repository secrets are missing: ${missing.join(', ')}. Add them in GitHub -> Settings -> Secrets and variables -> Actions for ${owner}/${repo}.`
    );
  }
  return names;
}

/** Make sure the publish workflow exists on the branch. Install it from the template when missing. */
async function ensurePublishWorkflow(repo, ref) {
  const existing = await github.getFileContent(repo.owner, repo.name, DOCKER_PUBLISH_WORKFLOW_PATH, ref);
  if (existing) return { created: false, path: DOCKER_PUBLISH_WORKFLOW_PATH };
  const defaultBranch = repo.default_branch || ref;
  if (ref !== defaultBranch) {
    throw badRequest(
      `The workflow "${DOCKER_PUBLISH_WORKFLOW_NAME}" (${DOCKER_PUBLISH_WORKFLOW_PATH}) is not on branch "${ref}". Add docs/docker-publish-workflow.yml to that branch, or publish from ${defaultBranch}.`
    );
  }
  await github.createOrUpdateFileContents({
    owner: repo.owner,
    repo: repo.name,
    path: DOCKER_PUBLISH_WORKFLOW_PATH,
    content: DOCKER_PUBLISH_WORKFLOW,
    message: `Add ${DOCKER_PUBLISH_WORKFLOW_NAME} workflow`,
    branch: ref,
  });
  return { created: true, path: DOCKER_PUBLISH_WORKFLOW_PATH };
}

async function notifyPublish({ repositoryId, ok, title, message }) {
  try {
    // Lazy require avoids a load-time dependency between the publish and pipeline services.
    const { addNotification } = require('./pipelineService');
    await addNotification({
      repositoryId,
      type: 'docker',
      level: ok ? 'success' : 'error',
      title,
      message,
    });
  } catch {
    // A notification failure must not change the publish result.
  }
}

/**
 * Dispatch the DevFlow Docker Publish workflow for a repository.
 * Returns the stored docker_images row and the GitHub Actions run ID.
 */
async function dispatchHostedPublish({ repositoryId, branch, tag, dockerfile, context, pipelineRunId = null }) {
  const repo = (await query('SELECT * FROM repositories WHERE id = $1', [repositoryId])).rows[0];
  if (!repo) throw notFound('Repository not connected');

  const ref = branch || repo.selected_branch || repo.default_branch;
  if (!ref) throw badRequest('Select a branch before publishing the image');

  const hub = await settingsService.getDockerhubCredentials();
  if (!hub.username || !hub.token) {
    throw badRequest('Docker Hub credentials are not configured. Add them on the Settings page.');
  }
  const username = normalizeDockerHubUsername(hub.username);

  const dockerfilePath = String(dockerfile || (repo.analysis && repo.analysis.dockerfilePath) || 'Dockerfile').trim() || 'Dockerfile';
  // Preserve an explicit context (including "."). Only derive one when it is omitted.
  const suppliedContext = context === undefined || context === null ? '' : String(context).trim();
  const contextPath = suppliedContext || deriveDockerBuildContext(dockerfilePath);
  const dockerfileFile = await github.getFileContent(repo.owner, repo.name, dockerfilePath, ref);
  if (!dockerfileFile) {
    throw badRequest(`No Dockerfile found at "${dockerfilePath}" on branch "${ref}". Add a Dockerfile before publishing.`);
  }

  const safeBranch = ref;
  await ensurePublishWorkflow(repo, safeBranch);
  await checkDockerHubSecrets(repo.owner, repo.name);

  const imageName = dockerImageBaseName(username, repo.name);
  const tagValue = safeTag(tag);
  const fullName = `${imageName}:${tagValue}`;
  const tags = tagValue === 'latest' ? ['latest'] : [tagValue, 'latest'];

  const dispatchedAt = new Date();
  let dispatched;
  try {
    dispatched = await github.triggerWorkflowDispatch({
      owner: repo.owner,
      repo: repo.name,
      workflowFile: DOCKER_PUBLISH_WORKFLOW_PATH,
      ref,
      inputs: {
        image_name: imageName,
        tag: tagValue,
        dockerfile: dockerfilePath,
        context: contextPath,
      },
    });
  } catch (err) {
    if (err instanceof AppError && err.status === 403) {
      throw new AppError(
        403,
        'GitHub refused to start the publish workflow. The GitHub token needs Actions write (workflow) permission for this repository.'
      );
    }
    throw err;
  }

  let workflowRunId = dispatched && dispatched.workflowRunId ? Number(dispatched.workflowRunId) : null;
  let workflowUrl = dispatched && dispatched.htmlUrl ? dispatched.htmlUrl : null;

  if (!workflowRunId) {
    for (let attempt = 0; attempt < PUBLISH_POLL_ATTEMPTS && !workflowRunId; attempt += 1) {
      if (attempt > 0) {
        // eslint-disable-next-line no-await-in-loop
        await new Promise((resolve) => setTimeout(resolve, PUBLISH_POLL_INTERVAL_MS));
      }
      try {
        // eslint-disable-next-line no-await-in-loop
        const runs = await github.listWorkflowRuns({
          owner: repo.owner,
          repo: repo.name,
          workflowFile: DOCKER_PUBLISH_WORKFLOW_PATH,
          branch: ref,
          perPage: 10,
        });
        const match = pickClosestDispatchRun(runs, dispatchedAt.getTime());
        if (match) {
          workflowRunId = Number(match.id);
          workflowUrl = workflowUrl || match.html_url || null;
        }
      } catch {
        // Keep trying; a later status refresh can also find the run.
      }
    }
  }

  if (!workflowRunId) {
    throw new AppError(502, 'GitHub started the publish workflow but did not report its run ID. Open the repository Actions page, then try again.');
  }

  const tagsJson = JSON.stringify(tags);
  const existingRows = pipelineRunId
    ? (
        await query(
          "SELECT * FROM docker_images WHERE pipeline_run_id = $1 AND source = 'github-actions' AND image_name = $2 ORDER BY id DESC LIMIT 1",
          [pipelineRunId, imageName]
        )
      ).rows
    : [];

  let imageRow;
  if (existingRows[0]) {
    const updated = await query(
      `UPDATE docker_images SET pipeline_run_id = COALESCE($2, pipeline_run_id), image_name = $3, tag = $4,
         full_name = $5, registry = 'docker.io', source = 'github-actions', build_status = 'building',
         push_status = 'pushing', tags = $6::jsonb, publish_run_id = $7, publish_status = 'pending',
         publish_url = $8, publish_error = NULL, publish_synced_at = now(), updated_at = now()
       WHERE id = $1 RETURNING *`,
      [existingRows[0].id, pipelineRunId, imageName, tagValue, fullName, tagsJson, workflowRunId, workflowUrl]
    );
    imageRow = updated.rows[0];
  } else {
    const inserted = await query(
      `INSERT INTO docker_images
         (repository_id, pipeline_run_id, image_name, tag, full_name, registry, source, build_status, push_status, tags,
          publish_run_id, publish_status, publish_url, publish_synced_at)
       VALUES ($1, $2, $3, $4, $5, 'docker.io', 'github-actions', 'building', 'pushing', $6::jsonb,
               $7, 'pending', $8, now())
       RETURNING *`,
      [repositoryId, pipelineRunId, imageName, tagValue, fullName, tagsJson, workflowRunId, workflowUrl]
    );
    imageRow = inserted.rows[0];
  }

  emit('docker:image', imageRow);
  return {
    ok: true,
    hosted: true,
    repositoryId,
    branch: ref,
    workflowRunId,
    workflowUrl,
    workflowName: DOCKER_PUBLISH_WORKFLOW_NAME,
    image: imageRow,
  };
}

async function readPublishedArtifact(owner, repo, runId) {
  try {
    const artifacts = await github.listRunArtifacts({ owner, repo, runId });
    const artifact = (artifacts || []).find((item) => item && item.name === DOCKER_PUBLISH_INFO_ARTIFACT && !item.expired);
    if (!artifact || !artifact.archive_download_url) return null;
    const files = await github.downloadArtifact(artifact.archive_download_url);
    if (!files) return null;
    const text = Object.values(files)
      .map((buffer) => (Buffer.isBuffer(buffer) ? buffer.toString('utf8') : String(buffer || '')))
      .join('\n');
    return parsePublishInfo(text);
  } catch {
    return null;
  }
}

async function failureMessage(owner, repo, runId, ghRun) {
  const conclusion = String((ghRun && ghRun.conclusion) || '').toLowerCase();
  if (conclusion === 'cancelled') return 'The publish workflow was cancelled.';
  if (conclusion === 'timed_out') return 'The publish workflow timed out.';
  if (conclusion === 'startup_failure') return 'The publish workflow failed to start.';
  try {
    const jobs = await github.listRunJobs({ owner, repo, runId });
    const failedJob = (jobs || []).find((job) => job && job.conclusion && ['failure', 'timed_out', 'cancelled'].includes(job.conclusion));
    if (failedJob) {
      const failedStep = (failedJob.steps || []).find((step) => step && step.conclusion === 'failure');
      return `Publish workflow failed at ${failedJob.name}${failedStep ? ` -> ${failedStep.name}` : ''}.`;
    }
  } catch {
    // Fall back to a generic message.
  }
  return `Publish workflow failed (${conclusion || 'unknown conclusion'}).`;
}

/** Refresh one published image row from its GitHub Actions run. Terminal runs are not polled again. */
async function refreshPublishImage(imageRow, { minIntervalMs = PUBLISH_SYNC_MIN_INTERVAL_MS, force = false } = {}) {
  if (!imageRow || !imageRow.publish_run_id) return imageRow;
  const current = String(imageRow.publish_status || 'pending');
  if (current === 'success' || current === 'failed') return imageRow;
  if (!force && imageRow.publish_synced_at) {
    const last = new Date(imageRow.publish_synced_at).getTime();
    if (Number.isFinite(last) && Date.now() - last < minIntervalMs) return imageRow;
  }

  const { rows: repoRows } = await query('SELECT owner, name FROM repositories WHERE id = $1', [imageRow.repository_id]);
  const repo = repoRows[0];
  if (!repo) return imageRow;

  const ghRun = await github.getWorkflowRun({ owner: repo.owner, repo: repo.name, runId: imageRow.publish_run_id });
  const publishStatus = mapPublishStatus(ghRun);
  const buildStatus = publishStatus === 'success' ? 'success' : publishStatus === 'failed' ? 'failed' : 'building';
  const pushStatus = publishStatus === 'success' ? 'pushed' : publishStatus === 'failed' ? 'failed' : 'pushing';
  const workflowUrl = ghRun.html_url || imageRow.publish_url || null;

  let digest = null;
  let tags = null;
  let logs = null;
  let publishError = null;
  let imageId = null;

  if (publishStatus === 'success') {
    const info = await readPublishedArtifact(repo.owner, repo.name, imageRow.publish_run_id);
    if (info) {
      digest = info.digest || null;
      imageId = info.image_id || null;
      if (info.tag && info.tag !== 'latest') tags = JSON.stringify([info.tag, 'latest']);
    }
    logs = `[github-actions] Workflow run ${imageRow.publish_run_id} completed successfully.`;
  } else if (publishStatus === 'failed') {
    publishError = await failureMessage(repo.owner, repo.name, imageRow.publish_run_id, ghRun);
    logs = `[github-actions] Workflow run ${imageRow.publish_run_id}: ${publishError}`;
  } else {
    logs = `[github-actions] Workflow run ${imageRow.publish_run_id} is ${String(ghRun.status || 'queued').replace(/_/g, ' ')}.`;
  }

  const { rows } = await query(
    `UPDATE docker_images SET publish_status = $2, build_status = $3, push_status = $4,
       publish_url = COALESCE($5, publish_url), publish_error = $6,
       digest = COALESCE($7, digest), image_id = COALESCE($8, image_id), tags = COALESCE($9::jsonb, tags),
       logs = COALESCE($10, logs), publish_synced_at = now(),
       pushed_at = CASE WHEN $2 = 'success' THEN now() ELSE pushed_at END, updated_at = now()
     WHERE id = $1 RETURNING *`,
    [imageRow.id, publishStatus, buildStatus, pushStatus, workflowUrl, publishError, digest, imageId, tags, logs]
  );
  const updated = rows[0] || { ...imageRow, publish_status: publishStatus };
  emit('docker:image', updated);

  const wasActive = current === 'pending' || current === 'running';
  if (wasActive && publishStatus === 'success') {
    await notifyPublish({
      repositoryId: updated.repository_id,
      ok: true,
      title: 'Docker image published',
      message: `${updated.full_name} was built and pushed to Docker Hub by ${DOCKER_PUBLISH_WORKFLOW_NAME}.`,
    });
  } else if (wasActive && publishStatus === 'failed') {
    await notifyPublish({
      repositoryId: updated.repository_id,
      ok: false,
      title: 'Docker publish failed',
      message: `${updated.full_name}: ${publishError || 'The workflow failed.'}`,
    });
  }
  return updated;
}

/** Refresh active hosted publishes. Called from API requests, so it works on serverless hosting. */
async function refreshStalePublishImages({ pipelineRunId = null, limit = 10, force = false } = {}) {
  const params = [];
  let extra = '';
  if (pipelineRunId !== null && pipelineRunId !== undefined) {
    params.push(Number(pipelineRunId));
    extra = ` AND pipeline_run_id = $${params.length}`;
  }
  params.push(Math.max(1, Number(limit) || 10));
  const { rows } = await query(
    `SELECT * FROM docker_images
     WHERE publish_run_id IS NOT NULL AND publish_status IN ('pending', 'running')${extra}
     ORDER BY updated_at DESC LIMIT $${params.length}`,
    params
  );
  if (!rows || rows.length === 0) return 0;
  let refreshed = 0;
  for (const row of rows) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await refreshPublishImage(row, { force });
      refreshed += 1;
    } catch {
      // Keep the stored status when GitHub is temporarily unavailable.
    }
  }
  return refreshed;
}

/** Publish the image of a pipeline run through GitHub Actions (hosted mode). */
async function publishPipelineImages(runId) {
  const key = Number(runId);
  if (pubsInFlight.has(key)) {
    throw new AppError(409, 'Publishing is already in progress for this pipeline run.');
  }
  pubsInFlight.set(key, true);
  try {
    const { rows } = await query(
      `SELECT pr.*, r.owner, r.name AS repo_name, r.full_name AS repo_full_name, r.analysis,
              r.default_branch, r.selected_branch
       FROM pipeline_runs pr JOIN repositories r ON r.id = pr.repository_id
       WHERE pr.id = $1`,
      [runId]
    );
    const run = rows[0];
    if (!run) throw notFound('Pipeline run not found');
    const branch = run.branch || run.selected_branch || run.default_branch || 'main';
    const tag = run.commit_sha ? slug(run.commit_sha, 'tag').slice(0, 12) : 'latest';
    const result = await dispatchHostedPublish({
      repositoryId: run.repository_id,
      branch,
      tag,
      pipelineRunId: run.id,
    });
    const image = result.image;
    return {
      ok: true,
      hosted: true,
      workflowRunId: result.workflowRunId,
      workflowUrl: result.workflowUrl,
      workflowName: result.workflowName,
      shaTag: image.tag,
      tags: Array.isArray(image.tags) ? image.tags : [image.tag, 'latest'],
      images: [
        {
          id: image.id,
          fullName: image.full_name,
          repository: image.image_name,
          tags: Array.isArray(image.tags) ? image.tags : [image.tag, 'latest'],
          ok: false,
          pending: true,
          publishStatus: image.publish_status || 'pending',
          workflowRunId: result.workflowRunId,
        },
      ],
      failed: [],
    };
  } finally {
    pubsInFlight.delete(key);
  }
}

module.exports = {
  DOCKER_PUBLISH_WORKFLOW_PATH,
  DOCKER_PUBLISH_WORKFLOW_NAME,
  REQUIRED_SECRETS,
  mapPublishStatus,
  parsePublishInfo,
  pickClosestDispatchRun,
  deriveDockerBuildContext,
  checkDockerHubSecrets,
  ensurePublishWorkflow,
  dispatchHostedPublish,
  refreshPublishImage,
  refreshStalePublishImages,
  publishPipelineImages,
};

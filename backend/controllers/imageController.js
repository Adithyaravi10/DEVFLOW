const fs = require('fs');
const path = require('path');
const { query } = require('../database/pool');
const docker = require('../services/dockerService');
const settingsService = require('../services/settingsService');
const { prepareWorkspace } = require('../services/workspaceService');
const { AppError, badRequest, notFound } = require('../utils/errors');
const { emit } = require('../services/realtime');
const { addNotification } = require('../services/pipelineService');
const hostedPublish = require('../services/hostedPublishService');
const { isHosted } = require('../utils/runtime');
const { normalizeDockerHubUsername, dockerImageBaseName } = require('../utils/dockerHubNaming');

async function list(_req, res) {
  // On serverless hosting there is no background timer. Refresh active publishes during the request.
  try {
    await hostedPublish.refreshStalePublishImages({ limit: 10 });
  } catch {
    // Keep the stored status when GitHub is temporarily unavailable.
  }
  const { rows } = await query(
    `SELECT di.*, r.full_name AS repository_full_name, pr.html_url AS pipeline_url
     FROM docker_images di
     LEFT JOIN repositories r ON r.id = di.repository_id
     LEFT JOIN pipeline_runs pr ON pr.id = di.pipeline_run_id
     ORDER BY di.created_at DESC`
  );
  const images = await docker.annotateImageAccess(rows);
  res.json({ images, docker: await docker.getDockerStatus() });
}

/** Build a Docker image locally from the repository source with the Docker CLI. */
async function build(req, res) {
  const { repositoryId, branch, tag, dockerfile } = req.body;
  const repo = (await query('SELECT * FROM repositories WHERE id = $1', [repositoryId])).rows[0];
  if (!repo) throw notFound('Repository not connected');
  const dockerStatus = await docker.getDockerStatus();
  if (!dockerStatus.available) {
    if (isHosted()) {
      throw new AppError(
        400,
        'Local Docker is not available in hosted mode. Use "Publish with GitHub Actions" to build and push the image to Docker Hub.'
      );
    }
    throw new AppError(503, dockerStatus.reason, { docker: dockerStatus });
  }

  const ref = branch || repo.selected_branch || repo.default_branch;
  const hub = await settingsService.getDockerhubCredentials();
  const imageBase = dockerImageBaseName(hub.username, repo.name);
  const safeTag = String(tag || 'local').replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 64);
  const fullName = `${imageBase}:${safeTag}`;

  const { rows: inserted } = await query(
    `INSERT INTO docker_images (repository_id, image_name, tag, full_name, source, build_status)
     VALUES ($1, $2, $3, $4, 'local-build', 'building') RETURNING *`,
    [repo.id, imageBase, safeTag, fullName]
  );
  const imageRow = inserted[0];
  emit('docker:image', imageRow);

  let logs = '';
  try {
    const ws = await prepareWorkspace(repo, ref);
    logs += `[checkout] ${ref}\n${ws.logs}\n`;
    const ctxDockerfile = dockerfile || (repo.analysis && repo.analysis.dockerfilePath) || 'Dockerfile';
    if (!fs.existsSync(path.join(ws.dir, ctxDockerfile))) {
      throw new AppError(400, `No Dockerfile found at "${ctxDockerfile}" on branch ${ref}. Add a Dockerfile, or let the DevFlow GitHub Actions workflow generate one.`);
    }
    const built = await docker.buildImage({ contextDir: ws.dir, dockerfile: ctxDockerfile, tag: fullName });
    logs += `[build] docker build -t ${fullName}\n${built.logs}\n`;
    if (!built.ok) throw new AppError(500, 'Docker build failed', { logs });
    const inspect = await docker.imageInspect(fullName);

    const { rows } = await query(
      `UPDATE docker_images SET build_status = 'success', image_id = $2, size_bytes = $3, logs = $4, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [imageRow.id, inspect ? inspect.id : null, inspect ? inspect.size : null, logs.slice(-60000)]
    );
    emit('docker:image', rows[0]);
    await addNotification({
      repositoryId: repo.id,
      type: 'docker',
      level: 'success',
      title: `Docker image built`,
      message: `${fullName} · ${repo.full_name}`,
    });
    res.status(201).json({ image: rows[0] });
  } catch (err) {
    const failed = await query(
      `UPDATE docker_images SET build_status = 'failed', logs = $2, updated_at = now() WHERE id = $1 RETURNING *`,
      [imageRow.id, `${logs}\n${err.message}`.slice(-60000)]
    );
    emit('docker:image', failed.rows[0]);
    if (err instanceof AppError) {
      err.details = { ...(err.details || {}), image: failed.rows[0] };
      throw err;
    }
    throw new AppError(500, `Docker image build failed: ${err.message}`, { image: failed.rows[0] });
  }
}

/** Dispatch the DevFlow Docker Publish workflow on GitHub Actions (hosted mode). */
async function publish(req, res) {
  if (!isHosted()) {
    throw badRequest('GitHub Actions image publishing is available in hosted mode. Use Build locally and Push to Docker Hub in local mode.');
  }
  const { repositoryId, branch, tag, dockerfile, context } = req.body;
  const result = await hostedPublish.dispatchHostedPublish({
    repositoryId: Number(repositoryId),
    branch,
    tag,
    dockerfile,
    context,
  });
  res.status(202).json({ publish: result, image: result.image });
}

/** Push an image to Docker Hub using credentials stored on the backend. */
async function push(req, res) {
  const id = Number(res.locals.params.id);
  const image = (await query('SELECT * FROM docker_images WHERE id = $1', [id])).rows[0];
  if (!image) throw notFound('Docker image not found');
  if (image.source === 'github-actions') {
    throw badRequest('This image is published by GitHub Actions. Use "Publish with GitHub Actions" to publish a new tag.');
  }
  if (isHosted()) {
    throw badRequest('Local Docker push is not available in hosted mode. Use "Publish with GitHub Actions" instead.');
  }
  const hub = await settingsService.getDockerhubCredentials();
  if (!hub.username || !hub.token) throw badRequest('Docker Hub credentials are not configured. Add them on the Settings page.');
  const username = normalizeDockerHubUsername(hub.username);
  if (!String(image.full_name || '').toLowerCase().startsWith(`${username}/`)) {
    throw badRequest(`Image name "${image.full_name}" does not start with the Docker Hub user "${username}".`);
  }
  const result = await docker.pushImage(image.full_name);
  const safeLogs = docker.sanitizeSecret(result.logs, hub.token);
  let verification = { confirmed: false, digest: null, reason: null };
  if (result.ok) {
    const colon = image.full_name.lastIndexOf(':');
    const repoAndUser = colon > image.full_name.lastIndexOf('/') ? image.full_name.slice(0, colon) : image.full_name;
    const tag = colon > image.full_name.lastIndexOf('/') ? image.full_name.slice(colon + 1) : 'latest';
    const repository = repoAndUser.slice(username.length + 1);
    verification = await docker.verifyDockerHubTag({
      username,
      token: hub.token,
      repository,
      tag,
      expectedDigest: result.digest,
    });
  }
  const confirmed = Boolean(result.ok && verification.confirmed);
  const logs = `${image.logs || ''}\n[push] docker push ${image.full_name}\n${safeLogs}${confirmed ? '' : `\nDocker Hub confirmation failed: ${docker.sanitizeSecret(verification.reason || 'push was not confirmed', hub.token)}`}`.trim().slice(-60000);
  const { rows } = await query(
    `UPDATE docker_images SET push_status = $2, digest = COALESCE($3, digest), logs = $4,
       pushed_at = CASE WHEN $2 = 'pushed' THEN now() ELSE pushed_at END, updated_at = now()
     WHERE id = $1 RETURNING *`,
    [id, confirmed ? 'pushed' : 'failed', verification.digest || result.digest, logs]
  );
  emit('docker:image', rows[0]);
  if (!confirmed) {
    throw new AppError(502, result.ok ? 'Docker Hub did not confirm the image push' : 'Docker Hub push failed', { image: rows[0], logs: safeLogs });
  }
  await addNotification({
    repositoryId: image.repository_id,
    type: 'docker',
    level: 'success',
    title: 'Image pushed to Docker Hub',
    message: image.full_name,
  });
  res.json({ image: rows[0] });
}

async function remove(req, res) {
  const id = Number(res.locals.params.id);
  const image = (await query('SELECT * FROM docker_images WHERE id = $1', [id])).rows[0];
  if (!image) throw notFound('Docker image not found');
  const dockerStatus = await docker.getDockerStatus();
  if (dockerStatus.available) {
    try {
      await docker.removeImage(image.full_name);
    } catch (err) {
      // Image may not exist locally (for example a pipeline-only record).
      if (image.source === 'local-build') throw err;
    }
  }
  await query('DELETE FROM docker_images WHERE id = $1', [id]);
  emit('docker:image', { id, deleted: true });
  res.json({ id, deleted: true });
}

module.exports = { list, build, publish, push, remove };

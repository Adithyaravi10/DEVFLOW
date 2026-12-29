const fs = require('fs');
const path = require('path');
const { query } = require('../database/pool');
const docker = require('./dockerService');
const settingsService = require('./settingsService');
const { prepareWorkspace } = require('./workspaceService');
const { addNotification } = require('./pipelineService');
const { emit } = require('./realtime');
const { AppError, badRequest, notFound } = require('../utils/errors');

const COMPOSE_FILES = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'];

function slug(value, fallback = 'image') {
  const clean = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 80);
  return clean || fallback;
}

function findComposeFile(dir) {
  for (const name of COMPOSE_FILES) {
    const candidate = path.join(dir, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

// Prevent two publish requests from running for the same pipeline run at the same time.
const publishingRuns = new Set();

/** Resolve the buildable services of a checked-out repository. */
async function discoverBuildTargets(dir, repo) {
  const composeFile = findComposeFile(dir);
  if (composeFile) {
    const result = await docker.composeConfig(dir, path.basename(composeFile));
    if (!result.ok) {
      throw new AppError(500, 'Could not read the Docker Compose configuration for publishing', { logs: result.logs });
    }
    const services = (result.config && result.config.services) || {};
    const targets = [];
    for (const [serviceName, service] of Object.entries(services)) {
      if (!service || !service.build) continue;
      const build = service.build;
      const rawContext = typeof build === 'string' ? build : build.context || '.';
      const rawDockerfile = typeof build === 'string' ? 'Dockerfile' : build.dockerfile || 'Dockerfile';
      const contextDir = path.isAbsolute(rawContext)
        ? rawContext
        : path.resolve(path.dirname(composeFile), rawContext);
      const dockerfilePath = path.isAbsolute(rawDockerfile)
        ? rawDockerfile
        : path.resolve(contextDir, rawDockerfile);
      targets.push({ serviceName, contextDir, dockerfilePath });
    }
    return targets;
  }

  const dockerfile = (repo.analysis && repo.analysis.dockerfilePath) || 'Dockerfile';
  const dockerfilePath = path.isAbsolute(dockerfile) ? dockerfile : path.resolve(dir, dockerfile);
  if (!fs.existsSync(dockerfilePath)) {
    throw badRequest('No Docker Compose build service or Dockerfile was found to publish images from this repository.');
  }
  return [{ serviceName: slug(repo.name), contextDir: dir, dockerfilePath }];
}

function matchExistingRow(serviceName, rows, usedIds) {
  const svc = slug(serviceName);
  for (const row of rows) {
    if (!row || usedIds.has(row.id)) continue;
    const base = slug(String(row.image_name || '').split('/').pop().split(':')[0]);
    if (!base) continue;
    if (base === svc || base.endsWith(`-${svc}`) || base.includes(svc)) {
      usedIds.add(row.id);
      return row;
    }
  }
  return null;
}

/**
 * Build, tag and push all application images of a pipeline run to Docker Hub.
 * Images are tagged with the commit SHA and "latest". A push is marked successful only after
 * the Docker Hub registry confirms the tag and digest.
 */
async function publishPipelineImages(runId) {
  if (publishingRuns.has(Number(runId))) {
    throw new AppError(409, 'Publishing is already in progress for this pipeline run.');
  }
  publishingRuns.add(Number(runId));
  try {
    return await runPublishPipelineImages(runId);
  } finally {
    publishingRuns.delete(Number(runId));
  }
}

async function runPublishPipelineImages(runId) {
  const { rows: runRows } = await query(
    `SELECT pr.*, r.owner, r.name AS repo_name, r.full_name AS repo_full_name, r.analysis,
            r.default_branch, r.selected_branch
     FROM pipeline_runs pr JOIN repositories r ON r.id = pr.repository_id
     WHERE pr.id = $1`,
    [runId]
  );
  const run = runRows[0];
  if (!run) throw notFound('Pipeline run not found');
  if (!run.commit_sha) throw badRequest('The pipeline run has no commit SHA yet. Sync the run and try again.');

  const hub = await settingsService.getDockerhubCredentials();
  if (!hub.username || !hub.token) {
    throw badRequest('Docker Hub credentials are not configured. Add them on the Settings page.');
  }
  const username = hub.username.toLowerCase();
  const token = hub.token;
  const sanitize = (text) => docker.sanitizeSecret(text, token);

  await docker.requireDocker();

  const shaTag = slug(run.commit_sha, 'sha').slice(0, 128);
  const tags = [shaTag, 'latest'];

  const branch = run.branch || run.selected_branch || run.default_branch || 'main';
  const ws = await prepareWorkspace({ owner: run.owner, name: run.repo_name }, branch, { commitSha: run.commit_sha });
  const targets = await discoverBuildTargets(ws.dir, {
    name: run.repo_name,
    analysis: run.analysis || {},
  });
  if (targets.length === 0) {
    throw badRequest('No buildable Docker Compose services were found in this repository.');
  }

  const { rows: existingRows } = await query(
    "SELECT * FROM docker_images WHERE pipeline_run_id = $1 AND source = 'pipeline' ORDER BY id",
    [run.id]
  );
  const usedIds = new Set();

  // Register one image row per application image (server, ai-service, client for multi-service repos).
  const plans = [];
  for (const target of targets) {
    const existing = matchExistingRow(target.serviceName, existingRows, usedIds);
    const baseName = existing
      ? slug(String(existing.image_name || '').split('/').pop())
      : slug(`${run.repo_name}-${target.serviceName}`);
    const hubRepo = slug(baseName || `${run.repo_name}-${target.serviceName}`);
    const fullRepo = `${username}/${hubRepo}`;
    const fullName = `${fullRepo}:${shaTag}`;
    let row;
    if (existing) {
      // eslint-disable-next-line no-await-in-loop
      const updated = await query(
        `UPDATE docker_images SET image_name = $2, tag = $3, full_name = $4, registry = 'docker.io',
           source = 'pipeline', build_status = 'building', push_status = 'not_pushed', digest = NULL,
           tags = $5::jsonb, updated_at = now()
         WHERE id = $1 RETURNING *`,
        [existing.id, hubRepo, shaTag, fullName, JSON.stringify(tags)]
      );
      row = updated.rows[0];
    } else {
      // eslint-disable-next-line no-await-in-loop
      const inserted = await query(
        `INSERT INTO docker_images
           (repository_id, pipeline_run_id, image_name, tag, full_name, registry, source, build_status, push_status, tags)
         VALUES ($1, $2, $3, $4, $5, 'docker.io', 'pipeline', 'building', 'not_pushed', $6::jsonb)
         RETURNING *`,
        [run.repository_id, run.id, hubRepo, shaTag, fullName, JSON.stringify(tags)]
      );
      row = inserted.rows[0];
    }
    plans.push({
      ...target,
      rowId: row.id,
      hubRepo,
      fullRepo,
      imageName: hubRepo,
      fullName,
      shaTag,
      tags,
      logs: '',
    });
  }

  // Build every image first so no partial release is pushed when a build fails.
  for (const plan of plans) {
    plan.logs += `[build] ${plan.fullRepo}:${plan.shaTag}\n`;
    // eslint-disable-next-line no-await-in-loop
    const built = await docker.buildImage({
      contextDir: plan.contextDir,
      dockerfile: plan.dockerfilePath,
      tag: `${plan.fullRepo}:${plan.shaTag}`,
    });
    const buildLogs = sanitize(built.logs || '');
    plan.logs += `${buildLogs}\n`;
    if (!built.ok) {
      // eslint-disable-next-line no-await-in-loop
      await query(
        "UPDATE docker_images SET build_status = 'failed', logs = $2, updated_at = now() WHERE id = $1 RETURNING *",
        [plan.rowId, plan.logs.slice(-60000)]
      );
      throw new AppError(500, `Docker build failed for ${plan.fullRepo}`, { logs: buildLogs });
    }
    try {
      // eslint-disable-next-line no-await-in-loop
      await docker.tagImage(`${plan.fullRepo}:${plan.shaTag}`, `${plan.fullRepo}:latest`);
      // eslint-disable-next-line no-await-in-loop
      const inspect = await docker.imageInspect(`${plan.fullRepo}:${plan.shaTag}`);
      plan.imageId = inspect ? inspect.id : null;
      plan.sizeBytes = inspect ? inspect.size : null;
      // eslint-disable-next-line no-await-in-loop
      const { rows } = await query(
        "UPDATE docker_images SET build_status = 'success', image_id = $2, size_bytes = $3, logs = $4, updated_at = now() WHERE id = $1 RETURNING *",
        [plan.rowId, plan.imageId, plan.sizeBytes, plan.logs.slice(-60000)]
      );
      if (rows[0]) emit('docker:image', rows[0]);
    } catch (err) {
      // eslint-disable-next-line no-await-in-loop
      await query(
        "UPDATE docker_images SET build_status = 'failed', logs = $2, updated_at = now() WHERE id = $1 RETURNING *",
        [plan.rowId, `${plan.logs}\n${sanitize(err.message)}`.slice(-60000)]
      );
      throw err instanceof AppError ? err : new AppError(500, `Docker tag or inspect failed for ${plan.fullRepo}`);
    }
  }

  // Push both tags and confirm each one with the Docker Hub registry.
  const results = [];
  let loginError = null;
  try {
    await docker.dockerLogin();
  } catch (err) {
    loginError = err instanceof AppError ? err : new AppError(401, 'Docker Hub login failed');
  }

  if (!loginError) {
    for (const plan of plans) {
      const digests = {};
      const confirmedTags = [];
      // Mark this image as pushing so the UI shows real progress and blocks duplicate requests.
      // eslint-disable-next-line no-await-in-loop
      const pushing = await query(
        "UPDATE docker_images SET push_status = 'pushing', updated_at = now() WHERE id = $1 RETURNING *",
        [plan.rowId]
      );
      if (pushing.rows[0]) emit('docker:image', pushing.rows[0]);
      for (const tag of plan.tags) {
        const ref = `${plan.fullRepo}:${tag}`;
        plan.logs += `[push] ${ref}\n`;
        // eslint-disable-next-line no-await-in-loop
        const pushed = await docker.pushImage(ref, { login: false });
        plan.logs += `${sanitize(pushed.logs || '')}\n`;
        if (!pushed.ok) {
          plan.logs += `Push failed for ${ref}.\n`;
          continue;
        }
        // eslint-disable-next-line no-await-in-loop
        const verification = await docker.verifyDockerHubTag({
          username,
          token,
          repository: plan.hubRepo,
          tag,
          expectedDigest: pushed.digest || null,
        });
        if (!verification.confirmed) {
          plan.logs += `Docker Hub confirmation failed for ${ref}: ${sanitize(verification.reason || 'not confirmed')}\n`;
          continue;
        }
        digests[tag] = verification.digest || pushed.digest || null;
        confirmedTags.push(tag);
        plan.logs += `[confirmed] ${ref}${digests[tag] ? ` ${digests[tag]}` : ''}\n`;
      }

      const ok = confirmedTags.length === plan.tags.length;
      const digest = digests[plan.shaTag] || digests.latest || null;
      // eslint-disable-next-line no-await-in-loop
      const { rows } = await query(
        `UPDATE docker_images SET push_status = $2, digest = $3, tags = $4::jsonb, logs = $5,
           pushed_at = CASE WHEN $2 = 'pushed' THEN now() ELSE pushed_at END, updated_at = now()
         WHERE id = $1 RETURNING *`,
        [plan.rowId, ok ? 'pushed' : 'failed', digest, JSON.stringify(ok ? plan.tags : confirmedTags), plan.logs.slice(-60000)]
      );
      if (rows[0]) emit('docker:image', rows[0]);
      results.push({
        id: plan.rowId,
        fullName: plan.fullName,
        repository: plan.fullRepo,
        tags: plan.tags,
        ok,
        digest,
        pushStatus: ok ? 'pushed' : 'failed',
      });
    }
  }

  await docker.dockerLogout().catch(() => false);

  if (loginError) throw loginError;

  const failed = results.filter((r) => !r.ok);
  const ok = failed.length === 0;
  if (ok) {
    await addNotification({
      repositoryId: run.repository_id,
      type: 'docker',
      level: 'success',
      title: 'Images pushed to Docker Hub',
      message: `${run.repo_full_name}: ${results.length} image(s) at ${shaTag} and latest`,
    });
  }
  return {
    ok,
    shaTag,
    tags,
    images: results,
    failed: failed.map((f) => f.fullName),
  };
}

module.exports = { publishPipelineImages, discoverBuildTargets, matchExistingRow, findComposeFile, COMPOSE_FILES };

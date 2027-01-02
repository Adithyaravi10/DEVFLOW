const { query } = require('../database/pool');
const github = require('./githubService');
const settingsService = require('./settingsService');
const docker = require('./dockerService');
const { AppError, badRequest, notFound } = require('../utils/errors');
const { emit } = require('./realtime');
const {
  STAGE_TEMPLATE,
  stageKeyForJob,
  mapGithubRunStatus,
  deriveStages,
  computeRunTiming,
  parseImageInfo,
  detectBuiltImage,
  summarizeRun,
} = require('../utils/pipelineStages');

const IMAGE_INFO_ARTIFACT = 'devflow-image-info';
const REPO_SYNC_INTERVAL_MS = Number(process.env.REPO_SYNC_INTERVAL_MS) || 30000;
const ACTIVE_RUN_SYNC_MIN_INTERVAL_MS = Number(process.env.ACTIVE_RUN_SYNC_INTERVAL_MS) || 4000;
let lastRepositoryScanAt = 0;
const activeRefreshesInFlight = new Map();

/** Pick the workflow_dispatch run that matches a DevFlow dispatch time. */
function pickDispatchedRun(runs, dispatchedAtMs) {
  if (!Number.isFinite(dispatchedAtMs)) return null;
  const candidates = (runs || [])
    .filter((r) => r && r.event === 'workflow_dispatch')
    .map((run) => ({ run, t: new Date(run.created_at).getTime() }))
    .filter(({ t }) => Number.isFinite(t) && t >= dispatchedAtMs - 60000 && t <= dispatchedAtMs + 30 * 60 * 1000)
    .sort((a, b) => Math.abs(a.t - dispatchedAtMs) - Math.abs(b.t - dispatchedAtMs));
  return candidates.length > 0 ? candidates[0].run : null;
}

function normalizeBranch(branch) {
  return String(branch || '').replace(/^refs\/heads\//, '') || null;
}

function actorFromRun(ghRun) {
  return ghRun.actor ? ghRun.actor.login : ghRun.triggering_actor ? ghRun.triggering_actor.login : null;
}

function runAttemptOf(ghRun) {
  return Number(ghRun.run_attempt) || 1;
}

/** Insert a GitHub Actions run as a new pipeline record. Returns null when it already exists. */
async function insertGithubRun(ghRun, repo) {
  const timing = computeRunTiming(ghRun, []);
  const { rows } = await query(
    `INSERT INTO pipeline_runs
       (repository_id, github_run_id, run_number, branch, commit_sha, commit_message, event, status, conclusion,
        html_url, actor, started_at, completed_at, duration_ms, run_attempt, github_updated_at, last_synced_at, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16, now(), COALESCE($17, now()))
     ON CONFLICT (github_run_id) DO NOTHING RETURNING *`,
    [
      repo.id,
      ghRun.id,
      ghRun.run_number || null,
      normalizeBranch(ghRun.head_branch),
      ghRun.head_sha || null,
      ghRun.head_commit ? ghRun.head_commit.message : null,
      ghRun.event || null,
      ghRun.status,
      ghRun.conclusion || null,
      ghRun.html_url || null,
      actorFromRun(ghRun),
      timing.startedAt,
      timing.completedAt,
      timing.durationMs,
      runAttemptOf(ghRun),
      ghRun.updated_at || null,
      ghRun.created_at || null,
    ]
  );
  return rows[0] || null;
}

/** Find the pending placeholder created by a DevFlow dispatch that matches this GitHub run. */
async function findPendingMatch(repo, ghRun) {
  if (ghRun.event && ghRun.event !== 'workflow_dispatch') return null;
  const branch = normalizeBranch(ghRun.head_branch);
  const ghCreated = new Date(ghRun.created_at).getTime();
  if (!branch || !Number.isFinite(ghCreated)) return null;
  const { rows } = await query(
    `SELECT * FROM pipeline_runs
     WHERE repository_id = $1 AND github_run_id IS NULL AND status IN ('queued', 'dispatched') AND branch = $2
     ORDER BY id DESC LIMIT 5`,
    [repo.id, branch]
  );
  const candidates = rows
    .map((row) => ({ row, t: new Date(row.dispatched_at || row.created_at).getTime() }))
    .filter(({ t }) => Number.isFinite(t) && t >= ghCreated - 30 * 60 * 1000 && t <= ghCreated + 5 * 60 * 1000)
    .sort((a, b) => Math.abs(a.t - ghCreated) - Math.abs(b.t - ghCreated));
  return candidates.length > 0 ? candidates[0].row : null;
}

/** Move child rows of a pending placeholder to the surviving run, then delete the placeholder. */
async function mergePendingRun(pendingRow, existingRow) {
  await query(
    `DELETE FROM pipeline_stages ps WHERE ps.pipeline_run_id = $1
       AND EXISTS (SELECT 1 FROM pipeline_stages x WHERE x.pipeline_run_id = $2 AND x.stage_key = ps.stage_key)`,
    [pendingRow.id, existingRow.id]
  );
  await query('UPDATE pipeline_stages SET pipeline_run_id = $2 WHERE pipeline_run_id = $1', [pendingRow.id, existingRow.id]);
  await query('UPDATE build_artifacts SET pipeline_run_id = $2 WHERE pipeline_run_id = $1', [pendingRow.id, existingRow.id]);
  await query('UPDATE docker_images SET pipeline_run_id = $2 WHERE pipeline_run_id = $1', [pendingRow.id, existingRow.id]);
  const { rows } = await query(
    `UPDATE pipeline_runs SET dispatched_at = COALESCE(dispatched_at, $2),
       branch = COALESCE(branch, $3), updated_at = now()
     WHERE id = $1 RETURNING *`,
    [existingRow.id, pendingRow.dispatched_at || null, pendingRow.branch || null]
  );
  await query('DELETE FROM pipeline_runs WHERE id = $1', [pendingRow.id]);
  return rows[0] || existingRow;
}

/** Pick the most useful failure lines from a job log. */
function extractFailureExcerpt(logText, maxLines = 40) {
  if (!logText) return null;
  const lines = logText
    .split(/\r?\n/)
    .map((l) => l.replace(/^\uFEFF?\d{4}-\d{2}-\d{2}T[\d:.]+Z\s?/, '').replace(/\u001b\[[0-9;]*m/g, '').trimEnd())
    .filter((l) => l.trim().length > 0);
  if (lines.length === 0) return null;
  const errorIdx = lines.findIndex((l) => /(##\[error\]|error\b|failed|FAIL\b|ERR!)/i.test(l) && !/npm (WARN|warn)/.test(l));
  if (errorIdx === -1) return lines.slice(-maxLines).join('\n');
  const start = Math.max(0, errorIdx - 4);
  return lines.slice(start, start + maxLines).join('\n');
}

function lastLines(logText, maxLines = 12) {
  if (!logText) return '';
  const lines = logText
    .split(/\r?\n/)
    .map((l) => l.replace(/^\uFEFF?\d{4}-\d{2}-\d{2}T[\d:.]+Z\s?/, '').replace(/\u001b\[[0-9;]*m/g, '').trimEnd())
    .filter((l) => l.trim().length > 0);
  return lines.slice(-maxLines).join('\n');
}

async function addNotification({ repositoryId, type, level = 'info', title, message }) {
  const { rows } = await query(
    `INSERT INTO notifications (repository_id, type, level, title, message)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [repositoryId || null, type, level, title, message || null]
  );
  emit('notification:new', rows[0]);
  return rows[0];
}

async function getRepositoryRow(repositoryId) {
  const { rows } = await query('SELECT * FROM repositories WHERE id = $1', [repositoryId]);
  if (!rows[0]) throw notFound('Repository not connected');
  return rows[0];
}

/** Start a pipeline: dispatch the DevFlow workflow on the selected branch. */
async function runPipeline(repositoryId, branch) {
  const repo = await getRepositoryRow(repositoryId);
  const ref = branch || repo.selected_branch || repo.default_branch;
  if (!ref) throw badRequest('Select a branch before running the pipeline');
  const branches = Array.isArray(repo.branches) ? repo.branches : [];
  if (branch && branches.length > 0 && !branches.some((b) => b.name === ref)) {
    throw badRequest(`Branch "${ref}" is not available on ${repo.full_name}`);
  }

  const { token } = await settingsService.getGithubToken();
  if (!token) {
    throw new AppError(400, 'A GitHub token with workflow permission is required. Add it on the Settings page.');
  }
  if (!repo.analysis || !repo.analysis.supported) {
    throw new AppError(400, 'This project type is not supported yet. DevFlow supports Node.js, React, Node.js + React and Dockerfile projects.');
  }

  // Validate the workflow on the branch we are about to dispatch. This also supports
  // manually added workflows and repositories analyzed before the workflow was added.
  let workflow = null;
  let workflowProblem = null;
  let detectionError = null;
  try {
    const detected = await github.inspectDevflowWorkflow(repo.owner, repo.name, ref);
    workflow = detected.workflow;
    workflowProblem = detected.problem;
  } catch (err) {
    detectionError = err;
  }

  if (!workflow && workflowProblem) {
    throw new AppError(
      400,
      `${workflowProblem} Add workflow_dispatch under the "on:" section of the workflow file, push it to "${ref}", then run the pipeline again.`
    );
  }
  if (!workflow && detectionError && repo.workflow_file) {
    // GitHub could not be inspected (for example a transient error); let the dispatch report it.
    workflow = { file: repo.workflow_file, name: repo.workflow_name || repo.workflow_file };
  }
  if (!workflow) {
    if (detectionError) throw detectionError;
    throw new AppError(
      400,
      `No valid DevFlow workflow was found on branch "${ref}". Add .github/workflows/devflow.yml or .github/workflows/devflow.yaml with a workflow_dispatch trigger, then re-analyze the repository.`
    );
  }

  const workflowFile = workflow.file;
  const workflowName = workflow.name || repo.workflow_name || null;
  const ciReady = Boolean(repo.analysis && repo.analysis.supported);
  if (repo.workflow_file !== workflowFile || repo.workflow_name !== workflowName || !repo.ci_ready) {
    await query(
      `UPDATE repositories SET workflow_file = $2, workflow_name = $3, ci_ready = $4, updated_at = now() WHERE id = $1`,
      [repo.id, workflowFile, workflowName, ciReady]
    );
    emit('repository:update', { id: repo.id, workflowFile, workflowName, ciReady });
  }

  const dispatchedAt = new Date();
  const dispatched = await github.triggerWorkflowDispatch({
    owner: repo.owner,
    repo: repo.name,
    workflowFile,
    ref,
  });

  const { rows } = await query(
    `INSERT INTO pipeline_runs (repository_id, branch, event, status, dispatched_at)
     VALUES ($1, $2, 'workflow_dispatch', 'queued', $3) RETURNING *`,
    [repo.id, ref, dispatchedAt]
  );
  let run = rows[0];

  // Prefer the exact run id returned by GitHub. Otherwise poll briefly to find the new run.
  if (dispatched && dispatched.workflowRunId) {
    try {
      const ghRun = await github.getWorkflowRun({ owner: repo.owner, repo: repo.name, runId: dispatched.workflowRunId });
      if (ghRun) return await attachGithubRun(run, ghRun, repo);
    } catch {
      // Fall back to listing workflow runs below.
    }
  }

  for (let attempt = 0; attempt < 6; attempt += 1) {
    await new Promise((r) => setTimeout(r, 2500));
    try {
      const runs = await github.listWorkflowRuns({ owner: repo.owner, repo: repo.name, workflowFile, branch: ref, perPage: 10 });
      const created = pickDispatchedRun(runs, dispatchedAt.getTime());
      if (created) {
        const synced = await attachGithubRun(run, created, repo);
        return synced;
      }
    } catch {
      // Keep polling; on-demand sync will match the run later.
    }
  }
  return run;
}

async function attachGithubRun(run, ghRun, repo, { force = false } = {}) {
  // If another sync already stored this GitHub run, merge the placeholder instead of duplicating it.
  const { rows: existingRows } = await query('SELECT * FROM pipeline_runs WHERE github_run_id = $1', [ghRun.id]);
  let target = run;
  if (existingRows[0]) {
    if (Number(existingRows[0].id) === Number(run.id)) target = existingRows[0];
    else target = await mergePendingRun(run, existingRows[0]);
  }
  const timing = computeRunTiming(ghRun, []);
  const attempt = runAttemptOf(ghRun);
  const { rows } = await query(
    `UPDATE pipeline_runs SET
       github_run_id = $2, run_number = $3, commit_sha = $4, commit_message = $5,
       status = $6, conclusion = $7, html_url = $8, actor = $9,
       started_at = $10, completed_at = $11, duration_ms = $12,
       event = COALESCE($13, event), branch = COALESCE($14, branch),
       run_attempt = $15, github_updated_at = $16, last_synced_at = now(),
       logs_fetched = CASE WHEN run_attempt <> $15 THEN false ELSE logs_fetched END,
       updated_at = now()
     WHERE id = $1 RETURNING *`,
    [
      target.id,
      ghRun.id,
      ghRun.run_number || null,
      ghRun.head_sha || null,
      ghRun.head_commit ? ghRun.head_commit.message : null,
      ghRun.status,
      ghRun.conclusion || null,
      ghRun.html_url || null,
      actorFromRun(ghRun),
      timing.startedAt,
      timing.completedAt,
      timing.durationMs,
      ghRun.event || null,
      normalizeBranch(ghRun.head_branch),
      attempt,
      ghRun.updated_at || null,
    ]
  );
  emit('pipeline:update', { ...rows[0], repository_name: repo.name, repository_full_name: repo.full_name });
  return syncRun(rows[0], { force });
}

/** Replace the stage rows of a run with stages derived from the real GitHub Actions jobs and steps. */
async function syncStages(runId, stages, jobLogs = new Map(), { replaceLogs = false } = {}) {
  for (const stage of stages) {
    const texts = (stage.jobIds || []).map((id) => jobLogs.get(id)).filter(Boolean);
    const logExcerpt = texts.length > 0 ? lastLines(texts.join('\n'), 200) : null;
    await query(
      `INSERT INTO pipeline_stages
         (pipeline_run_id, github_job_id, stage_key, display_name, position, status, conclusion,
          started_at, completed_at, duration_ms, steps, log_excerpt, html_url)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13)
       ON CONFLICT (pipeline_run_id, stage_key) DO UPDATE SET
         github_job_id = EXCLUDED.github_job_id, display_name = EXCLUDED.display_name,
         position = EXCLUDED.position, status = EXCLUDED.status, conclusion = EXCLUDED.conclusion,
         started_at = EXCLUDED.started_at, completed_at = EXCLUDED.completed_at,
         duration_ms = EXCLUDED.duration_ms, steps = EXCLUDED.steps,
         log_excerpt = CASE WHEN $14::boolean THEN EXCLUDED.log_excerpt
                            ELSE COALESCE(EXCLUDED.log_excerpt, pipeline_stages.log_excerpt) END,
         html_url = EXCLUDED.html_url`,
      [
        runId,
        stage.githubJobId || null,
        stage.key,
        stage.displayName,
        stage.position,
        stage.status,
        stage.conclusion || null,
        stage.startedAt || null,
        stage.completedAt || null,
        stage.durationMs === undefined ? null : stage.durationMs,
        JSON.stringify(stage.steps || []),
        logExcerpt,
        stage.htmlUrl || null,
        replaceLogs,
      ]
    );
  }
  // Delete stage rows that do not map to a real job or step (older queued placeholders).
  const keys = stages.map((stage) => stage.key);
  if (keys.length > 0) {
    await query(
      'DELETE FROM pipeline_stages WHERE pipeline_run_id = $1 AND NOT (stage_key = ANY($2::text[]))',
      [runId, keys]
    );
  }
}

/**
 * Pull the latest workflow run, jobs, artifacts and logs from GitHub and store them.
 */
async function syncRun(runRow, { fetchLogs = true, fetchArtifacts = true, force = false } = {}) {
  const { rows: repoRows } = await query('SELECT * FROM repositories WHERE id = $1', [runRow.repository_id]);
  const repo = repoRows[0];
  if (!repo || !runRow.github_run_id) return runRow;

  const [ghRun, jobs] = await Promise.all([
    github.getWorkflowRun({ owner: repo.owner, repo: repo.name, runId: runRow.github_run_id }),
    github.listRunJobs({ owner: repo.owner, repo: repo.name, runId: runRow.github_run_id }),
  ]);
  // A failed artifact request must not break the run sync. null means "not fetched", [] means "none on GitHub".
  let artifacts = null;
  if (fetchArtifacts) {
    try {
      artifacts = await github.listRunArtifacts({ owner: repo.owner, repo: repo.name, runId: runRow.github_run_id });
    } catch {
      artifacts = null;
    }
  }

  const { startedAt, completedAt, durationMs } = computeRunTiming(ghRun, jobs);
  const attempt = runAttemptOf(ghRun);
  const attemptChanged = attempt !== (Number(runRow.run_attempt) || 1);

  const { rows: updatedRows } = await query(
    `UPDATE pipeline_runs SET
       run_number = $2, commit_sha = $3, commit_message = $4, status = $5, conclusion = $6,
       html_url = $7, actor = $8, started_at = $9, completed_at = $10, duration_ms = $11,
       event = COALESCE($12, event), run_attempt = $13, github_updated_at = $14,
       last_synced_at = now(),
       logs_fetched = CASE WHEN $15::boolean THEN false ELSE logs_fetched END,
       updated_at = now()
     WHERE id = $1 RETURNING *`,
    [
      runRow.id,
      ghRun.run_number || null,
      ghRun.head_sha || null,
      ghRun.head_commit ? ghRun.head_commit.message : null,
      ghRun.status,
      ghRun.conclusion,
      ghRun.html_url,
      actorFromRun(ghRun),
      startedAt,
      completedAt,
      durationMs,
      ghRun.event || null,
      attempt,
      ghRun.updated_at || null,
      attemptChanged,
    ]
  );
  let run = updatedRows[0];

  // Download logs once the run is complete, again when a rerun attempt changes or a manual sync forces it.
  let logsByJob = null;
  const shouldFetchLogs = fetchLogs && ghRun.status === 'completed' && (force || attemptChanged || !run.logs_fetched);
  if (shouldFetchLogs) {
    logsByJob = await github.downloadRunLogs({ owner: repo.owner, repo: repo.name, runId: runRow.github_run_id });
  }
  const jobLogs = new Map();
  if (logsByJob) {
    for (const job of jobs) {
      // GitHub log archive entries are named "<job name>/<step number>_<step name>.txt"
      const matching = Object.entries(logsByJob).filter(([name]) => name.split('/')[0] === job.name);
      if (matching.length > 0) matching.sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
      const text = matching.map(([, t]) => t).join('\n');
      if (text) jobLogs.set(job.id, text);
    }
  }

  // Map the actual GitHub Actions jobs and steps to pipeline stages.
  const derivedStages = jobs.length > 0 ? deriveStages(jobs) : [];
  if (derivedStages.length > 0) {
    await syncStages(run.id, derivedStages, jobLogs, { replaceLogs: attemptChanged || Boolean(logsByJob) });
  }

  const failedSteps = [];
  let firstFailedJob = null;

  for (const job of jobs) {
    if (job.conclusion && ['failure', 'timed_out', 'startup_failure'].includes(job.conclusion)) {
      const failedStep = (job.steps || []).find((s) => s.conclusion && ['failure', 'timed_out'].includes(s.conclusion));
      failedSteps.push({ job: job.name, step: failedStep ? failedStep.name : null });
      if (!firstFailedJob) firstFailedJob = { job, logText: jobLogs.get(job.id) || null };
    }
  }

  if (logsByJob) {
    await query('UPDATE pipeline_runs SET logs_fetched = true WHERE id = $1', [run.id]);
    run.logs_fetched = true;
  }

  // Failure reason
  let failureReason = null;
  if (ghRun.conclusion && !['success', 'neutral', 'skipped'].includes(ghRun.conclusion) && run.status === 'completed') {
    if (ghRun.conclusion === 'cancelled') failureReason = 'The workflow run was cancelled.';
    else if (ghRun.conclusion === 'timed_out') failureReason = 'The workflow run timed out.';
    else if (failedSteps.length > 0) {
      failureReason = `Stage failed: ${failedSteps.map((f) => (f.step ? `${f.job} → ${f.step}` : f.job)).join(', ')}`;
      const excerpt = firstFailedJob && extractFailureExcerpt(firstFailedJob.logText, 6);
      if (excerpt) failureReason += `\n${excerpt}`;
    } else {
      failureReason = `Workflow finished with conclusion: ${ghRun.conclusion}`;
    }
  }
  if (failureReason !== run.failure_reason) {
    const { rows: r2 } = await query('UPDATE pipeline_runs SET failure_reason = $2 WHERE id = $1 RETURNING *', [run.id, failureReason]);
    run = r2[0];
  }

  if (fetchArtifacts && artifacts !== null) await syncArtifacts(repo, run, artifacts, { stages: derivedStages });

  // Notify once per attempt, when the run becomes completed.
  if (run.status === 'completed' && (runRow.status !== 'completed' || attemptChanged)) {
    const ok = run.conclusion === 'success';
    await addNotification({
      repositoryId: repo.id,
      type: 'pipeline',
      level: ok ? 'success' : 'error',
      title: ok ? `Pipeline #${run.run_number || run.id} succeeded` : `Pipeline #${run.run_number || run.id} failed`,
      message: `${repo.full_name} · ${run.branch}${ok ? '' : ` · ${(failureReason || '').split('\n')[0]}`}`,
    });
  }

  emit('pipeline:update', { ...run, repository_name: repo.name, repository_full_name: repo.full_name, repository_owner: repo.owner });
  const { rows: stageRows } = await query('SELECT * FROM pipeline_stages WHERE pipeline_run_id = $1 ORDER BY position', [run.id]);
  emit('pipeline:stages', { pipelineRunId: run.id, repositoryId: repo.id, stages: stageRows });
  return run;
}

/** Store build artifacts and register Docker images only when the workflow really built them. */
async function syncArtifacts(repo, run, artifacts, { stages = [] } = {}) {
  const list = Array.isArray(artifacts) ? artifacts : [];
  const seenIds = [];

  // Every artifact is stored first, including devflow-image-info, so the run can show it and offer a download.
  for (const artifact of list) {
    if (artifact.id !== undefined && artifact.id !== null) seenIds.push(artifact.id);
    await query(
      `INSERT INTO build_artifacts
         (repository_id, pipeline_run_id, github_artifact_id, name, size_bytes, expired, archive_download_url, created_at, expires_at, synced_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
       ON CONFLICT (github_artifact_id) DO UPDATE SET
         repository_id = EXCLUDED.repository_id, pipeline_run_id = EXCLUDED.pipeline_run_id,
         name = EXCLUDED.name, size_bytes = EXCLUDED.size_bytes, expired = EXCLUDED.expired,
         archive_download_url = EXCLUDED.archive_download_url, created_at = EXCLUDED.created_at,
         expires_at = EXCLUDED.expires_at, synced_at = now()`,
      [repo.id, run.id, artifact.id, artifact.name, artifact.size_in_bytes, Boolean(artifact.expired), artifact.archive_download_url, artifact.created_at, artifact.expires_at]
    );
  }

  // Drop records for artifacts that GitHub no longer lists for this run (deleted or purged).
  if (seenIds.length > 0) {
    await query(
      'DELETE FROM build_artifacts WHERE pipeline_run_id = $1 AND github_artifact_id IS NOT NULL AND NOT (github_artifact_id = ANY($2::bigint[]))',
      [run.id, seenIds]
    );
  } else {
    await query('DELETE FROM build_artifacts WHERE pipeline_run_id = $1 AND github_artifact_id IS NOT NULL', [run.id]);
  }

  for (const artifact of list) {
    if (artifact.name !== IMAGE_INFO_ARTIFACT) continue;
    // An expired artifact cannot be downloaded. Its record stays visible as expired.
    if (artifact.expired) continue;
    const files = await github.downloadArtifact(artifact.archive_download_url);
    const infoText = files && Object.values(files).map((b) => b.toString('utf8')).join('\n');
    const info = parseImageInfo(infoText);
    // Create records only when the run has real evidence of built Docker images.
    if (!info || !detectBuiltImage({ info, stages })) continue;
    const entries = Array.isArray(info.images) && info.images.length > 0
      ? info.images
      : [{ name: info.image, image_id: info.image_id, size_bytes: info.size_bytes, digest: info.digest, registry: info.registry, pushed: info.pushed, built: info.built }];
    const { rows: existingRows } = await query(
      "SELECT * FROM docker_images WHERE pipeline_run_id = $1 AND source = 'pipeline' ORDER BY id",
      [run.id]
    );

    const findExistingImage = (imageName, ref) => (existingRows || []).find((row) => {
      if (!row) return false;
      if (row.full_name === ref || row.image_name === imageName || row.image_name === ref) return true;
      const rowName = String(row.image_name || '').split('/').pop();
      const rowRepo = String(row.full_name || '').split(':')[0].split('/').pop();
      return rowName === imageName || rowRepo === imageName;
    });

    for (const entry of entries) {
      const ref = entry.name;
      if (!ref) continue;
      if (String(entry.built) === 'false' || String(entry.built) === '0') continue;
      const lastColon = ref.lastIndexOf(':');
      const lastSlash = ref.lastIndexOf('/');
      const imageName = lastColon > lastSlash ? ref.slice(0, lastColon) : ref;
      const tag = lastColon > lastSlash ? ref.slice(lastColon + 1) : 'latest';
      const registry = entry.registry || (ref.includes('/') ? ref.split('/')[0] : 'docker.io');
      const entryPushed = String(entry.pushed) === 'true' || String(entry.pushed) === '1';
      const existing = findExistingImage(imageName, ref);

      if (existing) {
        // Keep published records, tags and deployments intact. Update only the build metadata.
        const alreadyPublished = existing.push_status === 'pushed';
        const pushStatus = alreadyPublished || entryPushed ? 'pushed' : existing.push_status || 'not_pushed';
        // eslint-disable-next-line no-await-in-loop
        const { rows } = await query(
          `UPDATE docker_images SET image_id = $2, size_bytes = $3, digest = $4, registry = $5,
             build_status = 'success', push_status = $6,
             pushed_at = CASE WHEN $6 = 'pushed' AND pushed_at IS NULL THEN now() ELSE pushed_at END,
             updated_at = now()
           WHERE id = $1 RETURNING *`,
          [
            existing.id,
            entry.image_id || existing.image_id || null,
            entry.size_bytes ? Number(entry.size_bytes) : existing.size_bytes ?? null,
            existing.digest || entry.digest || null,
            existing.registry || registry,
            pushStatus,
          ]
        );
        if (rows[0]) {
          Object.assign(existing, rows[0]);
          emit('docker:image', rows[0]);
          if (rows[0].push_status === 'pushed' || entryPushed) {
            try {
              const renderAutoDeploy = require('./renderAutoDeployService');
              renderAutoDeploy.maybeAutoDeploy({
                repositoryId: repo.id,
                pipelineRunId: run.id,
                dockerImageId: rows[0].id,
                imageRef: rows[0].full_name,
              }).catch(() => {});
            } catch {
              // ignore
            }
          }
        }
        continue;
      }

      // eslint-disable-next-line no-await-in-loop
      const { rows } = await query(
        `INSERT INTO docker_images
           (repository_id, pipeline_run_id, image_name, tag, full_name, image_id, size_bytes, digest, registry, source, build_status, push_status, pushed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pipeline', 'success', $10, now())
         RETURNING *`,
        [
          repo.id,
          run.id,
          imageName,
          tag,
          ref,
          entry.image_id || null,
          entry.size_bytes ? Number(entry.size_bytes) : null,
          entry.digest || null,
          registry,
          entryPushed ? 'pushed' : 'not_pushed',
        ]
      );
      existingRows.push(rows[0]);
      emit('docker:image', rows[0]);
      if (rows[0].push_status === 'pushed' || entryPushed) {
        try {
          const renderAutoDeploy = require('./renderAutoDeployService');
          renderAutoDeploy.maybeAutoDeploy({
            repositoryId: repo.id,
            pipelineRunId: run.id,
            dockerImageId: rows[0].id,
            imageRef: rows[0].full_name,
          }).catch(() => {});
        } catch {
          // ignore
        }
      }
    }
  }
}

/** Find the pending run created by a dispatch that did not yet have a GitHub run id. */
async function reconcileDispatchedRuns() {
  const { rows: pending } = await query(
    `SELECT pr.*, r.owner, r.name AS repo_name, r.workflow_file
     FROM pipeline_runs pr JOIN repositories r ON r.id = pr.repository_id
     WHERE pr.github_run_id IS NULL AND pr.status IN ('queued', 'dispatched')`
  );
  for (const run of pending) {
    if (!run.workflow_file) continue;
    try {
      const runs = await github.listWorkflowRuns({
        owner: run.owner,
        repo: run.repo_name,
        workflowFile: run.workflow_file,
        branch: run.branch,
        perPage: 10,
      });
      const dispatchedAt = new Date(run.dispatched_at || run.created_at).getTime();
      const match = pickDispatchedRun(runs, dispatchedAt);
      if (match) {
        const repoRow = await getRepositoryRow(run.repository_id);
        await attachGithubRun(run, match, repoRow);
      } else {
        await query('UPDATE pipeline_runs SET last_synced_at = now() WHERE id = $1', [run.id]);
      }
    } catch (err) {
      // Ignore per-run polling errors.
    }
  }
}

/**
 * Sync recent GitHub Actions runs for one repository.
 * Detects new runs, reruns (run_attempt changes) and runs whose status or details changed.
 * Existing pipeline rows are reused, so no duplicate records are created.
 */
async function syncRepositoryRuns(repo, { perPage = 20, importLimit = 5, forceRunId = null, targetRunId = null } = {}) {
  const summary = {
    repositoryId: repo.id,
    repositoryFullName: repo.full_name,
    total: 0,
    newRuns: 0,
    updatedRuns: 0,
    syncedRuns: 0,
    unchangedRuns: 0,
    skippedNew: 0,
    errors: [],
    targetSynced: false,
    targetResolvedRunId: null,
  };
  if (!repo.workflow_file) return summary;

  const runs = await github.listWorkflowRuns({
    owner: repo.owner,
    repo: repo.name,
    workflowFile: repo.workflow_file,
    perPage,
  });
  summary.total = runs.length;
  const targetGithubId = forceRunId !== null && forceRunId !== undefined ? String(forceRunId) : null;

  for (const ghRun of runs) {
    let isTarget = targetGithubId !== null && String(ghRun.id) === targetGithubId;
    try {
      const { rows: existingRows } = await query('SELECT * FROM pipeline_runs WHERE github_run_id = $1', [ghRun.id]);
      let row = existingRows[0] || null;

      if (row) {
        // Remove a pending placeholder that duplicates an already stored GitHub run.
        const pending = await findPendingMatch(repo, ghRun);
        if (pending && Number(pending.id) !== Number(row.id)) {
          const merged = await mergePendingRun(pending, row);
          if (targetRunId !== null && targetRunId !== undefined && Number(pending.id) === Number(targetRunId)) {
            isTarget = true;
            summary.targetResolvedRunId = merged.id;
          }
          row = merged;
        }
        if (targetRunId !== null && targetRunId !== undefined && Number(row.id) === Number(targetRunId)) isTarget = true;
        const attempt = runAttemptOf(ghRun);
        const rowAttempt = Number(row.run_attempt) || 1;
        const ghUpdated = ghRun.updated_at ? new Date(ghRun.updated_at).getTime() : null;
        const rowUpdated = row.github_updated_at ? new Date(row.github_updated_at).getTime() : null;
        const changed =
          rowAttempt !== attempt ||
          row.status !== ghRun.status ||
          (row.conclusion || null) !== (ghRun.conclusion || null) ||
          (ghUpdated !== null && (rowUpdated === null || ghUpdated > rowUpdated)) ||
          (ghRun.head_sha && row.commit_sha && row.commit_sha !== ghRun.head_sha);

        if (changed || isTarget) {
          const synced = await syncRun(row, { fetchLogs: true, fetchArtifacts: true, force: isTarget });
          summary.updatedRuns += 1;
          summary.syncedRuns += 1;
          if (isTarget) {
            summary.targetSynced = true;
            summary.targetResolvedRunId = synced.id;
          }
        } else {
          summary.unchangedRuns += 1;
        }
        continue;
      }

      const pending = await findPendingMatch(repo, ghRun);
      if (pending) {
        if (targetRunId !== null && targetRunId !== undefined && Number(pending.id) === Number(targetRunId)) isTarget = true;
        const synced = await attachGithubRun(pending, ghRun, repo, { force: isTarget });
        summary.newRuns += 1;
        summary.syncedRuns += 1;
        if (isTarget) {
          summary.targetSynced = true;
          summary.targetResolvedRunId = synced.id;
        }
        continue;
      }

      if (summary.newRuns >= importLimit) {
        summary.skippedNew += 1;
        continue;
      }

      const created = await insertGithubRun(ghRun, repo);
      if (!created) {
        const { rows: raced } = await query('SELECT * FROM pipeline_runs WHERE github_run_id = $1', [ghRun.id]);
        if (!raced[0]) continue;
        row = raced[0];
        if (targetRunId !== null && targetRunId !== undefined && Number(row.id) === Number(targetRunId)) isTarget = true;
        await syncRun(row, { fetchLogs: true, fetchArtifacts: true, force: isTarget });
      } else {
        await syncRun(created, { fetchLogs: true, fetchArtifacts: true });
      }
      summary.newRuns += 1;
      summary.syncedRuns += 1;
    } catch (err) {
      if (isTarget) throw err;
      summary.errors.push(`run ${ghRun.id}: ${err.message}`);
    }
  }

  if (summary.syncedRuns > 0) {
    emit('pipeline:update', {
      repositoryId: repo.id,
      repositoryFullName: repo.full_name,
      newRuns: summary.newRuns,
      updatedRuns: summary.updatedRuns,
      syncedRuns: summary.syncedRuns,
    });
  }
  return summary;
}

/**
 * On-demand refresh of one active run. Works in serverless mode because it runs inside
 * the API request (for example GET /api/pipelines/:id) instead of a background timer.
 */
async function refreshRunIfActive(runId, { minIntervalMs = ACTIVE_RUN_SYNC_MIN_INTERVAL_MS, force = false } = {}) {
  const key = Number(runId);
  if (activeRefreshesInFlight.has(key)) return activeRefreshesInFlight.get(key);
  const task = (async () => {
    const { rows } = await query(
      `SELECT pr.*, r.owner, r.name AS repo_name, r.full_name AS repo_full_name, r.workflow_file
       FROM pipeline_runs pr JOIN repositories r ON r.id = pr.repository_id WHERE pr.id = $1`,
      [key]
    );
    const run = rows[0];
    if (!run || run.status === 'completed') return run || null;
    if (!force && run.last_synced_at) {
      const last = new Date(run.last_synced_at).getTime();
      if (Number.isFinite(last) && Date.now() - last < minIntervalMs) return run;
    }
    if (!run.github_run_id) {
      if (!run.workflow_file) return run;
      const runs = await github.listWorkflowRuns({
        owner: run.owner,
        repo: run.repo_name,
        workflowFile: run.workflow_file,
        branch: run.branch,
        perPage: 10,
      });
      const match = pickDispatchedRun(runs, new Date(run.dispatched_at || run.created_at).getTime());
      if (!match) {
        await query('UPDATE pipeline_runs SET last_synced_at = now() WHERE id = $1', [key]);
        return run;
      }
      const repoRow = await getRepositoryRow(run.repository_id);
      return attachGithubRun(run, match, repoRow);
    }
    return syncRun(run);
  })();
  activeRefreshesInFlight.set(key, task);
  try {
    return await task;
  } finally {
    activeRefreshesInFlight.delete(key);
  }
}

/** Refresh recent active runs for one repository or for the whole dashboard. */
async function refreshStaleActiveRuns({ repositoryId = null, limit = 5 } = {}) {
  const params = [];
  let repoClause = '';
  if (repositoryId !== null && repositoryId !== undefined) {
    params.push(Number(repositoryId));
    repoClause = ` AND pr.repository_id = $${params.length}`;
  }
  params.push(Math.max(1, Number(limit) || 5));
  const { rows } = await query(
    `SELECT pr.id FROM pipeline_runs pr
     WHERE pr.status <> 'completed' AND pr.updated_at > now() - interval '2 hours'${repoClause}
     ORDER BY pr.updated_at DESC LIMIT $${params.length}`,
    params
  );
  if (rows.length === 0) return 0;
  const results = await Promise.allSettled(rows.map((row) => refreshRunIfActive(row.id)));
  return results.filter((r) => r.status === 'fulfilled').length;
}

/** Background scan: recent workflow runs of every repository with a configured DevFlow workflow. */
async function syncRecentRepositoryRuns() {
  const { rows: repos } = await query('SELECT * FROM repositories WHERE workflow_file IS NOT NULL ORDER BY id');
  for (const repo of repos) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await syncRepositoryRuns(repo, { perPage: 10, importLimit: 3 });
    } catch (err) {
      console.error(`[pipeline] repository sync failed for ${repo.full_name}: ${err.message}`);
    }
  }
}

/** Background sync for active runs plus a throttled scan for new runs and reruns. */
async function syncActiveRuns() {
  await reconcileDispatchedRuns();
  const { rows: active } = await query(
    `SELECT pr.*, r.owner, r.name AS repo_name
     FROM pipeline_runs pr JOIN repositories r ON r.id = pr.repository_id
     WHERE pr.github_run_id IS NOT NULL AND pr.status <> 'completed'
       AND pr.updated_at > now() - interval '2 hours'`
  );
  for (const run of active) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await syncRun(run);
    } catch (err) {
      console.error(`[pipeline] sync failed for run ${run.id}: ${err.message}`);
    }
  }
  const now = Date.now();
  if (now - lastRepositoryScanAt >= REPO_SYNC_INTERVAL_MS) {
    lastRepositoryScanAt = now;
    await syncRecentRepositoryRuns();
  }
  try {
    const renderAutoDeploy = require('./renderAutoDeployService');
    await renderAutoDeploy.refreshRenderDeployments({ limit: 10 });
  } catch {
    // ignore
  }
}

/** Manual Sync Now for one pipeline run: force-refresh it and pull new runs/reruns of its repository. */
async function syncPipelineNow(runId) {
  const { rows } = await query(
    `SELECT pr.*, r.owner, r.name AS repo_name, r.full_name AS repo_full_name, r.workflow_file
     FROM pipeline_runs pr JOIN repositories r ON r.id = pr.repository_id WHERE pr.id = $1`,
    [runId]
  );
  const row = rows[0];
  if (!row) throw notFound('Pipeline run not found');
  const repo = {
    id: row.repository_id,
    owner: row.owner,
    name: row.repo_name,
    full_name: row.repo_full_name,
    workflow_file: row.workflow_file,
  };

  let summary;
  if (repo.workflow_file) {
    summary = await syncRepositoryRuns(repo, {
      perPage: 25,
      importLimit: 20,
      forceRunId: row.github_run_id,
      targetRunId: row.id,
    });
  } else if (row.github_run_id) {
    const synced = await syncRun(row, { fetchLogs: true, fetchArtifacts: true, force: true });
    summary = {
      repositoryId: repo.id,
      repositoryFullName: repo.full_name,
      total: 1,
      newRuns: 0,
      updatedRuns: 1,
      syncedRuns: 1,
      unchangedRuns: 0,
      skippedNew: 0,
      errors: [],
      targetSynced: true,
      targetResolvedRunId: synced.id,
    };
  } else {
    throw badRequest('No DevFlow workflow is configured for this repository');
  }

  let resolvedId = summary.targetResolvedRunId || row.id;
  // A linked run may be older than the recent-run page or have no workflow file configured.
  if (!summary.targetSynced && row.github_run_id) {
    const { rows: freshRows } = await query('SELECT * FROM pipeline_runs WHERE id = $1', [resolvedId]);
    const fresh = freshRows[0];
    if (fresh && fresh.github_run_id) {
      const synced = await syncRun(fresh, { fetchLogs: true, fetchArtifacts: true, force: true });
      resolvedId = synced.id;
      summary.updatedRuns += 1;
      summary.syncedRuns += 1;
      summary.targetSynced = true;
    }
  }

  let { rows: finalRows } = await query('SELECT * FROM pipeline_runs WHERE id = $1', [resolvedId]);
  if (!finalRows[0]) {
    ({ rows: finalRows } = await query('SELECT * FROM pipeline_runs WHERE id = $1', [row.id]));
  }
  const finalRow = finalRows[0];
  if (!finalRow) throw notFound('Pipeline run not found');
  return {
    runId: finalRow.id,
    summary: {
      ...summary,
      targetSynced: Boolean(summary.targetSynced),
      runAttempt: Number(finalRow.run_attempt) || 1,
      githubRunId: finalRow.github_run_id || null,
      status: finalRow.status,
      conclusion: finalRow.conclusion || null,
      pending: !finalRow.github_run_id,
    },
  };
}

const RERUN_POLL_ATTEMPTS = Number(process.env.RERUN_POLL_ATTEMPTS) || 4;
const RERUN_POLL_INTERVAL_MS = Number(process.env.RERUN_POLL_INTERVAL_MS) || 1000;

/**
 * Re-run all jobs of the selected workflow run on GitHub Actions, then sync the run.
 * Reuses the same pipeline record, so no duplicate record is created.
 */
async function rerunPipeline(runId) {
  const { rows } = await query(
    `SELECT pr.*, r.owner, r.name AS repo_name, r.full_name AS repo_full_name, r.workflow_file
     FROM pipeline_runs pr JOIN repositories r ON r.id = pr.repository_id WHERE pr.id = $1`,
    [runId]
  );
  const row = rows[0];
  if (!row) throw notFound('Pipeline run not found');
  if (!row.github_run_id) {
    throw badRequest('This pipeline run is not linked to a GitHub Actions run yet. Wait for the dispatch to start, then try again.');
  }
  const owner = row.owner;
  const repoName = row.repo_name;
  const githubRunId = row.github_run_id;

  const current = await github.getWorkflowRun({ owner, repo: repoName, runId: githubRunId });
  if (!current || current.status !== 'completed') {
    throw new AppError(409, 'This workflow is still running. Wait for it to finish before you rerun it.');
  }
  const attemptBefore = runAttemptOf(current);

  await github.rerunWorkflowRun({ owner, repo: repoName, runId: githubRunId });

  // Wait briefly for GitHub to report the new attempt or a non-completed status.
  for (let i = 0; i < RERUN_POLL_ATTEMPTS; i += 1) {
    let refreshed = null;
    try {
      // eslint-disable-next-line no-await-in-loop
      refreshed = await github.getWorkflowRun({ owner, repo: repoName, runId: githubRunId });
    } catch {
      refreshed = null;
    }
    if (refreshed && (runAttemptOf(refreshed) > attemptBefore || refreshed.status !== 'completed')) break;
    if (i < RERUN_POLL_ATTEMPTS - 1) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => setTimeout(resolve, RERUN_POLL_INTERVAL_MS));
    }
  }

  const sync = await syncPipelineNow(row.id);
  const { rows: freshRows } = await query('SELECT * FROM pipeline_runs WHERE id = $1', [sync.runId]);
  const finalRow = freshRows[0] || row;

  return {
    runId: finalRow.id,
    rerun: {
      triggered: true,
      attemptBefore,
      runAttempt: Number(finalRow.run_attempt) || attemptBefore + 1,
      githubRunId: finalRow.github_run_id || githubRunId,
      status: finalRow.status,
      conclusion: finalRow.conclusion || null,
    },
    sync: sync.summary,
  };
}

/** Manual Sync Now for all repositories: import new runs and refresh changed runs/reruns. */
async function syncAllRepositories({ perPage = 20, importLimit = 20 } = {}) {
  const { rows: repos } = await query('SELECT * FROM repositories WHERE workflow_file IS NOT NULL ORDER BY id');
  const totals = {
    repositories: repos.length,
    total: 0,
    newRuns: 0,
    updatedRuns: 0,
    syncedRuns: 0,
    unchangedRuns: 0,
    skippedNew: 0,
    errors: [],
  };
  const repoErrors = [];
  for (const repo of repos) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const result = await syncRepositoryRuns(repo, { perPage, importLimit });
      totals.total += result.total;
      totals.newRuns += result.newRuns;
      totals.updatedRuns += result.updatedRuns;
      totals.syncedRuns += result.syncedRuns;
      totals.unchangedRuns += result.unchangedRuns;
      totals.skippedNew += result.skippedNew;
      totals.errors.push(...result.errors.map((e) => `${repo.full_name}: ${e}`));
    } catch (err) {
      repoErrors.push(err);
      totals.errors.push(`${repo.full_name}: ${err.message}`);
    }
  }
  if (repos.length > 0 && repoErrors.length === repos.length) throw repoErrors[0];
  try {
    const renderAutoDeploy = require('./renderAutoDeployService');
    await renderAutoDeploy.refreshRenderDeployments({ limit: 10 });
  } catch {
    // ignore
  }
  return totals;
}

async function getRunWithDetails(runId) {
  const { rows } = await query(
    `SELECT pr.*, r.full_name AS repository_full_name, r.name AS repository_name, r.owner AS repository_owner
     FROM pipeline_runs pr JOIN repositories r ON r.id = pr.repository_id WHERE pr.id = $1`,
    [runId]
  );
  const run = rows[0];
  if (!run) throw notFound('Pipeline run not found');
  const [stages, artifacts, images, notifications] = await Promise.all([
    query('SELECT * FROM pipeline_stages WHERE pipeline_run_id = $1 ORDER BY position', [run.id]),
    query('SELECT id, name, size_bytes, expired, created_at, expires_at FROM build_artifacts WHERE pipeline_run_id = $1 ORDER BY created_at DESC', [run.id]),
    query('SELECT * FROM docker_images WHERE pipeline_run_id = $1 ORDER BY created_at DESC', [run.id]),
    query('SELECT * FROM notifications WHERE repository_id = $1 AND type = $2 ORDER BY created_at DESC LIMIT 5', [run.repository_id, 'pipeline']),
  ]);
  const annotatedImages = await docker.annotateImageAccess(images.rows);
  const summary = summarizeRun({ ...run, stages: stages.rows, images: annotatedImages, artifacts: artifacts.rows });
  return { ...run, stages: stages.rows, artifacts: artifacts.rows, images: annotatedImages, notifications: notifications.rows, summary };
}

module.exports = {
  STAGE_TEMPLATE,
  stageKeyForJob,
  mapGithubRunStatus,
  pickDispatchedRun,
  extractFailureExcerpt,
  runPipeline,
  syncRun,
  syncStages,
  refreshRunIfActive,
  refreshStaleActiveRuns,
  syncActiveRuns,
  syncRepositoryRuns,
  syncPipelineNow,
  rerunPipeline,
  syncAllRepositories,
  reconcileDispatchedRuns,
  getRunWithDetails,
  addNotification,
  syncArtifacts,
  deriveStages,
  computeRunTiming,
  detectBuiltImage,
  summarizeRun,
};

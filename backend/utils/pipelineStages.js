/**
 * Pure GitHub Actions job/step → pipeline stage helpers.
 * No network or database access, so every function can be unit-tested directly.
 */

const STAGE_TEMPLATE = [
  { key: 'checkout', displayName: 'Repository Checkout', position: 1 },
  { key: 'install', displayName: 'Dependency Installation', position: 2 },
  { key: 'build', displayName: 'Application Build', position: 3 },
  { key: 'test', displayName: 'Automated Testing', position: 4 },
  { key: 'artifact', displayName: 'Artifact Generation', position: 5 },
  { key: 'docker', displayName: 'Docker Image Creation', position: 6 },
];

const STAGE_BY_KEY = new Map(STAGE_TEMPLATE.map((stage) => [stage.key, stage]));

const FAILED_CONCLUSIONS = ['failure', 'timed_out', 'startup_failure', 'cancelled', 'action_required'];
const INFRA_STEP_RE = /^(set up job|complete job|initialize containers|stop containers|start containers|post\s+.+|pre\s+.+)$/;

function normalizeName(name) {
  return String(name || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Infrastructure steps created by the GitHub Actions runner, not by the workflow. */
function isInfrastructureStep(stepName) {
  const name = normalizeName(stepName);
  if (!name) return true;
  return INFRA_STEP_RE.test(name);
}

/** A step that builds, pushes, tags or saves a Docker image (not Docker Compose validation). */
function isDockerImageStep(stepName) {
  const name = normalizeName(stepName);
  if (!name || isInfrastructureStep(name)) return false;
  if (name.includes('compose')) return false;
  return /\bdocker\b/.test(name) && /\b(build|buildx|push|tag|save|create)\b/.test(name);
}

/** Map a GitHub Actions job name to a canonical pipeline stage key. Returns null for unrelated jobs. */
function stageKeyForJob(jobName) {
  const name = normalizeName(jobName);
  if (!STAGE_BY_KEY.has(name)) {
    if (!name) return null;
    if (name.includes('checkout') || name.includes('check out')) return 'checkout';
    if (name.includes('install') || name.includes('dependenc')) return 'install';
    // "Validate Docker Compose" checks a file; it does not build an image.
    if (name.includes('compose') && !/(build|push|image)/.test(name)) return null;
    if (name.includes('docker') || name.includes('image')) return 'docker';
    if (/\btests?\b/.test(name) || name.includes('jest') || name.includes('vitest') || name.includes('pytest')) return 'test';
    if (name.includes('artifact')) return 'artifact';
    if (name.includes('build')) return 'build';
    return null;
  }
  return name;
}

/** Map a workflow step name to a canonical pipeline stage key. Returns null for other steps. */
function stageKeyForStep(stepName) {
  const name = normalizeName(stepName);
  if (!name || isInfrastructureStep(name)) return null;
  if (name.includes('checkout') || name.includes('check out')) return 'checkout';
  if (name.includes('install') || name.includes('dependenc') || name.includes('npm ci')) return 'install';
  if (isDockerImageStep(name)) return 'docker';
  if (/\btests?\b/.test(name) || name.includes('jest') || name.includes('vitest') || name.includes('pytest')) return 'test';
  if (name.includes('artifact')) return 'artifact';
  if (/\bbuild\b/.test(name) || name.includes('compile') || name.includes('bundle')) return 'build';
  return null;
}

function slugify(name) {
  return normalizeName(name).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'step';
}

function formatJobName(name) {
  return String(name || 'Job')
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function toStepRecord(step) {
  return {
    number: step.number,
    name: step.name,
    status: step.status || 'queued',
    conclusion: step.conclusion || null,
    startedAt: step.started_at || step.startedAt || null,
    completedAt: step.completed_at || step.completedAt || null,
  };
}

function statusFromSteps(steps) {
  if (!steps || steps.length === 0) return { status: 'queued', conclusion: null };
  const states = steps.map((s) => normalizeName(s.status) || 'queued');
  const incomplete = states.find((s) => s !== 'completed');
  if (incomplete) {
    const status = states.includes('in_progress')
      ? 'in_progress'
      : states.includes('queued') || states.includes('pending') || states.includes('waiting') || states.includes('requested')
        ? 'queued'
        : incomplete;
    return { status, conclusion: null };
  }
  const conclusions = steps.map((s) => normalizeName(s.conclusion));
  const failed = conclusions.find((c) => FAILED_CONCLUSIONS.includes(c));
  if (failed) return { status: 'completed', conclusion: failed };
  if (conclusions.some((c) => c === 'success')) return { status: 'completed', conclusion: 'success' };
  if (conclusions.length > 0 && conclusions.every((c) => c === 'skipped')) return { status: 'completed', conclusion: 'skipped' };
  return { status: 'completed', conclusion: conclusions[0] || 'success' };
}

function spanFrom(items, getStart, getEnd) {
  const starts = items
    .map((item) => (getStart(item) ? new Date(getStart(item)).getTime() : NaN))
    .filter((v) => Number.isFinite(v));
  const ends = items
    .map((item) => (getEnd(item) ? new Date(getEnd(item)).getTime() : NaN))
    .filter((v) => Number.isFinite(v));
  return {
    startedAtMs: starts.length ? Math.min(...starts) : null,
    endedAtMs: ends.length ? Math.max(...ends) : null,
  };
}

/**
 * Derive pipeline stages from the real GitHub Actions jobs and steps.
 * - Known job names map to the six DevFlow stages.
 * - Unknown jobs (for example "validate") are split into stages by their actual steps.
 * - Only jobs/steps that really exist in the run become stages. Nothing is invented or left queued.
 */
function deriveStages(jobs = []) {
  const stages = [];
  const byKey = new Map();
  let customOrder = 0;

  const recomputeFromSteps = (stage) => {
    const state = statusFromSteps(stage.steps);
    stage.status = state.status;
    stage.conclusion = state.conclusion;
    const span = spanFrom(stage.steps, (s) => s.startedAt, (s) => s.completedAt);
    stage.startedAt = span.startedAtMs !== null ? new Date(span.startedAtMs).toISOString() : null;
    stage.completedAt = stage.status === 'completed' && span.endedAtMs !== null ? new Date(span.endedAtMs).toISOString() : null;
    stage.durationMs =
      span.startedAtMs !== null && span.endedAtMs !== null ? Math.max(0, span.endedAtMs - span.startedAtMs) : null;
  };

  for (const job of jobs) {
    if (!job) continue;
    const jobKey = stageKeyForJob(job.name);

    if (jobKey) {
      const tpl = STAGE_BY_KEY.get(jobKey);
      const startedAt = job.started_at || null;
      const completedAt = job.status === 'completed' ? job.completed_at || null : null;
      const durationMs =
        startedAt && completedAt ? Math.max(0, new Date(completedAt).getTime() - new Date(startedAt).getTime()) : null;
      let key = jobKey;
      if (byKey.has(key)) key = `${jobKey}-${job.id || byKey.size}`;
      const stage = {
        key,
        displayName: tpl.displayName,
        position: 0,
        githubJobId: job.id || null,
        jobIds: [job.id].filter((id) => id !== undefined && id !== null),
        status: job.status || 'queued',
        conclusion: job.conclusion || null,
        startedAt,
        completedAt,
        durationMs,
        steps: (job.steps || []).map(toStepRecord),
        htmlUrl: job.html_url || null,
        order: tpl.position,
        fromSteps: false,
      };
      byKey.set(key, stage);
      stages.push(stage);
      continue;
    }

    const meaningfulSteps = (job.steps || [])
      .map(toStepRecord)
      .filter((step) => step.name && !isInfrastructureStep(step.name));

    if (meaningfulSteps.length === 0) {
      // No usable steps yet (queued job): keep one stage with the real job status.
      let key = `job-${job.id || byKey.size}`;
      while (byKey.has(key)) key = `${key}-x`;
      const startedAt = job.started_at || null;
      const completedAt = job.status === 'completed' ? job.completed_at || null : null;
      const stage = {
        key,
        displayName: formatJobName(job.name),
        position: 0,
        githubJobId: job.id || null,
        jobIds: [job.id].filter((id) => id !== undefined && id !== null),
        status: job.status || 'queued',
        conclusion: job.conclusion || null,
        startedAt,
        completedAt,
        durationMs:
          startedAt && completedAt ? Math.max(0, new Date(completedAt).getTime() - new Date(startedAt).getTime()) : null,
        steps: [],
        htmlUrl: job.html_url || null,
        order: 1000 + customOrder,
        fromSteps: false,
      };
      customOrder += 1;
      byKey.set(key, stage);
      stages.push(stage);
      continue;
    }

    for (const step of meaningfulSteps) {
      const mappedKey = stageKeyForStep(step.name);
      const tpl = mappedKey ? STAGE_BY_KEY.get(mappedKey) : null;
      let key = mappedKey || `step-${slugify(step.name)}`;
      const existing = byKey.get(key);

      if (existing && existing.fromSteps) {
        existing.steps.push(step);
        if (job.id !== undefined && job.id !== null && !existing.jobIds.includes(job.id)) existing.jobIds.push(job.id);
        recomputeFromSteps(existing);
        continue;
      }

      // Same display name already used by a separate job stage: keep this stage unique.
      if (existing && !existing.fromSteps) key = `${key}-${job.id || byKey.size}-${customOrder}`;

      const stage = {
        key,
        displayName: tpl ? tpl.displayName : step.name,
        position: 0,
        githubJobId: job.id || null,
        jobIds: [job.id].filter((id) => id !== undefined && id !== null),
        status: 'queued',
        conclusion: null,
        startedAt: null,
        completedAt: null,
        durationMs: null,
        steps: [step],
        htmlUrl: job.html_url || null,
        order: tpl ? tpl.position : 1000 + customOrder,
        fromSteps: true,
      };
      if (!tpl) customOrder += 1;
      recomputeFromSteps(stage);
      byKey.set(key, stage);
      stages.push(stage);
    }
  }

  stages.sort((a, b) => a.order - b.order);
  return stages.map((stage, index) => {
    const { order, fromSteps, ...rest } = stage;
    return { ...rest, position: index + 1 };
  });
}

/**
 * Compute run start, finish and duration from the GitHub run and its jobs.
 * GitHub can omit completed_at; then updated_at or the last job end time is used.
 */
function computeRunTiming(ghRun = {}, jobs = []) {
  const toMs = (value) => {
    if (!value) return null;
    const t = new Date(value).getTime();
    return Number.isFinite(t) ? t : null;
  };
  const jobStarts = (jobs || []).map((job) => toMs(job && job.started_at)).filter((v) => v !== null);
  const jobEnds = (jobs || []).map((job) => toMs(job && job.completed_at)).filter((v) => v !== null);

  let startedMs = toMs(ghRun.run_started_at);
  if (startedMs === null) startedMs = toMs(ghRun.created_at);
  if (startedMs === null && jobStarts.length > 0) startedMs = Math.min(...jobStarts);

  const isCompleted = ghRun.status === 'completed';
  let endedMs = null;
  if (isCompleted) {
    endedMs = toMs(ghRun.completed_at);
    if (endedMs === null) endedMs = toMs(ghRun.updated_at);
    if (endedMs === null && jobEnds.length > 0) endedMs = Math.max(...jobEnds);
  }
  if (endedMs !== null && startedMs !== null && endedMs < startedMs) endedMs = startedMs;

  const durationMs = startedMs !== null && endedMs !== null ? Math.max(0, endedMs - startedMs) : null;
  return {
    startedAt: startedMs !== null ? new Date(startedMs).toISOString() : null,
    completedAt: endedMs !== null ? new Date(endedMs).toISOString() : null,
    durationMs,
  };
}

const IMAGE_META_SUFFIXES = ['id', 'image_id', 'size', 'size_bytes', 'digest', 'registry', 'pushed', 'built'];

/** Parse the key=value text of the devflow-image-info artifact. Returns null when no image is named. */
function parseImageInfo(text) {
  if (!text) return null;
  const info = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^([a-z0-9_]+)=(.*)$/i);
    if (m) info[m[1].trim()] = m[2].trim();
  }

  const namedKeys = Object.keys(info).filter((key) => {
    if (!/^image_[a-z0-9_]+$/.test(key)) return false;
    return !IMAGE_META_SUFFIXES.includes(key.slice('image_'.length));
  });
  if (!info.image && namedKeys.length === 0) return null;

  const images = [];
  const add = (entry) => {
    if (!entry || !entry.name) return;
    const existing = images.find((item) => item.name === entry.name);
    if (existing) {
      for (const key of ['key', 'image_id', 'size_bytes', 'digest', 'registry', 'pushed', 'built']) {
        if (!existing[key] && entry[key]) existing[key] = entry[key];
      }
      return;
    }
    images.push({ ...entry });
  };

  if (info.image) {
    add({
      key: 'primary',
      name: info.image,
      image_id: info.image_id || null,
      size_bytes: info.size_bytes || null,
      digest: info.digest || null,
      registry: info.registry || null,
      pushed: info.pushed || null,
      built: info.built || null,
    });
  }

  for (const key of namedKeys) {
    const value = info[key];
    if (!value) continue;
    const suffix = key.slice('image_'.length);
    add({
      key: suffix,
      name: value,
      image_id: info[`${key}_id`] || info[`${key}_image_id`] || null,
      size_bytes: info[`${key}_size_bytes`] || info[`${key}_size`] || null,
      digest: info[`${key}_digest`] || null,
      registry: info[`${key}_registry`] || info.registry || null,
      pushed: info[`${key}_pushed`] || info.pushed || null,
      built: info[`${key}_built`] || info.built || null,
    });
  }

  info.images = images;
  return info;
}

function stageSucceeded(stage) {
  return normalizeName(stage && (stage.conclusion || '')) === 'success';
}

function isDockerImageStage(stage) {
  if (!stage) return false;
  const key = normalizeName(stage.stageKey || stage.stage_key || stage.key);
  const name = normalizeName(stage.displayName || stage.display_name);
  if (key === 'docker') return true;
  if (name.includes('compose')) return false;
  return /\bdocker\b/.test(name) && /(image|build|push)/.test(name);
}

/**
 * True only when the run really built a Docker image.
 * Requires image details from the workflow artifact plus a successful Docker build stage or step.
 */
function detectBuiltImage({ info, stages = [] } = {}) {
  if (!info || !info.image) return false;
  if (normalizeName(info.built) === 'false' || String(info.built) === '0') return false;

  const dockerStages = stages.filter(isDockerImageStage);
  if (dockerStages.length > 0) return dockerStages.some(stageSucceeded);

  const dockerSteps = stages
    .flatMap((stage) => stage.steps || [])
    .filter((step) => isDockerImageStep(step.name));
  if (dockerSteps.length > 0) return dockerSteps.some(stageSucceeded);

  // No Docker job or step exists, but the workflow wrote image details: the artifact is the evidence.
  return true;
}

/**
 * Build a summary from the stages, images and artifacts that really exist for this run.
 * Unexecuted stages are never reported as successful.
 */
function summarizeRun({ status, conclusion, stages = [], images = [], artifacts = [] } = {}) {
  const nameOf = (stage) => stage.displayName || stage.display_name || stage.stageKey || stage.stage_key || 'Stage';
  const outcomeOf = (stage) => normalizeName(stage.conclusion || stage.status);
  const isSuccess = (stage) => outcomeOf(stage) === 'success';
  const isFailed = (stage) => ['failure', 'timed_out', 'startup_failure'].includes(outcomeOf(stage));
  const isSkipped = (stage) => ['skipped', 'neutral'].includes(outcomeOf(stage));
  const isDone = (stage) =>
    stage.status === 'completed' || isSuccess(stage) || isFailed(stage) || isSkipped(stage) || outcomeOf(stage) === 'cancelled';

  const passed = stages.filter(isSuccess);
  const failed = stages.filter(isFailed);
  const skipped = stages.filter(isSkipped);
  const running = stages.filter((stage) => !isDone(stage));
  const names = (list) => list.map(nameOf).join(', ');
  const image = images && images.length > 0 ? images[0] : null;
  const imageName = image ? image.full_name || image.image_name : null;

  if (status !== 'completed') {
    if (stages.length === 0) return 'Waiting for GitHub Actions to report jobs and steps.';
    const parts = [];
    if (running.length > 0) parts.push(`In progress: ${names(running)}.`);
    if (passed.length > 0) parts.push(`Passed: ${names(passed)}.`);
    if (failed.length > 0) parts.push(`Failed: ${names(failed)}.`);
    return parts.join(' ') || 'Waiting for GitHub Actions to report job results.';
  }

  if (conclusion === 'success') {
    const parts = [];
    parts.push(passed.length > 0 ? `Passed: ${names(passed)}.` : 'No stages were executed.');
    parts.push(imageName ? `Docker image ${imageName} was built.` : 'No Docker image was built.');
    if (skipped.length > 0) parts.push(`Skipped: ${names(skipped)}.`);
    if (artifacts.length > 0) parts.push(`Artifacts uploaded: ${artifacts.length}.`);
    return parts.join(' ');
  }

  if (conclusion === 'cancelled') return 'The workflow run was cancelled.';
  if (conclusion === 'timed_out') return 'The workflow run timed out.';

  const parts = [];
  parts.push(failed.length > 0 ? `Failed at ${names(failed)}.` : 'The workflow failed.');
  if (passed.length > 0) parts.push(`Passed: ${names(passed)}.`);
  if (imageName) parts.push(`Docker image ${imageName} was built before the failure.`);
  return parts.join(' ');
}

/**
 * Map a GitHub Actions workflow run to a DevFlow pipeline status.
 * queued -> pending, in_progress -> running, completed + conclusion -> result.
 */
function mapGithubRunStatus(ghRun = {}) {
  const status = normalizeName(ghRun && ghRun.status);
  const conclusion = normalizeName(ghRun && ghRun.conclusion);
  if (status === 'completed') {
    if (conclusion === 'success') return 'success';
    if (['failure', 'timed_out', 'startup_failure', 'action_required'].includes(conclusion)) return 'failure';
    if (conclusion === 'cancelled') return 'cancelled';
    return conclusion || 'completed';
  }
  if (status === 'in_progress') return 'running';
  if (['queued', 'pending', 'requested', 'waiting'].includes(status)) return 'pending';
  return status || 'pending';
}

module.exports = {
  STAGE_TEMPLATE,
  mapGithubRunStatus,
  isInfrastructureStep,
  isDockerImageStep,
  stageKeyForJob,
  stageKeyForStep,
  deriveStages,
  computeRunTiming,
  parseImageInfo,
  detectBuiltImage,
  summarizeRun,
};

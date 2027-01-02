const crypto = require('crypto');
const yaml = require('js-yaml');
const { query } = require('../database/pool');
const github = require('./githubService');
const { isHosted } = require('../utils/runtime');
const { AppError, badRequest, notFound } = require('../utils/errors');

const STANDARD_COMPOSE_FILES = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'];
const COMPOSE_FILE_PATTERN = /^(docker-)?compose(\.[A-Za-z0-9._-]+)?\.ya?ml$/i;
const SIMULATION_STALE_MS = Number(process.env.COMPOSE_SIMULATION_STALE_MS) || 5 * 60 * 1000;
const SIMULATION_BANNER =
  'SIMULATION MODE — No actual containers are being created. Connect a local Docker Engine or remote deployment server for real deployments.';

const STATUS = {
  ready: 'ready',
  validating: 'validating',
  deploying: 'deploying',
  running: 'running',
  stopped: 'stopped',
  failed: 'failed',
};

const STAGE_DEFS = [
  { key: 'repository', name: 'Repository preparation', simulated: false, durationMs: 420 },
  { key: 'compose-detection', name: 'Compose file detection', simulated: false, durationMs: 310 },
  { key: 'validation', name: 'Configuration validation', simulated: false, durationMs: 520 },
  { key: 'service-discovery', name: 'Service discovery', simulated: false, durationMs: 380 },
  { key: 'image-checks', name: 'Image availability checks', simulated: true, durationMs: 640 },
  { key: 'network-prep', name: 'Network preparation', simulated: true, durationMs: 290 },
  { key: 'service-startup', name: 'Service startup', simulated: true, durationMs: 760 },
  { key: 'health-check', name: 'Health-check evaluation', simulated: true, durationMs: 540 },
  { key: 'completion', name: 'Deployment completion', simulated: true, durationMs: 330 },
];

function assertHostedMode() {
  if (!isHosted()) {
    throw new AppError(
      409,
      'Compose Simulation Mode is available only in hosted mode. Run DevFlow locally with Docker Engine for real Docker Compose deployments.'
    );
  }
}

function shortSha(sha) {
  return sha ? String(sha).slice(0, 7) : 'unknown';
}

function toText(value) {
  if (value === null || value === undefined) return '';
  return String(value);
}

function simulatedContainerId(simulationId, serviceName) {
  const digest = crypto
    .createHash('sha256')
    .update(`devflow-simulation:${simulationId}:${serviceName}`)
    .digest('hex')
    .slice(0, 12);
  return `sim-${digest}`;
}

/** Extract environment variable names and ${VAR} references. Values are never returned. */
function extractEnvReferences(environment) {
  const keys = [];
  const references = [];
  const pushRef = (envKey, variable, hasDefault) => {
    if (!variable) return;
    if (references.some((r) => r.envKey === envKey && r.variable === variable)) return;
    references.push({ envKey, variable, required: !hasDefault, hasDefault: Boolean(hasDefault) });
  };

  const handleValue = (envKey, rawValue) => {
    const value = toText(rawValue);
    const regex = /\$\{([A-Za-z_][A-Za-z0-9_]*)((?::?[-?+])[^}]*)?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;
    let match;
    while ((match = regex.exec(value))) {
      const variable = match[1] || match[3];
      const modifier = match[2] || '';
      const hasDefault = /^:?[-+?]/.test(modifier);
      pushRef(envKey, variable, hasDefault);
    }
  };

  if (Array.isArray(environment)) {
    for (const item of environment) {
      if (item === null || item === undefined) continue;
      const text = toText(item);
      const eq = text.indexOf('=');
      if (eq === -1) {
        const key = text.trim();
        if (!key) continue;
        keys.push(key);
        pushRef(key, key, false);
      } else {
        const key = text.slice(0, eq).trim();
        if (!key) continue;
        keys.push(key);
        handleValue(key, text.slice(eq + 1));
      }
    }
  } else if (environment && typeof environment === 'object') {
    for (const [key, rawValue] of Object.entries(environment)) {
      keys.push(key);
      if (rawValue === null || rawValue === undefined || toText(rawValue).trim() === '') {
        pushRef(key, key, false);
      } else {
        handleValue(key, rawValue);
      }
    }
  }

  return { environmentKeys: Array.from(new Set(keys)), envReferences: references };
}

function parsePortEntry(entry) {
  if (typeof entry === 'number' && Number.isInteger(entry)) {
    return { host: null, container: entry, protocol: 'tcp' };
  }
  if (typeof entry === 'string') {
    const trimmed = entry.trim();
    if (!trimmed) return null;
    const [spec, protocolRaw] = trimmed.split('/');
    const protocol = (protocolRaw || 'tcp').toLowerCase();
    const parts = spec.split(':');
    const containerText = parts[parts.length - 1];
    const hostText = parts.length >= 2 ? parts[parts.length - 2] : null;
    const container = Number(containerText);
    const host = hostText !== null ? Number(hostText) : null;
    if (!Number.isInteger(container) || container < 1 || container > 65535) {
      return { invalid: true, raw: trimmed };
    }
    if (hostText !== null && (!Number.isInteger(host) || host < 1 || host > 65535)) {
      return { invalid: true, raw: trimmed };
    }
    return { host: hostText !== null ? host : null, container, protocol };
  }
  if (entry && typeof entry === 'object') {
    const container = Number(entry.target);
    const hasPublished =
      entry.published !== undefined && entry.published !== null && entry.published !== '';
    const host = hasPublished ? Number(entry.published) : null;
    if (!Number.isInteger(container) || container < 1 || container > 65535) {
      return { invalid: true, raw: JSON.stringify(entry) };
    }
    if (hasPublished && (!Number.isInteger(host) || host < 1 || host > 65535)) {
      return { invalid: true, raw: JSON.stringify(entry) };
    }
    return { host, container, protocol: entry.protocol || 'tcp' };
  }
  return null;
}

function parseVolumes(volumes) {
  if (!Array.isArray(volumes)) return [];
  const out = [];
  for (const entry of volumes) {
    if (typeof entry === 'string') {
      const parts = entry.split(':');
      const source = parts[0] || null;
      const target = parts[1] || null;
      const mode = parts[2] || null;
      const type = source && !source.startsWith('.') && !source.startsWith('/') && !source.startsWith('~')
        ? 'volume'
        : source
          ? 'bind'
          : 'anonymous';
      out.push({ type, source, target, mode });
    } else if (entry && typeof entry === 'object') {
      out.push({
        type: entry.type || 'volume',
        source: entry.source || null,
        target: entry.target || null,
        mode: entry.read_only ? 'ro' : null,
      });
    }
  }
  return out;
}

function normalizeList(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.map((v) => toText(v)).filter(Boolean);
  if (typeof value === 'object') return Object.keys(value);
  return [toText(value)];
}

function parseBuildConfig(build) {
  if (!build) return null;
  if (typeof build === 'string') {
    return { context: build, dockerfile: 'Dockerfile', args: [] };
  }
  if (typeof build === 'object') {
    return {
      context: build.context ? toText(build.context) : '.',
      dockerfile: build.dockerfile ? toText(build.dockerfile) : 'Dockerfile',
      args: build.args && typeof build.args === 'object' ? Object.keys(build.args) : [],
    };
  }
  return { context: '.', dockerfile: 'Dockerfile', args: [] };
}

function parseComposeText(text, fileName = 'docker-compose.yml') {
  if (typeof text !== 'string' || text.trim() === '') {
    return { ok: false, config: null, errors: [{ code: 'invalid_yaml', message: `${fileName} is empty and is not valid Compose YAML.` }] };
  }
  try {
    const config = yaml.safeLoad(text, { json: false });
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      return {
        ok: false,
        config: null,
        errors: [{ code: 'invalid_yaml', message: `${fileName} must contain a YAML mapping with a "services" section.` }],
      };
    }
    return { ok: true, config, errors: [] };
  } catch (err) {
    const line = err && err.mark && typeof err.mark.line === 'number' ? ` (line ${err.mark.line + 1})` : '';
    const reason = (err && (err.reason || err.message)) || 'Unknown YAML error';
    return {
      ok: false,
      config: null,
      errors: [{ code: 'invalid_yaml', message: `Invalid YAML in ${fileName}${line}: ${reason}` }],
    };
  }
}

/** Parse and validate a Compose configuration. Secret values are never included in the result. */
function validateComposeConfig(config, fileName = 'docker-compose.yml') {
  const errors = [];
  const warnings = [];
  const services = [];
  const environmentMap = new Map();
  let networks = [];
  let volumes = [];

  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    errors.push({ code: 'invalid_config', message: `${fileName} must be a YAML mapping.` });
    return { valid: false, errors, warnings, services, networks, volumes, environmentReferences: [], dependencies: [], images: [] };
  }

  const rawServices = config.services;
  if (!rawServices || typeof rawServices !== 'object' || Array.isArray(rawServices) || Object.keys(rawServices).length === 0) {
    errors.push({ code: 'missing_services', message: 'The Compose file has no services section with at least one service.' });
    return { valid: false, errors, warnings, services, networks, volumes, environmentReferences: [], dependencies: [], images: [] };
  }

  networks = normalizeList(config.networks);
  volumes = normalizeList(config.volumes);
  const serviceNames = Object.keys(rawServices);
  if (networks.length === 0) networks = ['default'];

  let healthcheckCount = 0;
  let buildCount = 0;
  let imageCount = 0;
  const dependencyPairs = [];

  for (const [name, rawService] of Object.entries(rawServices)) {
    if (!rawService || typeof rawService !== 'object' || Array.isArray(rawService)) {
      errors.push({ code: 'invalid_service', service: name, message: `Service "${name}" must be a mapping.` });
      continue;
    }

    const image = rawService.image ? toText(rawService.image).trim() : null;
    const build = parseBuildConfig(rawService.build);
    if (!image && !build) {
      errors.push({
        code: 'missing_image_or_build',
        service: name,
        message: `Service "${name}" has no image and no build configuration. Add an "image" or a "build" section.`,
      });
    }
    if (image) imageCount += 1;
    if (build) buildCount += 1;

    const ports = [];
    if (Array.isArray(rawService.ports)) {
      for (const entry of rawService.ports) {
        const parsed = parsePortEntry(entry);
        if (!parsed) continue;
        if (parsed.invalid) {
          warnings.push({
            code: 'invalid_port',
            service: name,
            message: `Service "${name}" has an unsupported port value: ${parsed.raw}. It was skipped in the simulation.`,
          });
        } else {
          ports.push(parsed);
        }
      }
    }

    const serviceNetworks = rawService.networks ? normalizeList(rawService.networks) : ['default'];
    const serviceVolumes = parseVolumes(rawService.volumes);
    const { environmentKeys, envReferences } = extractEnvReferences(rawService.environment);
    for (const ref of envReferences) {
      if (!environmentMap.has(ref.variable)) {
        environmentMap.set(ref.variable, {
          name: ref.variable,
          required: false,
          services: new Set(),
          envKeys: new Set(),
        });
      }
      const entry = environmentMap.get(ref.variable);
      entry.required = entry.required || ref.required;
      entry.services.add(name);
      entry.envKeys.add(ref.envKey);
    }

    const dependsOn = normalizeList(rawService.depends_on);
    for (const dep of dependsOn) {
      if (!serviceNames.includes(dep)) {
        errors.push({
          code: 'unknown_dependency',
          service: name,
          message: `Service "${name}" depends on "${dep}", but "${dep}" is not defined in services.`,
        });
      } else {
        dependencyPairs.push({ from: name, to: dep });
      }
    }

    const healthcheckConfigured = Boolean(rawService.healthcheck);
    if (healthcheckConfigured) healthcheckCount += 1;

    services.push({
      name,
      image: image || (build ? `build:${build.context}` : null),
      imageSource: image ? 'image' : build ? 'build' : null,
      build,
      ports,
      networks: serviceNetworks,
      volumes: serviceVolumes,
      dependsOn,
      environmentKeys,
      envReferences,
      healthcheckConfigured,
      healthcheck: healthcheckConfigured ? { configured: true } : null,
    });
  }

  if (services.length === 0 && errors.length === 0) {
    errors.push({ code: 'missing_services', message: 'The Compose file has no valid services.' });
  }

  const environmentReferences = Array.from(environmentMap.values())
    .map((v) => ({
      name: v.name,
      required: v.required,
      services: Array.from(v.services),
      envKeys: Array.from(v.envKeys),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const missingEnvVars = environmentReferences.filter((v) => v.required).map((v) => v.name);
  if (missingEnvVars.length > 0) {
    warnings.push({
      code: 'missing_env_vars',
      message: `Missing required environment variables: ${missingEnvVars.join(', ')}. The simulation continues without real values.`,
      variables: missingEnvVars,
    });
  }

  const dependencyOrder = dependencyOrderFor(services);
  if (dependencyOrder.cycle.length > 0) {
    warnings.push({
      code: 'dependency_cycle',
      message: `Circular service dependency detected between: ${dependencyOrder.cycle.join(', ')}.`,
    });
  }

  const images = services
    .filter((s) => s.imageSource === 'image')
    .map((s) => ({ service: s.name, image: s.image }));

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    services,
    networks,
    volumes,
    environmentReferences,
    missingEnvVars,
    dependencies: dependencyPairs,
    dependencyOrder: dependencyOrder.order,
    images,
    summary: {
      serviceCount: services.length,
      imageCount,
      buildCount,
      healthcheckCount,
      networkCount: networks.length,
      volumeCount: volumes.length,
      envReferenceCount: environmentReferences.length,
    },
  };
}

/** Topological startup order from depends_on. Returns order plus any unresolved cycle nodes. */
function dependencyOrderFor(services) {
  const byName = new Map(services.map((s) => [s.name, s]));
  const remaining = new Set(byName.keys());
  const order = [];
  const resolved = new Set();
  let progressed = true;
  while (progressed && remaining.size > 0) {
    progressed = false;
    for (const name of Array.from(remaining)) {
      const deps = (byName.get(name).dependsOn || []).filter((d) => byName.has(d));
      if (deps.every((d) => resolved.has(d))) {
        order.push(name);
        resolved.add(name);
        remaining.delete(name);
        progressed = true;
      }
    }
  }
  return { order, cycle: Array.from(remaining) };
}

function buildTimeline(baseTimeMs, stageStatuses) {
  let cursor = baseTimeMs;
  return STAGE_DEFS.map((def) => {
    const status = stageStatuses[def.key] || 'success';
    const startedAt = new Date(cursor).toISOString();
    const completedAt = new Date(cursor + def.durationMs).toISOString();
    cursor += def.durationMs + 120;
    return {
      key: def.key,
      name: def.name,
      status,
      simulated: def.simulated,
      ...(def.simulated ? { label: 'SIMULATED' } : {}),
      startedAt,
      completedAt,
      durationMs: def.durationMs,
    };
  });
}

function buildSimulatedServices(validation, simulationId, { status = 'running', baseTimeMs = Date.now() } = {}) {
  const order = validation.dependencyOrder || [];
  const indexOf = (name) => {
    const idx = order.indexOf(name);
    return idx === -1 ? Number.MAX_SAFE_INTEGER : idx;
  };
  return [...(validation.services || [])]
    .sort((a, b) => indexOf(a.name) - indexOf(b.name))
    .map((service) => {
      const health = status === 'running'
        ? service.healthcheckConfigured
          ? 'healthy'
          : 'none'
        : 'stopped';
      return {
        name: service.name,
        image: service.image,
        imageSource: service.imageSource,
        build: service.build,
        ports: service.ports,
        networks: service.networks,
        volumes: service.volumes,
        dependsOn: service.dependsOn,
        environmentKeys: service.environmentKeys,
        envReferences: service.envReferences,
        healthcheckConfigured: service.healthcheckConfigured,
        healthcheck: service.healthcheck,
        status,
        health,
        simulatedHealth: true,
        containerId: simulatedContainerId(simulationId, service.name),
        simulated: true,
        label: 'SIMULATED',
        imageCheck: {
          simulated: true,
          status: service.imageSource === 'build' ? 'simulated_build' : 'simulated_available',
          note: 'Simulated check only — no Docker Engine or registry request was made.',
        },
        startedAt: new Date(baseTimeMs).toISOString(),
      };
    });
}

async function fetchComposeFromGithub({ owner, repo, branch }) {
  let rootPaths = [];
  const tree = await github.getTree(owner, repo, branch);
  rootPaths = (tree || [])
    .filter((t) => t && (!t.type || t.type === 'blob'))
    .map((t) => t.path)
    .filter((p) => p && !p.includes('/') && COMPOSE_FILE_PATTERN.test(p));

  const ordered = [];
  for (const name of STANDARD_COMPOSE_FILES) {
    if (rootPaths.includes(name) && !ordered.includes(name)) ordered.push(name);
  }
  for (const p of [...rootPaths].sort()) {
    if (!ordered.includes(p)) ordered.push(p);
  }
  for (const name of STANDARD_COMPOSE_FILES) {
    if (!ordered.includes(name)) ordered.push(name);
  }

  for (const filePath of ordered) {
    // getFileContent returns null on 404, so a missing file is never reported as found.
    // eslint-disable-next-line no-await-in-loop
    const file = await github.getFileContent(owner, repo, filePath, branch);
    if (file && typeof file.content === 'string') {
      return { path: filePath, content: file.content, sha: file.sha || null };
    }
  }
  return null;
}

/**
 * Retrieve and analyze the Compose file from GitHub for a connected repository branch.
 * Never claims a file was found unless its content was actually retrieved.
 */
async function analyzeComposeRepository({ repositoryId, branch = null } = {}) {
  const repo = (await query('SELECT * FROM repositories WHERE id = $1', [repositoryId])).rows[0];
  if (!repo) throw notFound('Repository not connected');

  const selectedBranch = repo.selected_branch || repo.default_branch || 'main';
  const resolvedBranch = branch || selectedBranch;
  const errors = [];
  const warnings = [];
  const base = {
    repositoryId: repo.id,
    repositoryFullName: repo.full_name,
    branch: resolvedBranch,
    commitSha: null,
    composeFile: null,
    found: false,
    valid: false,
    hosted: isHosted(),
    status: STATUS.failed,
    errors,
    warnings,
    services: [],
    networks: [],
    volumes: [],
    environmentReferences: [],
    missingEnvVars: [],
    dependencies: [],
    dependencyOrder: [],
    images: [],
    summary: null,
    banner: SIMULATION_BANNER,
  };

  let compose = null;
  try {
    if (resolvedBranch === selectedBranch && repo.latest_commit_sha) {
      base.commitSha = repo.latest_commit_sha;
    } else {
      const latest = await github.getLatestCommit(repo.owner, repo.name, resolvedBranch);
      base.commitSha = latest.sha;
    }
    compose = await fetchComposeFromGithub({ owner: repo.owner, repo: repo.name, branch: resolvedBranch });
  } catch (err) {
    // GitHub access failures propagate with the existing service error mapping.
    throw err instanceof AppError ? err : new AppError(502, `GitHub repository access failed: ${err.message}`);
  }

  if (!compose) {
    errors.push({
      code: 'compose_file_missing',
      message: `No Docker Compose file (${STANDARD_COMPOSE_FILES.join(', ')}) was found at the repository root on branch "${resolvedBranch}".`,
    });
    return { plan: base, compose: null, repo };
  }

  base.found = true;
  base.composeFile = compose.path;
  base.composeFileSha = compose.sha;

  const parsed = parseComposeText(compose.content, compose.path);
  if (!parsed.ok) {
    errors.push(...parsed.errors);
    return { plan: base, compose, repo };
  }

  const validation = validateComposeConfig(parsed.config, compose.path);
  const plan = {
    ...base,
    valid: validation.valid,
    status: validation.valid ? STATUS.ready : STATUS.failed,
    errors: [...errors, ...validation.errors],
    warnings: [...warnings, ...validation.warnings],
    services: validation.services,
    networks: validation.networks,
    volumes: validation.volumes,
    environmentReferences: validation.environmentReferences,
    missingEnvVars: validation.missingEnvVars || [],
    dependencies: validation.dependencies,
    dependencyOrder: validation.dependencyOrder,
    images: validation.images,
    summary: validation.summary,
    validation,
  };
  return { plan, compose, repo, config: parsed.config, validation };
}

async function getComposePlan({ repositoryId, branch = null } = {}) {
  assertHostedMode();
  const { plan } = await analyzeComposeRepository({ repositoryId, branch });
  return plan;
}

function buildStageMessages({ repo, branch, composeFile, validation, plan }) {
  const serviceNames = (validation.services || []).map((s) => s.name);
  const missing = validation.missingEnvVars || [];
  const healthCount = validation.summary?.healthcheckCount || 0;
  const order = validation.dependencyOrder || serviceNames;
  return {
    repository: `Prepared repository ${repo.full_name} at branch ${branch} (commit ${shortSha(plan.commitSha)}) using the GitHub integration. No repository files were changed.`,
    'compose-detection': `Retrieved ${composeFile} from ${repo.full_name}@${branch} through GitHub.`,
    validation: missing.length
      ? `Configuration is valid with warnings: ${validation.summary.serviceCount} service(s), ${validation.summary.networkCount} network(s), ${validation.summary.volumeCount} volume(s). Missing required environment variables: ${missing.join(', ')} (simulation continues without real values).`
      : `Configuration is valid: ${validation.summary.serviceCount} service(s), ${validation.summary.networkCount} network(s), ${validation.summary.volumeCount} volume(s).`,
    'service-discovery': `Discovered ${serviceNames.length} service(s): ${serviceNames.join(', ')}.`,
    'image-checks': `SIMULATED: checked image availability for ${serviceNames.length} service(s) (${validation.summary.imageCount} image reference(s), ${validation.summary.buildCount} build configuration(s)). No Docker Engine or registry request was made.`,
    'network-prep': `SIMULATED: prepared network(s): ${(validation.networks || ['default']).join(', ')}. No Docker network was created.`,
    'service-startup': `SIMULATED: started ${order.length} service(s) in dependency order: ${order.join(' → ')}. No containers were created.`,
    'health-check': `SIMULATED: evaluated health for ${serviceNames.length} service(s). ${healthCount} service(s) define a healthcheck. No live health checks were run.`,
    completion: 'SIMULATED deployment complete. No actual containers are running.',
  };
}

function buildLogLines(simulationId, stages, stageMessages) {
  const lines = [];
  lines.push({
    stageKey: 'simulation',
    level: 'info',
    message: SIMULATION_BANNER,
    createdAt: stages[0].startedAt,
  });
  for (const stage of stages) {
    lines.push({
      stageKey: stage.key,
      level: stage.status === 'warning' ? 'warn' : stage.status === 'failed' ? 'error' : 'info',
      message: `${stage.simulated ? '[SIMULATED] ' : ''}${stageMessages[stage.key] || stage.name}`,
      createdAt: stage.completedAt,
    });
  }
  return lines;
}

function logsToText(lines) {
  return lines.map((line) => `[${line.createdAt}] [${line.level}] ${line.message}`).join('\n');
}

function mapSimulation(row) {
  if (!row) return null;
  return {
    id: row.id,
    repositoryId: row.repository_id,
    repositoryFullName: row.repository_full_name || null,
    mode: row.mode || 'simulation',
    simulated: true,
    label: 'SIMULATED',
    branch: row.branch,
    commitSha: row.commit_sha,
    composeFile: row.compose_file,
    status: row.status,
    stages: row.stages || [],
    services: row.services || [],
    config: row.config || {},
    validation: row.validation || {},
    envRequirements: row.env_requirements || [],
    logs: row.logs || '',
    errorMessage: row.error_message || null,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function insertLogLines(simulationId, lines) {
  for (const line of lines) {
    // eslint-disable-next-line no-await-in-loop
    await query(
      `INSERT INTO compose_simulation_logs (simulation_id, stage_key, level, message, created_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [simulationId, line.stageKey || null, line.level || 'info', line.message, line.createdAt || new Date().toISOString()]
    );
  }
}

async function startSimulation({ repositoryId, branch = null } = {}) {
  assertHostedMode();
  const startedAtMs = Date.now();
  const analysis = await analyzeComposeRepository({ repositoryId, branch });
  const { repo } = analysis;
  const resolvedBranch = analysis.plan.branch;
  const nowIso = new Date(startedAtMs).toISOString();

  // Failure case: no compose file or invalid configuration. Persist a failed simulation run too.
  if (!analysis.plan.valid || !analysis.compose || !analysis.validation) {
    const errors = analysis.plan.errors || [];
    const errorMessage = errors.length
      ? errors.map((e) => e.message).join(' ')
      : 'The Compose configuration could not be validated.';
    const failedStages = buildTimeline(startedAtMs, {
      repository: 'success',
      'compose-detection': analysis.compose ? 'success' : 'failed',
      validation: analysis.compose ? 'failed' : 'skipped',
      'service-discovery': 'skipped',
      'image-checks': 'skipped',
      'network-prep': 'skipped',
      'service-startup': 'skipped',
      'health-check': 'skipped',
      completion: 'failed',
    }).map((stage) => {
      if (stage.key === 'compose-detection' && !analysis.compose) {
        return { ...stage, message: errorMessage };
      }
      if (stage.key === 'validation' || stage.key === 'completion') {
        return { ...stage, message: errorMessage };
      }
      return { ...stage, message: stage.status === 'skipped' ? `${stage.name} skipped.` : stage.message };
    });

    const { rows } = await query(
      `INSERT INTO compose_simulations
         (repository_id, mode, branch, commit_sha, compose_file, status, config, stages, services, validation,
          env_requirements, logs, error_message, started_at, finished_at)
       VALUES ($1, 'simulation', $2, $3, $4, 'failed', $5::jsonb, $6::jsonb, '[]'::jsonb, $7::jsonb,
               '[]'::jsonb, $8, $9, $10, $11)
       RETURNING *`,
      [
        repo.id,
        resolvedBranch,
        analysis.plan.commitSha || null,
        analysis.plan.composeFile || null,
        JSON.stringify({ banner: SIMULATION_BANNER, composeFile: analysis.plan.composeFile || null }),
        JSON.stringify(failedStages),
        JSON.stringify({ errors, warnings: analysis.plan.warnings || [] }),
        `[${nowIso}] [error] ${errorMessage}`,
        errorMessage,
        nowIso,
        failedStages[failedStages.length - 1].completedAt,
      ]
    );
    const row = rows[0];
    await insertLogLines(row.id, [
      { stageKey: 'simulation', level: 'error', message: errorMessage, createdAt: nowIso },
    ]);
    const result = await getSimulation(row.id);
    throw new AppError(400, errorMessage, { simulation: result });
  }

  const { validation, compose } = analysis;
  const stageMessages = buildStageMessages({
    repo,
    branch: resolvedBranch,
    composeFile: compose.path,
    validation,
    plan: analysis.plan,
  });
  const missing = validation.missingEnvVars || [];
  const stages = buildTimeline(startedAtMs, {
    repository: 'success',
    'compose-detection': 'success',
    validation: missing.length ? 'warning' : 'success',
    'service-discovery': 'success',
    'image-checks': 'success',
    'network-prep': 'success',
    'service-startup': 'success',
    'health-check': 'success',
    completion: 'success',
  }).map((stage) => ({ ...stage, message: stageMessages[stage.key] }));

  const finishedAt = stages[stages.length - 1].completedAt;
  const config = {
    banner: SIMULATION_BANNER,
    composeFile: compose.path,
    networks: validation.networks,
    volumes: validation.volumes,
    summary: validation.summary,
    dependencyOrder: validation.dependencyOrder,
    errors: [],
    warnings: validation.warnings,
  };

  const { rows } = await query(
    `INSERT INTO compose_simulations
       (repository_id, mode, branch, commit_sha, compose_file, status, config, stages, services, validation,
        env_requirements, logs, error_message, started_at, finished_at)
     VALUES ($1, 'simulation', $2, $3, $4, 'running', $5::jsonb, $6::jsonb, $7::jsonb, $8::jsonb,
             $9::jsonb, $10, NULL, $11, $12)
     RETURNING *`,
    [
      repo.id,
      resolvedBranch,
      analysis.plan.commitSha || null,
      compose.path,
      JSON.stringify(config),
      JSON.stringify(stages),
      JSON.stringify([]),
      JSON.stringify({ errors: validation.errors, warnings: validation.warnings }),
      JSON.stringify(validation.environmentReferences),
      '',
      stages[0].startedAt,
      finishedAt,
    ]
  );
  const inserted = rows[0];
  const services = buildSimulatedServices(validation, inserted.id, { status: 'running', baseTimeMs: startedAtMs });
  const logLines = buildLogLines(inserted.id, stages, stageMessages);
  const logText = logsToText(logLines);
  const updated = await query(
    `UPDATE compose_simulations SET services = $2::jsonb, logs = $3, updated_at = now() WHERE id = $1 RETURNING *`,
    [inserted.id, JSON.stringify(services), logText]
  );
  await insertLogLines(inserted.id, logLines);
  return getSimulation((updated.rows[0] || inserted).id);
}

async function recoverIfInterrupted(row) {
  if (!row) return row;
  if (![STATUS.validating, STATUS.deploying].includes(row.status)) return row;
  const updatedAt = row.updated_at ? new Date(row.updated_at).getTime() : 0;
  if (Number.isFinite(updatedAt) && Date.now() - updatedAt < SIMULATION_STALE_MS) return row;
  const finishedAt = new Date().toISOString();
  const message = 'Simulation was interrupted before completion. Start a new simulation.';
  const logs = `${row.logs ? `${row.logs}\n` : ''}[${finishedAt}] [error] ${message}`;
  const { rows } = await query(
    `UPDATE compose_simulations SET status = 'failed', error_message = $2, logs = $3, finished_at = $4, updated_at = now()
     WHERE id = $1 RETURNING *`,
    [row.id, message, logs, finishedAt]
  );
  return rows[0] || { ...row, status: 'failed', error_message: message, logs, finished_at: finishedAt };
}

async function getSimulation(id) {
  assertHostedMode();
  const { rows } = await query(
    `SELECT cs.*, r.full_name AS repository_full_name
     FROM compose_simulations cs JOIN repositories r ON r.id = cs.repository_id
     WHERE cs.id = $1`,
    [id]
  );
  if (!rows[0]) throw notFound('Compose simulation not found');
  const recovered = await recoverIfInterrupted(rows[0]);
  const { rows: logRows } = await query(
    'SELECT id, stage_key, level, message, created_at FROM compose_simulation_logs WHERE simulation_id = $1 ORDER BY id',
    [id]
  );
  const mapped = mapSimulation(recovered);
  mapped.logEntries = logRows.map((l) => ({
    id: l.id,
    stageKey: l.stage_key,
    level: l.level,
    message: l.message,
    createdAt: l.created_at,
  }));
  return mapped;
}

async function listSimulations({ repositoryId = null, limit = 30 } = {}) {
  assertHostedMode();
  const params = [];
  const where = [];
  if (repositoryId) {
    params.push(Number(repositoryId));
    where.push(`cs.repository_id = $${params.length}`);
  }
  params.push(Math.min(Math.max(Number(limit) || 30, 1), 100));
  const { rows } = await query(
    `SELECT cs.*, r.full_name AS repository_full_name
     FROM compose_simulations cs JOIN repositories r ON r.id = cs.repository_id
     WHERE ${where.length ? where.join(' AND ') : 'TRUE'}
     ORDER BY cs.created_at DESC, cs.id DESC LIMIT $${params.length}`,
    params
  );
  const simulations = [];
  for (const row of rows) {
    // eslint-disable-next-line no-await-in-loop
    simulations.push(mapSimulation(await recoverIfInterrupted(row)));
  }
  return simulations;
}

async function stopSimulation(id) {
  assertHostedMode();
  const current = await getSimulation(id);
  if (![STATUS.running, STATUS.stopped].includes(current.status)) {
    throw badRequest(`Only a running or stopped simulation can be stopped (current status: ${current.status}).`);
  }
  if (current.status === STATUS.stopped) return current;
  const now = new Date().toISOString();
  const services = (current.services || []).map((s) => ({
    ...s,
    status: 'stopped',
    health: 'stopped',
    simulated: true,
    label: 'SIMULATED',
  }));
  const message = 'Simulation stopped. No Docker containers were stopped because none were created.';
  const logs = `${current.logs ? `${current.logs}\n` : ''}[${now}] [info] ${message}`;
  const { rows } = await query(
    `UPDATE compose_simulations SET status = 'stopped', services = $2::jsonb, logs = $3, finished_at = $4, updated_at = now()
     WHERE id = $1 RETURNING *`,
    [id, JSON.stringify(services), logs, now]
  );
  await insertLogLines(id, [{ stageKey: 'stop', level: 'info', message, createdAt: now }]);
  return getSimulation((rows[0] || { id }).id);
}

async function restartSimulation(id) {
  assertHostedMode();
  const current = await getSimulation(id);
  if (![STATUS.running, STATUS.stopped].includes(current.status)) {
    throw badRequest(`Only a running or stopped simulation can be restarted (current status: ${current.status}).`);
  }
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const services = (current.services || []).map((s) => ({
    ...s,
    status: 'running',
    health: s.healthcheckConfigured ? 'healthy' : 'none',
    simulatedHealth: true,
    simulated: true,
    label: 'SIMULATED',
    startedAt: now,
  }));
  const message = 'Simulation restarted. Services are Running (Simulated); no containers were started.';
  const logs = `${current.logs ? `${current.logs}\n` : ''}[${now}] [info] ${message}`;
  const { rows } = await query(
    `UPDATE compose_simulations SET status = 'running', services = $2::jsonb, logs = $3, error_message = NULL,
       finished_at = $4, updated_at = now()
     WHERE id = $1 RETURNING *`,
    [id, JSON.stringify(services), logs, now]
  );
  await insertLogLines(id, [{ stageKey: 'restart', level: 'info', message, createdAt: now }]);
  return getSimulation((rows[0] || { id }).id);
}

async function getSimulationLogs(id) {
  assertHostedMode();
  const simulation = await getSimulation(id);
  return { id: simulation.id, simulated: true, label: 'SIMULATED', logs: simulation.logs || '', logEntries: simulation.logEntries || [] };
}

async function getSimulationService(id, serviceName) {
  assertHostedMode();
  const simulation = await getSimulation(id);
  const service = (simulation.services || []).find((s) => s.name === serviceName);
  if (!service) throw notFound(`Service "${serviceName}" was not found in this simulation.`);
  return { simulationId: simulation.id, status: simulation.status, simulated: true, label: 'SIMULATED', service };
}

module.exports = {
  STATUS,
  STAGE_DEFS,
  STANDARD_COMPOSE_FILES,
  SIMULATION_BANNER,
  COMPOSE_FILE_PATTERN,
  assertHostedMode,
  simulatedContainerId,
  extractEnvReferences,
  parsePortEntry,
  parseVolumes,
  parseComposeText,
  validateComposeConfig,
  dependencyOrderFor,
  fetchComposeFromGithub,
  analyzeComposeRepository,
  getComposePlan,
  startSimulation,
  listSimulations,
  getSimulation,
  stopSimulation,
  restartSimulation,
  getSimulationLogs,
  getSimulationService,
  mapSimulation,
};

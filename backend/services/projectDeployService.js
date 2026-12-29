const fs = require('fs');
const path = require('path');
const net = require('net');
const { query } = require('../database/pool');
const docker = require('./dockerService');
const settingsService = require('./settingsService');
const { prepareWorkspace } = require('./workspaceService');
const deploymentService = require('./deploymentService');
const { matchExistingRow, findComposeFile } = require('./publishService');
const { encryptSecret, decryptSecret } = require('../utils/crypto');
const { AppError, badRequest, notFound, conflict } = require('../utils/errors');
const { emit } = require('./realtime');
const { addNotification } = require('./pipelineService');

const activeRepoDeploys = new Set();

function slug(value, fallback = 'app') {
  const clean = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return clean || fallback;
}

function projectNameFor(repo) {
  return `devflow-${slug(repo.name)}-${repo.id}-project`;
}

function isSecretName(name) {
  return /(KEY|SECRET|PASSWORD|PASS|TOKEN|CREDENTIAL|AUTH|PRIVATE)/i.test(String(name || ''));
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '127.0.0.1');
  });
}

/**
 * Read environment variable references from the original compose text.
 * Returns { serviceName: [{ envKey, variable, required }] } for values like ${VAR} or empty values.
 */
function parseComposeVariableUsage(text) {
  const lines = String(text || '').split(/\r?\n/);
  const result = {};
  let inServices = false;
  let service = null;
  let envIndent = null;
  const varRegex = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::?[-?+][^}]*)?\}/g;

  for (const line of lines) {
    if (/^\S/.test(line)) {
      const m = line.match(/^([A-Za-z0-9_-]+):/);
      inServices = Boolean(m && m[1] === 'services');
      service = null;
      envIndent = null;
      continue;
    }
    if (!inServices) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === 2) {
      const m = line.trim().match(/^([A-Za-z0-9_.-]+):\s*$/);
      if (m) {
        service = m[1];
        result[service] = [];
        envIndent = null;
      }
      continue;
    }
    if (!service) continue;
    if (envIndent !== null && indent <= envIndent) envIndent = null;
    if (envIndent === null) {
      if (indent >= 4 && /^environment:\s*$/.test(line.trim())) envIndent = indent;
      continue;
    }
    let envKey = null;
    let rawValue = null;
    const trimmed = line.trim();
    if (trimmed.startsWith('- ')) {
      const item = trimmed.slice(2).trim();
      const eq = item.indexOf('=');
      if (eq > 0) {
        envKey = item.slice(0, eq).trim();
        rawValue = item.slice(eq + 1).trim();
      } else if (item) {
        envKey = item;
        rawValue = '';
      }
    } else {
      const m = line.match(/^\s+([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/);
      if (m) {
        envKey = m[1];
        rawValue = m[2];
      }
    }
    if (!envKey) continue;
    varRegex.lastIndex = 0;
    let match;
    const found = [];
    while ((match = varRegex.exec(rawValue || ''))) {
      const variable = match[1];
      const rest = match[0].slice(variable.length + 2, -1);
      const hasDefault = /^:?[-?+]/.test(rest);
      found.push({ variable, hasDefault });
    }
    if ((rawValue || '').trim() === '' || rawValue.trim() === 'null') {
      found.push({ variable: envKey, hasDefault: false });
    }
    for (const f of found) {
      if (!result[service].some((e) => e.envKey === envKey && e.variable === f.variable)) {
        result[service].push({ envKey, variable: f.variable, required: !f.hasDefault });
      }
    }
  }
  return result;
}

function normalizePorts(ports = []) {
  const out = [];
  for (const p of ports) {
    if (p === null || p === undefined) continue;
    if (typeof p === 'string') {
      const m = p.match(/^(\d+):(\d+)(?:\/(tcp|udp))?$/);
      if (m) out.push({ host: Number(m[1]), container: Number(m[2]), protocol: m[3] || 'tcp' });
      continue;
    }
    const host = p.published !== undefined && p.published !== null && p.published !== '' ? Number(p.published) : null;
    const container = Number(p.target);
    if (!Number.isFinite(container)) continue;
    out.push({ host: Number.isFinite(host) ? host : null, container, protocol: p.protocol || 'tcp' });
  }
  return out;
}

function summarizeVolumes(volumes = []) {
  if (!Array.isArray(volumes)) return [];
  return volumes.map((v) => {
    if (typeof v === 'string') return { type: 'volume', source: v.split(':')[0], target: v.split(':')[1] || null };
    return { type: v.type || 'volume', source: v.source || null, target: v.target || null };
  });
}

function scalarYaml(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return String(value);
  return JSON.stringify(String(value));
}

function keyYaml(key) {
  return /^[A-Za-z0-9_.-]+$/.test(key) ? key : JSON.stringify(key);
}

function renderKeyValue(key, value, indent) {
  const k = keyYaml(key);
  if (Array.isArray(value)) {
    if (value.length === 0) return `${k}: []\n`;
    return `${k}:\n${renderValue(value, indent + 1)}`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return `${k}: {}\n`;
    return `${k}:\n${renderValue(value, indent + 1)}`;
  }
  return `${k}: ${scalarYaml(value)}\n`;
}

function renderValue(value, indent) {
  const pad = '  '.repeat(indent);
  if (Array.isArray(value)) {
    let out = '';
    for (const item of value) {
      if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
        const entries = Object.entries(item).filter(([, v]) => v !== undefined);
        if (entries.length === 0) {
          out += `${pad}- {}\n`;
          continue;
        }
        out += `${pad}- ${renderKeyValue(entries[0][0], entries[0][1], indent + 1)}`;
        for (let i = 1; i < entries.length; i += 1) {
          out += `${pad}  ${renderKeyValue(entries[i][0], entries[i][1], indent + 1)}`;
        }
      } else if (Array.isArray(item)) {
        out += `${pad}-\n${renderValue(item, indent + 1)}`;
      } else {
        out += `${pad}- ${scalarYaml(item)}\n`;
      }
    }
    return out;
  }
  if (value !== null && typeof value === 'object') {
    let out = '';
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      out += `${pad}${renderKeyValue(k, v, indent)}`;
    }
    return out || `${pad}{}\n`;
  }
  return `${pad}${scalarYaml(value)}\n`;
}

function toYaml(value) {
  return renderValue(value, 0);
}

/**
 * Rewrite a resolved Compose config into a DevFlow-managed project config:
 * build services use the verified Docker Hub image, container names are isolated,
 * labels are added, and runtime environment values are injected by variable mapping.
 */
function buildProjectComposeConfig({ config, projectName, deploymentId, repositoryFullName, imageOverrides = {}, serviceVars = {}, runtimeValues = {}, portOverrides = {} }) {
  const next = JSON.parse(JSON.stringify(config || {}));
  next.name = projectName;
  const services = next.services || {};
  for (const [serviceName, service] of Object.entries(services)) {
    if (!service) continue;
    delete service.build;
    if (imageOverrides[serviceName]) service.image = imageOverrides[serviceName];
    service.container_name = `${projectName}-${serviceName}`.slice(0, 63);
    if (Array.isArray(service.ports)) {
      service.ports = service.ports.map((p) => {
        if (!p || typeof p !== 'object' || p.published === undefined || p.published === null) return p;
        const replacement = portOverrides[String(p.published)];
        return replacement ? { ...p, published: String(replacement) } : p;
      });
    }
    const env = { ...(service.environment || {}) };
    for (const mapping of serviceVars[serviceName] || []) {
      const value = runtimeValues[mapping.variable];
      if (value !== undefined && value !== null && String(value) !== '') {
        env[mapping.envKey] = String(value);
      }
    }
    if (Object.keys(env).length > 0) service.environment = env;
    service.labels = {
      ...(service.labels || {}),
      'devflow.managed': 'true',
      'devflow.kind': 'project',
      'devflow.repository': repositoryFullName,
      'devflow.deployment': String(deploymentId),
      'devflow.role': serviceName,
    };
  }
  // Do not reuse explicit volume or network names from the original compose file,
  // so an existing production deployment is never changed or shared.
  for (const [name, def] of Object.entries(next.volumes || {})) {
    const copy = def && typeof def === 'object' ? { ...def } : {};
    delete copy.name;
    next.volumes[name] = copy;
  }
  for (const [name, def] of Object.entries(next.networks || {})) {
    const copy = def && typeof def === 'object' ? { ...def } : {};
    delete copy.name;
    next.networks[name] = copy;
  }
  return next;
}

function imageRefForRow(row, commitSha, username) {
  if (!row) return null;
  let base = row.full_name ? String(row.full_name).replace(/:([^/:]+)$/, '') : String(row.image_name || '');
  if (!base.includes('/') && username) base = `${username}/${base}`;
  return `${base}:${commitSha}`;
}

async function getStoredEnvMap(repositoryId) {
  const { rows } = await query('SELECT name, value_encrypted FROM project_env_vars WHERE repository_id = $1', [repositoryId]);
  const map = {};
  for (const row of rows) {
    try {
      map[row.name] = decryptSecret(row.value_encrypted);
    } catch {
      // Ignore values that cannot be decrypted.
    }
  }
  return map;
}

async function findPortConflicts(desiredPorts) {
  const conflicts = [];
  if (!desiredPorts.length) return conflicts;
  const { rows: active } = await query(
    `SELECT d.id, d.version, d.host_port, r.full_name AS repo_name
     FROM deployments d JOIN repositories r ON r.id = d.repository_id
     WHERE d.status IN ('deploying', 'running')`
  );
  const used = new Map();
  for (const dep of active) {
    if (dep.host_port) used.set(Number(dep.host_port), `deployment v${dep.version} (${dep.repo_name})`);
  }
  const { rows: containerRows } = await query(
    `SELECT cr.* FROM container_records cr
     JOIN deployments d ON d.id = cr.deployment_id
     WHERE d.status IN ('deploying', 'running') AND cr.status = 'running'`
  );
  for (const c of containerRows) {
    for (const url of deploymentService.deriveAccessUrls([c])) {
      used.set(url.hostPort, `container ${c.container_name}`);
    }
  }
  for (const entry of desiredPorts) {
    if (used.has(entry.port)) {
      conflicts.push({ port: entry.port, service: entry.service, reason: `Port ${entry.port} is already used by ${used.get(entry.port)}.` });
    } else {
      // eslint-disable-next-line no-await-in-loop
      const free = await isPortFree(entry.port);
      if (!free) conflicts.push({ port: entry.port, service: entry.service, reason: `Port ${entry.port} is already in use on this machine.` });
    }
  }
  return conflicts;
}

/**
 * Build a deployment plan for the full Docker Compose project of a repository.
 * Never includes secret values in the public plan.
 */
function normalizePortOverrides(input = {}) {
  const out = {};
  for (const [from, to] of Object.entries(input || {})) {
    if (!/^\d{1,5}$/.test(String(from))) continue;
    const port = Number(to);
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    out[String(from)] = port;
  }
  return out;
}

async function buildProjectPlan({ repositoryId, commitSha = null, verifyImages = true, portOverrides = {} } = {}) {
  const overrides = normalizePortOverrides(portOverrides);
  const repo = (await query('SELECT * FROM repositories WHERE id = $1', [repositoryId])).rows[0];
  if (!repo) throw notFound('Repository not connected');

  const blockers = [];
  const basePlan = {
    repositoryId: repo.id,
    repositoryFullName: repo.full_name,
    branch: null,
    commitSha: commitSha || null,
    composeFile: null,
    services: [],
    envVars: [],
    imageChecks: [],
          portConflicts: [],
    portOverrides: overrides,
    activeDeployment: null,
    allImagesVerified: false,
    canDeploy: false,
    missingEnvVars: [],
    blockers,
  };
  const internal = { repo, config: null, composeFile: null, workspaceDir: null, serviceVars: {}, imageOverrides: {}, portOverrides: overrides };

  const { rows: runRows } = await query(
    `SELECT pr.* FROM pipeline_runs pr
     WHERE pr.repository_id = $1 AND pr.conclusion = 'success' AND pr.commit_sha IS NOT NULL
       ${commitSha ? 'AND pr.commit_sha = $2' : ''}
     ORDER BY pr.completed_at DESC NULLS LAST, pr.id DESC LIMIT 1`,
    commitSha ? [repositoryId, commitSha] : [repositoryId]
  );
  const run = runRows[0];
  if (!run) {
    blockers.push(
      commitSha
        ? `No successful pipeline run was found for commit ${String(commitSha).slice(0, 7)}.`
        : 'No successful pipeline run with a commit SHA was found. Run the pipeline and publish all images first.'
    );
    return { plan: { ...basePlan, blockers }, internal };
  }
  basePlan.commitSha = run.commit_sha;
  basePlan.branch = run.branch || repo.selected_branch || repo.default_branch;

  let ws;
  try {
    ws = await prepareWorkspace(repo, basePlan.branch, { commitSha: run.commit_sha });
  } catch (err) {
    blockers.push(`Could not read the repository at commit ${String(run.commit_sha).slice(0, 7)}: ${err.message}`);
    return { plan: { ...basePlan, blockers }, internal };
  }
  internal.workspaceDir = ws.dir;
  const composeFile = findComposeFile(ws.dir);
  if (!composeFile) {
    blockers.push('No docker-compose.yml file was found at the repository root.');
    return { plan: { ...basePlan, blockers }, internal };
  }
  basePlan.composeFile = path.basename(composeFile);
  internal.composeFile = composeFile;

  const configResult = await docker.composeConfig(ws.dir, path.basename(composeFile));
  if (!configResult.ok || !configResult.config || !configResult.config.services) {
    blockers.push('Could not read the Docker Compose configuration.', configResult.logs || null);
    return { plan: { ...basePlan, blockers }, internal };
  }
  internal.config = configResult.config;

  const composeText = fs.readFileSync(composeFile, 'utf8');
  const serviceVars = parseComposeVariableUsage(composeText);
  internal.serviceVars = serviceVars;

  const hub = await settingsService.getDockerhubCredentials().catch(() => ({ username: null, token: null }));
  const username = hub.username ? String(hub.username).toLowerCase() : null;
  const token = hub.token || null;

  const { rows: imageRows } = await query(
    'SELECT * FROM docker_images WHERE repository_id = $1 AND pipeline_run_id = $2 ORDER BY id',
    [repo.id, run.id]
  );
  const usedImageIds = new Set();
  const runtimeVarMap = new Map();

  for (const [serviceName, service] of Object.entries(configResult.config.services)) {
    if (!service) continue;
    const isBuildService = Boolean(service.build);
    const portList = normalizePorts(service.ports).map((p) => {
      if (p.host && overrides[String(p.host)]) {
        return { ...p, host: overrides[String(p.host)], originalHost: p.host };
      }
      return p;
    });
    const envVars = [];
    for (const mapping of serviceVars[serviceName] || []) {
      const secret = isSecretName(mapping.variable) || isSecretName(mapping.envKey);
      const entry = { name: mapping.variable, envKey: mapping.envKey, required: mapping.required, secret };
      if (!envVars.some((e) => e.name === entry.name && e.envKey === entry.envKey)) envVars.push(entry);
      if (!runtimeVarMap.has(mapping.variable)) {
        runtimeVarMap.set(mapping.variable, {
          name: mapping.variable,
          required: false,
          secret,
          services: new Set(),
          mappings: [],
        });
      }
      const rv = runtimeVarMap.get(mapping.variable);
      rv.required = rv.required || mapping.required;
      rv.secret = rv.secret || secret;
      rv.services.add(serviceName);
      rv.mappings.push({ service: serviceName, envKey: mapping.envKey, variable: mapping.variable });
    }

    const planService = {
      name: serviceName,
      role: isBuildService ? 'application' : 'infrastructure',
      build: isBuildService,
      originalImage: service.image || null,
      resolvedImage: service.image || null,
      verified: !isBuildService,
      verifyReason: null,
      ports: portList,
      volumes: summarizeVolumes(service.volumes),
      dependsOn: Object.keys(service.depends_on || {}),
      networks: Object.keys(service.networks || {}),
      healthcheck: service.healthcheck ? { test: service.healthcheck.test || null } : null,
      envVars: envVars.map(({ name, envKey, required, secret }) => ({ name, envKey, required, secret })),
    };

    if (isBuildService) {
      const row = matchExistingRow(serviceName, imageRows, usedImageIds);
      let verified = false;
      let reason = null;
      let ref = null;
      let digest = null;
      if (!row) {
        reason = `No published image was found for application service "${serviceName}" in pipeline run #${run.run_number || run.id}.`;
      } else if (row.build_status !== 'success' || row.push_status !== 'pushed') {
        reason = `Image for service "${serviceName}" is not published and verified on Docker Hub.`;
      } else {
        const tags = Array.isArray(row.tags) ? row.tags : [];
        if (!tags.includes(run.commit_sha) && row.tag !== run.commit_sha) {
          reason = `Image for service "${serviceName}" is not tagged with commit ${String(run.commit_sha).slice(0, 7)}.`;
        } else {
          ref = imageRefForRow(row, run.commit_sha, username);
          if (!verifyImages) {
            verified = true;
          } else {
            try {
              const local = await docker.imageInspect(ref);
              if (local) {
                verified = true;
                digest = local.digest || null;
              }
            } catch {
              // fall through to registry verification
            }
            if (!verified) {
              const base = ref.replace(new RegExp(`:${run.commit_sha}$`), '');
              const repository = username && base.toLowerCase().startsWith(`${username}/`) ? base.slice(username.length + 1) : base;
              if (username && token) {
                const check = await docker.verifyDockerHubTag({
                  username,
                  token,
                  repository,
                  tag: run.commit_sha,
                });
                if (check.confirmed) {
                  verified = true;
                  digest = check.digest || null;
                } else {
                  reason = check.reason || `Image ${ref} could not be verified on Docker Hub.`;
                }
              } else {
                reason = `Image ${ref} is not available locally and Docker Hub credentials are missing for verification.`;
              }
            }
          }
          planService.resolvedImage = ref;
          internal.imageOverrides[serviceName] = ref;
        }
      }
      if (!verified && reason) blockers.push(reason);
      planService.verified = verified;
      planService.verifyReason = reason;
      basePlan.imageChecks.push({ service: serviceName, image: ref, verified, reason, digest });
    }
    basePlan.services.push(planService);
  }

  const storedEnv = await getStoredEnvMap(repo.id);
  basePlan.envVars = Array.from(runtimeVarMap.values())
    .map((v) => ({
      name: v.name,
      required: v.required,
      secret: v.secret,
      services: Array.from(v.services),
      configured: Boolean(storedEnv[v.name]),
      masked: storedEnv[v.name] ? '••••••••' : null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  basePlan.missingEnvVars = basePlan.envVars.filter((v) => v.required && !v.configured).map((v) => v.name);

  const desiredPorts = [];
  for (const s of basePlan.services) {
    for (const p of s.ports) {
      if (p.host) desiredPorts.push({ port: p.host, service: s.name });
    }
  }
  const uniquePorts = [];
  const seenPorts = new Set();
  for (const d of desiredPorts) {
    if (seenPorts.has(d.port)) continue;
    seenPorts.add(d.port);
    uniquePorts.push(d);
  }
  basePlan.portConflicts = await findPortConflicts(uniquePorts);
  for (const c of basePlan.portConflicts) blockers.push(c.reason);

  const { rows: activeRows } = await query(
    `SELECT id, version, status, url, commit_sha, project_name FROM deployments
     WHERE repository_id = $1 AND kind = 'project' AND status IN ('deploying', 'running')
     ORDER BY id DESC LIMIT 1`,
    [repo.id]
  );
  basePlan.activeDeployment = activeRows[0] || null;
  if (basePlan.activeDeployment) {
    blockers.push(`Project deployment v${basePlan.activeDeployment.version} is already ${basePlan.activeDeployment.status}. Stop it or use Redeploy.`);
  }

  const appServices = basePlan.services.filter((s) => s.role === 'application');
  basePlan.allImagesVerified = appServices.length > 0 && appServices.every((s) => s.verified);
  if (appServices.length === 0) blockers.push('The Docker Compose file has no buildable application services to deploy.');
  basePlan.canDeploy =
    Boolean(basePlan.composeFile) &&
    basePlan.allImagesVerified &&
    basePlan.portConflicts.length === 0 &&
    !basePlan.activeDeployment &&
    blockers.length === 0;

  return { plan: basePlan, internal };
}

async function getProjectPlan(repositoryId, { commitSha = null, portOverrides = {} } = {}) {
  const { plan } = await buildProjectPlan({ repositoryId, commitSha, portOverrides });
  return { plan, docker: await docker.getDockerStatus() };
}

async function getPublicEnv(repositoryId) {
  const stored = await getStoredEnvMap(repositoryId);
  return Object.entries(stored)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([name]) => ({ name, configured: true, masked: '••••••••' }));
}

async function saveProjectEnv(repositoryId, values = {}) {
  const repo = (await query('SELECT id FROM repositories WHERE id = $1', [repositoryId])).rows[0];
  if (!repo) throw notFound('Repository not connected');
  const names = Object.keys(values || {});
  for (const name of names) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw badRequest(`Invalid environment variable name: ${name}`);
    const value = values[name];
    if (value === undefined || value === null || String(value) === '') continue;
    // eslint-disable-next-line no-await-in-loop
    await query(
      `INSERT INTO project_env_vars (repository_id, name, value_encrypted, updated_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (repository_id, name) DO UPDATE SET value_encrypted = EXCLUDED.value_encrypted, updated_at = now()`,
      [repositoryId, name, encryptSecret(String(value))]
    );
  }
  return { env: await getPublicEnv(repositoryId) };
}

function primaryServiceHostPort(plan) {
  const withPorts = plan.services.filter((s) => s.ports.some((p) => p.host));
  const preferred = withPorts.find((s) => /client|frontend|web|app|ui/i.test(s.name));
  const chosen = preferred || withPorts.find((s) => s.role === 'application') || withPorts[0];
  if (!chosen) return { hostPort: null, appPort: null };
  const port = chosen.ports.find((p) => p.host) || chosen.ports[0];
  return { hostPort: port ? port.host : null, appPort: port ? port.container : null };
}

async function deployProject({ repositoryId, commitSha = null, branch = null, values = {}, portOverrides = {} } = {}) {
  const repoId = Number(repositoryId);
  if (activeRepoDeploys.has(repoId)) {
    throw conflict('A project deployment is already in progress for this repository.');
  }
  activeRepoDeploys.add(repoId);
  try {
    const repo = (await query('SELECT * FROM repositories WHERE id = $1', [repoId])).rows[0];
    if (!repo) throw notFound('Repository not connected');
    await docker.requireDocker();

    const { rows: activeRows } = await query(
      `SELECT id, version, status FROM deployments
       WHERE repository_id = $1 AND kind = 'project' AND status IN ('deploying', 'running')
       ORDER BY id DESC LIMIT 1`,
      [repoId]
    );
    if (activeRows[0]) {
      throw conflict(
        `Project deployment v${activeRows[0].version} is already ${activeRows[0].status}. Stop it before deploying again, or use Redeploy.`
      );
    }

    const { plan, internal } = await buildProjectPlan({ repositoryId: repoId, commitSha, portOverrides });
    if (!plan.composeFile) throw badRequest(plan.blockers[0] || 'No Docker Compose file was found for this repository.');
    const imageBlockers = plan.services
      .filter((s) => s.role === 'application' && !s.verified)
      .map((s) => s.verifyReason || `Image for service "${s.name}" is not verified.`);
    if (imageBlockers.length > 0 || !plan.allImagesVerified) {
      throw badRequest(`Deployment is disabled until all application images are verified as accessible. ${imageBlockers.join(' ')}`);
    }
    if (plan.portConflicts.length > 0) {
      throw badRequest(`Deployment blocked by port conflicts: ${plan.portConflicts.map((c) => c.reason).join(' ')}`);
    }

    const storedEnv = await getStoredEnvMap(repoId);
    const runtimeValues = { ...storedEnv };
    const toSave = {};
    for (const [name, value] of Object.entries(values || {})) {
      if (value === undefined || value === null || String(value) === '') continue;
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw badRequest(`Invalid environment variable name: ${name}`);
      runtimeValues[name] = String(value);
      toSave[name] = String(value);
    }
    if (Object.keys(toSave).length > 0) await saveProjectEnv(repoId, toSave);

    const missing = plan.envVars.filter((v) => v.required && !runtimeValues[v.name]).map((v) => v.name);
    if (missing.length > 0) {
      throw badRequest(`Missing required environment variables: ${missing.join(', ')}`);
    }

    const { rows: versionRows } = await query(
      'SELECT COALESCE(MAX(version), 0) + 1 AS next FROM deployments WHERE repository_id = $1',
      [repoId]
    );
    const version = versionRows[0].next;
    const projectName = projectNameFor(repo);
    const { hostPort, appPort } = primaryServiceHostPort(plan);
    const url = hostPort ? `http://127.0.0.1:${hostPort}/` : null;
    const appImages = plan.services.filter((s) => s.role === 'application').map((s) => s.resolvedImage);
    const composeSnapshot = {
      composeFile: plan.composeFile,
      commitSha: plan.commitSha,
      portOverrides: plan.portOverrides,
      services: plan.services.map((s) => ({
        name: s.name,
        role: s.role,
        image: s.resolvedImage,
        ports: s.ports,
        dependsOn: s.dependsOn,
        volumes: s.volumes,
        hasHealthcheck: Boolean(s.healthcheck),
        envVars: s.envVars.map((e) => e.name),
      })),
      imageRefs: plan.imageChecks,
    };

    const { rows: inserted } = await query(
      `INSERT INTO deployments
         (repository_id, version, status, image_ref, branch, commit_sha, project_name, host_port, app_port, url, health_path,
          kind, compose_config, env_encrypted, logs, started_at)
       VALUES ($1, $2, 'deploying', $3, $4, $5, $6, $7, $8, $9, '/', 'project', $10::jsonb, $11, $12, now())
       RETURNING *`,
      [
        repoId,
        version,
        appImages.join(', ').slice(0, 1000),
        branch || plan.branch,
        plan.commitSha,
        projectName,
        hostPort,
        appPort,
        url,
        JSON.stringify(composeSnapshot),
        encryptSecret(JSON.stringify(runtimeValues)),
        '',
      ]
    );
    let deployment = inserted[0];

    const dir = path.join(deploymentService.WORKSPACE_DIR, 'deployments', projectName);
    fs.mkdirSync(dir, { recursive: true });
    const composeFile = path.join(dir, 'docker-compose.yml');
    const generated = buildProjectComposeConfig({
      config: internal.config,
      projectName,
      deploymentId: deployment.id,
      repositoryFullName: repo.full_name,
      imageOverrides: internal.imageOverrides,
      serviceVars: internal.serviceVars,
      runtimeValues,
      portOverrides: internal.portOverrides,
    });
    fs.writeFileSync(composeFile, `# Generated by DevFlow for ${repo.full_name}. Do not edit by hand.\n${toYaml(generated)}`, 'utf8');

    let logs = `[deploy] project v${version} · ${plan.commitSha.slice(0, 7)} · ${projectName}\n`;
    logs += `[compose] docker compose -p ${projectName} up -d --remove-orphans\n`;
    // eslint-disable-next-line no-await-in-loop
    const { rows: startRows } = await query('UPDATE deployments SET logs = $2, updated_at = now() WHERE id = $1 RETURNING *', [
      deployment.id,
      logs,
    ]);
    deployment = startRows[0] || deployment;
    emit('deployment:update', deployment);

    const streamed = await docker.composeStream(projectName, composeFile, ['up', '-d', '--remove-orphans'], {
      onLog: (chunk) => {
        emit('deployment:log', { deploymentId: deployment.id, chunk });
      },
    });
    logs += streamed.logs || '';

    if (!streamed.ok) {
      const errorLine = (streamed.logs || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-3).join(' | ').slice(0, 500);
      const { rows } = await query(
        `UPDATE deployments SET status = 'failed', logs = $2, error_message = $3, finished_at = now(), updated_at = now()
         WHERE id = $1 RETURNING *`,
        [deployment.id, logs.slice(-120000), errorLine || 'Docker Compose failed']
      );
      deployment = rows[0];
      emit('deployment:update', deployment);
      await addNotification({
        repositoryId: repoId,
        type: 'deployment',
        level: 'error',
        title: `Project deployment v${version} failed`,
        message: `${repo.full_name}: ${deployment.error_message}`,
      });
      throw new AppError(500, `Deployment failed: ${deployment.error_message}`, { deployment, logs });
    }

    const waitMs = Number(process.env.DEVFLOW_CONTAINER_WAIT_MS);
    await new Promise((r) => setTimeout(r, Number.isFinite(waitMs) ? waitMs : 2500));
    await deploymentService.refreshContainers();
    const { rows: depContainers } = await query('SELECT * FROM container_records WHERE deployment_id = $1 ORDER BY role, id', [
      deployment.id,
    ]);
    const accessUrls = deploymentService.deriveAccessUrls(depContainers);
    const primaryUrl = deploymentService.pickPrimaryUrl(accessUrls, url);
    const { rows: finished } = await query(
      `UPDATE deployments SET status = 'running', logs = $2, error_message = NULL, url = $3, finished_at = now(), updated_at = now()
       WHERE id = $1 RETURNING *`,
      [deployment.id, logs.slice(-120000), primaryUrl]
    );
    deployment = finished[0];
    emit('deployment:update', deployment);
    emit('container:update', { deploymentId: deployment.id, containers: depContainers });
    await addNotification({
      repositoryId: repoId,
      type: 'deployment',
      level: 'success',
      title: `Project deployment v${version} is running`,
      message: `${repo.full_name} · ${appImages.length} application image(s) · ${primaryUrl || 'no access URL'}`,
    });
    return deploymentService.getDeployment(deployment.id);
  } finally {
    activeRepoDeploys.delete(repoId);
  }
}

async function restartDeployment(deploymentId) {
  const deployment = (await query('SELECT * FROM deployments WHERE id = $1', [deploymentId])).rows[0];
  if (!deployment) throw notFound('Deployment not found');
  if (deployment.status === 'deploying') throw conflict('This deployment is still starting. Wait for it to finish.');
  await docker.requireDocker();
  const composeFile = path.join(deploymentService.WORKSPACE_DIR, 'deployments', deployment.project_name, 'docker-compose.yml');
  if (!fs.existsSync(composeFile)) throw badRequest('Compose file for this deployment no longer exists');
  const chunks = [];
  const result = await docker.composeStream(deployment.project_name, composeFile, ['restart'], {
    onLog: (chunk) => {
      chunks.push(chunk);
      emit('deployment:log', { deploymentId: deployment.id, chunk });
    },
  });
  const logs = `${deployment.logs || ''}\n[restart] docker compose restart\n${result.logs || ''}`.trim();
  const { rows } = await query(
    `UPDATE deployments SET status = $2, logs = $3, error_message = $4, updated_at = now() WHERE id = $1 RETURNING *`,
    [deploymentId, result.ok ? 'running' : 'failed', logs.slice(-120000), result.ok ? null : 'Docker Compose restart failed']
  );
  await deploymentService.refreshContainers();
  emit('deployment:update', rows[0]);
  if (!result.ok) throw new AppError(500, 'Docker Compose restart failed', { deployment: rows[0] });
  return deploymentService.getDeployment(deploymentId);
}

async function redeployDeployment(deploymentId) {
  const target = (await query('SELECT * FROM deployments WHERE id = $1', [deploymentId])).rows[0];
  if (!target) throw notFound('Deployment not found');
  if (target.kind !== 'project') throw badRequest('Redeploy is only available for project deployments. Use Rollback for single image deployments.');
  if (target.status === 'deploying') throw conflict('This deployment is still starting. Wait for it to finish.');
  await docker.requireDocker();

  let values = {};
  if (target.env_encrypted) {
    try {
      values = JSON.parse(decryptSecret(target.env_encrypted));
    } catch {
      values = {};
    }
  }
  if (target.status === 'running') {
    await deploymentService.stopDeployment(target.id);
  }
  const fresh = await deployProject({
    repositoryId: target.repository_id,
    commitSha: target.commit_sha,
    branch: target.branch,
    values,
  });
  if (target.id !== fresh.id) {
    await query("UPDATE deployments SET status = 'superseded', updated_at = now() WHERE id = $1 AND status <> 'deploying'", [target.id]);
  }
  return fresh;
}

module.exports = {
  buildProjectPlan,
  getProjectPlan,
  getPublicEnv,
  saveProjectEnv,
  deployProject,
  restartDeployment,
  redeployDeployment,
  parseComposeVariableUsage,
  normalizePortOverrides,
  buildProjectComposeConfig,
  toYaml,
  imageRefForRow,
  projectNameFor,
};

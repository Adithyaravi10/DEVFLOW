const { execFile, spawn } = require('child_process');
const axios = require('axios');
const { AppError, serviceUnavailable } = require('../utils/errors');
const settingsService = require('./settingsService');
const { isImageDeployable } = require('../utils/imageAccess');
const { isHosted } = require('../utils/runtime');

const DOCKER_BIN = process.env.DOCKER_BIN || 'docker';
const MAX_BUFFER = 10 * 1024 * 1024;
const MANAGED_LABEL = 'devflow.managed=true';

let availabilityCache = null; // { value, checkedAt }

function runDocker(args, { timeout = 60000, input, cwd } = {}) {
  if (isHosted()) {
    return Promise.resolve({ ok: false, code: 1, stdout: '', stderr: 'Docker Engine is not available in hosted mode.', notFound: false });
  }
  return new Promise((resolve) => {
    const child = execFile(
      DOCKER_BIN,
      args,
      { timeout, maxBuffer: MAX_BUFFER, windowsHide: true, cwd },
      (error, stdout, stderr) => {
        resolve({
          ok: !error,
          code: error ? error.code : 0,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          notFound: Boolean(error && error.code === 'ENOENT'),
        });
      }
    );
    if (input) {
      child.stdin.end(input);
    }
  });
}

/** Check whether the Docker Engine is reachable. Cached for 10 seconds. */
async function getDockerStatus({ force = false } = {}) {
  if (isHosted()) {
    return {
      available: false,
      hosted: true,
      version: null,
      reason: 'Docker Engine is not available in hosted mode. Docker features run only when DevFlow runs locally.',
    };
  }
  const now = Date.now();
  if (!force && availabilityCache && now - availabilityCache.checkedAt < 10000) return availabilityCache.value;
  const res = await runDocker(['version', '--format', '{{json .Server.Version}}'], { timeout: 8000 });
  let value;
  if (res.notFound) {
    value = { available: false, reason: 'Docker CLI was not found on this machine.', version: null };
  } else if (!res.ok) {
    value = {
      available: false,
      reason: 'Docker Engine is not reachable. Start Docker Desktop and try again.',
      version: null,
      detail: (res.stderr || res.stdout).trim().slice(0, 300),
    };
  } else {
    value = { available: true, reason: null, version: res.stdout.trim().replace(/^"|"$/g, '') };
  }
  availabilityCache = { value, checkedAt: now };
  return value;
}

async function requireDocker() {
  const status = await getDockerStatus();
  if (!status.available) throw serviceUnavailable(status.reason, { docker: status });
  return status;
}

function parseJsonLines(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

/** Containers created by DevFlow (label devflow.managed=true). */
async function listManagedContainers() {
  const status = await getDockerStatus();
  if (!status.available) return { available: false, containers: [], reason: status.reason };
  const res = await runDocker([
    'ps',
    '-a',
    '--filter',
    `label=${MANAGED_LABEL}`,
    '--format',
    '{{json .}}',
  ]);
  if (!res.ok) return { available: true, containers: [], reason: res.stderr.trim() };
  const containers = parseJsonLines(res.stdout).map((c) => ({
    id: c.ID,
    name: c.Names,
    image: c.Image,
    state: c.State, // running | exited | ...
    status: c.Status,
    ports: c.Ports,
    labels: c.Labels,
    createdAt: c.CreatedAt,
  }));
  return { available: true, containers, reason: null };
}

async function getContainerById(containerId) {
  const res = await runDocker(['inspect', containerId]);
  if (!res.ok) throw new AppError(404, 'Container not found');
  let info;
  try {
    info = JSON.parse(res.stdout)[0];
  } catch {
    throw new AppError(404, 'Container not found');
  }
  const labels = (info.Config && info.Config.Labels) || {};
  if (labels['devflow.managed'] !== 'true') {
    throw new AppError(403, 'DevFlow only manages containers it created itself.');
  }
  return info;
}

async function withRemoteServer(callback) {
  const remoteServerService = require('./remoteServerService');
  const config = await settingsService.getRemoteServerConfig();
  if (!config.host || !config.username || !config.privateKey || !config.hostFingerprint) {
    throw serviceUnavailable('Configure a remote deployment server in Settings before managing remote containers.');
  }
  return remoteServerService.withConnection(config, callback);
}

async function containerAction(containerId, action) {
  if (isHosted()) {
    const remoteServerService = require('./remoteServerService');
    return withRemoteServer((client) => remoteServerService.containerAction(client, containerId, action));
  }
  await requireDocker();
  const info = await getContainerById(containerId); // enforces the managed label
  const res = await runDocker([action, info.Id], { timeout: 45000 });
  if (!res.ok) throw new AppError(500, `Docker ${action} failed: ${(res.stderr || res.stdout).trim()}`);
  return true;
}

async function containerLogs(containerId, tail = 200) {
  if (isHosted()) {
    const remoteServerService = require('./remoteServerService');
    return withRemoteServer((client) => remoteServerService.containerLogs(client, containerId, tail));
  }
  await requireDocker();
  const info = await getContainerById(containerId);
  const res = await runDocker(['logs', '--tail', String(Math.min(Math.max(Number(tail) || 200, 1), 2000)), info.Id]);
  return `${res.stdout}${res.stderr}`.replace(/\u0000/g, '');
}

/** CPU and memory usage for the given container ids. */
async function containerStats(containerIds) {
  if (!containerIds || containerIds.length === 0) return {};
  const status = await getDockerStatus();
  if (!status.available) return {};
  const res = await runDocker(['stats', '--no-stream', '--format', '{{json .}}', ...containerIds], { timeout: 30000 });
  if (!res.ok) return {};
  const out = {};
  for (const s of parseJsonLines(res.stdout)) {
    const memParts = String(s.MemUsage || '').split('/');
    out[s.ID || s.Container] = {
      name: s.Name,
      cpuPercent: parseFloat(String(s.CPUPerc || '0').replace('%', '')) || 0,
      memPercent: parseFloat(String(s.MemPerc || '0').replace('%', '')) || 0,
      memUsage: (memParts[0] || '').trim(),
      memLimit: (memParts[1] || '').trim(),
      netIO: s.NetIO,
      pids: s.PIDs,
    };
  }
  return out;
}

async function listImages() {
  const status = await getDockerStatus();
  if (!status.available) return { available: false, images: [], reason: status.reason };
  const res = await runDocker(['images', '--filter', `label=${MANAGED_LABEL}`, '--format', '{{json .}}']);
  if (!res.ok) return { available: true, images: [], reason: res.stderr.trim() };
  const images = parseJsonLines(res.stdout).map((i) => ({
    id: i.ID,
    repository: i.Repository,
    tag: i.Tag,
    size: i.Size,
    createdAt: i.CreatedAt,
    digest: i.Digest,
  }));
  return { available: true, images, reason: null };
}

/** Build a Docker image from a local context directory and return the log output. */
async function buildImage({ contextDir, dockerfile, tag }) {
  await requireDocker();
  const args = ['build', '-t', tag, '--label', 'devflow.managed=true', '--label', `devflow.image=${tag}`];
  if (dockerfile) args.push('-f', dockerfile);
  args.push(contextDir);
  const res = await runDocker(args, { timeout: 15 * 60 * 1000 });
  const logs = `${res.stdout}\n${res.stderr}`.trim();
  return { ok: res.ok, logs, error: res.ok ? null : 'Docker build failed' };
}

async function imageInspect(tag) {
  const status = await getDockerStatus();
  if (!status.available) return null;
  const res = await runDocker(['image', 'inspect', tag]);
  if (!res.ok) return null;
  try {
    const info = JSON.parse(res.stdout)[0];
    return {
      id: info.Id,
      size: info.Size,
      digest: (info.RepoDigests && info.RepoDigests[0]) || null,
    };
  } catch {
    return null;
  }
}

async function tagImage(sourceTag, targetTag) {
  await requireDocker();
  const res = await runDocker(['tag', sourceTag, targetTag]);
  if (!res.ok) throw new AppError(500, `Docker tag failed: ${(res.stderr || res.stdout).trim()}`);
}

/** Remove a secret from text before it is stored in logs or returned in an error. */
function sanitizeSecret(text, secret) {
  const value = String(text || '');
  if (!secret) return value;
  return value.split(String(secret)).join('***');
}

/** docker login with credentials piped over stdin (token is never placed on the command line). */
async function dockerLogin() {
  const { username, token } = await settingsService.getDockerhubCredentials();
  if (!username || !token) {
    throw new AppError(400, 'Docker Hub credentials are not configured. Add them on the Settings page.');
  }
  const res = await runDocker(['login', '-u', username, '--password-stdin'], { input: token, timeout: 60000 });
  if (!res.ok) throw new AppError(401, `Docker Hub login failed: ${sanitizeSecret((res.stderr || res.stdout).trim(), token)}`);
}

/** Remove Docker Hub credentials from the local Docker config. */
async function dockerLogout() {
  const res = await runDocker(['logout'], { timeout: 20000 });
  return res.ok;
}

async function pushImage(tag, { login = true } = {}) {
  await requireDocker();
  if (login) await dockerLogin();
  const res = await runDocker(['push', tag], { timeout: 15 * 60 * 1000 });
  const logs = `${res.stdout}\n${res.stderr}`.trim();
  return { ok: res.ok, logs, digest: extractDigest(logs) };
}

function extractDigest(logs) {
  const m = String(logs).match(/digest:\s*(sha256:[a-f0-9]{64})/i);
  return m ? m[1] : null;
}

/** Pull an image from a registry into the local Docker Engine. */
async function pullImage(tag) {
  await requireDocker();
  const res = await runDocker(['pull', tag], { timeout: 15 * 60 * 1000 });
  return { ok: res.ok, logs: `${res.stdout}\n${res.stderr}`.trim() };
}

/** Read the resolved Docker Compose configuration (services and build contexts). */
async function composeConfig(cwd, composeFile) {
  const args = ['compose'];
  if (composeFile) args.push('-f', composeFile);
  args.push('config', '--format', 'json');
  const res = await runDocker(args, { cwd, timeout: 60000 });
  if (!res.ok) return { ok: false, logs: `${res.stdout}\n${res.stderr}`.trim() };
  try {
    return { ok: true, config: JSON.parse(res.stdout) };
  } catch (err) {
    return { ok: false, logs: `Could not read the Docker Compose config: ${err.message}` };
  }
}

/**
 * Confirm with the Docker Hub registry that a tag exists and matches the pushed digest.
 * Returns { confirmed, digest, reason }. The token is never logged or returned.
 */
async function verifyDockerHubTag({ username, token, repository, tag, expectedDigest = null }) {
  if (!username || !token || !repository || !tag) {
    return { confirmed: false, digest: null, reason: 'Missing Docker Hub verification details' };
  }
  const repoPath = `${username}/${repository}`.toLowerCase();
  try {
    const auth = await axios.get('https://auth.docker.io/token', {
      params: { service: 'registry.docker.io', scope: `repository:${repoPath}:pull` },
      auth: { username, password: token },
      timeout: 20000,
    });
    const jwt = auth.data && auth.data.token;
    if (!jwt) return { confirmed: false, digest: null, reason: 'Docker Hub did not return a registry token' };
    const res = await axios.get(`https://registry-1.docker.io/v2/${repoPath}/manifests/${encodeURIComponent(tag)}`, {
      headers: {
        Authorization: `Bearer ${jwt}`,
        Accept: [
          'application/vnd.docker.distribution.manifest.v2+json',
          'application/vnd.oci.image.manifest.v1+json',
          'application/vnd.docker.distribution.manifest.list.v2+json',
          'application/vnd.oci.image.index.v1+json',
        ].join(', '),
      },
      validateStatus: () => true,
      timeout: 20000,
    });
    if (res.status !== 200) {
      return { confirmed: false, digest: null, reason: `Docker Hub returned HTTP ${res.status} for ${repoPath}:${tag}` };
    }
    const digest = res.headers['docker-content-digest'] || null;
    if (expectedDigest && digest && digest !== expectedDigest) {
      return { confirmed: false, digest, reason: `Docker Hub digest does not match for ${repoPath}:${tag}` };
    }
    return { confirmed: true, digest: digest || expectedDigest || null, reason: null };
  } catch (err) {
    const status = err.response ? err.response.status : null;
    return {
      confirmed: false,
      digest: null,
      reason: status ? `Docker Hub verification returned HTTP ${status}` : `Docker Hub verification failed: ${err.message}`,
    };
  }
}

/** Add local availability and deployment access flags to image rows. */
async function annotateImageAccess(images = []) {
  const status = await getDockerStatus();
  return Promise.all(
    images.map(async (image) => {
      let localAvailable = false;
      if (status.available && image && image.build_status === 'success' && image.full_name) {
        try {
          const inspect = await imageInspect(image.full_name);
          localAvailable = Boolean(inspect);
        } catch {
          localAvailable = false;
        }
      }
      return {
        ...image,
        local_available: localAvailable,
        deployable: isImageDeployable(image, { localAvailable }),
      };
    })
  );
}

async function removeImage(tag) {
  await requireDocker();
  const res = await runDocker(['rmi', tag]);
  if (!res.ok) throw new AppError(500, `Docker rmi failed: ${(res.stderr || res.stdout).trim()}`);
}

async function compose(projectName, composeFile, args, { timeout = 5 * 60 * 1000 } = {}) {
  await requireDocker();
  const res = await runDocker(['compose', '-p', projectName, '-f', composeFile, ...args], { timeout });
  return { ok: res.ok, logs: `${res.stdout}\n${res.stderr}`.trim(), stderr: res.stderr };
}

/**
 * Run a Docker Compose command and stream its real output to onLog as it arrives.
 * Resolves with the full collected log text and the exit status.
 */
function composeStream(projectName, composeFile, args, { onLog, timeout = 15 * 60 * 1000, cwd } = {}) {
  if (isHosted()) {
    return Promise.resolve({ ok: false, code: 1, logs: 'Docker Engine is not available in hosted mode.' });
  }
  return new Promise((resolve) => {
    const child = spawn(DOCKER_BIN, ['compose', '-p', projectName, '-f', composeFile, ...args], {
      windowsHide: true,
      cwd,
      env: process.env,
    });
    let logs = '';
    let finished = false;
    const timer = timeout
      ? setTimeout(() => {
          if (!finished) {
            try {
              child.kill();
            } catch {
              // ignore kill errors
            }
          }
        }, timeout)
      : null;
    const handle = (chunk) => {
      const text = chunk.toString();
      logs += text;
      if (onLog) {
        try {
          onLog(text);
        } catch {
          // Log listeners must never break the compose process.
        }
      }
    };
    child.stdout.on('data', handle);
    child.stderr.on('data', handle);
    child.on('error', (err) => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      const message = err.code === 'ENOENT' ? 'Docker CLI was not found on this machine.' : err.message;
      resolve({ ok: false, logs: `${logs}${logs ? '\n' : ''}${message}`, notFound: err.code === 'ENOENT' });
    });
    child.on('close', (code) => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      resolve({ ok: code === 0, code, logs });
    });
  });
}

module.exports = {
  MANAGED_LABEL,
  getDockerStatus,
  requireDocker,
  containerAction,
  containerLogs,
  containerStats,
  listManagedContainers,
  listImages,
  buildImage,
  imageInspect,
  tagImage,
  dockerLogin,
  dockerLogout,
  pushImage,
  pullImage,
  compose,
  composeStream,
  composeConfig,
  verifyDockerHubTag,
  annotateImageAccess,
  sanitizeSecret,
  removeImage,
  extractDigest,
  _runDocker: runDocker,
};

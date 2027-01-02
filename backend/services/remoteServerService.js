const { Client } = require('ssh2');
const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');
const { serviceUnavailable, badRequest } = require('../utils/errors');

const CONNECTION_TIMEOUT = 15000;
const COMMAND_TIMEOUT = 20000;

function isPublicIPv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4) return false;

  const [a, b] = parts;

  return !(
    a === 0 || a === 10 || a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 192 && b === 88 && parts[2] === 99)
  );
}

async function resolvePublicHost(host) {
  const value = String(host || '').trim();

  if (!value || value.length > 253) {
    throw badRequest('Enter a valid remote server hostname or IP address.');
  }

  if (net.isIP(value) === 4) {
    if (!isPublicIPv4(value)) {
      throw badRequest('Private or reserved server addresses are not allowed.');
    }
    return value;
  }

  if (net.isIP(value) === 6) {
    throw badRequest('IPv6 server addresses are not supported; use a hostname with a public IPv4 address.');
  }

  if (!value.split('.').every(label => label.length >= 1 && label.length <= 63 && /^[A-Za-z0-9]$/.test(label[0]) && /^[A-Za-z0-9]$/.test(label[label.length - 1]) && [...label].every(char => /^[A-Za-z0-9-]$/.test(char)))) {
    throw badRequest('Enter a valid server hostname.');
  }

  const addresses = await dns.lookup(value, { all: true });

  if (!addresses.length || addresses.some(({ address, family }) =>
    family !== 4 || !isPublicIPv4(address)
  )) {
    throw badRequest('The server hostname must resolve only to public IPv4 addresses.');
  }

  return addresses[0].address;
}

function validateConfig(config) {
  if (!config || !config.host || !config.username || !config.privateKey) {
    throw badRequest('Remote server host, username, and SSH private key are required.');
  }

  const port = Number(config.port || 22);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw badRequest('Enter a valid SSH port.');
  }

  const fingerprint = String(config.hostFingerprint || '').trim();
  if (!/^SHA256:[A-Za-z0-9+/]{43}$/.test(fingerprint)) {
    throw badRequest('A valid SHA256 SSH host fingerprint is required.');
  }

  return { ...config, port, hostFingerprint: fingerprint };
}

async function connect(config) {
  const address = await resolvePublicHost(config.host);

  return new Promise((resolve, reject) => {
    const client = new Client();
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      client.end();
      reject(serviceUnavailable('SSH connection timed out.'));
    }, CONNECTION_TIMEOUT);

    const fail = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.end();
      reject(serviceUnavailable(`SSH connection failed: ${error.message}`));
    };

    client.once('ready', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(client);
    });

    client.on('error', fail);

    try {
      client.connect({
        host: address,
        port: config.port,
        username: config.username,
        privateKey: config.privateKey,
        readyTimeout: CONNECTION_TIMEOUT,
        hostHash: 'sha256',
        hostVerifier: (hash) => {
          const expected = config.hostFingerprint.slice('SHA256:'.length);
          const actual = Buffer.from(String(hash || ''), 'hex')
            .toString('base64')
            .replace(/=+$/, '');
          const expectedBuffer = Buffer.from(expected);
          const actualBuffer = Buffer.from(actual);

          return expectedBuffer.length === actualBuffer.length &&
            crypto.timingSafeEqual(expectedBuffer, actualBuffer);
        },
      });
    } catch (error) {
      fail(error);
    }
  });
}

function escapeShellArg(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function assertSafeDockerRef(value, label = 'container') {
  const text = String(value || '');
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(text)) {
    throw badRequest(`Invalid ${label} reference.`);
  }
  return text;
}

function assertSafeProjectName(value) {
  const text = String(value || '');
  if (!/^devflow-[a-z0-9-]{1,72}$/.test(text)) {
    throw badRequest('Invalid Compose project name.');
  }
  return text;
}

function assertSafeAbsolutePath(remotePath) {
  if (
    typeof remotePath !== 'string' ||
    !remotePath.startsWith('/') ||
    remotePath.includes('\0') ||
    remotePath.split('/').includes('..')
  ) {
    throw badRequest('A valid absolute remote file path is required.');
  }
  return remotePath;
}

function composeTimeoutMs() {
  const value = Number(process.env.DEVFLOW_REMOTE_COMPOSE_TIMEOUT_MS);
  return Number.isFinite(value) && value >= 5000 ? value : 120000;
}

async function execute(client, command, options = {}) {
  return new Promise((resolve, reject) => {
    if (typeof command !== 'string' || !command.trim()) {
      return reject(badRequest('A remote command is required.'));
    }

    const timeoutMs = Number(options.timeout) > 0 ? Number(options.timeout) : COMMAND_TIMEOUT;

    client.exec(command, { pty: false }, (error, stream) => {
      if (error) {
        return reject(serviceUnavailable(`Remote command failed: ${error.message}`));
      }

      const MAX_OUTPUT = 1024 * 1024;
      let stdout = '';
      let stderr = '';
      let outputSize = 0;
      let finished = false;

      const cleanup = () => {
        clearTimeout(timer);
        stream.removeAllListeners('data');
        stream.removeAllListeners('error');
        stream.stderr.removeAllListeners('data');
        stream.stderr.removeAllListeners('error');
      };

      const fail = (error) => {
        if (finished) return;
        finished = true;
        cleanup();
        stream.close();
        reject(error);
      };

      const timer = setTimeout(() => {
        fail(serviceUnavailable('Remote command timed out.'));
      }, timeoutMs);

      const collect = (target, data) => {
        if (finished) return;

        const chunk = data.toString();
        outputSize += Buffer.byteLength(chunk);

        if (outputSize > MAX_OUTPUT) {
          fail(serviceUnavailable('Remote command output exceeded the 1 MB limit.'));
          return;
        }

        if (target === 'stdout') stdout += chunk;
        else stderr += chunk;
      };

      stream.on('data', data => collect('stdout', data));
      stream.stderr.on('data', data => collect('stderr', data));
      stream.on('error', error => {
        fail(serviceUnavailable(`Remote command stream failed: ${error.message}`));
      });
      stream.stderr.on('error', error => {
        fail(serviceUnavailable(`Remote command error stream failed: ${error.message}`));
      });

      stream.on('close', code => {
        if (finished) return;
        finished = true;
        cleanup();
        resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() });
      });
    });
  });
}
async function withConnection(input, callback) {
  const config = validateConfig(input);
  const client = await connect(config);

  try {
    return await callback(client);
  } finally {
    client.end();
  }
}

async function testConnection(input) {
  return withConnection(input, async (client) => {
    const result = await execute(client, 'id -un');

    if (result.code !== 0) {
      throw serviceUnavailable('SSH connected, but the remote identity check failed.');
    }

    return {
      connected: true,
      username: result.stdout,
      message: 'SSH connection and host fingerprint verified.',
    };
  });
}

async function checkDocker(input) {
  return withConnection(input, async (client) => {
    const docker = await execute(client, 'docker --version');
    const compose = await execute(client, 'docker compose version');

    return {
      connected: true,
      dockerAvailable: docker.code === 0,
      dockerVersion: docker.code === 0 ? docker.stdout : null,
      composeAvailable: compose.code === 0,
      composeVersion: compose.code === 0 ? compose.stdout : null,
    };
  });
}


async function uploadFile(client, remotePath, content) {
  if (
    typeof remotePath !== 'string' ||
    !remotePath.startsWith('/') ||
    remotePath.includes('\0') ||
    remotePath.split('/').includes('..')
  ) {
    throw badRequest('A valid absolute remote file path is required.');
  }

  if (!Buffer.isBuffer(content) && typeof content !== 'string') {
    throw badRequest('Remote file content must be a string or Buffer.');
  }

  const data = Buffer.isBuffer(content) ? content : Buffer.from(content);

  if (data.length > 5 * 1024 * 1024) {
    throw badRequest('Remote file content exceeds the 5 MB limit.');
  }

  return new Promise((resolve, reject) => {
    client.sftp((error, sftp) => {
      if (error) {
        return reject(serviceUnavailable(`SFTP connection failed: ${error.message}`));
      }

      const stream = sftp.createWriteStream(remotePath, {
        flags: 'w',
        mode: 0o600,
      });

      let finished = false;

      const cleanup = () => {
        stream.removeAllListeners('error');
        stream.removeAllListeners('finish');
        sftp.end();
      };

      stream.once('error', (streamError) => {
        if (finished) return;
        finished = true;
        cleanup();
        reject(serviceUnavailable(`SFTP upload failed: ${streamError.message}`));
      });

      stream.once('finish', () => {
        if (finished) return;
        finished = true;
        cleanup();
        resolve({ uploaded: true, bytes: data.length });
      });

      stream.end(data);
    });
  });
}

async function resolveHomeDir(client) {
  const result = await execute(client, 'printf %s "$HOME"');
  if (result.code !== 0 || !result.stdout) {
    throw serviceUnavailable('Could not determine the remote home directory.');
  }
  const home = result.stdout.trim();
  if (!home.startsWith('/') || home.includes('\0') || home.split('/').includes('..')) {
    throw serviceUnavailable('The remote home directory is not a safe absolute path.');
  }
  return home.replace(/\/+$/, '') || '/';
}

function remoteProjectDir(home, projectName) {
  const safeHome = assertSafeAbsolutePath(home);
  const safeName = assertSafeProjectName(projectName);
  return `${safeHome.replace(/\/+$/, '')}/devflow/deployments/${safeName}`;
}

async function ensureDirectory(client, remoteDir) {
  const dir = assertSafeAbsolutePath(remoteDir);
  const result = await execute(client, `mkdir -p -- ${escapeShellArg(dir)}`);
  if (result.code !== 0) {
    throw serviceUnavailable(`Could not create the remote deployment directory: ${result.stderr || result.stdout || 'mkdir failed'}`);
  }
  return dir;
}

function parseListeningTcpPorts(text) {
  const ports = new Set();
  const re = /:(\d+)(?:\s|$)/g;
  let match;
  while ((match = re.exec(String(text || '')))) {
    const port = Number(match[1]);
    if (Number.isInteger(port) && port >= 1 && port <= 65535) ports.add(port);
  }
  return ports;
}

async function listListeningTcpPorts(client) {
  const result = await execute(client, 'ss -H -lnt 2>/dev/null || netstat -lnt 2>/dev/null');
  return parseListeningTcpPorts(`${result.stdout}\n${result.stderr}`);
}

async function findOccupiedPorts(client, ports = []) {
  const unique = [...new Set(ports.map(Number).filter((port) => Number.isInteger(port) && port >= 1 && port <= 65535))];
  if (unique.length === 0) return [];
  const listening = await listListeningTcpPorts(client);
  return unique.filter((port) => listening.has(port));
}

function parseJsonLines(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function mapDockerPsRow(row) {
  return {
    id: row.ID || row.Id || null,
    name: row.Names || row.Name || null,
    image: row.Image || null,
    state: row.State || null,
    status: row.Status || null,
    ports: row.Ports || '',
    labels: row.Labels || '',
    createdAt: row.CreatedAt || null,
  };
}

async function listManagedContainers(client) {
  const result = await execute(
    client,
    "docker ps -a --filter label=devflow.managed=true --format '{{json .}}'"
  );
  if (result.code !== 0) {
    throw serviceUnavailable(`Could not list remote containers: ${result.stderr || result.stdout || 'docker ps failed'}`);
  }
  return parseJsonLines(result.stdout).map(mapDockerPsRow).filter((row) => row.id);
}

async function composeExec(client, projectName, composeFile, args, options = {}) {
  const name = assertSafeProjectName(projectName);
  const file = assertSafeAbsolutePath(composeFile);
  if (!Array.isArray(args) || args.length === 0 || args.some((arg) => typeof arg !== 'string' || !/^[A-Za-z0-9._:-]+$/.test(arg))) {
    throw badRequest('Invalid Docker Compose arguments.');
  }
  const command = ['docker', 'compose', '-p', escapeShellArg(name), '-f', escapeShellArg(file), ...args].join(' ');
  const result = await execute(client, command, { timeout: options.timeout || composeTimeoutMs() });
  return {
    ok: result.code === 0,
    code: result.code,
    logs: `${result.stdout}\n${result.stderr}`.trim(),
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

async function inspectManagedLabel(client, containerId) {
  const id = assertSafeDockerRef(containerId);
  const result = await execute(
    client,
    `docker inspect --format '{{index .Config.Labels "devflow.managed"}}' ${escapeShellArg(id)}`
  );
  if (result.code !== 0) {
    throw serviceUnavailable('Remote container was not found.');
  }
  if (result.stdout.trim() !== 'true') {
    throw badRequest('DevFlow only manages containers it created itself.');
  }
  return id;
}

async function containerAction(client, containerId, action) {
  if (!['start', 'stop', 'restart'].includes(action)) {
    throw badRequest('Unsupported container action');
  }
  const id = await inspectManagedLabel(client, containerId);
  const result = await execute(client, `docker ${action} -- ${escapeShellArg(id)}`, { timeout: 45000 });
  if (result.code !== 0) {
    throw serviceUnavailable(`Docker ${action} failed: ${result.stderr || result.stdout || 'unknown error'}`);
  }
  return true;
}

async function containerLogs(client, containerId, tail = 200) {
  const id = await inspectManagedLabel(client, containerId);
  const lines = Math.min(Math.max(Number(tail) || 200, 1), 2000);
  const result = await execute(client, `docker logs --tail ${lines} -- ${escapeShellArg(id)}`);
  return `${result.stdout}\n${result.stderr}`.replace(/\u0000/g, '').trim();
}

module.exports = {
  testConnection,
  checkDocker,
  withConnection,
  execute,
  uploadFile,
  escapeShellArg,
  assertSafeDockerRef,
  assertSafeProjectName,
  assertSafeAbsolutePath,
  resolveHomeDir,
  remoteProjectDir,
  ensureDirectory,
  parseListeningTcpPorts,
  listListeningTcpPorts,
  findOccupiedPorts,
  listManagedContainers,
  composeExec,
  containerAction,
  containerLogs,
  composeTimeoutMs,
};






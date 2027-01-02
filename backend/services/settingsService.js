const { query } = require('../database/pool');
const { encryptSecret, decryptSecret, maskSecret } = require('../utils/crypto');
const { normalizeDockerHubUsername } = require('../utils/dockerHubNaming');

const SETTING_KEYS = {
  GITHUB_TOKEN: 'github_token',
  GITHUB_LOGIN: 'github_login',
  DOCKERHUB_USERNAME: 'dockerhub_username',
  DOCKERHUB_TOKEN: 'dockerhub_token',
  GROQ_API_KEY: 'groq_api_key',
  GROQ_MODEL: 'groq_model',
  UPTIMEROBOT_API_KEY: 'uptimerobot_api_key',
  SONARQUBE_URL: 'sonarqube_url',
  SONARQUBE_TOKEN: 'sonarqube_token',
  RENDER_API_KEY: 'render_api_key',
  RENDER_SERVICE_ID: 'render_service_id',
  RENDER_AUTO_DEPLOY: 'render_auto_deploy',
  REMOTE_SERVER_NAME: 'remote_server_name',
  REMOTE_SERVER_HOST: 'remote_server_host',
  REMOTE_SERVER_PORT: 'remote_server_port',
  REMOTE_SERVER_USERNAME: 'remote_server_username',
  REMOTE_SERVER_PRIVATE_KEY: 'remote_server_private_key',
  REMOTE_SERVER_FINGERPRINT: 'remote_server_fingerprint',
};

// A currently supported Groq chat model. It can be changed with GROQ_MODEL or on the Settings page.
const DEFAULT_GROQ_MODEL = 'llama-3.3-70b-versatile';

async function getSetting(key) {
  const { rows } = await query('SELECT value FROM app_settings WHERE key = $1', [key]);
  return rows[0] ? rows[0].value : null;
}

async function setSetting(key, value) {
  if (value === null || value === undefined || value === '') {
    await query('DELETE FROM app_settings WHERE key = $1', [key]);
    return;
  }
  await query(
    `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, value]
  );
}

/** Read an encrypted secret from the database, then fall back to the environment variable. */
async function readSecret(key, envValue) {
  const stored = await getSetting(key);
  if (stored) {
    try {
      return { value: decryptSecret(stored), source: 'settings' };
    } catch {
      // Fall through to the environment value when the stored value cannot be decrypted.
    }
  }
  if (envValue) return { value: envValue, source: 'env' };
  return { value: null, source: 'none' };
}

async function saveGithubToken(token, login) {
  await setSetting(SETTING_KEYS.GITHUB_TOKEN, encryptSecret(token));
  await setSetting(SETTING_KEYS.GITHUB_LOGIN, login || null);
}

/** Returns the GitHub token from encrypted DB storage, or from the environment. Never logs it. */
async function getGithubToken() {
  const stored = await getSetting(SETTING_KEYS.GITHUB_TOKEN);
  if (stored) {
    try {
      return { token: decryptSecret(stored), source: 'settings' };
    } catch {
      // Fall through to environment token when the stored value cannot be decrypted.
    }
  }
  if (process.env.GITHUB_TOKEN) return { token: process.env.GITHUB_TOKEN, source: 'env' };
  return { token: null, source: 'none' };
}

async function saveDockerhubCredentials(username, token) {
  await setSetting(SETTING_KEYS.DOCKERHUB_USERNAME, normalizeDockerHubUsername(username));
  await setSetting(SETTING_KEYS.DOCKERHUB_TOKEN, token ? encryptSecret(token) : null);
}

async function getDockerhubCredentials() {
  const rawUsername = (await getSetting(SETTING_KEYS.DOCKERHUB_USERNAME)) || process.env.DOCKERHUB_USERNAME || null;
  const username = normalizeDockerHubUsername(rawUsername);
  const storedToken = await getSetting(SETTING_KEYS.DOCKERHUB_TOKEN);
  let token = process.env.DOCKERHUB_TOKEN || null;
  if (storedToken) {
    try {
      token = decryptSecret(storedToken);
    } catch {
      // keep environment token
    }
  }
  return { username, token };
}

// --- Groq ---

/**
 * Save Groq settings. `apiKey: undefined` keeps the current key, `apiKey: null` deletes it.
 * `model: undefined` keeps the current model, `model: null` deletes it.
 */
async function saveGroqConfig({ apiKey, model } = {}) {
  if (apiKey !== undefined) {
    await setSetting(SETTING_KEYS.GROQ_API_KEY, apiKey ? encryptSecret(apiKey) : null);
  }
  if (model !== undefined) {
    await setSetting(SETTING_KEYS.GROQ_MODEL, model || null);
  }
}

async function getGroqConfig() {
  const key = await readSecret(SETTING_KEYS.GROQ_API_KEY, process.env.GROQ_API_KEY);
  const storedModel = await getSetting(SETTING_KEYS.GROQ_MODEL);
  const model = storedModel || process.env.GROQ_MODEL || DEFAULT_GROQ_MODEL;
  return { apiKey: key.value, model, source: key.source, defaultModel: DEFAULT_GROQ_MODEL };
}

async function removeGroqConfig() {
  await setSetting(SETTING_KEYS.GROQ_API_KEY, null);
  await setSetting(SETTING_KEYS.GROQ_MODEL, null);
}

// --- UptimeRobot ---

async function saveUptimeRobotKey(apiKey) {
  await setSetting(SETTING_KEYS.UPTIMEROBOT_API_KEY, apiKey ? encryptSecret(apiKey) : null);
}

async function getUptimeRobotKey() {
  const key = await readSecret(SETTING_KEYS.UPTIMEROBOT_API_KEY, process.env.UPTIMEROBOT_API_KEY);
  return { apiKey: key.value, source: key.source };
}

async function removeUptimeRobotKey() {
  await setSetting(SETTING_KEYS.UPTIMEROBOT_API_KEY, null);
}

// --- SonarQube ---

/**
 * Save SonarQube settings. `url` and `token` with `undefined` keep the current value;
 * `null` or an empty string deletes it. The token is encrypted before storage.
 */
async function saveSonarQubeConfig({ url, token } = {}) {
  if (url !== undefined) await setSetting(SETTING_KEYS.SONARQUBE_URL, url || null);
  if (token !== undefined) await setSetting(SETTING_KEYS.SONARQUBE_TOKEN, token ? encryptSecret(token) : null);
}

async function getSonarQubeConfig() {
  const storedUrl = await getSetting(SETTING_KEYS.SONARQUBE_URL);
  const rawUrl = storedUrl || process.env.SONARQUBE_URL || null;
  const url = rawUrl ? String(rawUrl).trim().replace(/\/+$/, '') : null;
  const token = await readSecret(SETTING_KEYS.SONARQUBE_TOKEN, process.env.SONARQUBE_TOKEN);
  return { url, token: token.value, source: token.source };
}

async function removeSonarQubeConfig() {
  await setSetting(SETTING_KEYS.SONARQUBE_URL, null);
  await setSetting(SETTING_KEYS.SONARQUBE_TOKEN, null);
}


// --- Render ---

async function saveRenderApiKey(apiKey) {
  await setSetting(SETTING_KEYS.RENDER_API_KEY, apiKey ? encryptSecret(apiKey) : null);
}

async function getRenderApiKey() {
  const key = await readSecret(SETTING_KEYS.RENDER_API_KEY, process.env.RENDER_API_KEY);
  return { apiKey: key.value, source: key.source };
}

async function removeRenderApiKey() {
  await setSetting(SETTING_KEYS.RENDER_API_KEY, null);
}

async function saveRenderServiceConfig({ serviceId, autoDeploy } = {}) {
  if (serviceId !== undefined) {
    await setSetting(SETTING_KEYS.RENDER_SERVICE_ID, serviceId ? String(serviceId).trim() : null);
  }
  if (autoDeploy !== undefined) {
    await setSetting(SETTING_KEYS.RENDER_AUTO_DEPLOY, autoDeploy ? '1' : '0');
  }
}

async function getRenderServiceConfig() {
  const serviceId = (await getSetting(SETTING_KEYS.RENDER_SERVICE_ID)) || null;
  const raw = await getSetting(SETTING_KEYS.RENDER_AUTO_DEPLOY);
  const autoDeploy = raw === '1' || raw === 'true';
  return { serviceId, autoDeploy };
}

async function removeRenderServiceConfig() {
  await setSetting(SETTING_KEYS.RENDER_SERVICE_ID, null);
  await setSetting(SETTING_KEYS.RENDER_AUTO_DEPLOY, null);
}


// --- Remote Deployment Server ---

async function saveRemoteServerConfig({
  name, host, port, username, privateKey, hostFingerprint
} = {}) {
  if (name !== undefined) await setSetting(SETTING_KEYS.REMOTE_SERVER_NAME, name || null);
  if (host !== undefined) await setSetting(SETTING_KEYS.REMOTE_SERVER_HOST, host || null);
  if (port !== undefined) await setSetting(SETTING_KEYS.REMOTE_SERVER_PORT, port ? String(port) : null);
  if (username !== undefined) await setSetting(SETTING_KEYS.REMOTE_SERVER_USERNAME, username || null);
  if (privateKey !== undefined) {
    await setSetting(
      SETTING_KEYS.REMOTE_SERVER_PRIVATE_KEY,
      privateKey ? encryptSecret(privateKey) : null
    );
  }
  if (hostFingerprint !== undefined) {
    await setSetting(SETTING_KEYS.REMOTE_SERVER_FINGERPRINT, hostFingerprint || null);
  }
}

async function getRemoteServerConfig() {
  const privateKey = await readSecret(SETTING_KEYS.REMOTE_SERVER_PRIVATE_KEY, null);

  return {
    name: await getSetting(SETTING_KEYS.REMOTE_SERVER_NAME),
    host: await getSetting(SETTING_KEYS.REMOTE_SERVER_HOST),
    port: Number(await getSetting(SETTING_KEYS.REMOTE_SERVER_PORT)) || 22,
    username: await getSetting(SETTING_KEYS.REMOTE_SERVER_USERNAME),
    privateKey: privateKey.value,
    hostFingerprint: await getSetting(SETTING_KEYS.REMOTE_SERVER_FINGERPRINT),
  };
}

async function removeRemoteServerConfig() {
  await Promise.all([
    setSetting(SETTING_KEYS.REMOTE_SERVER_NAME, null),
    setSetting(SETTING_KEYS.REMOTE_SERVER_HOST, null),
    setSetting(SETTING_KEYS.REMOTE_SERVER_PORT, null),
    setSetting(SETTING_KEYS.REMOTE_SERVER_USERNAME, null),
    setSetting(SETTING_KEYS.REMOTE_SERVER_PRIVATE_KEY, null),
    setSetting(SETTING_KEYS.REMOTE_SERVER_FINGERPRINT, null),
  ]);
}

async function getPublicRemoteServerConfig() {
  const config = await getRemoteServerConfig();

  return {
    configured: Boolean(
      config.host && config.username && config.privateKey && config.hostFingerprint
    ),
    name: config.name,
    host: config.host,
    port: config.port,
    username: config.username,
    hostFingerprint: config.hostFingerprint,
  };
}
async function getPublicSettings() {
  const { token: ghToken, source: ghSource } = await getGithubToken();
  const githubLogin = (await getSetting(SETTING_KEYS.GITHUB_LOGIN)) || null;
  const dockerhub = await getDockerhubCredentials();
  const groq = await getGroqConfig();
  const uptimerobot = await getUptimeRobotKey();
  const sonarqube = await getSonarQubeConfig();
  const render = await getRenderApiKey();
  const renderServiceConfig = await getRenderServiceConfig();
  const remoteServer = await getPublicRemoteServerConfig();
  return {
    github: {
      configured: Boolean(ghToken),
      source: ghSource,
      login: githubLogin,
      tokenMasked: maskSecret(ghToken),
    },
    dockerhub: {
      configured: Boolean(dockerhub.username && dockerhub.token),
      username: dockerhub.username || null,
      tokenMasked: maskSecret(dockerhub.token),
    },
    groq: {
      configured: Boolean(groq.apiKey),
      source: groq.source,
      model: groq.model,
      defaultModel: groq.defaultModel,
      keyMasked: maskSecret(groq.apiKey),
    },
    uptimerobot: {
      configured: Boolean(uptimerobot.apiKey),
      source: uptimerobot.source,
      keyMasked: maskSecret(uptimerobot.apiKey),
    },
    remoteServer: remoteServer,
    sonarqube: {
      configured: Boolean(sonarqube.url && sonarqube.token),
      source: sonarqube.source,
      url: sonarqube.url || null,
      tokenMasked: maskSecret(sonarqube.token),
    },
    render: {
      configured: Boolean(render.apiKey),
      source: render.source,
      keyMasked: maskSecret(render.apiKey),
      serviceId: renderServiceConfig.serviceId || null,
      autoDeploy: renderServiceConfig.autoDeploy,
    },
  };
}

module.exports = {
  SETTING_KEYS,
  DEFAULT_GROQ_MODEL,
  getSetting,
  setSetting,
  saveGithubToken,
  getGithubToken,
  saveDockerhubCredentials,
  getDockerhubCredentials,
  saveGroqConfig,
  getGroqConfig,
  removeGroqConfig,
  saveUptimeRobotKey,
  getUptimeRobotKey,
  removeUptimeRobotKey,
  saveSonarQubeConfig,
  getSonarQubeConfig,
  removeSonarQubeConfig,
  saveRenderApiKey,
  getRenderApiKey,
  removeRenderApiKey,
  saveRenderServiceConfig,
  getRenderServiceConfig,
  removeRenderServiceConfig,
  saveRemoteServerConfig,
  getRemoteServerConfig,
  getPublicRemoteServerConfig,
  removeRemoteServerConfig,
  getPublicSettings,
};






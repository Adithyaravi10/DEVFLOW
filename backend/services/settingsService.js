const { query } = require('../database/pool');
const { encryptSecret, decryptSecret, maskSecret } = require('../utils/crypto');

const SETTING_KEYS = {
  GITHUB_TOKEN: 'github_token',
  GITHUB_LOGIN: 'github_login',
  DOCKERHUB_USERNAME: 'dockerhub_username',
  DOCKERHUB_TOKEN: 'dockerhub_token',
};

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
  await setSetting(SETTING_KEYS.DOCKERHUB_USERNAME, username || null);
  await setSetting(SETTING_KEYS.DOCKERHUB_TOKEN, token ? encryptSecret(token) : null);
}

async function getDockerhubCredentials() {
  const username = (await getSetting(SETTING_KEYS.DOCKERHUB_USERNAME)) || process.env.DOCKERHUB_USERNAME || null;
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

async function getPublicSettings() {
  const { token: ghToken, source: ghSource } = await getGithubToken();
  const githubLogin = (await getSetting(SETTING_KEYS.GITHUB_LOGIN)) || null;
  const dockerhub = await getDockerhubCredentials();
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
  };
}

module.exports = {
  SETTING_KEYS,
  getSetting,
  setSetting,
  saveGithubToken,
  getGithubToken,
  saveDockerhubCredentials,
  getDockerhubCredentials,
  getPublicSettings,
};

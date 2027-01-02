const settingsService = require('../services/settingsService');
const github = require('../services/githubService');
const docker = require('../services/dockerService');
const groqService = require('../services/groqService');
const uptimeRobotService = require('../services/uptimeRobotService');
const sonarQubeService = require('../services/sonarQubeService');
const { validateSonarQubeUrl } = require('../utils/urlValidation');
const { normalizeDockerHubUsername } = require('../utils/dockerHubNaming');
const { badRequest } = require('../utils/errors');

async function get(_req, res) {
  res.json({
    settings: await settingsService.getPublicSettings(),
    docker: await docker.getDockerStatus(),
    server: {
      node: process.version,
      hosted: require('../utils/runtime').isHosted(),
    },
  });
}

/** Validate the GitHub token against the GitHub API, then store it encrypted (AES-256-GCM). */
async function updateGithub(req, res) {
  const token = String(req.body.token || '').trim();
  if (token.length < 20) throw badRequest('Enter a valid GitHub personal access token');
  const user = await github.getAuthenticatedUser(token);
  await settingsService.saveGithubToken(token, user.login);
  res.json({
    settings: await settingsService.getPublicSettings(),
    account: { login: user.login, name: user.name, scopes: user.scopes },
    warning:
      user.scopes && !user.scopes.includes('workflow')
        ? 'This classic token has no "workflow" scope. DevFlow can read repositories, but not trigger GitHub Actions workflows.'
        : null,
  });
}

async function removeGithub(_req, res) {
  await settingsService.saveGithubToken(null, null);
  res.json({ settings: await settingsService.getPublicSettings() });
}

async function updateDockerhub(req, res) {
  const username = normalizeDockerHubUsername(req.body.username);
  const token = String(req.body.token || '').trim();
  if (!username || !token) throw badRequest('Docker Hub username and access token are both required');
  if (/[\s/]/.test(username)) throw badRequest('Enter a Docker Hub username without spaces or slashes');
  await settingsService.saveDockerhubCredentials(username, token);
  res.json({ settings: await settingsService.getPublicSettings() });
}

async function removeDockerhub(_req, res) {
  await settingsService.saveDockerhubCredentials(null, null);
  res.json({ settings: await settingsService.getPublicSettings() });
}

// --- Groq ---

/** Validate the Groq API key against Groq, then store it encrypted. A model-only update keeps the saved key. */
async function updateGroq(req, res) {
  const apiKey = req.body.apiKey ? String(req.body.apiKey).trim() : undefined;
  const model = req.body.model ? String(req.body.model).trim() : undefined;
  if (!apiKey && !model) throw badRequest('Enter a Groq API key or a model name');
  if (apiKey && apiKey.length < 8) throw badRequest('Enter a valid Groq API key');

  const current = await settingsService.getGroqConfig();
  const keyToVerify = apiKey || current.apiKey;
  if (!keyToVerify) throw badRequest('Enter a Groq API key to connect Groq');
  const modelToVerify = model || current.model;

  const connection = await groqService.verifyConnection({ apiKey: keyToVerify, model: modelToVerify });
  await settingsService.saveGroqConfig({ apiKey, model });
  res.json({
    settings: await settingsService.getPublicSettings(),
    connection,
    warning: connection.modelAvailable
      ? null
      : `The key works, but Groq did not list the model "${connection.model}". Save another model if requests fail.`,
  });
}

async function removeGroq(_req, res) {
  await settingsService.removeGroqConfig();
  res.json({ settings: await settingsService.getPublicSettings() });
}

// --- UptimeRobot ---

async function updateUptimeRobot(req, res) {
  const apiKey = String(req.body.apiKey || '').trim();
  if (apiKey.length < 8) throw badRequest('Enter a valid UptimeRobot API key');
  const connection = await uptimeRobotService.verifyConnection({ apiKey });
  await settingsService.saveUptimeRobotKey(apiKey);
  res.json({
    settings: await settingsService.getPublicSettings(),
    connection,
  });
}

async function removeUptimeRobot(_req, res) {
  await settingsService.removeUptimeRobotKey();
  res.json({ settings: await settingsService.getPublicSettings() });
}

// --- SonarQube ---

async function updateSonarQube(req, res) {
  const url = req.body.url ? validateSonarQubeUrl(req.body.url) : undefined;
  const token = req.body.token ? String(req.body.token).trim() : undefined;
  if (!url && !token) throw badRequest('Enter the SonarQube URL and user token');
  if (token && token.length < 8) throw badRequest('Enter a valid SonarQube user token');

  const current = await settingsService.getSonarQubeConfig();
  const finalUrl = url || current.url;
  const finalToken = token || current.token;
  if (!finalUrl) throw badRequest('Enter the SonarQube server URL, for example http://localhost:9000');
  if (!finalToken) throw badRequest('Enter the SonarQube user token');

  const connection = await sonarQubeService.verifyConnection({ url: finalUrl, token: finalToken });
  await settingsService.saveSonarQubeConfig({ url, token });
  res.json({
    settings: await settingsService.getPublicSettings(),
    connection,
  });
}

async function removeSonarQube(_req, res) {
  await settingsService.removeSonarQubeConfig();
  res.json({ settings: await settingsService.getPublicSettings() });
}

module.exports = {
  get,
  updateGithub,
  removeGithub,
  updateDockerhub,
  removeDockerhub,
  updateGroq,
  removeGroq,
  updateUptimeRobot,
  removeUptimeRobot,
  updateSonarQube,
  removeSonarQube,
};

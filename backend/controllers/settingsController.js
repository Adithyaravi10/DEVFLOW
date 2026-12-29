const settingsService = require('../services/settingsService');
const github = require('../services/githubService');
const docker = require('../services/dockerService');
const { badRequest } = require('../utils/errors');

async function get(_req, res) {
  res.json({
    settings: await settingsService.getPublicSettings(),
    docker: await docker.getDockerStatus(),
    server: {
      node: process.version,
      workspaceDir: process.env.WORKSPACE_DIR || './.workspace',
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
  const username = String(req.body.username || '').trim();
  const token = String(req.body.token || '').trim();
  if (!username || !token) throw badRequest('Docker Hub username and access token are both required');
  await settingsService.saveDockerhubCredentials(username, token);
  res.json({ settings: await settingsService.getPublicSettings() });
}

async function removeDockerhub(_req, res) {
  await settingsService.saveDockerhubCredentials(null, null);
  res.json({ settings: await settingsService.getPublicSettings() });
}

module.exports = { get, updateGithub, removeGithub, updateDockerhub, removeDockerhub };

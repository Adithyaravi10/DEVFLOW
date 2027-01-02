const settingsService = require('../services/settingsService');
const groqService = require('../services/groqService');
const uptimeRobotService = require('../services/uptimeRobotService');
const sonarQubeService = require('../services/sonarQubeService');
const dockerHubService = require('../services/dockerHubService');
const renderService = require('../services/renderService');

/** GET /api/integrations/status – configured flags only; no external API calls. */
async function status(_req, res) {
  const settings = await settingsService.getPublicSettings();
  res.json({
    integrations: {
      github: settings.github,
      dockerhub: settings.dockerhub,
      groq: settings.groq,
      uptimerobot: settings.uptimerobot,
      sonarqube: settings.sonarqube,
      render: settings.render,
    },
  });
}

async function verifyGroq(_req, res) {
  const result = await groqService.verifyConnection();
  res.json(result);
}

async function verifyUptimeRobot(_req, res) {
  const result = await uptimeRobotService.verifyConnection();
  res.json(result);
}

async function verifySonarQube(_req, res) {
  const result = await sonarQubeService.verifyConnection();
  res.json(result);
}

async function verifyDockerHub(_req, res) {
  const result = await dockerHubService.getAccountInfo();
  const account = result && result.account ? result.account : {};
  // Only return safe, limited account fields to the browser.
  res.json({
    connected: true,
    account: {
      username: account.username || null,
      fullName: account.fullName || null,
      registry: account.registry || 'registry-1.docker.io',
      authenticated: Boolean(account.authenticated),
    },
  });
}

async function verifyRender(_req, res) {
  const result = await renderService.verifyConnection();
  res.json(result);
}

// --- UptimeRobot ---

async function uptimeRobotMonitors(_req, res) {
  const { limit, offset, search } = res.locals.query;
  const result = await uptimeRobotService.listMonitors({ limit, offset, search });
  res.json(result);
}

async function uptimeRobotMonitor(_req, res) {
  const result = await uptimeRobotService.getMonitor(Number(res.locals.params.id));
  res.json(result);
}

// --- SonarQube ---

async function sonarProjects(_req, res) {
  const { search, page, pageSize } = res.locals.query;
  const result = await sonarQubeService.listProjects({ search, page, pageSize });
  res.json(result);
}

async function sonarMetrics(_req, res) {
  const key = res.locals.params.key;
  const result = await sonarQubeService.getProjectMetrics(key);
  res.json(result);
}

async function sonarIssues(_req, res) {
  const key = res.locals.params.key;
  const { page, pageSize, resolved, types } = res.locals.query;
  const result = await sonarQubeService.getIssues(key, {
    page,
    pageSize,
    resolved,
    types: types ? String(types).split(',').map((t) => t.trim().toUpperCase()).filter(Boolean) : undefined,
  });
  res.json({ projectKey: key, ...result });
}

async function sonarQualityGate(_req, res) {
  const key = res.locals.params.key;
  const result = await sonarQubeService.getQualityGate(key);
  res.json(result);
}

// --- Docker Hub ---

async function dockerHubRepositories(_req, res) {
  const { page, pageSize, search } = res.locals.query;
  const result = await dockerHubService.listRepositories({ page, pageSize, search });
  res.json(result);
}

async function dockerHubRepository(_req, res) {
  const result = await dockerHubService.getRepository(res.locals.params.name);
  res.json(result);
}

async function dockerHubTags(_req, res) {
  const { page, pageSize } = res.locals.query;
  const result = await dockerHubService.listTags(res.locals.params.name, { page, pageSize });
  res.json(result);
}

async function dockerHubTag(_req, res) {
  const result = await dockerHubService.getTag(res.locals.params.name, res.locals.params.tag);
  res.json(result);
}

module.exports = {
  status,
  verifyGroq,
  verifyUptimeRobot,
  verifySonarQube,
  verifyDockerHub,
  verifyRender,
  uptimeRobotMonitors,
  uptimeRobotMonitor,
  sonarProjects,
  sonarMetrics,
  sonarIssues,
  sonarQualityGate,
  dockerHubRepositories,
  dockerHubRepository,
  dockerHubTags,
  dockerHubTag,
};

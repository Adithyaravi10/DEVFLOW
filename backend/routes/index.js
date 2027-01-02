const express = require('express');
const { z } = require('zod');
const { validate } = require('../middleware/validate');
const { asyncHandler } = require('../utils/errors');
const { requireAdmin, allowAdminOrCron, isAuthConfigured, isLocalOpenMode } = require('../middleware/auth');
const { isHosted } = require('../utils/runtime');
const docker = require('../services/dockerService');

const repositoryController = require('../controllers/repositoryController');
const pipelineController = require('../controllers/pipelineController');
const imageController = require('../controllers/imageController');
const containerController = require('../controllers/containerController');
const deploymentController = require('../controllers/deploymentController');
const monitoringController = require('../controllers/monitoringController');
const logController = require('../controllers/logController');
const dashboardController = require('../controllers/dashboardController');
const settingsController = require('../controllers/settingsController');
const notificationController = require('../controllers/notificationController');
const integrationController = require('../controllers/integrationController');
const groqController = require('../controllers/groqController');
const authController = require('../controllers/authController');
const composeSimulationController = require('../controllers/composeSimulationController');
const renderController = require('../controllers/renderController');
const migrationController = require('../controllers/migrationController');

const router = express.Router();
const h = asyncHandler;

const idParam = z.object({ id: z.coerce.number().int().positive() });
const containerIdParam = z.object({ id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,80}$/, 'Invalid container id') });
const containerActionParam = containerIdParam.extend({ action: z.enum(['start', 'stop', 'restart']) });
const optionalInt = z.preprocess((v) => (v === '' || v === undefined ? undefined : v), z.coerce.number().int().positive().optional());

const repositoryIdQuery = z.object({
  repositoryId: optionalInt,
  status: z.string().max(40).optional(),
  conclusion: z.string().max(40).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

// --- Auth (public endpoints) ---
router.get('/auth/me', h(authController.me));
router.post(
  '/auth/login',
  validate({ body: z.object({ password: z.string().min(1).max(500) }) }),
  h(authController.login)
);
router.post('/auth/logout', h(authController.logout));

// --- Health and public status ---
router.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'devflow-backend', time: new Date().toISOString() });
});

router.get(
  '/public/status',
  h(async (_req, res) => {
    const dockerStatus = await docker.getDockerStatus();
    res.json({
      hosted: isHosted(),
      authConfigured: isAuthConfigured(),
      localOpen: isLocalOpenMode(),
      socketEnabled: !isHosted(),
      docker: {
        available: Boolean(dockerStatus && dockerStatus.available),
        hosted: Boolean(dockerStatus && dockerStatus.hosted),
        version: dockerStatus && dockerStatus.version ? dockerStatus.version : null,
        reason: dockerStatus && dockerStatus.reason ? dockerStatus.reason : null,
      },
    });
  })
);

// --- Public read-only data (sanitized inside controllers for non-admin visitors) ---
router.get('/repositories/workflow-template', h(repositoryController.workflowTemplate));
router.get('/dashboard', h(async (req, res) => res.json(await dashboardController.getSummaryForViewer(Boolean(req.isAdmin)))));
router.get('/repositories', h(repositoryController.list));
router.get('/repositories/:id', validate({ params: idParam }), h(repositoryController.get));
router.get('/pipelines', validate({ query: repositoryIdQuery }), h(pipelineController.list));
router.get('/pipelines/:id', validate({ params: idParam }), h(pipelineController.get));
router.get('/monitoring/overview', validate({ query: z.object({ repositoryId: optionalInt }) }), h(monitoringController.overview));

// --- Scheduled endpoints: admin session or CRON_SECRET header ---
router.post('/pipelines/sync', allowAdminOrCron, h(pipelineController.syncAll));
router.post('/monitoring/check', allowAdminOrCron, h(monitoringController.checkAll));

// Temporary production migration endpoint (secret-protected, POST only).
router.post('/migrate', h(migrationController.run));
router.post('/migrate/diagnose', h(migrationController.diagnose));

// Everything below requires an authenticated admin (local open mode keeps the old local behavior).
router.use(requireAdmin);

// --- Dashboard/admin data ---
router.get('/repositories/:id/branches', validate({ params: idParam }), h(repositoryController.branches));

// --- Repositories (mutations and branch management) ---
router.post(
  '/repositories',
  validate({ body: z.object({ url: z.string().trim().min(10).max(300) }) }),
  h(repositoryController.connect)
);
router.put(
  '/repositories/:id/branch',
  validate({ params: idParam, body: z.object({ branch: z.string().trim().min(1).max(200) }) }),
  h(repositoryController.selectBranch)
);
router.post('/repositories/:id/analyze', validate({ params: idParam }), h(repositoryController.reanalyze));
router.delete('/repositories/:id', validate({ params: idParam }), h(repositoryController.disconnect));
router.post(
  '/repositories/:id/pipeline',
  validate({ params: idParam, body: z.object({ branch: z.string().trim().min(1).max(200).optional() }).optional().default({}) }),
  h(pipelineController.run)
);
router.post('/repositories/:id/pipelines/import', validate({ params: idParam }), h(pipelineController.importFromGithub));

// --- Multi-container project deployment (Docker Compose, local mode only) ---
const envValues = z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(10000));
router.get(
  '/repositories/:id/project-plan',
  validate({
    params: idParam,
    query: z
      .object({
        commitSha: z.string().regex(/^[a-f0-9]{7,40}$/i).optional(),
        portOverrides: z.string().max(4000).optional(),
      })
      .optional()
      .default({}),
  }),
  h(deploymentController.projectPlan)
);
router.put(
  '/repositories/:id/project-env',
  validate({ params: idParam, body: z.object({ values: envValues }) }),
  h(deploymentController.saveProjectEnv)
);
router.post(
  '/repositories/:id/project-deployments',
  validate({
    params: idParam,
    body: z
      .object({
        values: envValues.optional(),
        branch: z.string().trim().min(1).max(200).optional(),
        commitSha: z.string().regex(/^[a-f0-9]{7,40}$/i).optional(),
        portOverrides: z.record(z.string().regex(/^\d{1,5}$/), z.coerce.number().int().min(1).max(65535)).optional(),
      })
      .optional()
      .default({}),
  }),
  h(deploymentController.deployProject)
);

// --- Docker Compose Simulation Mode (hosted/serverless mode only; never calls Docker Engine) ---
const branchQuery = z
  .object({ branch: z.string().trim().min(1).max(200).optional() })
  .optional()
  .default({});
router.get(
  '/repositories/:id/compose-plan',
  validate({ params: idParam, query: branchQuery }),
  h(composeSimulationController.plan)
);
router.post(
  '/repositories/:id/compose-simulations',
  validate({
    params: idParam,
    body: z
      .object({ branch: z.string().trim().min(1).max(200).optional() })
      .optional()
      .default({}),
  }),
  h(composeSimulationController.start)
);
router.get(
  '/compose-simulations',
  validate({
    query: z.object({
      repositoryId: optionalInt,
      limit: z.coerce.number().int().min(1).max(100).optional(),
    }),
  }),
  h(composeSimulationController.list)
);
router.get('/compose-simulations/:id', validate({ params: idParam }), h(composeSimulationController.get));
router.post('/compose-simulations/:id/stop', validate({ params: idParam }), h(composeSimulationController.stop));
router.post('/compose-simulations/:id/restart', validate({ params: idParam }), h(composeSimulationController.restart));
router.get('/compose-simulations/:id/logs', validate({ params: idParam }), h(composeSimulationController.logs));
router.get(
  '/compose-simulations/:id/services/:name',
  validate({ params: idParam.extend({ name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}$/, 'Invalid service name') }) }),
  h(composeSimulationController.service)
);

// --- Pipelines (admin mutations) ---
router.post('/pipelines/:id/sync', validate({ params: idParam }), h(pipelineController.sync));
router.post('/pipelines/:id/rerun', validate({ params: idParam }), h(pipelineController.rerun));
router.post('/pipelines/:id/publish', validate({ params: idParam }), h(pipelineController.publish));
router.get(
  '/pipelines/:id/artifacts/:artifactId/download',
  validate({ params: idParam.extend({ artifactId: z.coerce.number().int().positive() }) }),
  h(pipelineController.downloadArtifact)
);

// --- Docker images ---
router.get('/images', h(imageController.list));
router.post(
  '/images/build',
  validate({
    body: z.object({
      repositoryId: z.coerce.number().int().positive(),
      branch: z.string().trim().min(1).max(200).optional(),
      tag: z.string().trim().min(1).max(64).optional(),
      dockerfile: z.string().trim().min(1).max(200).optional(),
    }),
  }),
  h(imageController.build)
);
router.post(
  '/images/publish',
  validate({
    body: z.object({
      repositoryId: z.coerce.number().int().positive(),
      branch: z.string().trim().min(1).max(200).optional(),
      tag: z.string().trim().min(1).max(64).optional(),
      dockerfile: z.string().trim().min(1).max(200).optional(),
      // Empty context stays missing so the service derives it from the Dockerfile folder.
      context: z.preprocess(
        (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
        z.string().trim().min(1).max(200).optional()
      ),
    }),
  }),
  h(imageController.publish)
);
router.post('/images/:id/push', validate({ params: idParam }), h(imageController.push));
router.delete('/images/:id', validate({ params: idParam }), h(imageController.remove));

// --- Containers (only DevFlow-managed containers are accepted) ---
router.get('/containers', h(containerController.list));
router.post('/containers/refresh', h(containerController.refresh));
router.post('/containers/:id/:action', validate({ params: containerActionParam }), h(containerController.action));
router.get(
  '/containers/:id/logs',
  validate({ params: containerIdParam, query: z.object({ tail: z.coerce.number().int().min(1).max(2000).optional() }) }),
  h(containerController.logs)
);

// --- Deployments ---
router.get(
  '/deployments',
  validate({ query: repositoryIdQuery }),
  h(deploymentController.list)
);
router.post(
  '/deployments',
  validate({
    body: z.object({
      repositoryId: z.coerce.number().int().positive(),
      imageId: z.coerce.number().int().positive().optional(),
      hostPort: z.coerce.number().int().min(4100).max(4199).optional(),
      appPort: z.coerce.number().int().min(1).max(65535).optional(),
      healthPath: z.string().trim().startsWith('/').max(100).optional(),
    }),
  }),
  h(deploymentController.create)
);
router.get('/deployments/:id', validate({ params: idParam }), h(deploymentController.get));
router.post('/deployments/:id/stop', validate({ params: idParam }), h(deploymentController.stop));
router.post('/deployments/:id/restart', validate({ params: idParam }), h(deploymentController.restart));
router.post('/deployments/:id/redeploy', validate({ params: idParam }), h(deploymentController.redeploy));
router.post('/deployments/:id/rollback', validate({ params: idParam }), h(deploymentController.rollback));
router.get('/deployments/:id/logs', validate({ params: idParam }), h(deploymentController.logs));

// --- Render deployments (Docker image to Render free web service) ---
router.post(
  '/render/deployments',
  validate({
    body: z.object({
      name: z.string().trim().min(1).max(100),
      image: z.string().trim().min(3).max(300),
      region: z.string().trim().max(40).optional(),
      healthCheckPath: z.string().trim().startsWith('/').max(100).optional(),
      startCommand: z.string().trim().max(500).optional(),
      envVars: z.array(z.object({ key: z.string().trim().min(1).max(100), value: z.string().max(10000) })).optional(),
    }),
  }),
  h(renderController.createService)
);
const renderIdParam = z.object({ id: z.string().trim().min(1).max(100) });
router.get('/render/services/:id', validate({ params: renderIdParam }), h(renderController.getService));
router.post('/render/services/:id/deploys', validate({ params: renderIdParam }), h(renderController.deploy));
router.get('/render/services/:id/deploys', validate({ params: renderIdParam }), h(renderController.listDeploys));
router.get('/render/services/:id/deploys/:deployId', validate({ params: renderIdParam.extend({ deployId: z.string().trim().min(1).max(100) }) }), h(renderController.getDeploy));
router.get('/render/services/:id/logs', validate({ params: renderIdParam }), h(renderController.getLogs));
router.delete('/render/services/:id', validate({ params: renderIdParam }), h(renderController.deleteService));

// --- Monitoring (checks) ---
router.post('/monitoring/deployments/:id/check', validate({ params: idParam }), h(monitoringController.checkOne));

// --- Logs ---
router.get(
  '/logs',
  validate({
    query: z.object({
      repositoryId: optionalInt,
      pipelineRunId: optionalInt,
      type: z.enum(['all', 'pipeline', 'build', 'test', 'docker', 'deployment', 'application']).optional(),
      status: z.string().max(40).optional(),
      from: z.string().max(40).optional(),
      to: z.string().max(40).optional(),
      limit: z.coerce.number().int().min(1).max(500).optional(),
      search: z.string().max(100).optional(),
    }),
  }),
  h(logController.list)
);

// --- Settings (admin only) ---
router.get('/settings', h(settingsController.get));
router.put(
  '/settings/github',
  validate({ body: z.object({ token: z.string().trim().min(20).max(300) }) }),
  h(settingsController.updateGithub)
);
router.delete('/settings/github', h(settingsController.removeGithub));
router.put(
  '/settings/dockerhub',
  validate({ body: z.object({ username: z.string().trim().min(1).max(100), token: z.string().trim().min(8).max(300) }) }),
  h(settingsController.updateDockerhub)
);
router.delete('/settings/dockerhub', h(settingsController.removeDockerhub));

// --- Integration settings (secrets are validated, encrypted and stored on the backend) ---
const groqModelSchema = z
  .string()
  .trim()
  .max(120)
  .regex(/^[A-Za-z0-9._:\/-]+$/, 'Invalid model name');
router.put(
  '/settings/groq',
  validate({
    body: z.object({
      apiKey: z.string().trim().max(400).optional(),
      model: groqModelSchema.optional(),
    }),
  }),
  h(settingsController.updateGroq)
);
router.delete('/settings/groq', h(settingsController.removeGroq));
router.put(
  '/settings/uptimerobot',
  validate({ body: z.object({ apiKey: z.string().trim().min(1).max(300) }) }),
  h(settingsController.updateUptimeRobot)
);
router.delete('/settings/uptimerobot', h(settingsController.removeUptimeRobot));
router.put(
  '/settings/sonarqube',
  validate({
    body: z.object({
      url: z.string().trim().max(300).optional(),
      token: z.string().trim().max(400).optional(),
    }),
  }),
  h(settingsController.updateSonarQube)
);
router.delete('/settings/sonarqube', h(settingsController.removeSonarQube));


// --- Remote Deployment Server ---
router.put(
  '/settings/remote-server',
  validate({
    body: z.object({
      name: z.string().trim().min(1).max(100),
      host: z.string().trim().min(1).max(253),
      port: z.coerce.number().int().min(1).max(65535).optional(),
      username: z.string().trim().min(1).max(100),
      privateKey: z.string().max(20000).optional(),
      hostFingerprint: z.string().trim().regex(/^SHA256:[A-Za-z0-9+/]{43}$/),
    }),
  }),
  h(settingsController.updateRemoteServer)
);
router.post('/settings/remote-server/test', h(settingsController.testRemoteServer));
router.post('/settings/remote-server/docker-check', h(settingsController.checkRemoteDocker));
router.delete('/settings/remote-server', h(settingsController.removeRemoteServer));

// --- Render ---
router.put(
  '/settings/render',
  validate({
    body: z.object({
      apiKey: z.string().trim().min(8).max(400).optional(),
      serviceId: z.string().trim().min(1).max(100).optional(),
      autoDeploy: z.boolean().optional(),
    }),
  }),
  h(settingsController.updateRender)
);
router.delete('/settings/render', h(settingsController.removeRender));
router.post('/settings/render/test', h(settingsController.testRender));

// --- Integrations ---
const hubNameParam = z.object({ name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/, 'Invalid Docker Hub repository name') });
const hubTagParam = hubNameParam.extend({ tag: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/, 'Invalid Docker Hub tag') });
const sonarKeyParam = z.object({ key: z.string().regex(/^[A-Za-z0-9_.:\-]{1,200}$/, 'Invalid project key') });
const pageQuery = z.object({
  page: optionalInt,
  pageSize: optionalInt,
  limit: optionalInt,
  offset: z.preprocess((v) => (v === '' || v === undefined ? undefined : v), z.coerce.number().int().min(0).optional()),
  search: z.string().trim().max(100).optional(),
});
const sonarIssuesQuery = z.object({
  page: optionalInt,
  pageSize: optionalInt,
  types: z.string().max(120).optional(),
  resolved: z.preprocess((v) => (v === '' || v === undefined ? undefined : v === 'true' || v === '1'), z.boolean().optional()),
});

router.get('/integrations/status', h(integrationController.status));
router.post('/integrations/groq/verify', h(integrationController.verifyGroq));
router.post('/integrations/uptimerobot/verify', h(integrationController.verifyUptimeRobot));
router.post('/integrations/sonarqube/verify', h(integrationController.verifySonarQube));
router.post('/integrations/dockerhub/verify', h(integrationController.verifyDockerHub));
router.post('/integrations/render/verify', h(integrationController.verifyRender));

const uptimeQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  search: z.string().trim().max(100).optional(),
});
router.get(
  '/integrations/uptimerobot/monitors',
  validate({ query: uptimeQuery }),
  h(integrationController.uptimeRobotMonitors)
);
router.get(
  '/integrations/uptimerobot/monitors/:id',
  validate({ params: idParam }),
  h(integrationController.uptimeRobotMonitor)
);

router.get(
  '/integrations/sonarqube/projects',
  validate({ query: pageQuery }),
  h(integrationController.sonarProjects)
);
router.get(
  '/integrations/sonarqube/projects/:key/metrics',
  validate({ params: sonarKeyParam }),
  h(integrationController.sonarMetrics)
);
router.get(
  '/integrations/sonarqube/projects/:key/issues',
  validate({ params: sonarKeyParam, query: sonarIssuesQuery }),
  h(integrationController.sonarIssues)
);
router.get(
  '/integrations/sonarqube/projects/:key/quality-gate',
  validate({ params: sonarKeyParam }),
  h(integrationController.sonarQualityGate)
);

router.get(
  '/integrations/dockerhub/repositories',
  validate({ query: pageQuery }),
  h(integrationController.dockerHubRepositories)
);
router.get(
  '/integrations/dockerhub/repositories/:name',
  validate({ params: hubNameParam }),
  h(integrationController.dockerHubRepository)
);
router.get(
  '/integrations/dockerhub/repositories/:name/tags',
  validate({ params: hubNameParam, query: pageQuery }),
  h(integrationController.dockerHubTags)
);
router.get(
  '/integrations/dockerhub/repositories/:name/tags/:tag',
  validate({ params: hubTagParam }),
  h(integrationController.dockerHubTag)
);

// --- Groq AI ---
router.post(
  '/groq/chat',
  validate({
    body: z.object({
      message: z.string().trim().min(1, 'Enter a message').max(4000),
      history: z
        .array(
          z.object({
            role: z.enum(['user', 'assistant']),
            content: z.string().trim().min(1).max(4000),
          })
        )
        .max(20)
        .optional()
        .default([]),
      model: groqModelSchema.optional(),
    }),
  }),
  h(groqController.chat)
);
router.post('/groq/analyze-pipeline/:id', validate({ params: idParam }), h(groqController.explainPipeline));
router.post(
  '/groq/analyze-logs',
  validate({
    body: z.object({
      logs: z.string().trim().min(1, 'Provide log text').max(60000),
      question: z.string().trim().max(1000).optional(),
      source: z.string().trim().max(120).optional(),
    }),
  }),
  h(groqController.analyzeLogs)
);

// --- Notifications ---
router.get('/notifications', h(notificationController.list));
router.post('/notifications/read-all', h(notificationController.markAllRead));
router.post('/notifications/:id/read', validate({ params: idParam }), h(notificationController.markRead));

module.exports = router;


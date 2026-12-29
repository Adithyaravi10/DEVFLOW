const express = require('express');
const { z } = require('zod');
const { validate } = require('../middleware/validate');
const { asyncHandler } = require('../utils/errors');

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

// --- Health ---
router.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'devflow-backend', time: new Date().toISOString() });
});

// --- Dashboard ---
router.get('/dashboard', h(async (_req, res) => res.json(await dashboardController.getSummary())));

// --- Repositories ---
router.get('/repositories/workflow-template', h(repositoryController.workflowTemplate));
router.post(
  '/repositories',
  validate({ body: z.object({ url: z.string().trim().min(10).max(300) }) }),
  h(repositoryController.connect)
);
router.get('/repositories', h(repositoryController.list));
router.get('/repositories/:id', validate({ params: idParam }), h(repositoryController.get));
router.get('/repositories/:id/branches', validate({ params: idParam }), h(repositoryController.branches));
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

// --- Multi-container project deployment (Docker Compose) ---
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

// --- Pipelines ---
router.post('/pipelines/sync', h(pipelineController.syncAll));
router.get('/pipelines', validate({ query: repositoryIdQuery }), h(pipelineController.list));
router.get('/pipelines/:id', validate({ params: idParam }), h(pipelineController.get));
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

// --- Monitoring ---
router.get('/monitoring/overview', validate({ query: z.object({ repositoryId: optionalInt }) }), h(monitoringController.overview));
router.post('/monitoring/check', h(monitoringController.checkAll));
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

// --- Settings ---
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

// --- Notifications ---
router.get('/notifications', h(notificationController.list));
router.post('/notifications/read-all', h(notificationController.markAllRead));
router.post('/notifications/:id/read', validate({ params: idParam }), h(notificationController.markRead));

module.exports = router;

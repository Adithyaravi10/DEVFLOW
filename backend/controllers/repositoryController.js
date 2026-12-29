const fs = require('fs');
const path = require('path');
const repositoryService = require('../services/repositoryService');

async function connect(req, res) {
  const repository = await repositoryService.connectRepository(req.body.url);
  res.status(201).json({ repository });
}

async function list(_req, res) {
  res.json({ repositories: await repositoryService.listRepositories() });
}

async function get(req, res) {
  const id = Number(res.locals.params.id);
  res.json({ repository: await repositoryService.getRepository(id) });
}

async function branches(req, res) {
  const id = Number(res.locals.params.id);
  res.json(await repositoryService.getBranches(id));
}

async function selectBranch(req, res) {
  const id = Number(res.locals.params.id);
  const repository = await repositoryService.selectBranch(id, req.body.branch);
  res.json({ repository });
}

async function reanalyze(req, res) {
  const id = Number(res.locals.params.id);
  res.json({ repository: await repositoryService.reanalyze(id) });
}

async function disconnect(req, res) {
  const id = Number(res.locals.params.id);
  res.json(await repositoryService.disconnectRepository(id));
}

/** Serve the workflow template that users add to their own repositories. */
async function workflowTemplate(_req, res) {
  const file = path.join(__dirname, '..', '..', 'docs', 'workflow-template.yml');
  if (!fs.existsSync(file)) {
    return res.status(404).json({ error: { message: 'Workflow template not found' } });
  }
  const content = fs.readFileSync(file, 'utf8');
  res.json({ fileName: 'devflow-pipeline.yml', path: '.github/workflows/devflow-pipeline.yml', content });
}

module.exports = { connect, list, get, branches, selectBranch, reanalyze, disconnect, workflowTemplate };

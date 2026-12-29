const { query } = require('../database/pool');
const logService = require('../services/logService');

async function list(req, res) {
  const q = res.locals.query;
  const logs = await logService.getLogs({
    repositoryId: q.repositoryId,
    type: q.type,
    status: q.status,
    from: q.from,
    to: q.to,
    pipelineRunId: q.pipelineRunId,
    limit: q.limit,
    search: q.search,
  });
  const { rows: repositories } = await query('SELECT id, full_name FROM repositories ORDER BY full_name');
  res.json({ logs, repositories });
}

module.exports = { list };

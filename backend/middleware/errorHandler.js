const { AppError } = require('../utils/errors');

function notFoundHandler(req, res) {
  res.status(404).json({ error: { message: `Route not found: ${req.method} ${req.path}` } });
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, _req, res, _next) {
  const isApp = err instanceof AppError;
  const status = isApp ? err.status : Number(err.status) || 500;
  const message = isApp ? err.message : 'Unexpected server error';

  if (!isApp) {
    console.error('[error]', err);
  }
  const body = { error: { message } };
  if (isApp && err.details) body.error.details = err.details;
  res.status(status).json(body);
}

module.exports = { errorHandler, notFoundHandler };

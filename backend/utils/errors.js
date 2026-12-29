class AppError extends Error {
  constructor(status, message, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.details = details;
  }
}

function badRequest(message, details) {
  return new AppError(400, message, details);
}

function notFound(message = 'Resource not found') {
  return new AppError(404, message);
}

function conflict(message) {
  return new AppError(409, message);
}

function serviceUnavailable(message, details) {
  return new AppError(503, message, details);
}

const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

module.exports = { AppError, badRequest, notFound, conflict, serviceUnavailable, asyncHandler };

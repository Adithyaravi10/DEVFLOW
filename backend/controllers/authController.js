const { verifyPassword } = require('../utils/adminPassword');
const {
  isAuthConfigured,
  isLocalOpenMode,
  setSessionCookie,
  clearSessionCookie,
  requireAdmin,
} = require('../middleware/auth');
const { isOriginAllowed, isHosted } = require('../utils/runtime');
const { AppError, badRequest } = require('../utils/errors');

async function me(req, res) {
  res.json({
    admin: Boolean(req.isAdmin),
    authConfigured: isAuthConfigured(),
    localOpen: isLocalOpenMode(),
    hosted: isHosted(),
  });
}

async function login(req, res) {
  if (!isAuthConfigured()) {
    throw new AppError(503, 'Admin login is not configured on the server.');
  }
  if (!isOriginAllowed(req)) {
    throw new AppError(403, 'Request blocked by origin protection.');
  }
  const password = req.body && typeof req.body.password === 'string' ? req.body.password : '';
  if (!password) throw badRequest('Enter the admin password');
  const ok = verifyPassword(password, process.env.ADMIN_PASSWORD_HASH);
  if (!ok) throw new AppError(401, 'Incorrect admin password.');
  setSessionCookie(req, res);
  res.json({ admin: true, authConfigured: true, hosted: isHosted() });
}

async function logout(req, res) {
  if (!isOriginAllowed(req)) {
    throw new AppError(403, 'Request blocked by origin protection.');
  }
  clearSessionCookie(req, res);
  res.json({ admin: false });
}

function requireSession(req, res, next) {
  return requireAdmin(req, res, next);
}

module.exports = { me, login, logout, requireSession };

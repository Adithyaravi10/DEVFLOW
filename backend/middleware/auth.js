const crypto = require('crypto');
const { AppError } = require('../utils/errors');
const { isHosted, isOriginAllowed } = require('../utils/runtime');

const COOKIE_NAME = 'devflow_admin';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

function getSessionSecret() {
  const secret = process.env.SESSION_SECRET || '';
  return secret.length >= 16 ? secret : null;
}

function getAdminHash() {
  return process.env.ADMIN_PASSWORD_HASH || null;
}

function isAuthConfigured() {
  return Boolean(getAdminHash() && getSessionSecret());
}

function isLocalOpenMode() {
  return !isHosted() && !getAdminHash() && !getSessionSecret();
}

function base64url(value) {
  return Buffer.from(value).toString('base64url');
}

function signToken(payload, secret) {
  const data = base64url(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', secret).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifyToken(token, secret) {
  if (typeof token !== 'string') return null;
  const [data, sig] = token.split('.');
  if (!data || !sig) return null;
  const expected = crypto.createHmac('sha256', secret).update(data).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (!payload || payload.sub !== 'admin' || !payload.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

function parseCookies(req) {
  const header = (req.headers && req.headers.cookie) || '';
  const out = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(value);
      } catch {
        out[key] = value;
      }
    }
  }
  return out;
}

function createSessionToken() {
  const secret = getSessionSecret();
  if (!secret) throw new AppError(503, 'Admin login is not configured on the server.');
  return signToken({ sub: 'admin', iat: Date.now(), exp: Date.now() + SESSION_TTL_MS }, secret);
}

function setSessionCookie(req, res) {
  const token = createSessionToken();
  const secure = isHosted() || process.env.NODE_ENV === 'production';
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req, res) {
  const secure = isHosted() || process.env.NODE_ENV === 'production';
  const parts = [`${COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

/** Attach req.isAdmin by verifying the signed cookie. Never throws. */
function attachAdmin(req, _res, next) {
  req.isAdmin = false;
  if (isLocalOpenMode()) {
    req.isAdmin = true;
    return next();
  }
  const secret = getSessionSecret();
  if (secret) {
    const token = parseCookies(req)[COOKIE_NAME];
    const payload = verifyToken(token, secret);
    if (payload && getAdminHash()) req.isAdmin = true;
  }
  return next();
}

function requireAdmin(req, res, next) {
  if (isLocalOpenMode()) return next();
  if (!isAuthConfigured()) {
    return next(new AppError(503, 'Admin login is not configured on the server.'));
  }
  if (!req.isAdmin) {
    return next(new AppError(401, 'Admin login is required for this action.'));
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !isOriginAllowed(req)) {
    return next(new AppError(403, 'Request blocked by origin protection. Use the DevFlow site to send admin changes.'));
  }
  return next();
}

/** Allow an admin session or the scheduler secret header for sync/check endpoints. */
function allowAdminOrCron(req, res, next) {
  const provided = req.headers['x-cron-secret'];
  const expected = process.env.CRON_SECRET || '';
  if (provided && expected) {
    const a = Buffer.from(String(provided));
    const b = Buffer.from(expected);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      req.isCron = true;
      return next();
    }
  }
  return requireAdmin(req, res, next);
}

module.exports = {
  COOKIE_NAME,
  isAuthConfigured,
  isLocalOpenMode,
  attachAdmin,
  requireAdmin,
  allowAdminOrCron,
  setSessionCookie,
  clearSessionCookie,
  verifyToken,
  createSessionToken,
};

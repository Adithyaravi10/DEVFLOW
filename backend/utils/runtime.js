/**
 * Runtime helpers for local vs hosted (Vercel) mode.
 * Hosted mode disables local Docker, workspace files and background timers.
 */
function isHosted() {
  return Boolean(process.env.VERCEL || process.env.VERCEL_ENV || process.env.VERCEL_URL) || process.env.DEVFLOW_HOSTED === '1';
}

function getAllowedOrigins() {
  const list = String(process.env.FRONTEND_ORIGIN || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  if (process.env.VERCEL_URL) list.push(`https://${process.env.VERCEL_URL}`);
  if (!isHosted()) {
    list.push('http://localhost:5173', 'http://127.0.0.1:5173');
  }
  return [...new Set(list)];
}

function requestOrigin(req) {
  const origin = req.headers && req.headers.origin;
  if (origin) return String(origin).replace(/\/+$/, '');
  const referer = req.headers && req.headers.referer;
  if (!referer) return null;
  try {
    return new URL(referer).origin;
  } catch {
    return null;
  }
}

function isOriginAllowed(req) {
  const origin = requestOrigin(req);
  if (!origin) return false;
  return getAllowedOrigins().includes(origin);
}

module.exports = { isHosted, getAllowedOrigins, requestOrigin, isOriginAllowed };

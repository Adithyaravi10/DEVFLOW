const { AppError } = require('../utils/errors');

// In-memory limiter. It protects each process; on Vercel limits are per function instance.
const stores = new Map();

function createRateLimiter({ name, windowMs, max }) {
  const store = new Map();
  stores.set(name, store);

  function middleware(req, res, next) {
    const now = Date.now();
    const ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
    const key = `${name}:${ip}`;
    let entry = store.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      store.set(key, entry);
    }
    entry.count += 1;

    // Keep the table small without a background timer.
    if (store.size > 2000) {
      for (const [k, v] of store) {
        if (v.resetAt <= now) store.delete(k);
      }
    }

    if (entry.count > max) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      return next(new AppError(429, 'Too many requests. Please try again later.'));
    }
    return next();
  }

  middleware.name = name;
  middleware.windowMs = windowMs;
  middleware.max = max;
  return middleware;
}

function resetRateLimits() {
  for (const store of stores.values()) store.clear();
}

const globalLimiter = createRateLimiter({ name: 'global', windowMs: 60 * 1000, max: 300 });
const groqLimiter = createRateLimiter({ name: 'groq', windowMs: 60 * 1000, max: 30 });
const integrationVerifyLimiter = createRateLimiter({ name: 'integration-verify', windowMs: 60 * 1000, max: 20 });
const loginLimiter = createRateLimiter({ name: 'login', windowMs: 15 * 60 * 1000, max: 5 });

module.exports = {
  createRateLimiter,
  resetRateLimits,
  globalLimiter,
  groqLimiter,
  integrationVerifyLimiter,
  loginLimiter,
};

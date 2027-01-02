const express = require('express');
const cors = require('cors');
const routes = require('./routes');
const { errorHandler, notFoundHandler } = require('./middleware/errorHandler');
const { attachAdmin } = require('./middleware/auth');
const {
  globalLimiter,
  groqLimiter,
  integrationVerifyLimiter,
  loginLimiter,
} = require('./middleware/rateLimit');
const { getAllowedOrigins } = require('./utils/runtime');

function securityHeaders(_req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  if (process.env.NODE_ENV === 'production' || process.env.VERCEL) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
}

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(securityHeaders);
  app.use(express.json({ limit: '1mb' }));

  app.use(
    cors({
      origin(origin, callback) {
        // Allow same-origin / server requests (no Origin header) and configured origins only.
        if (!origin || getAllowedOrigins().includes(origin.replace(/\/+$/, ''))) return callback(null, true);
        return callback(null, false);
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization'],
    })
  );

  // Rate limits: global, then stricter limits for login, Groq and integration verification.
  app.use('/api', globalLimiter);
  app.use('/api/auth/login', loginLimiter);
  app.use('/api/groq', groqLimiter);
  app.use('/api/integrations', (req, res, next) => {
    if (req.method === 'POST' && /\/verify$/.test(req.path)) {
      return integrationVerifyLimiter(req, res, next);
    }
    return next();
  });

  app.use('/api', attachAdmin);
  app.use('/api', routes);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };

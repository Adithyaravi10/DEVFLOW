const crypto = require('crypto');
const { migrate } = require('../database/migrate');
const { AppError, badRequest, conflict } = require('../utils/errors');

const PRODUCTION_HOSTNAME = 'db.prisma.io';

let migrationInProgress = false;

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function extractToken(headerValue) {
  if (typeof headerValue !== 'string' || headerValue.trim() === '') return '';
  const trimmed = headerValue.trim();
  if (/^Bearer\s+/i.test(trimmed)) {
    return trimmed.replace(/^Bearer\s+/i, '').trim();
  }
  return trimmed;
}

function databaseHostname() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) return null;
  try {
    const url = new URL(connectionString);
    return url.hostname;
  } catch {
    return null;
  }
}

async function run(req, res) {
  if (process.env.NODE_ENV !== 'production') {
    throw new AppError(403, 'Migration endpoint is available only in production.');
  }

  const expectedSecret = process.env.DEVFLOW_MIGRATION_SECRET;
  if (!expectedSecret) {
    throw new AppError(403, 'Migration is not configured.');
  }

  const providedToken = extractToken(req.headers.authorization);
  if (!providedToken || !safeEqual(providedToken, expectedSecret)) {
    throw new AppError(401, 'Invalid or missing migration secret.');
  }

  const hostname = databaseHostname();
  if (hostname !== PRODUCTION_HOSTNAME) {
    throw badRequest('Migration is allowed only against the production database.');
  }

  if (migrationInProgress) {
    throw conflict('A migration is already in progress.');
  }

  migrationInProgress = true;
  try {
    await migrate();
  } catch {
    throw new AppError(500, 'Migration failed.');
  } finally {
    migrationInProgress = false;
  }

  res.json({ success: true, message: 'Migration completed.' });
}

// Exported for tests.
module.exports = { run, _resetLock: () => { migrationInProgress = false; } };

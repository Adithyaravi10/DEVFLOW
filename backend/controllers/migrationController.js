const crypto = require('crypto');
const { migrate } = require('../database/migrate');
const { AppError, badRequest, conflict } = require('../utils/errors');

const PRODUCTION_HOSTNAME = 'db.prisma.io';
const MIGRATION_DATABASE_URL_ENV = 'MIGRATION_DATABASE_URL';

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

function migrationDatabaseUrl() {
  return process.env[MIGRATION_DATABASE_URL_ENV];
}

function parseHostname(connectionString) {
  if (!connectionString) return null;
  try {
    return new URL(connectionString).hostname;
  } catch {
    return null;
  }
}

function databaseHostname() {
  return parseHostname(migrationDatabaseUrl());
}

function normalDatabaseHostname() {
  return parseHostname(process.env.DATABASE_URL);
}

async function run(req, res) {
  if (process.env.NODE_ENV !== 'production') {
    throw new AppError(403, 'Migration endpoint is available only in production.');
  }

  const expectedSecret = process.env.DEVFLOW_MIGRATION_SECRET;
  if (!expectedSecret) {
    throw new AppError(403, 'Migration is not configured.');
  }

  const migrationUrl = migrationDatabaseUrl();
  if (!migrationUrl) {
    throw new AppError(403, 'Migration database is not configured.');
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

// Temporary, production-only, authenticated diagnostic. Returns only hostnames.
async function diagnose(req, res) {
  if (process.env.NODE_ENV !== 'production') {
    throw new AppError(403, 'Diagnostic is available only in production.');
  }

  const expectedSecret = process.env.DEVFLOW_MIGRATION_SECRET;
  if (!expectedSecret) {
    throw new AppError(403, 'Migration is not configured.');
  }

  const providedToken = extractToken(req.headers.authorization);
  if (!providedToken || !safeEqual(providedToken, expectedSecret)) {
    throw new AppError(401, 'Invalid or missing migration secret.');
  }

  res.json({
    DATABASE_URL: {
      exists: Boolean(process.env.DATABASE_URL),
      hostname: normalDatabaseHostname(),
    },
    MIGRATION_DATABASE_URL: {
      exists: Boolean(process.env.MIGRATION_DATABASE_URL),
      hostname: databaseHostname(),
    },
  });
}

// Exported for tests.
module.exports = {
  run,
  diagnose,
  _resetLock: () => { migrationInProgress = false; },
};

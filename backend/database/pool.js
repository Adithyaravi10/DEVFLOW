const { Pool } = require('pg');
const { isHosted } = require('../utils/runtime');

let pool;

function isNeon(url) {
  return /neon\.tech/i.test(String(url || ''));
}

function buildConfig(envVarName = 'DATABASE_URL') {
  const connectionString = process.env[envVarName];
  if (!connectionString) {
    throw new Error(`${envVarName} is not set.`);
  }
  const hosted = isHosted();
  const max = Number(process.env.DATABASE_POOL_MAX) || (hosted ? 3 : 10);
  const config = {
    connectionString,
    max,
    idleTimeoutMillis: hosted ? 10000 : 30000,
    connectionTimeoutMillis: 10000,
  };
  // Neon requires TLS. Keep local development connection settings unchanged.
  if (isNeon(connectionString) && !/sslmode=/i.test(connectionString)) {
    config.ssl = { rejectUnauthorized: false };
  }
  return config;
}

let migrationPool;

function getPool() {
  if (!pool) {
    const config = buildConfig('DATABASE_URL');
    // Reuse the pool across warm serverless invocations.
    if (isHosted() && globalThis.__devflowPgPool) {
      pool = globalThis.__devflowPgPool;
    } else {
      pool = new Pool(config);
      pool.on('error', (err) => {
        console.error('[db] idle client error:', err.message);
      });
      if (isHosted()) globalThis.__devflowPgPool = pool;
    }
  }
  return pool;
}

function query(text, params) {
  return getPool().query(text, params);
}

async function closePool() {
  if (pool) {
    await pool.end();
    pool = null;
    if (globalThis.__devflowPgPool) globalThis.__devflowPgPool = null;
  }
}

function getMigrationPool() {
  if (!migrationPool) {
    const config = buildConfig('MIGRATION_DATABASE_URL');
    const max = Number(process.env.DATABASE_POOL_MAX) || 3;
    config.max = max;
    migrationPool = new Pool(config);
    migrationPool.on('error', (err) => {
      console.error('[db] migration pool idle client error:', err.message);
    });
  }
  return migrationPool;
}

async function closeMigrationPool() {
  if (migrationPool) {
    await migrationPool.end();
    migrationPool = null;
  }
}

module.exports = { getPool, getMigrationPool, query, closePool, closeMigrationPool };

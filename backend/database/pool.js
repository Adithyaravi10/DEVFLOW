const { Pool } = require('pg');
const { isHosted } = require('../utils/runtime');

let pool;

function isNeon(url) {
  return /neon\.tech/i.test(String(url || ''));
}

function buildConfig() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set. Copy backend/.env.example to backend/.env.');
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

function getPool() {
  if (!pool) {
    const config = buildConfig();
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

module.exports = { getPool, query, closePool };

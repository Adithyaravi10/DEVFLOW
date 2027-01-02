const fs = require('fs');
const path = require('path');
const { getMigrationPool, closeMigrationPool } = require('./pool');

// A fixed advisory lock key shared by every migration caller so concurrent
// migrations (local or hosted) cannot run at the same time.
const MIGRATION_LOCK_KEY = 424242;

async function migrate() {
  const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  const pool = getMigrationPool();
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    await client.query(sql);
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
    } catch {
      // Best effort: the lock is released when the session ends.
    }
    client.release();
  }
}

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
  migrate()
    .then(() => {
      console.log('[db] Migration complete');
      return closeMigrationPool();
    })
    .catch((err) => {
      console.error('[db] Migration failed:', err.message);
      process.exitCode = 1;
      return closeMigrationPool();
    });
}

module.exports = { migrate, MIGRATION_LOCK_KEY };

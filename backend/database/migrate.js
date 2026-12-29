const fs = require('fs');
const path = require('path');
const { getPool, closePool } = require('./pool');

async function migrate() {
  const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  const pool = getPool();
  await pool.query(sql);
}

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
  migrate()
    .then(() => {
      console.log('[db] Migration complete');
      return closePool();
    })
    .catch((err) => {
      console.error('[db] Migration failed:', err.message);
      process.exitCode = 1;
      return closePool();
    });
}

module.exports = { migrate };

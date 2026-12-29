const { query } = require('../database/pool');
const { emit } = require('../services/realtime');

async function list(_req, res) {
  const { rows } = await query('SELECT * FROM notifications ORDER BY created_at DESC LIMIT 50');
  res.json({ notifications: rows, unread: rows.filter((n) => !n.read).length });
}

async function markRead(req, res) {
  const id = Number(res.locals.params.id);
  const { rows } = await query('UPDATE notifications SET read = true WHERE id = $1 RETURNING *', [id]);
  if (rows[0]) emit('notification:update', rows[0]);
  res.json({ notification: rows[0] || null });
}

async function markAllRead(_req, res) {
  await query('UPDATE notifications SET read = true WHERE read = false');
  emit('notification:update', { allRead: true });
  res.json({ ok: true });
}

module.exports = { list, markRead, markAllRead };

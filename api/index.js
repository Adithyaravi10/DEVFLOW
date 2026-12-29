// Vercel serverless entry point. Local development still uses backend/server.js.
const { createApp } = require('../backend/app');

module.exports = createApp();

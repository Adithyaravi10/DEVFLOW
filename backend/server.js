require('dotenv').config({ path: require('path').join(__dirname, '.env') });

const http = require('http');
const { Server } = require('socket.io');
const { createApp } = require('./app');
const { migrate } = require('./database/migrate');
const { closePool } = require('./database/pool');
const realtime = require('./services/realtime');
const pipelineService = require('./services/pipelineService');
const deploymentService = require('./services/deploymentService');
const monitoringService = require('./services/monitoringService');
const { isHosted } = require('./utils/runtime');

const PORT = Number(process.env.PORT) || 5000;
const hosted = isHosted();
const PIPELINE_SYNC_INTERVAL_MS = Number(process.env.PIPELINE_SYNC_INTERVAL_MS) || 10000;
const MONITOR_INTERVAL_MS = Number(process.env.MONITOR_INTERVAL_MS) || 30000;
const CONTAINER_REFRESH_INTERVAL_MS = Number(process.env.CONTAINER_REFRESH_INTERVAL_MS) || 15000;

async function start() {
  await migrate();

  const app = createApp();
  const server = http.createServer(app);
  // Docker image builds and pushes can take several minutes.
  server.requestTimeout = 20 * 60 * 1000;
  // Socket.IO is local-only. Hosted mode uses HTTP refresh through Vercel Functions.
  const io = hosted
    ? null
    : new Server(server, {
        cors: {
          origin: (process.env.FRONTEND_ORIGIN || 'http://localhost:5173').split(',').map((s) => s.trim()),
          methods: ['GET', 'POST'],
        },
      });
  if (io) {
    realtime.setIO(io);
    io.on('connection', (socket) => {
      socket.emit('server:hello', { time: new Date().toISOString() });
    });
  }

  const timers = [];
  let pipelineBusy = false;
  let monitorBusy = false;
  let containerBusy = false;

  if (!hosted) timers.push(
    setInterval(async () => {
      if (pipelineBusy) return;
      pipelineBusy = true;
      try {
        await pipelineService.syncActiveRuns();
      } catch (err) {
        console.error('[sync] pipeline sync error:', err.message);
      } finally {
        pipelineBusy = false;
      }
    }, PIPELINE_SYNC_INTERVAL_MS)
  );

  if (!hosted) timers.push(
    setInterval(async () => {
      if (monitorBusy) return;
      monitorBusy = true;
      try {
        await deploymentService.refreshContainers();
        await monitoringService.checkAllActiveDeployments();
      } catch (err) {
        console.error('[monitor] error:', err.message);
      } finally {
        monitorBusy = false;
      }
    }, MONITOR_INTERVAL_MS)
  );

  if (!hosted) timers.push(
    setInterval(async () => {
      if (containerBusy) return;
      containerBusy = true;
      try {
        await deploymentService.refreshContainers();
      } catch (err) {
        console.error('[containers] refresh error:', err.message);
      } finally {
        containerBusy = false;
      }
    }, CONTAINER_REFRESH_INTERVAL_MS)
  );

  // Initial container sync (skips quickly when Docker is not installed).
  if (!hosted) deploymentService.refreshContainers().catch(() => {});

  server.listen(PORT, '127.0.0.1', () => {
    console.log(`[devflow] API listening on http://127.0.0.1:${PORT}`);
  });

  const shutdown = async () => {
    timers.forEach(clearInterval);
    if (io) io.close();
    server.close();
    await closePool().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start().catch((err) => {
  console.error('[devflow] failed to start:', err);
  process.exit(1);
});

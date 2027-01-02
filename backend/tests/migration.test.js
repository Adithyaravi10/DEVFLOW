jest.mock('../database/migrate', () => ({ migrate: jest.fn() }));

const request = require('supertest');
const { migrate } = require('../database/migrate');
const { createApp } = require('../app');

const SECRET = 'test-migration-secret-1234567890';

describe('POST /api/migrate', () => {
  beforeAll(() => {
    process.env.NODE_ENV = 'production';
    process.env.DEVFLOW_MIGRATION_SECRET = SECRET;
    process.env.MIGRATION_DATABASE_URL = 'postgres://user:pass@db.prisma.io:5432/devflow';
  });

  afterAll(() => {
    delete process.env.DEVFLOW_MIGRATION_SECRET;
    delete process.env.MIGRATION_DATABASE_URL;
    // Restore a non-production value so other suites are unaffected.
    process.env.NODE_ENV = 'test';
  });

  beforeEach(() => {
    jest.clearAllMocks();
    migrate.mockResolvedValue();
    // Reset the in-process lock between tests.
    const controller = require('../controllers/migrationController');
    controller._resetLock();
  });

  test('rejects when the secret is missing', async () => {
    const app = createApp();
    const res = await request(app).post('/api/migrate');
    expect(res.status).toBe(401);
    expect(migrate).not.toHaveBeenCalled();
  });

  test('rejects when the secret is incorrect', async () => {
    const app = createApp();
    const res = await request(app).post('/api/migrate').set('Authorization', 'Bearer wrong-secret');
    expect(res.status).toBe(401);
    expect(migrate).not.toHaveBeenCalled();
  });

  test('rejects when MIGRATION_DATABASE_URL is missing', async () => {
    const original = process.env.MIGRATION_DATABASE_URL;
    delete process.env.MIGRATION_DATABASE_URL;
    const app = createApp();
    const res = await request(app).post('/api/migrate').set('Authorization', `Bearer ${SECRET}`);
    expect(res.status).toBe(403);
    expect(migrate).not.toHaveBeenCalled();
    process.env.MIGRATION_DATABASE_URL = original;
  });

  test('rejects when MIGRATION_DATABASE_URL hostname is not db.prisma.io', async () => {
    const original = process.env.MIGRATION_DATABASE_URL;
    process.env.MIGRATION_DATABASE_URL = 'postgres://user:pass@localhost:5432/devflow';
    const app = createApp();
    const res = await request(app).post('/api/migrate').set('Authorization', `Bearer ${SECRET}`);
    expect(res.status).toBe(400);
    expect(migrate).not.toHaveBeenCalled();
    process.env.MIGRATION_DATABASE_URL = original;
  });

  test('runs the migration successfully', async () => {
    const app = createApp();
    const res = await request(app).post('/api/migrate').set('Authorization', `Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(migrate).toHaveBeenCalledTimes(1);
  });

  test('prevents concurrent migration requests', async () => {
    const controller = require('../controllers/migrationController');
    controller._resetLock();

    let resolveMigration;
    migrate.mockImplementation(() => new Promise((resolve) => { resolveMigration = resolve; }));

    const req = { headers: { authorization: `Bearer ${SECRET}` } };
    const res1 = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const res2 = { status: jest.fn().mockReturnThis(), json: jest.fn() };

    const firstPromise = controller.run(req, res1);
    await new Promise((resolve) => setTimeout(resolve, 20));

    await expect(controller.run(req, res2)).rejects.toMatchObject({ status: 409 });
    expect(migrate).toHaveBeenCalledTimes(1);

    resolveMigration();
    await firstPromise;
    expect(res1.json).toHaveBeenCalledWith({ success: true, message: 'Migration completed.' });
  });

  test('is not available when NODE_ENV is not production', async () => {
    const original = process.env.NODE_ENV;
    process.env.NODE_ENV = 'test';
    const app = createApp();
    const res = await request(app).post('/api/migrate').set('Authorization', `Bearer ${SECRET}`);
    expect(res.status).toBe(403);
    expect(migrate).not.toHaveBeenCalled();
    process.env.NODE_ENV = original;
  });
});

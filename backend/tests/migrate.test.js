jest.mock('../database/pool', () => {
  const client = {
    query: jest.fn().mockResolvedValue({ rows: [] }),
    release: jest.fn(),
  };
  return {
    getMigrationPool: jest.fn(() => ({ connect: jest.fn().mockResolvedValue(client) })),
    closeMigrationPool: jest.fn(),
  };
});

const { migrate, MIGRATION_LOCK_KEY } = require('../database/migrate');
const { getMigrationPool } = require('../database/pool');

describe('migrate()', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('acquires and releases an advisory lock on the same client', async () => {
    const client = (await getMigrationPool().connect());
    client.query.mockResolvedValue({ rows: [] });

    await migrate();

    const calls = client.query.mock.calls.map((c) => c[0]);
    expect(calls[0]).toBe('SELECT pg_advisory_lock($1)');
    expect(calls[calls.length - 1]).toBe('SELECT pg_advisory_unlock($1)');
    expect(client.release).toHaveBeenCalled();
  });

  test('releases the lock when migration fails', async () => {
    const client = (await getMigrationPool().connect());
    client.query
      .mockResolvedValueOnce({ rows: [] }) // lock
      .mockRejectedValueOnce(new Error('boom')) // schema
      .mockResolvedValue({ rows: [] }); // unlock

    await expect(migrate()).rejects.toThrow('boom');
    expect(client.release).toHaveBeenCalled();
  });
});

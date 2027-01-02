const { EventEmitter } = require('events');
const { PassThrough } = require('stream');

jest.mock('ssh2', () => ({
  Client: jest.fn(),
}));

const remoteServerService = require('../services/remoteServerService');
const { Client } = require('ssh2');

function createMockStream() {
  const stream = new EventEmitter();
  stream.stderr = new EventEmitter();
  stream.close = jest.fn();
  return stream;
}

describe('remoteServerService', () => {
  let client;

  beforeEach(() => {
    jest.clearAllMocks();
    client = {
      exec: jest.fn(),
      end: jest.fn(),
    };
  });

  test.each([
    '127.0.0.1',
    '10.0.0.1',
    '192.168.1.10',
    '172.16.0.1',
    '169.254.1.1',
  ])('rejects private IPv4 address %s', async (host) => {
    await expect(
      remoteServerService.withConnection({
        host,
        port: 22,
        username: 'deploy',
        privateKey: 'test-key',
        hostFingerprint: `SHA256:${'A'.repeat(43)}`,
      }, async () => {})
    ).rejects.toMatchObject({ status: 400 });

    expect(Client).not.toHaveBeenCalled();
  });

  test.each([
    '::1',
    'fc00::1',
    'fe80::1',
    '2001:db8::1',
  ])('rejects IPv6 address %s', async (host) => {
    await expect(
      remoteServerService.withConnection({
        host,
        port: 22,
        username: 'deploy',
        privateKey: 'test-key',
        hostFingerprint: `SHA256:${'A'.repeat(43)}`,
      }, async () => {})
    ).rejects.toMatchObject({ status: 400 });

    expect(Client).not.toHaveBeenCalled();
  });
  test('rejects an empty remote command', async () => {
    await expect(
      remoteServerService.execute(client, '')
    ).rejects.toMatchObject({ status: 400 });

    expect(client.exec).not.toHaveBeenCalled();
  });

  test('rejects when SSH command execution fails', async () => {
    client.exec.mockImplementation((command, options, callback) => {
      callback(new Error('SSH execution failed'));
    });

    await expect(
      remoteServerService.execute(client, 'id -un')
    ).rejects.toMatchObject({ status: 503 });
  });

  test('returns stdout and stderr from a successful command', async () => {
    const stream = createMockStream();

    client.exec.mockImplementation((command, options, callback) => {
      callback(null, stream);
    });

    const resultPromise = remoteServerService.execute(client, 'id -un');

    stream.emit('data', Buffer.from('deploy\n'));
    stream.stderr.emit('data', Buffer.from('warning\n'));
    stream.emit('close', 0);

    await expect(resultPromise).resolves.toEqual({
      code: 0,
      stdout: 'deploy',
      stderr: 'warning',
    });
  });

  test('rejects when command output exceeds 1 MB', async () => {
    const stream = createMockStream();

    client.exec.mockImplementation((command, options, callback) => {
      callback(null, stream);
    });

    const resultPromise = remoteServerService.execute(client, 'test-command');

    stream.emit('data', Buffer.alloc(1024 * 1024 + 1));

    await expect(resultPromise).rejects.toMatchObject({
      status: 503,
    });

    expect(stream.close).toHaveBeenCalled();
  });

  test('rejects when the SSH stream encounters an error', async () => {
    const stream = createMockStream();

    client.exec.mockImplementation((command, options, callback) => {
      callback(null, stream);
    });

    const resultPromise = remoteServerService.execute(client, 'test-command');

    stream.emit('error', new Error('Connection interrupted'));

    await expect(resultPromise).rejects.toMatchObject({
      status: 503,
    });
  });

  test('rejects when the command times out', async () => {
    jest.useFakeTimers();

    try {
      const stream = createMockStream();

      client.exec.mockImplementation((command, options, callback) => {
        callback(null, stream);
      });

      const resultPromise = remoteServerService.execute(client, 'long-command');

      const assertion = expect(resultPromise).rejects.toMatchObject({
        status: 503,
      });

      await jest.advanceTimersByTimeAsync(20001);
      await assertion;

      expect(stream.close).toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  test('uploads a file using owner-only permissions', async () => {
    const stream = new PassThrough();
    const sftp = {
      createWriteStream: jest.fn().mockReturnValue(stream),
      end: jest.fn(),
    };

    client.sftp = jest.fn(callback => callback(null, sftp));

    const result = await remoteServerService.uploadFile(
      client,
      '/opt/devflow/deployments/test/docker-compose.yml',
      'services: {}'
    );

    expect(sftp.createWriteStream).toHaveBeenCalledWith(
      '/opt/devflow/deployments/test/docker-compose.yml',
      { flags: 'w', mode: 0o600 }
    );
    expect(result).toEqual({ uploaded: true, bytes: 12 });
    expect(sftp.end).toHaveBeenCalled();
  });

  test('rejects unsafe remote file paths', async () => {
    await expect(
      remoteServerService.uploadFile(client, '/../etc/passwd', 'test')
    ).rejects.toMatchObject({ status: 400 });

    expect(client.sftp).toBeUndefined();
  });

  test('rejects files larger than 5 MB', async () => {
    await expect(
      remoteServerService.uploadFile(
        client,
        '/opt/devflow/test.yml',
        Buffer.alloc(5 * 1024 * 1024 + 1)
      )
    ).rejects.toMatchObject({ status: 400 });

    expect(client.sftp).toBeUndefined();
  });

  test('rejects when SFTP connection fails', async () => {
    client.sftp = jest.fn(callback =>
      callback(new Error('SFTP unavailable'))
    );

    await expect(
      remoteServerService.uploadFile(client, '/opt/devflow/test.yml', 'test')
    ).rejects.toMatchObject({ status: 503 });
  });
});








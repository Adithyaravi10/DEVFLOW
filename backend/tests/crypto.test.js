const { encryptSecret, decryptSecret, maskSecret } = require('../utils/crypto');

describe('secret encryption', () => {
  beforeAll(() => {
    process.env.APP_ENCRYPTION_KEY = 'a'.repeat(64);
  });

  test('encrypts and decrypts a token without storing plain text', () => {
    const token = 'ghp_1234567890abcdefghijklmnopqrstuvwxyz';
    const encrypted = encryptSecret(token);
    expect(encrypted).not.toContain(token);
    expect(encrypted.startsWith('v1:')).toBe(true);
    expect(decryptSecret(encrypted)).toBe(token);
  });

  test('produces a different ciphertext for the same token each time', () => {
    const a = encryptSecret('same-token-value');
    const b = encryptSecret('same-token-value');
    expect(a).not.toBe(b);
    expect(decryptSecret(a)).toBe(decryptSecret(b));
  });

  test('rejects tampered ciphertext', () => {
    const encrypted = encryptSecret('secret');
    const parts = encrypted.split(':');
    parts[3] = Buffer.from('tampered-data').toString('base64');
    expect(() => decryptSecret(parts.join(':'))).toThrow();
  });

  test('masks tokens for the frontend', () => {
    expect(maskSecret(null)).toBeNull();
    expect(maskSecret('short')).toBe('••••••••');
    expect(maskSecret('ghp_1234567890abcdef')).toBe('ghp_••••••••cdef');
  });
});

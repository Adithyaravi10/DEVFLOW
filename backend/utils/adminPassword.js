const crypto = require('crypto');

const SCRYPT_KEYLEN = 64;

function scrypt(password, salt, keylen = SCRYPT_KEYLEN) {
  return crypto.scryptSync(String(password), salt, keylen, { N: 16384, r: 8, p: 1 });
}

/** Create a salted scrypt hash for ADMIN_PASSWORD_HASH. Format: scrypt$N$r$p$saltHex$hashHex */
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = scrypt(password, salt);
  return ['scrypt', 16384, 8, 1, salt.toString('hex'), hash.toString('hex')].join('$');
}

/** Verify a password against a stored hash. Returns false for invalid input. */
function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || !password || typeof storedHash !== 'string') return false;
  const parts = storedHash.trim().split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (N !== 16384 || r !== 8 || p !== 1) return false;
  const salt = Buffer.from(parts[4], 'hex');
  const expected = Buffer.from(parts[5], 'hex');
  if (salt.length < 8 || expected.length !== SCRYPT_KEYLEN) return false;
  try {
    const actual = scrypt(password, salt, expected.length);
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

module.exports = { hashPassword, verifyPassword };

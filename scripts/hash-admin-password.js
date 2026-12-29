#!/usr/bin/env node
/**
 * Generate the value for ADMIN_PASSWORD_HASH.
 * Usage: node scripts/hash-admin-password.js
 * Reads the password from stdin without printing it.
 */
const { hashPassword } = require('../backend/utils/adminPassword');

async function main() {
  const chunks = [];
  process.stdin.setEncoding('utf8');
  if (process.stdin.isTTY) {
    process.stdout.write('Enter admin password: ');
    process.stdin.setRawMode(true);
  }
  process.stdin.resume();
  process.stdin.on('data', (chunk) => {
    if (chunk === '\u0003') process.exit(1);
    if (chunk === '\r' || chunk === '\n' || chunk === '\r\n') {
      process.stdin.pause();
      if (process.stdin.isTTY) {
        process.stdin.setRawMode(false);
        process.stdout.write('\n');
      }
      const password = chunks.join('');
      if (password.length < 10) {
        console.error('Password must be at least 10 characters.');
        process.exit(1);
      }
      console.log(hashPassword(password));
      process.exit(0);
    }
    chunks.push(chunk);
  });
}

main();

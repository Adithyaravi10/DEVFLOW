const { badRequest } = require('./errors');

const BLOCKED_HOSTS = new Set(['169.254.169.254', 'metadata.google.internal', 'metadata']);

/**
 * Validate and normalize a SonarQube server URL.
 * Accepts http/https URLs (for example http://localhost:9000) without credentials, query or fragment.
 */
function validateSonarQubeUrl(input) {
  const raw = String(input || '').trim();
  if (!raw) throw badRequest('Enter the SonarQube server URL, for example http://localhost:9000');
  if (raw.length > 300) throw badRequest('The SonarQube URL is too long');

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw badRequest('Enter a valid SonarQube URL, for example http://localhost:9000');
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw badRequest('The SonarQube URL must start with http:// or https://');
  }
  if (parsed.username || parsed.password) {
    throw badRequest('Do not put credentials in the SonarQube URL. Use the token field instead.');
  }
  if (parsed.search || parsed.hash) {
    throw badRequest('The SonarQube URL must not contain a query string or fragment.');
  }
  const host = parsed.hostname.toLowerCase();
  const isLinkLocal = /^169\.254\.\d{1,3}\.\d{1,3}$/.test(host);
  const isAwsIpv6Metadata = host === 'fd00:ec2::254' || host === '[fd00:ec2::254]';
  if (!host || BLOCKED_HOSTS.has(host) || isLinkLocal || isAwsIpv6Metadata) {
    throw badRequest('Enter a valid SonarQube URL, for example http://localhost:9000');
  }

  const pathname = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.protocol}//${parsed.host}${pathname}`;
}

module.exports = { validateSonarQubeUrl };

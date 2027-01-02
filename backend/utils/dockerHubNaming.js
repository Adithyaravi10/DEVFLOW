/**
 * Shared Docker Hub naming rules.
 * Docker Hub user names and image namespaces are lowercase identifiers.
 */

/** Normalize a Docker Hub user name: trim spaces and lowercase. Returns null when empty. */
function normalizeDockerHubUsername(value) {
  const clean = String(value || '').trim().toLowerCase();
  return clean || null;
}

/** Convert a repository name into a valid Docker Hub repository (image) name. */
function dockerImageRepoName(value, fallback = 'image') {
  const clean = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 80);
  return clean || fallback;
}

/** Build "namespace/repository" with the same rules for local builds and hosted publishes. */
function dockerImageBaseName(username, repoName, fallbackNamespace = 'devflow') {
  const namespace = normalizeDockerHubUsername(username) || fallbackNamespace;
  return `${namespace}/${dockerImageRepoName(repoName)}`;
}

module.exports = {
  normalizeDockerHubUsername,
  dockerImageRepoName,
  dockerImageBaseName,
};

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { AppError } = require('../utils/errors');
const { isHosted } = require('../utils/runtime');
const settingsService = require('./settingsService');

const WORKSPACE_DIR = path.resolve(process.env.WORKSPACE_DIR || path.join(__dirname, '..', '.workspace'));

function git(args, { env = {}, timeout = 5 * 60 * 1000 } = {}) {
  return new Promise((resolve) => {
    execFile('git', args, { timeout, maxBuffer: 20 * 1024 * 1024, env: { ...process.env, ...env }, windowsHide: true }, (error, stdout, stderr) => {
      resolve({ ok: !error, code: error ? error.code : 0, stdout: String(stdout || ''), stderr: String(stderr || ''), notFound: Boolean(error && error.code === 'ENOENT') });
    });
  });
}

/**
 * Check out a repository branch (and optionally a commit) into the DevFlow workspace (read-only copy).
 * The GitHub token is passed through an environment variable, never through a URL or argument.
 */
async function prepareWorkspace(repo, branch, { commitSha = null } = {}) {
  if (isHosted()) {
    throw new AppError(503, 'Repository checkout is not available in hosted mode. Run DevFlow locally for git and Docker features.');
  }
  const dir = path.join(WORKSPACE_DIR, 'repos', `${repo.owner}-${repo.name}`.toLowerCase());
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const { token } = await settingsService.getGithubToken();
  const askPass = path.join(WORKSPACE_DIR, 'git-askpass.sh');
  fs.mkdirSync(WORKSPACE_DIR, { recursive: true });
  if (token) {
    fs.writeFileSync(askPass, '#!/bin/sh\ncase "$1" in\n  Username*) echo "x-access-token" ;;\n  *) echo "$DEVFLOW_GIT_TOKEN" ;;\nesac\n', { mode: 0o700 });
  }
  const gitEnv = token ? { GIT_ASKPASS: askPass, DEVFLOW_GIT_TOKEN: token, GIT_TERMINAL_PROMPT: '0' } : { GIT_TERMINAL_PROMPT: '0' };
  const remote = `https://github.com/${repo.owner}/${repo.name}.git`;

  let logs = '';
  if (fs.existsSync(path.join(dir, '.git'))) {
    let res = await git(['-C', dir, 'fetch', '--depth', '1', 'origin', branch], { env: gitEnv });
    if (!res.ok && res.stderr.includes('couldn\'t find remote ref')) {
      // Branch may not exist in the shallow clone yet.
      res = await git(['-C', dir, 'fetch', 'origin', branch], { env: gitEnv });
    }
    logs += res.stderr;
    const checkout = await git(['-C', dir, 'checkout', '--force', '-B', branch, 'FETCH_HEAD'], { env: gitEnv });
    logs += checkout.stderr;
    if (!checkout.ok) throw new AppError(500, `git checkout failed: ${checkout.stderr.trim().slice(0, 300)}`);
  } else {
    const clone = await git(['clone', '--depth', '1', '--branch', branch, remote, dir], { env: gitEnv });
    logs += clone.stderr;
    if (!clone.ok) throw new AppError(500, `git clone failed: ${clone.stderr.trim().slice(0, 300)}`);
  }

  if (commitSha) {
    const head = await git(['-C', dir, 'rev-parse', 'HEAD']);
    if (!head.ok || head.stdout.trim() !== commitSha) {
      const fetched = await git(['-C', dir, 'fetch', '--depth', '1', 'origin', commitSha], { env: gitEnv });
      logs += fetched.stderr;
      const checkout = await git(['-C', dir, 'checkout', '--force', '--detach', 'FETCH_HEAD'], { env: gitEnv });
      logs += checkout.stderr;
      if (!checkout.ok) {
        throw new AppError(500, `git checkout ${String(commitSha).slice(0, 7)} failed: ${checkout.stderr.trim().slice(0, 300)}`);
      }
    }
  }
  return { dir, logs };
}

module.exports = { WORKSPACE_DIR, prepareWorkspace, git };

const axios = require('axios');
const { badRequest, AppError } = require('../utils/errors');
const { getGithubToken } = require('./settingsService');
const { readZip } = require('../utils/zip');
const workflowUtils = require('../utils/workflow');

const DEVFLOW_WORKFLOW_MARKER = workflowUtils.DEVFLOW_WORKFLOW_MARKER;
const API_BASE = 'https://api.github.com';

let octokitModule = null;
async function loadOctokit() {
  if (!octokitModule) {
    // @octokit/rest v22 is ESM only.
    octokitModule = await import('@octokit/rest');
  }
  return octokitModule.Octokit;
}

/**
 * Parse and validate a GitHub repository URL.
 * Accepts https://github.com/owner/repo(.git) and git@github.com:owner/repo.git
 */
function parseRepoUrl(input) {
  const raw = String(input || '').trim();
  let owner;
  let repo;
  const httpsMatch = raw.match(/^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i);
  const sshMatch = raw.match(/^git@github\.com:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/i);
  if (httpsMatch) [, owner, repo] = httpsMatch;
  else if (sshMatch) [, owner, repo] = sshMatch;
  else {
    throw badRequest('Enter a valid GitHub repository URL, for example https://github.com/username/project');
  }
  if (!owner || !repo || repo === '.' || repo === '..') {
    throw badRequest('Enter a valid GitHub repository URL, for example https://github.com/username/project');
  }
  return { owner, repo, fullName: `${owner}/${repo}`, htmlUrl: `https://github.com/${owner}/${repo}` };
}

function mapGithubError(err, context) {
  if (err instanceof AppError) return err;
  const status = err.status || (err.response && err.response.status);
  const ghMessage = (err.response && err.response.data && err.response.data.message) || err.message || 'GitHub request failed';

  if (status === 401) return new AppError(401, 'GitHub token is invalid or expired. Update it on the Settings page.');
  if (status === 404) {
    return new AppError(404, `${context || 'Repository'} not found, or your GitHub token has no access to it.`);
  }
  if (status === 403 && /rate limit/i.test(ghMessage)) {
    return new AppError(429, 'GitHub API rate limit reached. Add a GitHub token on the Settings page.');
  }
  if (status === 403) return new AppError(403, `GitHub refused the request: ${ghMessage}`);
  if (status === 422) return new AppError(422, `GitHub rejected the request: ${ghMessage}`);
  return new AppError(502, `GitHub API error: ${ghMessage}`);
}

async function createClient() {
  const Octokit = await loadOctokit();
  const { token } = await getGithubToken();
  return new Octokit({
    auth: token || undefined,
    userAgent: 'DevFlow/1.0',
  });
}

function headersFor(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'DevFlow/1.0',
  };
}

async function getAuthenticatedUser(tokenOverride) {
  const token = tokenOverride || (await getGithubToken()).token;
  if (!token) throw new AppError(401, 'No GitHub token is configured.');
  try {
    const res = await axios.get(`${API_BASE}/user`, { headers: headersFor(token), timeout: 15000 });
    const scopes = res.headers['x-oauth-scopes'];
    return {
      login: res.data.login,
      name: res.data.name,
      avatarUrl: res.data.avatar_url,
      scopes: scopes ? scopes.split(',').map((s) => s.trim()).filter(Boolean) : null,
    };
  } catch (err) {
    if (err.response && err.response.status === 401) {
      throw new AppError(401, 'GitHub token is invalid or expired.');
    }
    throw mapGithubError(err, 'GitHub user');
  }
}

async function getRepository(owner, repo) {
  const octokit = await createClient();
  try {
    const { data } = await octokit.rest.repos.get({ owner, repo });
    return data;
  } catch (err) {
    throw mapGithubError(err, 'Repository');
  }
}

async function listBranches(owner, repo) {
  const octokit = await createClient();
  try {
    const { data } = await octokit.rest.repos.listBranches({ owner, repo, per_page: 100 });
    return data.map((b) => ({ name: b.name, protected: Boolean(b.protected), sha: b.commit && b.commit.sha }));
  } catch (err) {
    throw mapGithubError(err, 'Repository branches');
  }
}

async function getLatestCommit(owner, repo, ref) {
  const octokit = await createClient();
  try {
    const { data } = await octokit.rest.repos.getCommit({ owner, repo, ref });
    return {
      sha: data.sha,
      message: (data.commit && data.commit.message) || '',
      author: (data.commit && data.commit.author && data.commit.author.name) || (data.author && data.author.login) || 'unknown',
      date: (data.commit && data.commit.author && data.commit.author.date) || null,
      htmlUrl: data.html_url,
    };
  } catch (err) {
    throw mapGithubError(err, 'Commit');
  }
}

async function getTree(owner, repo, ref) {
  const octokit = await createClient();
  try {
    const { data } = await octokit.rest.git.getTree({ owner, repo, tree_sha: ref, recursive: '1' });
    return data.truncated ? data.tree : data.tree;
  } catch (err) {
    // An empty repository can throw 409 ("Git Repository is empty").
    if (err.status === 409) return [];
    throw mapGithubError(err, 'Repository tree');
  }
}

async function getFileContent(owner, repo, filePath, ref) {
  const octokit = await createClient();
  try {
    const { data } = await octokit.rest.repos.getContent({ owner, repo, path: filePath, ref });
    if (Array.isArray(data) || data.type !== 'file') return null;
    const content = Buffer.from(data.content || '', data.encoding === 'base64' ? 'base64' : 'utf8').toString('utf8');
    return { content, sha: data.sha, size: data.size, path: data.path };
  } catch (err) {
    if (err.status === 404) return null;
    throw mapGithubError(err, 'File');
  }
}

async function listDirectory(owner, repo, dirPath, ref) {
  const octokit = await createClient();
  try {
    const { data } = await octokit.rest.repos.getContent({ owner, repo, path: dirPath, ref });
    return Array.isArray(data) ? data : [];
  } catch (err) {
    if (err.status === 404) return [];
    throw mapGithubError(err, 'Directory');
  }
}

async function listWorkflows(owner, repo) {
  const octokit = await createClient();
  try {
    const { data } = await octokit.rest.actions.listRepoWorkflows({ owner, repo, per_page: 100 });
    return (data.workflows || []).map((w) => ({ id: w.id, name: w.name, path: w.path, state: w.state }));
  } catch (err) {
    if (err.status === 404) return [];
    throw mapGithubError(err, 'Workflows');
  }
}

/**
 * Find a DevFlow workflow on a branch and check that it supports workflow_dispatch.
 * Looks at .github/workflows/devflow.yml, devflow.yaml, devflow-pipeline.yml/.yaml and
 * any workflow that carries the "devflow-pipeline" marker (generated template).
 * Returns { workflow, problem }. `workflow` is null when no valid workflow exists.
 */
async function inspectDevflowWorkflow(owner, repo, branch, workflowFiles = null) {
  let paths = Array.isArray(workflowFiles)
    ? workflowFiles.map((p) => workflowUtils.normalizePath(p)).filter((p) => workflowUtils.isWorkflowPath(p))
    : [];

  if (paths.length === 0) {
    try {
      const tree = await getTree(owner, repo, branch);
      paths = (tree || [])
        .filter((t) => t && (!t.type || t.type === 'blob') && workflowUtils.isWorkflowPath(t.path))
        .map((t) => t.path);
    } catch {
      paths = [];
    }
  }

  // Fallback for truncated trees: the Actions API lists workflows on the default branch.
  if (paths.length === 0) {
    try {
      const workflows = await listWorkflows(owner, repo);
      paths = workflows.map((w) => w.path).filter((p) => workflowUtils.isWorkflowPath(p));
    } catch {
      paths = [];
    }
  }

  paths = Array.from(new Set(paths));
  if (paths.length === 0) return { workflow: null, problem: null };

  const files = await Promise.all(
    paths.map(async (wfPath) => {
      try {
        const file = await getFileContent(owner, repo, wfPath, branch);
        return file ? { path: wfPath, content: file.content || '' } : null;
      } catch {
        return null;
      }
    })
  );

  return workflowUtils.selectDevflowWorkflow(files.filter(Boolean));
}

/** Find a valid DevFlow workflow on a branch. Returns the workflow object or null. */
async function detectDevflowWorkflow(owner, repo, branch, workflowFiles = null) {
  const { workflow } = await inspectDevflowWorkflow(owner, repo, branch, workflowFiles);
  return workflow;
}

/** Trigger a workflow_dispatch run on the given ref (branch). */
async function triggerWorkflowDispatch({ owner, repo, workflowFile, ref, inputs }) {
  const octokit = await createClient();
  if (!ref) throw badRequest('Select a branch before running the pipeline');
  const workflowId = workflowUtils.workflowFileName(workflowFile);
  try {
    // return_run_details makes GitHub include the created workflow run in the response.
    const payload = {
      owner,
      repo,
      workflow_id: workflowId,
      ref,
      return_run_details: true,
    };
    if (inputs && typeof inputs === 'object' && Object.keys(inputs).length > 0) {
      payload.inputs = inputs;
    }
    const { data } = await octokit.rest.actions.createWorkflowDispatch(payload);
    const runId = data && (data.workflow_run_id || (data.workflow_run && data.workflow_run.id));
    if (runId) {
      return {
        workflowRunId: Number(runId),
        htmlUrl: data.html_url || (data.workflow_run && data.workflow_run.html_url) || null,
      };
    }
    return null;
  } catch (err) {
    if (err.status === 404) {
      throw new AppError(
        404,
        `Workflow "${workflowFile}" was not found on branch "${ref}". Push the workflow file to the default branch, then re-analyze the repository.`
      );
    }
    if (err.status === 422) {
      throw new AppError(
        422,
        `GitHub Actions refused the dispatch: ${err.message}. Check that the workflow defines workflow_dispatch and that branch "${ref}" exists.`
      );
    }
    throw mapGithubError(err, 'Workflow');
  }
}

async function listWorkflowRuns({ owner, repo, workflowFile, perPage = 20, branch }) {
  const octokit = await createClient();
  try {
    const { data } = await octokit.rest.actions.listWorkflowRuns({
      owner,
      repo,
      workflow_id: workflowUtils.workflowFileName(workflowFile),
      per_page: perPage,
      branch,
    });
    return data.workflow_runs || [];
  } catch (err) {
    if (err.status === 404) return [];
    throw mapGithubError(err, 'Workflow runs');
  }
}

/** Re-run all jobs of a completed workflow run (creates a new run attempt). */
async function rerunWorkflowRun({ owner, repo, runId }) {
  const octokit = await createClient();
  try {
    await octokit.rest.actions.reRunWorkflow({ owner, repo, run_id: runId });
  } catch (err) {
    if (err.status === 403) {
      throw new AppError(403, 'GitHub refused the rerun. Your token needs Actions write access to this repository.');
    }
    if (err.status === 409) {
      throw new AppError(409, 'GitHub cannot rerun this workflow now. It may still be running or the run may no longer be available.');
    }
    if (err.status === 404) {
      throw new AppError(404, 'Workflow run not found on GitHub, or your GitHub token has no access to it.');
    }
    throw mapGithubError(err, 'Workflow rerun');
  }
}

/** List the names of GitHub Actions repository secrets. Secret values are never returned by GitHub. */
async function listRepoSecretNames({ owner, repo }) {
  const octokit = await createClient();
  try {
    const { data } = await octokit.rest.actions.listRepoSecrets({ owner, repo, per_page: 100 });
    return (data.secrets || []).map((secret) => secret.name).filter(Boolean);
  } catch (err) {
    if (err.status === 403) {
      throw new AppError(
        403,
        'GitHub refused access to the repository secrets. The GitHub token needs repository admin access (classic token: "repo" scope; fine-grained token: Actions secrets read permission) to check DOCKERHUB_USERNAME and DOCKERHUB_TOKEN.'
      );
    }
    if (err.status === 404) {
      throw new AppError(404, 'Repository not found, or your GitHub token has no access to its secrets.');
    }
    throw mapGithubError(err, 'Repository secrets');
  }
}

/** Create or update a file in a repository. Returns the commit SHA. */
async function createOrUpdateFileContents({ owner, repo, path, content, message, branch, sha }) {
  const octokit = await createClient();
  try {
    const { data } = await octokit.rest.repos.createOrUpdateFileContents({
      owner,
      repo,
      path,
      message: message || `Add ${path}`,
      content: Buffer.from(String(content || ''), 'utf8').toString('base64'),
      ...(branch ? { branch } : {}),
      ...(sha ? { sha } : {}),
    });
    return data && data.commit ? data.commit.sha : null;
  } catch (err) {
    if (err.status === 403) {
      throw new AppError(
        403,
        `GitHub refused to write ${path}. The GitHub token needs Contents write and Workflow permission for this repository. Alternatively add the workflow file by hand from docs/docker-publish-workflow.yml.`
      );
    }
    if (err.status === 404) {
      throw new AppError(404, `Could not write ${path}: repository or branch not found, or the token has no write access.`);
    }
    throw mapGithubError(err, 'Repository file');
  }
}

async function getWorkflowRun({ owner, repo, runId }) {
  const octokit = await createClient();
  try {
    const { data } = await octokit.rest.actions.getWorkflowRun({ owner, repo, run_id: runId });
    return data;
  } catch (err) {
    throw mapGithubError(err, 'Workflow run');
  }
}

async function listRunJobs({ owner, repo, runId }) {
  const octokit = await createClient();
  try {
    const { data } = await octokit.rest.actions.listJobsForWorkflowRun({ owner, repo, run_id: runId, per_page: 100 });
    return data.jobs || [];
  } catch (err) {
    throw mapGithubError(err, 'Workflow jobs');
  }
}

async function listRunArtifacts({ owner, repo, runId }) {
  const octokit = await createClient();
  try {
    const { data } = await octokit.rest.actions.listWorkflowRunArtifacts({ owner, repo, run_id: runId, per_page: 100 });
    return data.artifacts || [];
  } catch (err) {
    if (err.status === 404) return [];
    throw mapGithubError(err, 'Workflow artifacts');
  }
}

async function downloadZip(url) {
  const { token } = await getGithubToken();
  const res = await axios.get(url, {
    headers: headersFor(token || undefined),
    responseType: 'arraybuffer',
    timeout: 60000,
    maxRedirects: 10,
  });
  return readZip(Buffer.from(res.data));
}

/** Download a workflow run log archive. Returns { fileName: text } or null when unavailable. */
async function downloadRunLogs({ owner, repo, runId }) {
  try {
    const entries = await downloadZip(`${API_BASE}/repos/${owner}/${repo}/actions/runs/${runId}/logs`);
    const out = {};
    for (const [name, buf] of Object.entries(entries)) {
      out[name] = buf.toString('utf8');
    }
    return out;
  } catch {
    return null;
  }
}

/** Download an artifact zip. Returns { fileName: Buffer } or null. */
async function downloadArtifact(archiveDownloadUrl) {
  try {
    return await downloadZip(archiveDownloadUrl);
  } catch {
    return null;
  }
}

/** Download an artifact zip as a raw Buffer. Returns null when GitHub cannot provide it. */
async function downloadArtifactBuffer(archiveDownloadUrl) {
  try {
    const { token } = await getGithubToken();
    const res = await axios.get(archiveDownloadUrl, {
      headers: headersFor(token || undefined),
      responseType: 'arraybuffer',
      timeout: 60000,
      maxRedirects: 10,
    });
    return Buffer.from(res.data);
  } catch {
    return null;
  }
}

module.exports = {
  DEVFLOW_WORKFLOW_MARKER,
  parseRepoUrl,
  mapGithubError,
  getAuthenticatedUser,
  getRepository,
  listBranches,
  getLatestCommit,
  getTree,
  getFileContent,
  listDirectory,
  listWorkflows,
  inspectDevflowWorkflow,
  detectDevflowWorkflow,
  triggerWorkflowDispatch,
  listRepoSecretNames,
  createOrUpdateFileContents,
  listWorkflowRuns,
  getWorkflowRun,
  rerunWorkflowRun,
  listRunJobs,
  listRunArtifacts,
  downloadRunLogs,
  downloadArtifact,
  downloadArtifactBuffer,
};

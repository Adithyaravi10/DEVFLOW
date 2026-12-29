/**
 * GitHub Actions workflow helpers (pure functions, no network or database).
 *
 * DevFlow recognizes:
 *  - .github/workflows/devflow.yml and .github/workflows/devflow.yaml (manually added)
 *  - .github/workflows/devflow-pipeline.yml/.yaml (generated from the DevFlow template)
 *  - any workflow file that contains the "devflow-pipeline" marker comment
 *
 * A recognized workflow is valid only when it declares the workflow_dispatch trigger.
 */

const DEVFLOW_WORKFLOW_MARKER = 'devflow-pipeline';
const WORKFLOW_PATH_RE = /^\.github\/workflows\/[^/]+\.ya?ml$/i;
const DEVFLOW_PATH_RE = /^\.github\/workflows\/devflow(?:-pipeline)?\.ya?ml$/i;
const DEVFLOW_PRIORITY = [
  '.github/workflows/devflow.yml',
  '.github/workflows/devflow.yaml',
  '.github/workflows/devflow-pipeline.yml',
  '.github/workflows/devflow-pipeline.yaml',
];

function normalizePath(filePath) {
  return String(filePath || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
}

/** GitHub accepts the workflow file name (for example "devflow.yml") as workflow_id. */
function workflowFileName(filePath) {
  return normalizePath(filePath).split('/').pop() || '';
}

function isWorkflowPath(filePath) {
  return WORKFLOW_PATH_RE.test(normalizePath(filePath));
}

function isDevflowWorkflowPath(filePath) {
  return DEVFLOW_PATH_RE.test(normalizePath(filePath));
}

function hasDevflowMarker(content) {
  return String(content || '').includes(DEVFLOW_WORKFLOW_MARKER);
}

function toText(content) {
  return String(content || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
}

/** Remove a YAML comment that is not inside quotes. */
function stripYamlComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}

function unquote(value) {
  return String(value || '').trim().replace(/^(['"])(.*)\1$/, '$2').trim();
}

/** Parse a top-level scalar key such as the workflow name. */
function parseWorkflowName(content) {
  const lines = toText(content).split('\n');
  for (const raw of lines) {
    if (/^\s/.test(raw)) continue;
    const line = stripYamlComment(raw).trimEnd();
    if (!line) continue;
    const m = line.match(/^(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_.-]+))\s*:\s*(.*)$/);
    if (!m) continue;
    const key = (m[1] || m[2] || m[3] || '').trim();
    if (key === 'name') {
      const value = unquote(m[4]);
      if (value) return value;
    }
  }
  return null;
}

function inlineTriggers(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  if (text.startsWith('[') && text.endsWith(']')) {
    return text
      .slice(1, -1)
      .split(',')
      .map((item) => unquote(item))
      .filter(Boolean);
  }
  if (text.startsWith('{') && text.endsWith('}')) {
    return null; // handled as a flow mapping below
  }
  return [unquote(text)];
}

/** True when the YAML declares workflow_dispatch under the top-level "on" key. */
function supportsWorkflowDispatch(content) {
  const lines = toText(content).split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    if (/^\s/.test(raw)) continue; // only a top-level key can be "on"
    const line = stripYamlComment(raw).trimEnd();
    if (!line) continue;
    const m = line.match(/^(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_.-]+))\s*:\s*(.*)$/);
    if (!m) continue;
    const key = (m[1] || m[2] || m[3] || '').trim();
    if (key !== 'on') continue;

    const value = (m[4] || '').trim();
    if (value) {
      if (value.startsWith('{') && value.endsWith('}')) {
        if (/(?:^|[{,])\s*(?:"workflow_dispatch"|'workflow_dispatch'|workflow_dispatch)\s*:/.test(value)) {
          return true;
        }
        return false;
      }
      const triggers = inlineTriggers(value);
      return Boolean(triggers && triggers.includes('workflow_dispatch'));
    }

    // Block form: look at the indented lines that follow until the next top-level key.
    for (let j = i + 1; j < lines.length; j += 1) {
      const nextRaw = lines[j];
      const next = stripYamlComment(nextRaw).trimEnd();
      if (!next.trim()) continue;
      if (!/^\s/.test(nextRaw)) break;
      if (/^\s+(?:"workflow_dispatch"|'workflow_dispatch'|workflow_dispatch)\s*:/.test(next)) return true;
      if (/^\s*-\s*(?:"workflow_dispatch"|'workflow_dispatch'|workflow_dispatch)\s*$/.test(next)) return true;
    }
    return false;
  }
  return false;
}

function workflowPriority(filePath) {
  const lower = normalizePath(filePath).toLowerCase();
  const index = DEVFLOW_PRIORITY.indexOf(lower);
  if (index !== -1) return index;
  return isDevflowWorkflowPath(filePath) ? DEVFLOW_PRIORITY.length : DEVFLOW_PRIORITY.length + 1;
}

/**
 * Pick a valid DevFlow workflow from workflow files on one branch.
 * files: [{ path, content }]
 * Returns { workflow, problem }. workflow is null when nothing valid exists.
 * problem explains why a recognized DevFlow workflow file was rejected.
 */
function selectDevflowWorkflow(files = []) {
  const entries = (files || [])
    .filter((file) => file && isWorkflowPath(file.path))
    .map((file) => ({ path: normalizePath(file.path), content: String(file.content || '') }))
    .sort((a, b) => workflowPriority(a.path) - workflowPriority(b.path) || a.path.localeCompare(b.path));

  let problem = null;
  for (const entry of entries) {
    const byPath = isDevflowWorkflowPath(entry.path);
    const byMarker = hasDevflowMarker(entry.content);
    if (!byPath && !byMarker) continue;

    if (!supportsWorkflowDispatch(entry.content)) {
      if (!problem) {
        problem = `Workflow file ${entry.path} does not define the workflow_dispatch trigger.`;
      }
      continue;
    }

    const fileName = workflowFileName(entry.path);
    return {
      workflow: {
        file: entry.path,
        fileName,
        path: entry.path,
        name: parseWorkflowName(entry.content) || fileName.replace(/\.ya?ml$/i, ''),
        workflowId: null,
        hasWorkflowDispatch: true,
        source: byPath ? 'filename' : 'marker',
      },
      problem: null,
    };
  }
  return { workflow: null, problem };
}

module.exports = {
  DEVFLOW_WORKFLOW_MARKER,
  normalizePath,
  workflowFileName,
  isWorkflowPath,
  isDevflowWorkflowPath,
  hasDevflowMarker,
  supportsWorkflowDispatch,
  parseWorkflowName,
  selectDevflowWorkflow,
};

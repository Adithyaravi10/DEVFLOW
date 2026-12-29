const axios = require('axios');
const { AppError } = require('../utils/errors');
const settingsService = require('./settingsService');

const API_BASE = 'https://api.groq.com/openai/v1';
const TIMEOUT = 45000;
const MAX_INPUT_CHARS = 16000;
const MAX_RESPONSE_TOKENS = 1200;

const SYSTEM_PROMPT =
  'You are DevFlow AI, a concise DevOps assistant inside the DevFlow dashboard. ' +
  'Explain CI/CD failures, Docker builds and deployments clearly. ' +
  'Give short, practical steps. If the data is not enough to be sure, say what to check next. ' +
  'Never ask for or repeat secrets.';

const SECRET_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bgsk_[A-Za-z0-9]{20,}\b/g,
  /\bdckr_pat_[A-Za-z0-9_-]{10,}\b/g,
  /\bsqu_[a-fA-F0-9]{20,}\b/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
];

/** Remove obvious secrets from text before it is sent to Groq or returned in an error. */
function redactSecrets(input) {
  let text = String(input || '');
  for (const pattern of SECRET_PATTERNS) text = text.replace(pattern, '[REDACTED]');
  text = text.replace(/(authorization\s*[:=]\s*bearer\s+)[^\s"']+/gi, '$1[REDACTED]');
  text = text.replace(
    /((?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key)\s*[:=]\s*["']?)[^\s"',;]+/gi,
    (_match, prefix) => `${prefix}[REDACTED]`
  );
  return text;
}

/** Keep the start and the end of long text, because build logs put the error at the end. */
function limitText(input, max = MAX_INPUT_CHARS) {
  const text = String(input || '');
  if (text.length <= max) return text;
  const head = Math.min(4000, Math.floor(max * 0.3));
  const tail = max - head - 60;
  return `${text.slice(0, head)}\n...[truncated]...\n${text.slice(text.length - tail)}`;
}

function mapGroqError(err, model) {
  if (err instanceof AppError) return err;
  const status = err.response && err.response.status;
  const data = (err.response && err.response.data) || {};
  const message = (data.error && data.error.message) || '';
  const code = (data.error && data.error.code) || '';
  if (err.code === 'ECONNABORTED') return new AppError(504, 'Groq did not respond in time. Try again.');
  if (status === 401) return new AppError(401, 'Groq rejected the API key. Check the key on the Settings page.');
  if (status === 403) return new AppError(403, 'Groq refused the request for this API key.');
  if (status === 429) return new AppError(429, 'Groq rate limit reached. Wait a moment and try again.');
  if (code === 'model_decommissioned' || /does not exist|decommissioned|not found/i.test(message) && /model/i.test(message)) {
    return new AppError(400, `Groq model "${model || 'selected'}" is not available. Choose another model on the Settings page.`);
  }
  if (status === 400) return new AppError(400, `Groq rejected the request: ${redactSecrets(message || 'invalid request')}`);
  return new AppError(502, `Groq API error${status ? ` (HTTP ${status})` : ''}: ${redactSecrets(message || err.message || 'request failed')}`);
}

async function resolveKey(apiKeyOverride) {
  if (apiKeyOverride) return apiKeyOverride;
  const cfg = await settingsService.getGroqConfig();
  if (!cfg.apiKey) throw new AppError(400, 'Groq is not configured. Add a Groq API key on the Settings page.');
  return cfg.apiKey;
}

async function resolveModel(modelOverride) {
  if (modelOverride) return modelOverride;
  const cfg = await settingsService.getGroqConfig();
  return cfg.model || settingsService.DEFAULT_GROQ_MODEL;
}

/** Check the Groq API key (and model) against the real Groq API. */
async function verifyConnection({ apiKey, model } = {}) {
  const key = await resolveKey(apiKey);
  const wantedModel = await resolveModel(model);
  let res;
  try {
    res = await axios.get(`${API_BASE}/models`, {
      headers: { Authorization: `Bearer ${key}` },
      timeout: 15000,
      maxContentLength: 512 * 1024,
    });
  } catch (err) {
    throw mapGroqError(err, wantedModel);
  }
  const models = (Array.isArray(res.data && res.data.data) ? res.data.data : [])
    .map((m) => m && m.id)
    .filter(Boolean);
  return {
    connected: true,
    model: wantedModel,
    modelAvailable: models.includes(wantedModel),
    models: models.slice(0, 40),
  };
}

async function completion({ messages, model, apiKey, maxTokens = MAX_RESPONSE_TOKENS }) {
  const key = await resolveKey(apiKey);
  const usedModel = model || (await resolveModel());
  let res;
  try {
    res = await axios.post(
      `${API_BASE}/chat/completions`,
      {
        model: usedModel,
        messages,
        max_tokens: Math.min(maxTokens, MAX_RESPONSE_TOKENS),
        temperature: 0.2,
      },
      {
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        timeout: TIMEOUT,
        maxContentLength: 1024 * 1024,
        maxBodyLength: 1024 * 1024,
      }
    );
  } catch (err) {
    throw mapGroqError(err, usedModel);
  }
  const choice = res.data && Array.isArray(res.data.choices) ? res.data.choices[0] : null;
  const reply = (choice && choice.message && choice.message.content) || '';
  if (!reply.trim()) throw new AppError(502, 'Groq returned an empty response. Try again.');
  return {
    reply: reply.trim(),
    model: (res.data && res.data.model) || usedModel,
    usage: (res.data && res.data.usage) || null,
    finishReason: (choice && choice.finish_reason) || null,
  };
}

/** General AI assistant chat. History is kept by the browser for the current session only. */
async function chat({ message, history = [], model } = {}) {
  const text = String(message || '').trim();
  if (!text) throw new AppError(400, 'Enter a message for the AI assistant.');
  const safeHistory = (Array.isArray(history) ? history : [])
    .filter((m) => m && ['user', 'assistant'].includes(m.role) && String(m.content || '').trim())
    .slice(-12)
    .map((m) => ({ role: m.role, content: limitText(redactSecrets(m.content), 4000) }));
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    ...safeHistory,
    { role: 'user', content: limitText(redactSecrets(text), 4000) },
  ];
  return completion({ messages, model });
}

function buildPipelineSummary(pipeline) {
  const lines = [];
  lines.push(`Repository: ${pipeline.repository_full_name || pipeline.repository_name || 'unknown'}`);
  lines.push(`Branch: ${pipeline.branch || 'unknown'}`);
  lines.push(`Run: #${pipeline.run_number || pipeline.id} (attempt ${pipeline.run_attempt || 1})`);
  lines.push(`Commit: ${String(pipeline.commit_sha || 'unknown').slice(0, 12)} ${pipeline.commit_message ? `- ${String(pipeline.commit_message).split(/\r?\n/)[0]}` : ''}`);
  lines.push(`Status: ${pipeline.status || 'unknown'}${pipeline.conclusion ? ` / ${pipeline.conclusion}` : ''}`);
  if (pipeline.failure_reason) lines.push(`Failure reason: ${pipeline.failure_reason}`);
  if (pipeline.html_url) lines.push(`Workflow URL: ${pipeline.html_url}`);
  const stages = Array.isArray(pipeline.stages) ? pipeline.stages : [];
  if (stages.length > 0) {
    lines.push('', 'Stages:');
    for (const stage of stages) {
      lines.push(`- ${stage.display_name || stage.stage_key}: ${stage.status}${stage.conclusion ? ` / ${stage.conclusion}` : ''}${stage.duration_ms ? ` (${Math.round(stage.duration_ms / 1000)}s)` : ''}`);
      if (stage.log_excerpt) {
        lines.push(`  Log excerpt:\n${limitText(redactSecrets(stage.log_excerpt), 2500)}`);
      }
      const steps = Array.isArray(stage.steps) ? stage.steps : [];
      const failedSteps = steps.filter((s) => s && ['failure', 'timed_out', 'cancelled'].includes(String(s.conclusion || '').toLowerCase()));
      if (failedSteps.length > 0) {
        lines.push(`  Failed steps: ${failedSteps.map((s) => s.name).join(', ')}`);
      }
    }
  }
  const images = Array.isArray(pipeline.images) ? pipeline.images : [];
  if (images.length > 0) {
    lines.push('', 'Docker images:');
    for (const img of images) {
      lines.push(`- ${img.full_name || img.image_name}: build ${img.build_status || 'unknown'}, push ${img.push_status || 'unknown'}${img.logs ? `\n  Build log:\n${limitText(redactSecrets(img.logs), 1500)}` : ''}`);
    }
  }
  return limitText(redactSecrets(lines.join('\n')), MAX_INPUT_CHARS);
}

/** Explain why a pipeline run failed (or summarize its result) with real run data. */
async function explainPipelineFailure(pipeline) {
  if (!pipeline) throw new AppError(404, 'Pipeline run not found');
  const summary = buildPipelineSummary(pipeline);
  const isFailure = ['failure', 'timed_out', 'startup_failure'].includes(String(pipeline.conclusion || '').toLowerCase());
  const userPrompt = isFailure
    ? `Explain why this DevFlow pipeline failed. Give the likely root cause, the failing stage or step, and concrete fix steps.\n\n${summary}`
    : `Summarize this DevFlow pipeline run and point out any risks or next steps.\n\n${summary}`;
  const result = await completion({
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userPrompt },
    ],
  });
  return { explanation: result.reply, model: result.model, usage: result.usage };
}

/** Analyze build or deployment logs. Secrets are redacted before the text leaves DevFlow. */
async function analyzeLogs({ logs, question, source } = {}) {
  const raw = String(logs || '').trim();
  if (!raw) throw new AppError(400, 'Provide log text to analyze.');
  const cleaned = limitText(redactSecrets(raw), MAX_INPUT_CHARS);
  const userPrompt = [
    source ? `Log source: ${redactSecrets(String(source)).slice(0, 120)}` : null,
    question ? `Question: ${redactSecrets(String(question)).slice(0, 1000)}` : 'Analyze these build or deployment logs. Find errors, explain the cause, and give fix steps.',
    '',
    'Logs:',
    cleaned,
  ]
    .filter(Boolean)
    .join('\n');
  const result = await completion({
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userPrompt },
    ],
  });
  return { analysis: result.reply, model: result.model, usage: result.usage, truncated: raw.length > MAX_INPUT_CHARS };
}

module.exports = {
  API_BASE,
  DEFAULT_MODEL: settingsService.DEFAULT_GROQ_MODEL,
  redactSecrets,
  limitText,
  mapGroqError,
  verifyConnection,
  chat,
  analyzeLogs,
  explainPipelineFailure,
};

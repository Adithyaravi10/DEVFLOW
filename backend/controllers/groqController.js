const groqService = require('../services/groqService');
const pipelineService = require('../services/pipelineService');

/** POST /api/groq/chat – session-only AI assistant chat. */
async function chat(req, res) {
  const result = await groqService.chat({
    message: req.body.message,
    history: req.body.history || [],
    model: req.body.model,
  });
  res.json({ reply: result.reply, model: result.model, usage: result.usage, finishReason: result.finishReason });
}

/** POST /api/groq/analyze-pipeline/:id – explain a real pipeline run from stored data. */
async function explainPipeline(req, res) {
  const id = Number(res.locals.params.id);
  const pipeline = await pipelineService.getRunWithDetails(id);
  const result = await groqService.explainPipelineFailure(pipeline);
  res.json({ runId: id, explanation: result.explanation, model: result.model, usage: result.usage });
}

/** POST /api/groq/analyze-logs – analyze build or deployment log text. */
async function analyzeLogs(req, res) {
  const result = await groqService.analyzeLogs(req.body);
  res.json({
    analysis: result.analysis,
    model: result.model,
    usage: result.usage,
    truncated: result.truncated,
  });
}

module.exports = { chat, explainPipeline, analyzeLogs };

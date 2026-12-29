import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Bot, Eraser, FileText, GitBranch, Loader2, Send, Sparkles, User } from 'lucide-react';
import { useApi } from '../hooks/useApi';
import { post } from '../services/api';
import { Button, Card, EmptyState, ErrorBanner, Field, IconTile, InfoNote, LoadingBlock, PageHead, SectionHeader } from '../components/ui';
import { cx, firstLine, runStatus, timeAgo } from '../lib/format';

function Message({ role, content }) {
  const isUser = role === 'user';
  return (
    <div className={cx('flex gap-3', isUser ? 'justify-end' : 'justify-start')}>
      {!isUser ? (
        <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-ink text-mint">
          <Bot className="h-4 w-4" />
        </span>
      ) : null}
      <div
        className={cx(
          'max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-4 py-3 text-xs leading-relaxed',
          isUser ? 'bg-brand-500 text-white' : 'border border-line bg-paper-warm text-ink'
        )}
      >
        {content}
      </div>
      {isUser ? (
        <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-line bg-white text-ink">
          <User className="h-4 w-4" />
        </span>
      ) : null}
    </div>
  );
}

export default function Assistant() {
  const { data: statusData, loading: statusLoading, error: statusError, reload: reloadStatus } = useApi('/integrations/status');
  const { data: pipelineData } = useApi('/pipelines?limit=25');
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [actionError, setActionError] = useState(null);

  const [pipelineId, setPipelineId] = useState('');
  const [pipelineBusy, setPipelineBusy] = useState(false);
  const [pipelineResult, setPipelineResult] = useState(null);

  const [logText, setLogText] = useState('');
  const [logQuestion, setLogQuestion] = useState('');
  const [logBusy, setLogBusy] = useState(false);
  const [logResult, setLogResult] = useState(null);

  const configured = statusData?.integrations?.groq?.configured;
  const model = statusData?.integrations?.groq?.model;
  const pipelines = pipelineData?.pipelines || [];

  const send = async (e) => {
    e.preventDefault();
    const text = input.trim();
    if (!text || sending) return;
    setActionError(null);
    setSending(true);
    const history = messages.map((m) => ({ role: m.role, content: m.content }));
    setMessages((prev) => [...prev, { role: 'user', content: text }]);
    setInput('');
    try {
      const res = await post('/groq/chat', { message: text, history }, { timeout: 90000 });
      setMessages((prev) => [...prev, { role: 'assistant', content: res.reply, model: res.model }]);
    } catch (err) {
      setMessages((prev) => [...prev, { role: 'assistant', content: err?.response?.data?.error?.message || 'The AI assistant could not answer. Check the Groq settings and try again.', error: true }]);
    } finally {
      setSending(false);
    }
  };

  const clearChat = () => {
    if (sending) return;
    setMessages([]);
    setActionError(null);
  };

  const analyzePipeline = async () => {
    if (!pipelineId || pipelineBusy) return;
    setPipelineBusy(true);
    setActionError(null);
    setPipelineResult(null);
    try {
      const res = await post(`/groq/analyze-pipeline/${pipelineId}`, {}, { timeout: 90000 });
      setPipelineResult(res);
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not analyze this pipeline run.');
    } finally {
      setPipelineBusy(false);
    }
  };

  const analyzeLogs = async (e) => {
    e.preventDefault();
    const logs = logText.trim();
    if (!logs || logBusy) return;
    setLogBusy(true);
    setActionError(null);
    setLogResult(null);
    try {
      const res = await post('/groq/analyze-logs', { logs, question: logQuestion.trim() || undefined }, { timeout: 90000 });
      setLogResult(res);
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not analyze these logs.');
    } finally {
      setLogBusy(false);
    }
  };

  if (statusLoading && !statusData) return <Card><LoadingBlock label="Loading AI assistant…" /></Card>;
  if (statusError && !statusData) return <ErrorBanner message={statusError} onRetry={reloadStatus} />;

  return (
    <div>
      <PageHead
        eyebrow="Groq AI"
        title="AI Assistant"
        subtitle="Ask about pipelines, failures and logs. Requests go through the DevFlow backend, and obvious secrets are removed from logs before they are sent to Groq."
        actions={
          configured ? (
            <Button variant="soft" icon={Eraser} onClick={clearChat} disabled={sending || messages.length === 0}>
              Clear chat
            </Button>
          ) : null
        }
      />

      {actionError ? <ErrorBanner message={actionError} className="mb-5" /> : null}

      {!configured ? (
        <Card className="mb-5">
          <EmptyState
            icon={Sparkles}
            title="Groq is not configured"
            text="Add a Groq API key on the Settings page to use the AI assistant, explain pipeline failures and analyze logs."
            action={<Link to="/settings"><Button variant="dark">Open Settings</Button></Link>}
          />
        </Card>
      ) : (
        <>
          <InfoNote className="mb-5">
            Groq model: <b>{model}</b>. Chat history stays in this browser tab only and is cleared on refresh.
          </InfoNote>

          <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1.2fr_1fr]">
            <Card className="flex min-h-[420px] flex-col">
              <SectionHeader
                title="Chat"
                subtitle="Ask a DevOps question or paste an error message"
                action={<IconTile icon={Sparkles} tone="brand" size="sm" />}
              />
              <div className="thin-scroll flex-1 space-y-3 overflow-y-auto rounded-2xl bg-lav-50 p-4">
                {messages.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center gap-2 py-8 text-center">
                    <Bot className="h-6 w-6 text-lav-400" />
                    <p className="text-xs font-semibold text-ink">Start a conversation</p>
                    <p className="max-w-xs text-[11px] leading-relaxed text-muted">
                      Example: &quot;My Docker build fails on the npm ci step. What should I check?&quot;
                    </p>
                  </div>
                ) : (
                  messages.map((m, i) => <Message key={i} role={m.role} content={m.content} />)
                )}
                {sending ? (
                  <div className="flex items-center gap-2 pl-1 font-mono text-[10px] uppercase tracking-[0.1em] text-muted">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /> Groq is thinking…
                  </div>
                ) : null}
              </div>
              <form onSubmit={send} className="mt-3 flex items-end gap-2">
                <textarea
                  className="input min-h-[46px] flex-1 resize-y"
                  rows={1}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="Ask the AI assistant…"
                  maxLength={4000}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      send(e);
                    }
                  }}
                />
                <Button type="submit" variant="dark" icon={sending ? Loader2 : Send} disabled={sending || !input.trim()}>
                  {sending ? 'Sending…' : 'Send'}
                </Button>
              </form>
            </Card>

            <div className="flex flex-col gap-5">
              <Card>
                <SectionHeader
                  title="Explain a pipeline run"
                  subtitle="Uses the real status, stages and log excerpts stored by DevFlow"
                  action={<IconTile icon={GitBranch} tone="lav" size="sm" />}
                />
                <Field label="Pipeline run">
                  <select className="input" value={pipelineId} onChange={(e) => setPipelineId(e.target.value)}>
                    <option value="">Select a pipeline run…</option>
                    {pipelines.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.repository_name} #{p.run_number || p.id} · {runStatus(p)} · attempt {p.run_attempt || 1}
                      </option>
                    ))}
                  </select>
                </Field>
                {pipelineId ? (
                  <p className="mt-2 text-[11px] text-muted">
                    {(() => {
                      const p = pipelines.find((x) => String(x.id) === String(pipelineId));
                      return p ? `${p.branch || '—'} · ${firstLine(p.commit_message, 60) || 'No commit message'} · ${timeAgo(p.created_at)}` : '';
                    })()}
                  </p>
                ) : null}
                <div className="mt-3">
                  <Button variant="dark" icon={pipelineBusy ? Loader2 : Sparkles} onClick={analyzePipeline} disabled={pipelineBusy || !pipelineId}>
                    {pipelineBusy ? 'Analyzing…' : 'Explain this run'}
                  </Button>
                </div>
                {pipelineResult ? (
                  <div className="mt-4 rounded-2xl border border-line bg-paper-warm p-4">
                    <p className="overline-label mb-2 text-muted">AI explanation · {pipelineResult.model}</p>
                    <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-ink">{pipelineResult.explanation}</p>
                  </div>
                ) : null}
              </Card>

              <Card>
                <SectionHeader
                  title="Analyze logs"
                  subtitle="Paste a build or deployment log. Secrets are redacted before sending."
                  action={<IconTile icon={FileText} tone="lav" size="sm" />}
                />
                <form onSubmit={analyzeLogs} className="space-y-3">
                  <Field label="Log text">
                    <textarea
                      className="input min-h-[120px] resize-y font-mono text-[11px]"
                      value={logText}
                      onChange={(e) => setLogText(e.target.value)}
                      placeholder="Paste build or deployment log lines here…"
                      maxLength={60000}
                    />
                  </Field>
                  <Field label="Question (optional)">
                    <input className="input" value={logQuestion} onChange={(e) => setLogQuestion(e.target.value)} placeholder="Why did this step fail?" maxLength={1000} />
                  </Field>
                  <Button type="submit" variant="dark" icon={logBusy ? Loader2 : Sparkles} disabled={logBusy || !logText.trim()}>
                    {logBusy ? 'Analyzing…' : 'Analyze logs'}
                  </Button>
                </form>
                {logResult ? (
                  <div className="mt-4 rounded-2xl border border-line bg-paper-warm p-4">
                    <p className="overline-label mb-2 text-muted">AI analysis · {logResult.model}</p>
                    <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-ink">{logResult.analysis}</p>
                    {logResult.truncated ? <p className="mt-2 text-[10px] text-muted">The log was long, so DevFlow sent the start and the end of it.</p> : null}
                  </div>
                ) : null}
              </Card>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

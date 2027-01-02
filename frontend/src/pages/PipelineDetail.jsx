import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Clock,
  CloudUpload,
  Download,
  ExternalLink,
  FileBox,
  GitBranch,
  GitCommitHorizontal,
  Loader2,
  Package,
  RefreshCw,
  RotateCcw,
  Rocket,
  Terminal,
  User,
} from 'lucide-react';
import { useApi } from '../hooks/useApi';
import { useSocketEvent } from '../hooks/useSocket';
import { useAuth } from '../auth/AuthContext';
import { api, post } from '../services/api';
import { Badge, Button, Card, EmptyState, ErrorBanner, IconTile, InfoNote, LoadingBlock, MetaRow, SectionHeader, StatusPill, StepsStatusIcon } from '../components/ui';
import { firstLine, fmtBytes, fmtDate, fmtDuration, runStatus, shortSha, timeAgo, TONE_CLASSES } from '../lib/format';

function StageCard({ stage, index }) {
  const [openLogs, setOpenLogs] = useState(false);
  const [openSteps, setOpenSteps] = useState(true);
  const meta = runStatus(stage);
  const tone = meta === 'success' ? 'ok' : ['failure', 'timed_out'].includes(meta) ? 'bad' : 'lav';
  const steps = stage.steps || [];
  return (
    <div className="rounded-xl border border-line bg-white p-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg font-mono text-[11px] font-medium ${TONE_CLASSES[tone === 'ok' ? 'success' : tone === 'bad' ? 'danger' : 'neutral']}`}>
          {String(index + 1).padStart(2, '0')}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-ink">{stage.display_name}</p>
          <p className="mt-0.5 text-[11px] text-muted">
            {stage.started_at ? fmtDate(stage.started_at) : 'Not started'}
            {stage.duration_ms !== null && stage.duration_ms !== undefined ? ` · ${fmtDuration(stage.duration_ms)}` : ''}
          </p>
        </div>
        <StatusPill status={meta} pulse={stage.status === 'in_progress' || stage.status === 'queued'} />
      </div>

      {steps.length > 0 ? (
        <div className="mt-3">
          <button type="button" onClick={() => setOpenSteps((v) => !v)} className="inline-flex items-center gap-1.5 text-[11px] font-bold text-brand-600">
            {openSteps ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            {steps.length} step{steps.length === 1 ? '' : 's'}
          </button>
          {openSteps ? (
            <ul className="mt-2 space-y-1.5 rounded-lg bg-paper-warm p-3">
              {steps.map((s) => (
                <li key={`${s.number}-${s.name}`} className="flex items-start gap-2.5 text-xs">
                  <span className="mt-0.5"><StepsStatusIcon status={s.conclusion || s.status} /></span>
                  <span className="min-w-0 flex-1 font-semibold text-ink-soft">{s.name}</span>
                  <span className="shrink-0 text-[10px] text-muted">
                    {s.completedAt && s.startedAt ? fmtDuration(new Date(s.completedAt) - new Date(s.startedAt)) : s.status}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {stage.log_excerpt ? (
        <div className="mt-3">
          <button type="button" onClick={() => setOpenLogs((v) => !v)} className="inline-flex items-center gap-1.5 text-[11px] font-bold text-brand-600">
            <Terminal className="h-3.5 w-3.5" /> {openLogs ? 'Hide log' : 'Show log'}
          </button>
          {openLogs ? <pre className="code-block mt-2">{stage.log_excerpt}</pre> : null}
        </div>
      ) : null}

      {stage.html_url ? (
        <a href={stage.html_url} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 text-[11px] font-bold text-brand-600 hover:text-brand-700">
          Open on GitHub <ExternalLink className="h-3 w-3" />
        </a>
      ) : null}
    </div>
  );
}

export default function PipelineDetail() {
  const { id } = useParams();
  const { admin } = useAuth();
  const { data, loading, error, reload, setData } = useApi(`/pipelines/${id}`);
  const [busy, setBusy] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [rerunning, setRerunning] = useState(false);
  const [actionError, setActionError] = useState(null);
  const [actionNote, setActionNote] = useState(null);
  const pipeline = data?.pipeline;

  useSocketEvent('pipeline:update', (payload) => {
    if (payload && Number(payload.id) === Number(id)) reload();
  });
  useSocketEvent('pipeline:stages', (payload) => {
    if (payload && Number(payload.pipelineRunId) === Number(id)) reload();
  });
  useSocketEvent('docker:image', (payload) => {
    if (payload && Number(payload.pipeline_run_id) === Number(id)) reload();
  });

  useEffect(() => {
    if (!pipeline) return undefined;
    const images = pipeline.images || [];
    const publishRunning = images.some((img) => img.publish_status === 'pending' || img.publish_status === 'running');
    if (pipeline.status === 'completed' && !publishRunning) return undefined;
    const t = setInterval(reload, 8000);
    return () => clearInterval(t);
  }, [pipeline, reload]);

  const sync = async () => {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    setActionNote(null);
    try {
      const res = await post(`/pipelines/${id}/sync`, {}, { timeout: 120000 });
      const summary = res?.sync || {};
      const syncedPipeline = res?.pipeline || null;
      if (syncedPipeline) setData({ pipeline: syncedPipeline });
      else reload();

      const changes = [];
      if (summary.newRuns) changes.push(`${summary.newRuns} new`);
      if (summary.updatedRuns) changes.push(`${summary.updatedRuns} updated`);
      if (summary.pending && !summary.githubRunId) {
        setActionNote('No matching workflow run is linked yet. Try again in a few seconds.');
      } else if (changes.length > 0) {
        setActionNote(`Synced: ${changes.join(', ')}.`);
      } else {
        setActionNote('This run is up to date.');
      }
      if (Array.isArray(summary.errors) && summary.errors.length > 0) {
        setActionError(`Some other runs could not be synced: ${summary.errors.slice(0, 3).join('; ')}${summary.errors.length > 3 ? ' …' : ''}`);
      }
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || err?.message || 'Could not sync with GitHub Actions.');
    } finally {
      setBusy(false);
    }
  };

  const rerun = async () => {
    if (rerunning || busy) return;
    const confirmed = window.confirm('Rerun all jobs of this workflow on GitHub Actions?');
    if (!confirmed) return;
    setRerunning(true);
    setActionError(null);
    setActionNote(null);
    try {
      const res = await post(`/pipelines/${id}/rerun`, {}, { timeout: 120000 });
      const syncedPipeline = res?.pipeline || null;
      if (syncedPipeline) setData({ pipeline: syncedPipeline });
      else reload();
      const attempt = Number(res?.rerun?.runAttempt || syncedPipeline?.run_attempt) || 1;
      setActionNote(`Rerun started on GitHub Actions · attempt ${attempt}.`);
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || err?.message || 'Could not rerun the workflow on GitHub Actions.');
      reload();
    } finally {
      setRerunning(false);
    }
  };

  const downloadArtifact = async (artifact) => {
    setActionError(null);
    try {
      const res = await api.get(`/pipelines/${id}/artifacts/${artifact.id}/download`, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${artifact.name}.zip`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      let message = 'Could not download the artifact.';
      try {
        const text = err?.response?.data?.text ? await err.response.data.text() : null;
        if (text) message = JSON.parse(text)?.error?.message || message;
      } catch {
        // Keep the generic message.
      }
      setActionError(message);
      reload();
    }
  };

  const publishImages = async () => {
    if (publishing) return;
    setPublishing(true);
    setActionError(null);
    setActionNote(null);
    try {
      const res = await post(`/pipelines/${id}/publish`, {}, { timeout: 20 * 60 * 1000 });
      const result = res.publish;
      if (result?.ok && result.hosted) {
        setActionNote(`Publish started on GitHub Actions${result.workflowRunId ? ` · run #${result.workflowRunId}` : ''}. Status updates automatically.`);
      } else if (result?.ok) {
        setActionNote(`Pushed ${result.images.length} image(s) to Docker Hub.`);
      } else {
        setActionError(`Some images were not pushed: ${(result?.failed || []).join(', ') || 'check the image logs'}.`);
      }
      reload();
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Docker Hub publish failed.');
      reload();
    } finally {
      setPublishing(false);
    }
  };

  if (loading && !pipeline) return <Card><LoadingBlock label="Loading pipeline…" /></Card>;
  if (error && !pipeline) return <ErrorBanner message={error} onRetry={reload} />;
  if (!pipeline) return null;

  const st = runStatus(pipeline);
  const isSuccess = st === 'success';
  const isFailure = ['failure', 'timed_out', 'startup_failure'].includes(st);
  const isCancelled = st === 'cancelled';
  const images = pipeline.images || [];
  const publishActive = images.some(
    (img) =>
      img.build_status === 'building' ||
      img.push_status === 'pushing' ||
      img.publish_status === 'pending' ||
      img.publish_status === 'running'
  );
  const publishBusy = publishing || publishActive;
  const builtCount = images.filter((img) => img.build_status === 'success').length;
  const pushedCount = images.filter((img) => img.push_status === 'pushed').length;
  const publishFailedCount = images.filter((img) => img.publish_status === 'failed').length;
  const allPushed = images.length > 0 && pushedCount === images.length;
  const publishSubtitle = publishBusy
    ? `Publishing · ${pushedCount}/${images.length} pushed`
    : publishFailedCount > 0
      ? `Publish failed · ${publishFailedCount} image(s)`
      : allPushed
        ? `Published to Docker Hub · ${images.length} image(s)`
        : images.length
          ? 'Built by the pipeline. Publish to Docker Hub before deployment.'
          : undefined;

  return (
    <div>
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <Link to="/pipelines" className="mb-3 inline-flex items-center gap-1.5 font-mono text-[10.5px] font-medium uppercase tracking-[0.08em] text-brand-600 hover:text-brand-700">
            <ArrowLeft className="h-3.5 w-3.5" /> All pipelines
          </Link>
          <p className="overline-label text-brand-600">Pipeline run</p>
          <h1 className="font-display mt-2 text-[32px] font-medium leading-[1.05] tracking-[-0.03em] text-ink sm:text-[42px]">
            {pipeline.repository_name} <span className="text-brand-500">#{pipeline.run_number || pipeline.id}</span>
          </h1>
          <p className="mt-2 text-sm text-ink-soft">
            {pipeline.repository_full_name} · <span className="font-mono font-semibold">{pipeline.branch || '—'}</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {admin ? (
            <>
              <Button
                variant="soft"
                icon={rerunning ? Loader2 : RotateCcw}
                onClick={rerun}
                disabled={rerunning || busy || pipeline.status !== 'completed' || !pipeline.github_run_id}
                title={!pipeline.github_run_id ? 'Not linked to GitHub Actions yet' : 'Re-run all jobs on GitHub Actions'}
              >
                {rerunning ? 'Rerunning…' : 'Rerun'}
              </Button>
              <Button variant="soft" icon={busy ? Loader2 : RefreshCw} onClick={sync} disabled={busy || rerunning}>
                {busy ? 'Syncing…' : 'Sync now'}
              </Button>
            </>
          ) : null}
          {pipeline.html_url ? (
            <a href={pipeline.html_url} target="_blank" rel="noreferrer">
              <Button variant="dark" icon={ExternalLink}>Open in GitHub</Button>
            </a>
          ) : null}
        </div>
      </div>

      {actionError ? <ErrorBanner message={actionError} className="mb-5" /> : null}
      {actionNote ? <div role="status" className="mb-5 rounded-xl bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-700">{actionNote}</div> : null}

      <section className="hero-dark mb-5 p-6 sm:p-7">
        <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
          <div className="min-w-0">
            <p className="overline-label text-mint">
              {pipeline.event ? pipeline.event.replace(/_/g, ' ') : 'pipeline'} · {timeAgo(pipeline.created_at)}
            </p>
            <h2 className="font-display mt-3 text-[32px] font-medium leading-[1.05] tracking-[-0.03em] text-white sm:text-[42px]">
              {isSuccess ? 'Pipeline succeeded.' : isFailure ? 'Pipeline failed.' : isCancelled ? 'Pipeline cancelled.' : pipeline.status === 'completed' ? 'Pipeline completed.' : 'Pipeline is running…'}
            </h2>
          </div>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:w-[440px]">
            {[
              ['Started', pipeline.started_at ? fmtDate(pipeline.started_at).split(' · ')[1] : '—'],
              ['Duration', fmtDuration(pipeline.duration_ms)],
              ['Commit', shortSha(pipeline.commit_sha)],
              ['Actor', pipeline.actor || '—'],
            ].map(([label, value]) => (
              <div key={label} className="rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-3">
                <p className="truncate font-display text-[16px] font-medium text-white">{value}</p>
                <p className="mt-1.5 font-mono text-[9px] font-medium uppercase tracking-[0.1em] text-white/45">{label}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {isFailure && pipeline.failure_reason ? (
        <div className="mb-5 rounded-xl border border-rose-200 bg-rose-50 p-4">
          <p className="flex items-center gap-2 text-sm font-bold text-rose-700">
            <AlertTriangle className="h-4 w-4" /> Failure reason
          </p>
          <pre className="mt-2 whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-rose-800">{pipeline.failure_reason}</pre>
        </div>
      ) : null}
      {!pipeline.github_run_id && pipeline.status !== 'completed' ? (
        <InfoNote tone="warn" className="mb-5">
          Waiting for GitHub Actions to report this run. The page updates automatically.
        </InfoNote>
      ) : null}

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1.55fr_1fr]">
        <div className="space-y-4">
          <Card>
            <SectionHeader
              title="Stages"
              action={<StatusPill status={st} pulse={pipeline.status !== 'completed'} />}
            />
            {pipeline.stages?.length ? (
              <div className="space-y-3">
                {pipeline.stages.map((stage, i) => (
                  <StageCard key={stage.id} stage={stage} index={i} />
                ))}
              </div>
            ) : (
              <EmptyState icon={Clock} title="Waiting for stages" />
            )}
          </Card>
        </div>

        <div className="space-y-5">
          <Card>
            <SectionHeader title="Details" />
            <div className="space-y-2.5 rounded-xl bg-lav-50 p-4">
              <MetaRow label="Repository">{pipeline.repository_full_name}</MetaRow>
              <MetaRow label="Branch">{pipeline.branch || '—'}</MetaRow>
              <MetaRow label="Event">{pipeline.event || '—'}</MetaRow>
              <MetaRow label="Result">{pipeline.conclusion || pipeline.status}</MetaRow>
              <MetaRow label="Started">{fmtDate(pipeline.started_at)}</MetaRow>
              <MetaRow label="Finished">{fmtDate(pipeline.completed_at)}</MetaRow>
              <MetaRow label="Duration">{fmtDuration(pipeline.duration_ms)}</MetaRow>
            </div>
            <div className="mt-4 rounded-xl border border-line p-4">
              <p className="flex items-center gap-2 text-xs font-bold text-ink"><GitCommitHorizontal className="h-4 w-4 text-brand-500" /> Commit</p>
              <p className="mt-2 break-words text-xs font-semibold text-ink-soft">{pipeline.commit_message || 'No commit message'}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-muted">
                <span className="rounded-full bg-lav-100 px-2 py-0.5 font-mono font-semibold text-brand-700">{shortSha(pipeline.commit_sha)}</span>
                {pipeline.actor ? <span className="inline-flex items-center gap-1"><User className="h-3 w-3" /> {pipeline.actor}</span> : null}
              </div>
            </div>
          </Card>

          <Card>
            <SectionHeader title="Artifacts" />
            {pipeline.artifacts?.length ? (
              <div className="space-y-2">
                {pipeline.artifacts.map((a) => (
                  <div key={a.id} className="flex items-center gap-3 rounded-xl bg-lav-50 px-3 py-2.5">
                    <IconTile icon={FileBox} tone="lav" size="sm" />
                    <div className="min-w-0 flex-1 leading-tight">
                      <p className="truncate text-xs font-bold text-ink">{a.name}</p>
                      <p className="mt-0.5 text-[11px] text-muted">
                        {fmtBytes(a.size_bytes)} · {fmtDate(a.created_at, false)}{a.expired ? ' · expired' : ''}
                      </p>
                    </div>
                    {admin ? (
                      <button
                        type="button"
                        onClick={() => downloadArtifact(a)}
                        disabled={a.expired}
                        className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-white text-brand-600 transition hover:bg-lav-100 disabled:cursor-not-allowed disabled:opacity-40"
                        title={a.expired ? 'This artifact expired on GitHub' : 'Download artifact'}
                        aria-label={`Download ${a.name}`}
                      >
                        <Download className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : (
              <p className="rounded-xl bg-lav-50 px-4 py-3 text-xs text-muted">No artifacts.</p>
            )}
          </Card>

          <Card>
            <SectionHeader
              title="Docker images"
              subtitle={publishSubtitle}
              action={
                admin && images.length ? (
                  <Button
                    variant="soft"
                    size="sm"
                    icon={publishBusy ? Loader2 : CloudUpload}
                    onClick={publishImages}
                    disabled={publishBusy}
                  >
                    {publishBusy ? `Publishing… (${pushedCount}/${images.length})` : allPushed ? 'Publish again' : 'Publish'}
                  </Button>
                ) : null
              }
            />
            {images.length ? (
              <div className="space-y-2.5">
                {images.map((img) => (
                  <div key={img.id} className="rounded-xl bg-lav-50 p-4">
                    <div className="flex items-center gap-2.5">
                      <IconTile icon={Package} tone="brand" size="sm" />
                      <p className="min-w-0 flex-1 break-all text-xs font-bold text-ink">{img.full_name}</p>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      <Badge tone={img.build_status === 'success' ? 'success' : img.build_status === 'failed' ? 'danger' : 'neutral'}>
                        {img.build_status === 'success' ? 'Build success' : img.build_status === 'failed' ? 'Build failed' : 'Building'}
                      </Badge>
                      <StatusPill status={img.push_status} />
                      {img.publish_status && img.publish_status !== 'not_published' ? (
                        <StatusPill status={img.publish_status} pulse={img.publish_status === 'pending' || img.publish_status === 'running'} />
                      ) : null}
                      {img.registry ? <Badge tone="neutral">{img.registry}</Badge> : null}
                    </div>
                    {img.publish_run_id ? (
                      <p className="mt-2 text-[11px] text-muted">
                        GitHub Actions run #{img.publish_run_id}
                        {img.publish_url ? (
                          <a href={img.publish_url} target="_blank" rel="noreferrer" className="ml-2 inline-flex items-center gap-1 font-semibold text-brand-600 hover:text-brand-700">
                            Open workflow <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : null}
                      </p>
                    ) : null}
                    {img.publish_error ? (
                      <p className="mt-2 rounded-lg bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">{img.publish_error}</p>
                    ) : null}
                    <p className="mt-2 break-all font-mono text-[10px] text-muted">
                      {img.size_bytes ? fmtBytes(img.size_bytes) : '—'}
                      {Array.isArray(img.tags) && img.tags.length > 0 ? ` · tags: ${img.tags.join(', ')}` : ''}
                      {img.digest ? ` · ${img.digest.slice(0, 19)}…` : ''}
                    </p>
                    {admin ? (
                      img.deployable ? (
                        <Link to={`/deployments?imageId=${img.id}`} className="mt-3 inline-block">
                          <Button variant="dark" size="sm" icon={Rocket}>Deploy</Button>
                        </Link>
                      ) : (
                        <div className="mt-3">
                          <Button variant="dark" size="sm" icon={Rocket} disabled title="Not available in the deployment environment">
                            Deploy
                          </Button>
                        </div>
                      )
                    ) : null}
                  </div>
                ))}
              </div>
            ) : (
              <p className="rounded-xl bg-lav-50 px-4 py-3 text-xs text-muted">No Docker image for this run.</p>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CircleDot,
  Clock,
  CloudUpload,
  Code2,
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
  XCircle,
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
    <div className="rounded-2xl border border-line bg-white p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-3">
        <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-[10px] font-mono text-[11px] font-medium ${TONE_CLASSES[tone === 'ok' ? 'success' : tone === 'bad' ? 'danger' : 'neutral']}`}>
          {String(index + 1).padStart(2, '0')}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-ink">{stage.display_name}</p>
          <p className="mt-0.5 text-[11px] text-muted">
            {stage.started_at ? fmtDate(stage.started_at) : 'Not started'}
            {stage.duration_ms !== null && stage.duration_ms !== undefined ? ` · ${fmtDuration(stage.duration_ms)}` : ''}
            {stage.stage_key ? ` · ${stage.stage_key}` : ''}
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
            <ul className="mt-2 space-y-1.5 rounded-xl bg-paper-warm p-3">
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
            <Terminal className="h-3.5 w-3.5" /> {openLogs ? 'Hide log output' : 'Show log output'}
          </button>
          {openLogs ? <pre className="code-block mt-2">{stage.log_excerpt}</pre> : null}
        </div>
      ) : null}

      {stage.html_url ? (
        <a href={stage.html_url} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 text-[11px] font-bold text-brand-600 hover:text-brand-700">
          Open stage on GitHub <ExternalLink className="h-3 w-3" />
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

  // Poll while the run is still active as a fallback for live updates.
  useEffect(() => {
    if (!pipeline || pipeline.status === 'completed') return undefined;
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
      if (summary.newRuns) changes.push(`${summary.newRuns} new run${summary.newRuns === 1 ? '' : 's'} imported`);
      if (summary.updatedRuns) changes.push(`${summary.updatedRuns} run${summary.updatedRuns === 1 ? '' : 's'} updated`);
      const attemptNumber = syncedPipeline?.run_attempt || summary.runAttempt || 1;
      const attempt = attemptNumber > 1 ? ` · attempt ${attemptNumber}` : '';
      const state = syncedPipeline?.status === 'completed'
        ? (syncedPipeline.conclusion || 'completed')
        : (syncedPipeline?.status || summary.status || 'updated');

      if (summary.pending && !summary.githubRunId) {
        setActionNote(`Sync checked GitHub Actions. No matching workflow run is linked yet${summary.total ? ` (${summary.total} recent run${summary.total === 1 ? '' : 's'} checked)` : ''}. Try again in a few seconds.`);
      } else if (changes.length > 0) {
        setActionNote(`Synced with GitHub Actions: ${changes.join(', ')}. This run is ${state}${attempt}. Logs, artifacts and images are refreshed.`);
      } else {
        setActionNote(`Sync complete. This run is already up to date (${state}${attempt}).`);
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
    const confirmed = window.confirm('Rerun all jobs of this workflow on GitHub Actions? This starts a new run attempt and refreshes stages, logs, artifacts and Docker images.');
    if (!confirmed) return;
    setRerunning(true);
    setActionError(null);
    setActionNote(null);
    try {
      const res = await post(`/pipelines/${id}/rerun`, {}, { timeout: 120000 });
      const syncedPipeline = res?.pipeline || null;
      if (syncedPipeline) setData({ pipeline: syncedPipeline });
      else reload();
      const before = Number(res?.rerun?.attemptBefore) || 1;
      const attempt = Number(res?.rerun?.runAttempt || syncedPipeline?.run_attempt) || before + 1;
      const state = syncedPipeline?.status === 'completed'
        ? (syncedPipeline.conclusion || 'completed')
        : (syncedPipeline?.status || res?.rerun?.status || 'queued');
      setActionNote(`Rerun started on GitHub Actions · attempt ${attempt}. DevFlow synced this run. It is ${state}. Stages, logs, artifacts and images update automatically.`);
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
      if (result?.ok) {
        setActionNote(`Pushed ${result.images.length} image(s) to Docker Hub with tags ${result.tags.join(' and ')}.`);
      } else {
        setActionError(`Some images were not pushed to Docker Hub: ${(result?.failed || []).join(', ') || 'check the image logs'}.`);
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
  const stageTone = isSuccess ? 'ok' : isFailure ? 'bad' : 'brand';
  const stages = pipeline.stages || [];
  const ranDockerStage = stages.some((s) => s.stage_key === 'docker' || /(^|-)docker/.test(s.stage_key || ''));
  const images = pipeline.images || [];
  const hasImages = images.length > 0;
  const publishActive = images.some((img) => img.build_status === 'building' || img.push_status === 'pushing');
  const publishBusy = publishing || publishActive;
  const builtCount = images.filter((img) => img.build_status === 'success').length;
  const pushedCount = images.filter((img) => img.push_status === 'pushed').length;
  const allPushed = hasImages && pushedCount === images.length;
  const anyPublishFailed = images.some((img) => img.build_status === 'failed' || img.push_status === 'failed');
  const publishSubtitle = publishBusy
    ? `Publishing in progress · ${builtCount} of ${images.length} built · ${pushedCount} of ${images.length} pushed to Docker Hub`
    : allPushed
      ? `Published to Docker Hub · ${images.length} image(s) with commit SHA and latest tags`
      : anyPublishFailed
        ? 'The last publish did not complete. Check the image logs, then publish again.'
        : 'Built by the pipeline. Publish to Docker Hub before deployment.';
  const summary = pipeline.summary
    || (isSuccess
      ? 'All executed stages passed.'
      : isFailure
        ? 'The workflow failed. Read the failure reason and stage logs below.'
        : 'DevFlow syncs with GitHub Actions every few seconds. Stage progress updates live.');

  return (
    <div>
      <div className="mb-5 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <Link to="/pipelines" className="mb-3 inline-flex items-center gap-1.5 font-mono text-[10.5px] font-medium uppercase tracking-[0.08em] text-brand-600 hover:text-brand-700">
            <ArrowLeft className="h-3.5 w-3.5" /> All pipelines
          </Link>
          <p className="overline-label flex items-center gap-2 text-brand-600">
            <span className="h-1.5 w-1.5 bg-brand-500" /> Pipeline run
          </p>
          <h1 className="font-display mt-2 text-[32px] font-medium leading-[1.05] tracking-[-0.03em] text-ink sm:text-[44px]">
            {pipeline.repository_name} <span className="text-brand-500">#{pipeline.run_number || pipeline.id}</span>
          </h1>
          <p className="mt-3 text-sm text-ink-soft">
            {pipeline.repository_full_name} · branch <span className="font-mono font-semibold">{pipeline.branch || '—'}</span>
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
                title={
                  !pipeline.github_run_id
                    ? 'This run is not linked to GitHub Actions yet'
                    : pipeline.status !== 'completed'
                      ? 'Wait for this workflow to finish before you rerun it'
                      : 'Re-run all jobs of this workflow on GitHub Actions'
                }
              >
                {rerunning ? 'Rerunning…' : 'Rerun Pipeline'}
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
      {actionNote ? <div role="status" className="mb-5 rounded-2xl bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-700">{actionNote}</div> : null}

      {/* Status hero */}
      <section className="hero-dark mb-5 p-6 sm:p-8">
        <span className="pointer-events-none absolute -right-16 -top-20 h-56 w-56 rounded-full border border-white/10" />
        <span className="pointer-events-none absolute -bottom-24 left-1/4 h-48 w-48 rounded-full border border-white/10" />
        <div className="relative flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
          <div className="min-w-0">
            <p className="overline-label flex items-center gap-2 text-mint">
              <span className="h-1.5 w-1.5 bg-mint" /> {pipeline.event ? pipeline.event.replace(/_/g, ' ') : 'pipeline'} · {timeAgo(pipeline.created_at)}
            </p>
            <h2 className="font-display mt-4 text-[34px] font-medium leading-[1.05] tracking-[-0.03em] text-white sm:text-[46px]">
              {isSuccess ? 'Pipeline succeeded.' : isFailure ? 'Pipeline failed.' : pipeline.status === 'completed' ? 'Pipeline completed.' : 'Pipeline is running…'}
            </h2>
            <p className="mt-3 max-w-xl text-sm leading-relaxed text-white/60">{summary}</p>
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
        <div className="mb-5 rounded-2xl border border-rose-200 bg-rose-50 p-5">
          <p className="flex items-center gap-2 text-sm font-bold text-rose-700">
            <AlertTriangle className="h-4 w-4" /> Failure reason
          </p>
          <pre className="mt-2 whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-rose-800">{pipeline.failure_reason}</pre>
        </div>
      ) : null}
      {isSuccess && !isFailure ? (
        <InfoNote tone="success" className="mb-5">
          {hasImages
            ? 'All executed stages passed. Publish the images to Docker Hub below. Then use Deploy Project on the Deployments page to deploy the full Docker Compose project, or deploy a single image after it is verified.'
            : 'All executed stages passed. This workflow did not build a Docker image, so there is nothing to deploy from this run.'}
        </InfoNote>
      ) : null}
      {!pipeline.github_run_id && pipeline.status !== 'completed' ? (
        <InfoNote tone="warn" className="mb-5">
          The workflow dispatch was sent. DevFlow is waiting for GitHub Actions to report the run. This page updates automatically.
        </InfoNote>
      ) : null}

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1.55fr_1fr]">
        <div className="space-y-4">
          <Card>
            <SectionHeader
              title="Pipeline stages"
              subtitle="Stages mapped from the GitHub Actions jobs and steps of this run"
              action={<StatusPill status={st} pulse={pipeline.status !== 'completed'} />}
            />
            {pipeline.stages?.length ? (
              <div className="space-y-3">
                {pipeline.stages.map((stage, i) => (
                  <StageCard key={stage.id} stage={stage} index={i} />
                ))}
              </div>
            ) : (
              <EmptyState icon={Clock} title="Waiting for stages" text="Stage details appear as soon as GitHub Actions starts the jobs." />
            )}
          </Card>
        </div>

        <div className="space-y-5">
          <Card>
            <SectionHeader title="Run details" />
            <div className="space-y-2.5 rounded-2xl bg-lav-50 p-4">
              <MetaRow label="Repository">{pipeline.repository_full_name}</MetaRow>
              <MetaRow label="Branch">{pipeline.branch || '—'}</MetaRow>
              <MetaRow label="Event">{pipeline.event || '—'}</MetaRow>
              <MetaRow label="Status">{pipeline.status}</MetaRow>
              <MetaRow label="Result">{pipeline.conclusion || '—'}</MetaRow>
              <MetaRow label="Run number">{pipeline.run_number || '—'}</MetaRow>
              <MetaRow label="Started">{fmtDate(pipeline.started_at)}</MetaRow>
              <MetaRow label="Finished">{fmtDate(pipeline.completed_at)}</MetaRow>
              <MetaRow label="Duration">{fmtDuration(pipeline.duration_ms)}</MetaRow>
            </div>
            <div className="mt-4 rounded-2xl border border-line p-4">
              <p className="flex items-center gap-2 text-xs font-bold text-ink"><GitCommitHorizontal className="h-4 w-4 text-brand-500" /> Commit</p>
              <p className="mt-2 break-words text-xs font-semibold text-ink-soft">{pipeline.commit_message || 'No commit message'}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-muted">
                <span className="rounded-full bg-lav-100 px-2 py-0.5 font-mono font-semibold text-brand-700">{shortSha(pipeline.commit_sha)}</span>
                {pipeline.actor ? <span className="inline-flex items-center gap-1"><User className="h-3 w-3" /> {pipeline.actor}</span> : null}
              </div>
            </div>
          </Card>

          <Card>
            <SectionHeader title="Build artifacts" subtitle="Uploaded by the workflow" />
            {pipeline.artifacts?.length ? (
              <div className="space-y-2">
                {pipeline.artifacts.map((a) => (
                  <div key={a.id} className="flex items-center gap-3 rounded-2xl bg-lav-50 px-3 py-2.5">
                    <IconTile icon={FileBox} tone="lav" size="sm" />
                    <div className="min-w-0 flex-1 leading-tight">
                      <p className="truncate text-xs font-bold text-ink">{a.name}</p>
                      <p className="mt-0.5 text-[11px] text-muted">
                        {fmtBytes(a.size_bytes)} · {fmtDate(a.created_at)} · {a.expired ? 'Expired on GitHub' : 'Available'}
                      </p>
                    </div>
                    {admin ? (
                      <button
                        type="button"
                        onClick={() => downloadArtifact(a)}
                        disabled={a.expired}
                        className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-white text-brand-600 transition hover:bg-lav-100 disabled:cursor-not-allowed disabled:opacity-40"
                        title={a.expired ? 'This artifact expired on GitHub and cannot be downloaded' : 'Download artifact'}
                        aria-label={`Download ${a.name}`}
                      >
                        <Download className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : (
              <p className="rounded-2xl bg-lav-50 px-4 py-4 text-xs text-muted">
                {pipeline.status === 'completed'
                  ? 'No artifacts were attached to this run. Use Sync now to fetch them from GitHub again.'
                  : 'Artifacts appear when the artifact stage finishes.'}
              </p>
            )}
          </Card>

          <Card>
            <SectionHeader
              title="Docker images"
              subtitle={publishSubtitle}
              action={
                admin ? (
                  <div className="flex items-center gap-3">
                    {images.length ? (
                      <Button
                        variant="soft"
                        size="sm"
                        icon={publishBusy ? Loader2 : CloudUpload}
                        onClick={publishImages}
                        disabled={publishBusy}
                        title={publishBusy ? 'A publish request is already running for this run' : 'Build, tag and push all images to Docker Hub'}
                      >
                        {publishBusy ? `Publishing… (${pushedCount}/${images.length} pushed)` : allPushed ? 'Publish again' : 'Publish to Docker Hub'}
                      </Button>
                    ) : null}
                    <Link to="/images" className="font-mono text-[10.5px] font-medium uppercase tracking-[0.08em] text-brand-600 hover:text-brand-700">All images</Link>
                  </div>
                ) : null
              }
            />
            {publishBusy ? (
              <div className="mb-3 rounded-xl bg-[#efecff] px-4 py-3 text-xs font-semibold text-brand-700">
                Publish is running. Built {builtCount} of {images.length}. Pushed {pushedCount} of {images.length}. Deployment stays disabled until Docker Hub confirms every image.
              </div>
            ) : null}
            {images.length ? (
              <div className="space-y-2.5">
                {images.map((img) => (
                  <div key={img.id} className="rounded-2xl bg-lav-50 p-4">
                    <div className="flex items-center gap-2.5">
                      <IconTile icon={Package} tone="brand" size="sm" />
                      <p className="min-w-0 flex-1 break-all text-xs font-bold text-ink">{img.full_name}</p>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      <Badge tone={img.build_status === 'success' ? 'success' : img.build_status === 'failed' ? 'danger' : 'neutral'}>
                        {img.build_status === 'success' ? 'Build success' : img.build_status === 'failed' ? 'Build failed' : 'Building'}
                      </Badge>
                      <StatusPill status={img.push_status} />
                      {img.registry ? <Badge tone="neutral">{img.registry}</Badge> : null}
                      {Array.isArray(img.tags) && img.tags.length > 0 ? <Badge tone="neutral">tags: {img.tags.join(', ')}</Badge> : null}
                    </div>
                    <div className="mt-2 space-y-1 text-[10px] text-muted">
                      <p className="break-all font-mono">Image ID: {img.image_id || '—'}</p>
                      <p>Size: {img.size_bytes ? fmtBytes(img.size_bytes) : '—'}</p>
                      <p className="break-all font-mono">Tags: {Array.isArray(img.tags) && img.tags.length > 0 ? img.tags.join(', ') : '—'}</p>
                      <p className="break-all font-mono">Digest: {img.digest || '—'}</p>
                    </div>
                    {admin ? (
                      img.deployable ? (
                        <Link to={`/deployments?imageId=${img.id}`} className="mt-3 inline-block">
                          <Button variant="dark" size="sm" icon={Rocket}>Deploy this image</Button>
                        </Link>
                      ) : (
                        <div className="mt-3">
                          <Button variant="dark" size="sm" icon={Rocket} disabled title="This image is not available to the deployment environment">
                            Deploy this image
                          </Button>
                          <p className="mt-2 text-[11px] text-muted">
                            Not available in the deployment environment. Publish to Docker Hub or build it locally to enable deployment.
                          </p>
                        </div>
                      )
                    ) : null}
                  </div>
                ))}
              </div>
            ) : (
              <p className="rounded-2xl bg-lav-50 px-4 py-4 text-xs text-muted">
                {isSuccess
                  ? ranDockerStage
                    ? 'The run succeeded, but no image details were found. Check that the workflow uploads the devflow-image-info artifact after the Docker build.'
                    : 'This workflow did not build a Docker image, so no image record exists and this run cannot be deployed.'
                  : isFailure
                    ? 'No Docker image was built by this run.'
                    : 'An image record appears only if the Docker stage builds an image.'}
              </p>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

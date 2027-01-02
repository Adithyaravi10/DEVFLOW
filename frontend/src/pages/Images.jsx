import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { CloudUpload, ExternalLink, Hammer, Loader2, Package, Rocket, Terminal, Trash2, X } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { useApi } from '../hooks/useApi';
import { useLiveReload } from '../hooks/useSocket';
import { post, remove } from '../services/api';
import { Badge, Button, Card, EmptyState, ErrorBanner, Field, IconTile, LoadingBlock, PageHead, StatusPill } from '../components/ui';
import { DockerNotice } from '../components/DockerNotice';
import { fmtBytes, fmtDate, timeAgo } from '../lib/format';

export default function Images() {
  const { data, loading, error, reload } = useApi('/images');
  const { data: repoData } = useApi('/repositories');
  const { hosted } = useAuth();
  const [formOpen, setFormOpen] = useState(false);
  const [repositoryId, setRepositoryId] = useState('');
  const [branch, setBranch] = useState('');
  const [tag, setTag] = useState(hosted ? 'latest' : 'local');
  const [dockerfile, setDockerfile] = useState('');
  // Empty means no context was selected. The backend then uses the Dockerfile folder.
  const [context, setContext] = useState('');
  const [busy, setBusy] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [actionNote, setActionNote] = useState(null);
  const [openLogs, setOpenLogs] = useState({});
  useLiveReload(['docker:image'], reload);

  const images = data?.images || [];
  const docker = data?.docker;
  const repositories = repoData?.repositories || [];
  const selectedRepo = useMemo(() => repositories.find((r) => String(r.id) === String(repositoryId)), [repositories, repositoryId]);
  const publishActive = images.some((img) => img.publish_status === 'pending' || img.publish_status === 'running');

  // Hosted mode has no live socket and no background timer. Poll while a publish is active.
  useEffect(() => {
    if (!publishActive) return undefined;
    const t = setInterval(reload, 6000);
    return () => clearInterval(t);
  }, [publishActive, reload]);

  const buildImage = async (e) => {
    e.preventDefault();
    if (!repositoryId) return;
    setBusy('build');
    setActionError(null);
    setActionNote(null);
    try {
      const res = await post('/images/build', {
        repositoryId: Number(repositoryId),
        branch: branch || selectedRepo?.selectedBranch || selectedRepo?.defaultBranch || undefined,
        tag: tag || 'local',
        dockerfile: dockerfile.trim() || undefined,
      });
      setActionNote(`Image ${res.image.full_name} built successfully.`);
      reload();
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Docker image build failed.');
      reload();
    } finally {
      setBusy(null);
    }
  };

  const publishImageRemotely = async (e) => {
    e.preventDefault();
    if (!repositoryId) return;
    setBusy('publish');
    setActionError(null);
    setActionNote(null);
    try {
      const res = await post('/images/publish', {
        repositoryId: Number(repositoryId),
        branch: branch || selectedRepo?.selectedBranch || selectedRepo?.defaultBranch || undefined,
        tag: tag || 'latest',
        dockerfile: dockerfile.trim() || undefined,
        context: context.trim() || undefined,
      });
      const result = res.publish || res;
      setActionNote(
        `Publish started on GitHub Actions (${result.workflowName || 'DevFlow Docker Publish'})` +
          `${result.workflowRunId ? ` · run #${result.workflowRunId}` : ''}.`
      );
      setFormOpen(false);
      reload();
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not start the Docker publish workflow.');
      reload();
    } finally {
      setBusy(null);
    }
  };

  const pushImage = async (img) => {
    setBusy(`push-${img.id}`);
    setActionError(null);
    setActionNote(null);
    try {
      const res = await post(`/images/${img.id}/push`, {});
      setActionNote(`Pushed ${res.image.full_name} to Docker Hub.`);
      reload();
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Docker Hub push failed.');
      reload();
    } finally {
      setBusy(null);
    }
  };

  const deleteImage = async (img) => {
    setBusy(`delete-${img.id}`);
    setActionError(null);
    try {
      await remove(`/images/${img.id}`);
      reload();
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not remove the image.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div>
      <PageHead
        eyebrow="Docker"
        title="Docker images"
        actions={
          <Button variant="dark" icon={formOpen ? X : hosted ? CloudUpload : Hammer} onClick={() => setFormOpen((v) => !v)}>
            {formOpen ? 'Close form' : hosted ? 'Publish with GitHub Actions' : 'Build locally'}
          </Button>
        }
      />

      <DockerNotice docker={docker} action="Local Docker build, push and remove actions" />

      {hosted ? (
        <div className="mb-5 rounded-2xl border border-line bg-paper-warm px-4 py-3 text-xs leading-relaxed text-ink-soft">
          Docker Engine is not available on this hosted server. Publishing runs the <span className="font-semibold">DevFlow Docker Publish</span> workflow on GitHub Actions and pushes to Docker Hub with the repository secrets <span className="font-mono">DOCKERHUB_USERNAME</span> and <span className="font-mono">DOCKERHUB_TOKEN</span>.
        </div>
      ) : null}
      {actionError ? <ErrorBanner message={actionError} className="mb-5" /> : null}
      {actionNote ? <div className="mb-5 rounded-2xl bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-700">{actionNote}</div> : null}

      {formOpen && hosted ? (
        <Card className="mb-5">
          <p className="text-sm font-bold text-ink">Publish a Docker image with GitHub Actions</p>
          <form onSubmit={publishImageRemotely} className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Field label="Repository">
              <select className="input" value={repositoryId} onChange={(e) => { setRepositoryId(e.target.value); setBranch(''); }} required>
                <option value="">Select repository</option>
                {repositories.map((r) => <option key={r.id} value={r.id}>{r.fullName}</option>)}
              </select>
            </Field>
            <Field label="Branch">
              <select className="input" value={branch} onChange={(e) => setBranch(e.target.value)}>
                <option value="">{selectedRepo ? `Selected (${selectedRepo.selectedBranch || selectedRepo.defaultBranch})` : 'Select repository first'}</option>
                {(selectedRepo?.branches || []).map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}
              </select>
            </Field>
            <Field label="Image tag">
              <input className="input" value={tag} onChange={(e) => setTag(e.target.value)} placeholder="latest" />
            </Field>
            <Field label="Dockerfile path" hint="Optional">
              <input className="input" value={dockerfile} onChange={(e) => setDockerfile(e.target.value)} placeholder="Dockerfile" />
            </Field>
            <Field label="Build context" hint="Optional, defaults to the Dockerfile folder">
              <input className="input" value={context} onChange={(e) => setContext(e.target.value)} placeholder="Dockerfile folder" />
            </Field>
            <div className="sm:col-span-2 xl:col-span-4">
              <Button type="submit" variant="primary" icon={busy === 'publish' ? Loader2 : CloudUpload} disabled={busy !== null || !repositoryId}>
                {busy === 'publish' ? 'Starting publish…' : 'Start publish'}
              </Button>
            </div>
          </form>
        </Card>
      ) : null}

      {formOpen && !hosted ? (
        <Card className="mb-5">
          <p className="text-sm font-bold text-ink">Build a Docker image</p>
          <form onSubmit={buildImage} className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Field label="Repository">
              <select className="input" value={repositoryId} onChange={(e) => { setRepositoryId(e.target.value); setBranch(''); }} required>
                <option value="">Select repository</option>
                {repositories.map((r) => <option key={r.id} value={r.id}>{r.fullName}</option>)}
              </select>
            </Field>
            <Field label="Branch">
              <select className="input" value={branch} onChange={(e) => setBranch(e.target.value)}>
                <option value="">{selectedRepo ? `Selected (${selectedRepo.selectedBranch || selectedRepo.defaultBranch})` : 'Select repository first'}</option>
                {(selectedRepo?.branches || []).map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}
              </select>
            </Field>
            <Field label="Image tag">
              <input className="input" value={tag} onChange={(e) => setTag(e.target.value)} placeholder="local" />
            </Field>
            <Field label="Dockerfile path" hint="Optional">
              <input className="input" value={dockerfile} onChange={(e) => setDockerfile(e.target.value)} placeholder="Dockerfile" />
            </Field>
            <div className="sm:col-span-2 xl:col-span-4">
              <Button type="submit" variant="primary" icon={busy === 'build' ? Loader2 : Hammer} disabled={busy !== null || !repositoryId || docker?.available === false}>
                {busy === 'build' ? 'Building…' : 'Build image'}
              </Button>
            </div>
          </form>
        </Card>
      ) : null}

      {error ? <ErrorBanner message={error} onRetry={reload} className="mb-5" /> : null}

      {loading && !data ? (
        <Card><LoadingBlock label="Loading images…" /></Card>
      ) : images.length === 0 ? (
        <Card>
          <EmptyState
            icon={Package}
            title="No Docker images yet"
            text="Run a pipeline with a Docker stage or build an image locally."
          />
        </Card>
      ) : (
        <div className="space-y-3">
          {images.map((img) => (
            <Card key={img.id} className="p-4 transition hover:border-ink/20 sm:p-5">
              <div className="flex flex-col gap-4 lg:flex-row lg:items-center">
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <IconTile icon={Package} tone="brand" />
                  <div className="min-w-0">
                    <p className="break-all text-sm font-semibold text-ink">{img.full_name}</p>
                    <p className="mt-1 text-[11px] text-muted">
                      {img.repository_full_name || 'Local image'} · {fmtDate(img.created_at, false)} ({timeAgo(img.created_at)})
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <StatusPill status={img.build_status} />
                      <StatusPill status={img.push_status} />
                      {img.publish_status && img.publish_status !== 'not_published' ? (
                        <StatusPill status={img.publish_status} pulse={img.publish_status === 'pending' || img.publish_status === 'running'} />
                      ) : null}
                      {img.registry ? <Badge tone="neutral">{img.registry}</Badge> : null}
                      {img.size_bytes ? <Badge tone="neutral">{fmtBytes(img.size_bytes)}</Badge> : null}
                    </div>
                    <p className="mt-2 break-all font-mono text-[10px] text-muted">
                      {Array.isArray(img.tags) && img.tags.length > 0 ? `tags: ${img.tags.join(', ')}` : 'no tags'}
                      {img.digest ? ` · ${img.digest.slice(0, 19)}…` : ''}
                    </p>
                    {img.publish_run_id ? (
                      <p className="mt-1.5 text-[11px] text-muted">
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
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 lg:shrink-0">
                  <Button
                    variant="soft"
                    size="sm"
                    icon={busy === `push-${img.id}` ? Loader2 : CloudUpload}
                    onClick={() => pushImage(img)}
                    disabled={busy !== null || img.build_status !== 'success' || img.source === 'github-actions' || (img.source === 'pipeline' && !img.local_available)}
                    title={
                      img.source === 'github-actions'
                        ? 'This image is built and pushed by GitHub Actions. Use Publish with GitHub Actions to publish a new tag.'
                        : img.build_status !== 'success'
                          ? 'Only successfully built images can be pushed'
                          : img.source === 'pipeline' && !img.local_available
                            ? 'This image exists only in the GitHub runner. Use Publish to Docker Hub on the pipeline page to build and push it.'
                            : 'Push to Docker Hub'
                    }
                  >
                    {busy === `push-${img.id}` ? 'Pushing…' : img.push_status === 'pushed' ? 'Push again' : 'Push to Docker Hub'}
                  </Button>
                  {img.deployable ? (
                    <Link to={`/deployments?imageId=${img.id}`}>
                      <Button variant="dark" size="sm" icon={Rocket}>Deploy</Button>
                    </Link>
                  ) : (
                    <Button variant="dark" size="sm" icon={Rocket} disabled title="This image is not available to the deployment environment">Deploy</Button>
                  )}
                  {img.logs ? (
                    <Button variant="outline" size="sm" icon={Terminal} onClick={() => setOpenLogs((p) => ({ ...p, [img.id]: !p[img.id] }))}>
                      {openLogs[img.id] ? 'Hide logs' : 'Logs'}
                    </Button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => deleteImage(img)}
                    disabled={busy !== null}
                    className="grid h-9 w-9 place-items-center rounded-full bg-rose-50 text-rose-500 transition hover:bg-rose-100 disabled:opacity-50"
                    title="Remove image record"
                    aria-label="Remove image"
                  >
                    {busy === `delete-${img.id}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              {openLogs[img.id] && img.logs ? <pre className="code-block mt-4">{img.logs}</pre> : null}
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

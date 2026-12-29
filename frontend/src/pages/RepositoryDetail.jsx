import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Boxes,
  Code2,
  Download,
  ExternalLink,
  File,
  Folder,
  GitBranch,
  GitCommitHorizontal,
  History,
  Loader2,
  Package,
  Play,
  RefreshCw,
  Rocket,
  ShieldAlert,
  Sparkles,
  Trash2,
  Workflow,
} from 'lucide-react';
import { useApi } from '../hooks/useApi';
import { useLiveReload } from '../hooks/useSocket';
import { useAuth } from '../auth/AuthContext';
import { post, put, remove } from '../services/api';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  IconTile,
  InfoNote,
  LoadingBlock,
  MetaRow,
  PageHead,
  SectionHeader,
  StatusPill,
  ViewAllLink,
} from '../components/ui';
import { WorkflowGuide } from '../components/WorkflowGuide';
import { FlowRibbons } from '../components/FlowArt';
import { firstLine, fmtDate, fmtDuration, runStatus, shortSha, timeAgo } from '../lib/format';

function StructureList({ paths }) {
  if (!paths || paths.length === 0) return <p className="text-xs text-muted">The repository tree is empty.</p>;
  return (
    <div className="grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-2">
      {paths.map((p) => {
        const isDirLike = !/\.[a-z0-9]+$/i.test(p) || p.startsWith('.github');
        return (
          <div key={p} className="flex min-w-0 items-center gap-2 text-xs text-ink-soft">
            {isDirLike ? <Folder className="h-3.5 w-3.5 shrink-0 text-brand-500" /> : <File className="h-3.5 w-3.5 shrink-0 text-lav-500" />}
            <span className="truncate font-mono text-[11px]">{p}</span>
          </div>
        );
      })}
    </div>
  );
}

export default function RepositoryDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { admin } = useAuth();
  const { data, loading, error, reload } = useApi(`/repositories/${id}`);
  const [busy, setBusy] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [importNote, setImportNote] = useState(null);
  const [selectedBranch, setSelectedBranch] = useState('');
  const repo = data?.repository;

  useLiveReload(['pipeline:update', 'repository:update'], reload);
  useEffect(() => {
    if (repo) setSelectedBranch((prev) => prev || repo.selectedBranch || repo.defaultBranch || '');
  }, [repo]);

  if (loading && !repo) return <Card><LoadingBlock label="Loading repository…" /></Card>;
  if (error && !repo) return <ErrorBanner message={error} onRetry={reload} />;
  if (!repo) return null;

  const analysis = repo.analysis || {};
  const deployableImages = (repo.images || []).filter((img) => img.deployable);

  const run = async (branch) => {
    setBusy('run');
    setActionError(null);
    try {
      const res = await post(`/repositories/${repo.id}/pipeline`, { branch });
      navigate(`/pipelines/${res.pipeline.id}`);
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not trigger the pipeline.');
    } finally {
      setBusy(null);
    }
  };

  const selectBranch = async (branch) => {
    if (!branch || branch === selectedBranch) return;
    setSelectedBranch(branch);
    setBusy('branch');
    setActionError(null);
    try {
      const res = await put(`/repositories/${repo.id}/branch`, { branch });
      if (res?.repository) setSelectedBranch(res.repository.selectedBranch);
      reload();
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not select the branch.');
      setSelectedBranch(repo.selectedBranch || repo.defaultBranch);
    } finally {
      setBusy(null);
    }
  };

  const reanalyze = async () => {
    setBusy('analyze');
    setActionError(null);
    try {
      await post(`/repositories/${repo.id}/analyze`, {});
      reload();
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not re-analyze the repository.');
    } finally {
      setBusy(null);
    }
  };

  const importHistory = async () => {
    setBusy('import');
    setActionError(null);
    setImportNote(null);
    try {
      const res = await post(`/repositories/${repo.id}/pipelines/import`, {});
      setImportNote(`Synced with GitHub Actions: ${res.imported} new run(s), ${res.updated ?? 0} updated (${res.total} found).`);
      reload();
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not import pipeline history.');
    } finally {
      setBusy(null);
    }
  };

  const disconnect = async () => {
    setBusy('disconnect');
    try {
      await remove(`/repositories/${repo.id}`);
      navigate('/repositories');
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not disconnect the repository.');
      setBusy(null);
    }
  };

  const runDisabledReason = !analysis.supported
    ? 'This project type is not supported yet.'
    : !repo.workflowFile
      ? analysis.devflowWorkflowProblem
        ? 'Add workflow_dispatch to the DevFlow workflow file, then re-analyze.'
        : 'Add the DevFlow workflow file first.'
      : !selectedBranch
        ? 'Select a branch.'
        : null;

  return (
    <div>
      <PageHead
        eyebrow={`${repo.owner} / ${repo.visibility}`}
        title={repo.name}
        subtitle={repo.description || 'No repository description.'}
        back={
          <Link to="/repositories" className="mb-3 inline-flex items-center gap-1.5 font-mono text-[10.5px] font-medium uppercase tracking-[0.08em] text-brand-600 hover:text-brand-700">
            <ArrowLeft className="h-3.5 w-3.5" /> All repositories
          </Link>
        }
        actions={
          <>
            <a href={repo.htmlUrl} target="_blank" rel="noreferrer">
              <Button variant="outline" icon={ExternalLink}>Open on GitHub</Button>
            </a>
            {admin ? (
              <Button variant="soft" icon={busy === 'analyze' ? Loader2 : RefreshCw} onClick={reanalyze} disabled={busy !== null}>
                {busy === 'analyze' ? 'Analyzing…' : 'Re-analyze'}
              </Button>
            ) : null}
          </>
        }
      />

      {actionError ? <ErrorBanner message={actionError} className="mb-5" /> : null}

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1.55fr_1fr]">
        <div className="space-y-5">
          {/* Run pipeline hero */}
          <section className="hero-card p-6 sm:p-7">
            <FlowRibbons className="pointer-events-none absolute inset-y-0 right-0 hidden h-full w-[56%] opacity-65 md:block" />
            <div className="relative">
              <p className="overline-label flex items-center gap-2 text-brand-600">
                <span className="h-1.5 w-1.5 bg-brand-500" /> CI/CD pipeline
              </p>
              <h2 className="font-display mt-4 max-w-xl text-[32px] font-medium leading-[1.05] tracking-[-0.03em] text-ink sm:text-[40px]">Run the pipeline on your branch</h2>
              <p className="mt-3 max-w-xl text-sm leading-relaxed text-ink-soft">
                DevFlow dispatches the GitHub Actions workflow on the selected branch. Pipeline stages show the real jobs and steps that ran on GitHub.
              </p>

              <div className="mt-6 flex max-w-2xl flex-col gap-2.5 sm:flex-row sm:items-center">
                <div className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg border border-line bg-white px-4 py-2.5">
                  <GitBranch className="h-4 w-4 shrink-0 text-ink" />
                  <select
                    value={selectedBranch}
                    onChange={(e) => (admin ? selectBranch(e.target.value) : null)}
                    disabled={busy !== null || !admin}
                    className="w-full bg-transparent text-sm font-semibold text-ink outline-none"
                    aria-label="Select branch"
                  >
                    {(repo.branches || []).map((b) => (
                      <option key={b.name} value={b.name}>
                        {b.name}{b.name === repo.defaultBranch ? ' (default)' : ''}
                      </option>
                    ))}
                  </select>
                  {busy === 'branch' ? <Loader2 className="h-4 w-4 animate-spin text-brand-500" /> : null}
                </div>
                {admin ? (
                  <Button
                    variant="dark"
                    size="lg"
                    icon={busy === 'run' ? Loader2 : Play}
                    disabled={Boolean(runDisabledReason) || busy !== null}
                    onClick={() => run(selectedBranch)}
                    className="shrink-0"
                  >
                    {busy === 'run' ? 'Dispatching…' : 'Run Pipeline'}
                  </Button>
                ) : null}
              </div>
              {runDisabledReason ? (
                <p className="mt-3 inline-flex items-center gap-1.5 rounded-md border border-line bg-white px-3 py-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.06em] text-ink-soft">
                  <ShieldAlert className="h-3.5 w-3.5 text-amber-600" /> {runDisabledReason}
                </p>
              ) : (
                <p className="mt-3 font-mono text-[10px] text-muted">
                  Workflow: <span className="text-ink">{repo.workflowFile}</span> · ref: <span className="text-ink">{selectedBranch}</span>
                </p>
              )}
            </div>
          </section>

          {/* Analysis summary */}
          <Card>
            <SectionHeader
              title="Repository analysis"
              subtitle={`Read-only inspection${analysis.analyzedAt ? ` · updated ${timeAgo(analysis.analyzedAt)}` : ''}`}
              action={<Badge tone={analysis.supported ? 'success' : 'warning'}>{analysis.projectKind || 'Unknown project'}</Badge>}
            />
            <div className="grid grid-cols-1 gap-x-8 gap-y-2.5 rounded-2xl bg-lav-50 p-4 sm:grid-cols-2">
              <MetaRow label="Project type">{analysis.projectKind || '—'}</MetaRow>
              <MetaRow label="Package manager">{analysis.packageManager || '—'}</MetaRow>
              <MetaRow label="Build script">{analysis.scripts?.build ? <code className="text-[11px]">{analysis.scripts.build}</code> : 'Not found'}</MetaRow>
              <MetaRow label="Test script">{analysis.scripts?.test ? <code className="text-[11px]">{analysis.scripts.test}</code> : 'Not found'}</MetaRow>
              <MetaRow label="Dockerfile">{analysis.hasDockerfile ? <span className="font-mono text-[11px]">{analysis.dockerfilePath}</span> : 'Not found'}</MetaRow>
              <MetaRow label="Docker Compose">{analysis.hasDockerCompose ? 'Present' : 'Not found'}</MetaRow>
              <MetaRow label="App port">{analysis.appPort || 3000}</MetaRow>
              <MetaRow label="DevFlow workflow">
                {analysis.hasDevflowWorkflow ? (
                  <span className="font-mono text-[11px]">{analysis.devflowWorkflow.file}</span>
                ) : analysis.devflowWorkflowProblem ? (
                  <span className="text-amber-700">Needs workflow_dispatch</span>
                ) : (
                  'Not found'
                )}
              </MetaRow>
            </div>

            {analysis.devflowWorkflowProblem && !analysis.hasDevflowWorkflow ? (
              <InfoNote tone="warn" className="mt-4">
                {analysis.devflowWorkflowProblem} Add <code className="text-[11px]">workflow_dispatch:</code> under the <code className="text-[11px]">on:</code> section of that file, then re-analyze.
              </InfoNote>
            ) : null}
            {!analysis.hasTestScript ? (
              <InfoNote tone="warn" className="mt-4">
                No <b>test</b> script was found in package.json. DevFlow reports a test stage only when the workflow runs tests.
              </InfoNote>
            ) : null}
            {!analysis.hasDockerfile ? (
              <InfoNote className="mt-3">
                No Dockerfile was found. The DevFlow workflow generates a small Node.js or static-site Dockerfile inside the GitHub Actions runner. It does not touch your repository.
              </InfoNote>
            ) : null}

            <div className="mt-5">
              <p className="mb-2 text-xs font-bold text-ink">
                Dependencies <span className="font-semibold text-muted">({analysis.dependencyCount || 0})</span>
              </p>
              {analysis.dependencies?.length ? (
                <div className="flex flex-wrap gap-1.5">
                  {analysis.dependencies.slice(0, 16).map((dep) => (
                    <span key={dep} className="rounded-full bg-lav-100 px-2.5 py-1 font-mono text-[10px] font-semibold text-brand-700">{dep}</span>
                  ))}
                  {analysis.dependencies.length > 16 ? (
                    <span className="rounded-full bg-lav-50 px-2.5 py-1 text-[10px] font-semibold text-muted">+{analysis.dependencies.length - 16} more</span>
                  ) : null}
                </div>
              ) : (
                <p className="text-xs text-muted">No package.json dependencies found.</p>
              )}
            </div>

            <div className="mt-5">
              <p className="mb-2 text-xs font-bold text-ink">GitHub Actions workflows</p>
              {analysis.workflows?.length ? (
                <div className="flex flex-wrap gap-1.5">
                  {analysis.workflows.map((wf) => (
                    <span key={wf} className="inline-flex items-center gap-1.5 rounded-full bg-lav-50 px-2.5 py-1 font-mono text-[10px] text-ink-soft">
                      <Workflow className="h-3 w-3 text-brand-500" /> {wf}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-muted">No workflow files in .github/workflows.</p>
              )}
            </div>
          </Card>

          {!analysis.hasDevflowWorkflow ? (
            <Card>
              <WorkflowGuide missing onReanalyzed={reanalyze} />
            </Card>
          ) : null}

          <Card>
            <SectionHeader title="Project structure" subtitle={`${analysis.structure?.length || 0} paths shown (up to 3 levels deep)`} />
            <div className="thin-scroll max-h-[320px] overflow-y-auto rounded-2xl bg-lav-50 p-4">
              <StructureList paths={analysis.structure} />
            </div>
            <p className="mt-3 text-[11px] text-muted">DevFlow only reads this structure through the GitHub API. It never changes your repository.</p>
          </Card>
        </div>

        <div className="space-y-5">
          <Card>
            <SectionHeader title="Repository details" action={<Badge tone={repo.visibility === 'private' ? 'dark' : 'neutral'}>{repo.visibility}</Badge>} />
            <div className="space-y-2.5 rounded-2xl bg-lav-50 p-4">
              <MetaRow label="Language">{repo.language || '—'}</MetaRow>
              <MetaRow label="Default branch">{repo.defaultBranch}</MetaRow>
              <MetaRow label="Selected branch">{repo.selectedBranch || repo.defaultBranch}</MetaRow>
              <MetaRow label="Branches">{repo.branches?.length || 0}</MetaRow>
              <MetaRow label="Connected">{fmtDate(repo.createdAt, false)}</MetaRow>
            </div>
                          <div className="mt-4 rounded-2xl border border-line p-4">
              <p className="flex items-center gap-2 text-xs font-bold text-ink"><GitCommitHorizontal className="h-4 w-4 text-brand-500" /> Latest commit</p>
              <p className="mt-2 text-xs font-semibold text-ink-soft">{firstLine(repo.latestCommit?.message, 120) || 'No commit message'}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-muted">
                <span className="rounded-full bg-lav-100 px-2 py-0.5 font-mono font-semibold text-brand-700">{shortSha(repo.latestCommit?.sha)}</span>
                <span>{repo.latestCommit?.author || 'unknown'}</span>
                <span>·</span>
                <span>{fmtDate(repo.latestCommit?.date)}</span>
              </div>
            </div>
            <div className="mt-4 flex flex-wrap gap-1.5">
              {(repo.branches || []).slice(0, 10).map((b) => (
                <button
                  key={b.name}
                  type="button"
                  onClick={() => (admin ? selectBranch(b.name) : null)}
                  disabled={!admin}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-mono text-[10px] font-medium transition ${
                    b.name === selectedBranch ? 'bg-ink text-mint' : 'border border-line bg-white text-ink-soft hover:border-ink hover:text-ink'
                  }`}
                >
                  <GitBranch className="h-3 w-3" /> {b.name}
                </button>
              ))}
            </div>
            {admin ? (
              <button
                type="button"
                onClick={disconnect}
                disabled={busy !== null}
                className="mt-5 inline-flex items-center gap-1.5 text-[11px] font-bold text-rose-500 hover:text-rose-600 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" /> {busy === 'disconnect' ? 'Disconnecting…' : 'Disconnect repository'}
              </button>
            ) : null}
          </Card>

          <Card>
            <SectionHeader
              title="Pipeline history"
              subtitle={`${repo.recentRuns?.length || 0} recent run(s)`}
              action={
                admin && repo.workflowFile ? (
                  <Button variant="soft" size="sm" icon={busy === 'import' ? Loader2 : Download} onClick={importHistory} disabled={busy !== null}>
                    {busy === 'import' ? 'Importing…' : 'Import from GitHub'}
                  </Button>
                ) : null
              }
            />
            {importNote ? <InfoNote tone="success" className="mb-3">{importNote}</InfoNote> : null}
            {repo.recentRuns?.length ? (
              <div className="space-y-2">
                {repo.recentRuns.map((r) => (
                  <Link key={r.id} to={`/pipelines/${r.id}`} className="flex items-center gap-3 rounded-2xl bg-lav-50 px-3 py-2.5 transition hover:bg-lav-100">
                    <IconTile icon={History} tone={runStatus(r) === 'success' ? 'ok' : runStatus(r) === 'failure' ? 'bad' : 'lav'} size="sm" />
                    <div className="min-w-0 flex-1 leading-tight">
                      <p className="text-xs font-bold text-ink">Run #{r.run_number || r.id} <span className="font-medium text-muted">· {r.branch || '—'}</span></p>
                      <p className="mt-0.5 text-[11px] text-muted">{timeAgo(r.created_at)} · {fmtDuration(r.duration_ms)}</p>
                    </div>
                    <StatusPill status={runStatus(r)} />
                  </Link>
                ))}
              </div>
            ) : (
              <EmptyState icon={History} title="No runs recorded" text="Run the pipeline or import existing workflow runs from GitHub." />
            )}
            <div className="mt-3"><ViewAllLink to="/pipelines">All pipeline runs</ViewAllLink></div>
          </Card>

          <Card>
            <SectionHeader title="Deployments" action={<ViewAllLink to="/deployments" />} />
            {repo.deployments?.length ? (
              <div className="space-y-2">
                {repo.deployments.map((d) => (
                  <div key={d.id} className="flex items-center gap-3 rounded-2xl bg-lav-50 px-3 py-2.5">
                    <IconTile icon={Rocket} tone="brand" size="sm" />
                    <div className="min-w-0 flex-1 leading-tight">
                      <p className="truncate text-xs font-bold text-ink">v{d.version} · {d.image_ref}</p>
                      <p className="mt-0.5 text-[11px] text-muted">{timeAgo(d.created_at)}{d.url ? ` · ${d.url}` : ''}</p>
                    </div>
                    <StatusPill status={d.status} />
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState
                icon={Rocket}
                title="Not deployed yet"
                text={
                  deployableImages.length > 0
                    ? 'A Docker image is ready. Deploy it with Docker Compose from the Deployments page.'
                    : 'No deployable Docker image exists yet. Deployment stays disabled until a pipeline image is published to Docker Hub or a local build creates an image.'
                }
              />
            )}
            {admin ? (
              <div className="mt-4 grid grid-cols-2 gap-2">
                <Link to="/images"><Button variant="soft" size="sm" icon={Package} className="w-full">Images</Button></Link>
                <Link to="/containers"><Button variant="soft" size="sm" icon={Boxes} className="w-full">Containers</Button></Link>
              </div>
            ) : null}
          </Card>

          <Card>
            <SectionHeader title="Build artifacts" subtitle={`${repo.artifacts?.length || 0} artifact(s) from workflow runs`} />
            {repo.artifacts?.length ? (
              <div className="space-y-2">
                {repo.artifacts.slice(0, 6).map((a) => (
                  <div key={a.id} className="flex items-center gap-2.5 rounded-2xl bg-lav-50 px-3 py-2 text-xs">
                    <Code2 className="h-3.5 w-3.5 shrink-0 text-brand-500" />
                    <span className="min-w-0 flex-1 truncate font-semibold text-ink">{a.name}</span>
                    <span className="text-[11px] text-muted">{a.expired ? 'expired' : fmtDate(a.created_at, false)}</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="rounded-2xl bg-lav-50 px-4 py-4 text-xs text-muted">No artifacts were uploaded by the workflow runs.</p>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

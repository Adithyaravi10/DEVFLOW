import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Code2,
  Download,
  ExternalLink,
  File,
  Folder,
  GitBranch,
  GitCommitHorizontal,
  History,
  Loader2,
  Play,
  RefreshCw,
  Rocket,
  ShieldAlert,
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
      setImportNote(`Synced: ${res.imported} new, ${res.updated ?? 0} updated.`);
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
        ? 'Add workflow_dispatch to the workflow file, then re-analyze.'
        : 'Add the DevFlow workflow file first.'
      : !selectedBranch
        ? 'Select a branch.'
        : null;

  return (
    <div>
      <PageHead
        eyebrow={`${repo.owner} / ${repo.visibility}`}
        title={repo.name}
        subtitle={repo.description || undefined}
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
          <section className="hero-card p-5 sm:p-6">
            <p className="overline-label text-brand-600">Pipeline</p>
            <div className="mt-4 flex flex-col gap-2.5 sm:flex-row sm:items-center">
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
              <p className="mt-3 inline-flex items-center gap-1.5 text-[11px] text-ink-soft">
                <ShieldAlert className="h-3.5 w-3.5 text-amber-600" /> {runDisabledReason}
              </p>
            ) : null}
          </section>

          <Card>
            <SectionHeader
              title="Analysis"
              action={<Badge tone={analysis.supported ? 'success' : 'warning'}>{analysis.projectKind || 'Unknown project'}</Badge>}
            />
            <div className="grid grid-cols-1 gap-x-8 gap-y-2.5 rounded-xl bg-lav-50 p-4 sm:grid-cols-2">
              <MetaRow label="Package manager">{analysis.packageManager || '—'}</MetaRow>
              <MetaRow label="Build script">{analysis.scripts?.build ? <code className="text-[11px]">{analysis.scripts.build}</code> : 'Not found'}</MetaRow>
              <MetaRow label="Test script">{analysis.scripts?.test ? <code className="text-[11px]">{analysis.scripts.test}</code> : 'Not found'}</MetaRow>
              <MetaRow label="Dockerfile">{analysis.hasDockerfile ? <span className="font-mono text-[11px]">{analysis.dockerfilePath}</span> : 'Not found'}</MetaRow>
              <MetaRow label="Docker Compose">{analysis.hasDockerCompose ? 'Present' : 'Not found'}</MetaRow>
              <MetaRow label="App port">{analysis.appPort || 3000}</MetaRow>
              <MetaRow label="Workflow">
                {analysis.hasDevflowWorkflow
                  ? <span className="font-mono text-[11px]">{analysis.devflowWorkflow.file}</span>
                  : analysis.devflowWorkflowProblem ? <span className="text-amber-700">Needs workflow_dispatch</span> : 'Not found'}
              </MetaRow>
            </div>

            {analysis.devflowWorkflowProblem && !analysis.hasDevflowWorkflow ? (
              <InfoNote tone="warn" className="mt-4">
                Add <code className="text-[11px]">workflow_dispatch:</code> under <code className="text-[11px]">on:</code> in that file, then re-analyze.
              </InfoNote>
            ) : null}

            {analysis.dependencies?.length ? (
              <div className="mt-5">
                <p className="mb-2 text-xs font-bold text-ink">Dependencies <span className="font-semibold text-muted">({analysis.dependencyCount || 0})</span></p>
                <div className="flex flex-wrap gap-1.5">
                  {analysis.dependencies.slice(0, 12).map((dep) => (
                    <span key={dep} className="rounded-full bg-lav-100 px-2.5 py-1 font-mono text-[10px] font-semibold text-brand-700">{dep}</span>
                  ))}
                  {analysis.dependencies.length > 12 ? (
                    <span className="rounded-full bg-lav-50 px-2.5 py-1 text-[10px] font-semibold text-muted">+{analysis.dependencies.length - 12}</span>
                  ) : null}
                </div>
              </div>
            ) : null}

            {analysis.workflows?.length ? (
              <div className="mt-5">
                <p className="mb-2 text-xs font-bold text-ink">Workflows</p>
                <div className="flex flex-wrap gap-1.5">
                  {analysis.workflows.map((wf) => (
                    <span key={wf} className="inline-flex items-center gap-1.5 rounded-full bg-lav-50 px-2.5 py-1 font-mono text-[10px] text-ink-soft">
                      <Workflow className="h-3 w-3 text-brand-500" /> {wf}
                    </span>
                  ))}
                </div>
              </div>
            ) : null}
          </Card>

          {!analysis.hasDevflowWorkflow ? (
            <Card>
              <WorkflowGuide missing onReanalyzed={reanalyze} />
            </Card>
          ) : null}

          <Card>
            <SectionHeader title="Structure" subtitle={`${analysis.structure?.length || 0} paths`} />
            <div className="thin-scroll max-h-[320px] overflow-y-auto rounded-xl bg-lav-50 p-4">
              <StructureList paths={analysis.structure} />
            </div>
          </Card>
        </div>

        <div className="space-y-5">
          <Card>
            <SectionHeader title="Details" action={<Badge tone={repo.visibility === 'private' ? 'dark' : 'neutral'}>{repo.visibility}</Badge>} />
            <div className="space-y-2.5 rounded-xl bg-lav-50 p-4">
              <MetaRow label="Language">{repo.language || '—'}</MetaRow>
              <MetaRow label="Default branch">{repo.defaultBranch}</MetaRow>
              <MetaRow label="Branches">{repo.branches?.length || 0}</MetaRow>
              <MetaRow label="Connected">{fmtDate(repo.createdAt, false)}</MetaRow>
            </div>
            <div className="mt-4 rounded-xl border border-line p-4">
              <p className="flex items-center gap-2 text-xs font-bold text-ink"><GitCommitHorizontal className="h-4 w-4 text-brand-500" /> Latest commit</p>
              <p className="mt-2 text-xs font-semibold text-ink-soft">{firstLine(repo.latestCommit?.message, 120) || 'No commit message'}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-muted">
                <span className="rounded-full bg-lav-100 px-2 py-0.5 font-mono font-semibold text-brand-700">{shortSha(repo.latestCommit?.sha)}</span>
                <span>{repo.latestCommit?.author || 'unknown'}</span>
                <span>·</span>
                <span>{fmtDate(repo.latestCommit?.date)}</span>
              </div>
            </div>
            {admin ? (
              <button
                type="button"
                onClick={disconnect}
                disabled={busy !== null}
                className="mt-4 inline-flex items-center gap-1.5 text-[11px] font-bold text-rose-500 hover:text-rose-600 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" /> {busy === 'disconnect' ? 'Disconnecting…' : 'Disconnect repository'}
              </button>
            ) : null}
          </Card>

          <Card>
            <SectionHeader
              title="Pipeline history"
              action={
                admin && repo.workflowFile ? (
                  <Button variant="soft" size="sm" icon={busy === 'import' ? Loader2 : Download} onClick={importHistory} disabled={busy !== null}>
                    {busy === 'import' ? 'Importing…' : 'Import'}
                  </Button>
                ) : null
              }
            />
            {importNote ? <InfoNote tone="success" className="mb-3">{importNote}</InfoNote> : null}
            {repo.recentRuns?.length ? (
              <div className="space-y-2">
                {repo.recentRuns.map((r) => (
                  <Link key={r.id} to={`/pipelines/${r.id}`} className="flex items-center gap-3 rounded-xl bg-lav-50 px-3 py-2.5 transition hover:bg-lav-100">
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
              <p className="rounded-xl bg-lav-50 px-4 py-4 text-xs text-muted">No runs recorded.</p>
            )}
            <div className="mt-3"><ViewAllLink to="/pipelines">All runs</ViewAllLink></div>
          </Card>

          <Card>
            <SectionHeader title="Deployments" action={<ViewAllLink to="/deployments" />} />
            {repo.deployments?.length ? (
              <div className="space-y-2">
                {repo.deployments.map((d) => (
                  <div key={d.id} className="flex items-center gap-3 rounded-xl bg-lav-50 px-3 py-2.5">
                    <IconTile icon={Rocket} tone="brand" size="sm" />
                    <div className="min-w-0 flex-1 leading-tight">
                      <p className="truncate text-xs font-bold text-ink">v{d.version} · {d.image_ref}</p>
                      <p className="mt-0.5 truncate text-[11px] text-muted">{timeAgo(d.created_at)}{d.url ? ` · ${d.url}` : ''}</p>
                    </div>
                    <StatusPill status={d.status} />
                  </div>
                ))}
              </div>
            ) : (
              <p className="rounded-xl bg-lav-50 px-4 py-4 text-xs text-muted">Not deployed yet.</p>
            )}
          </Card>

          <Card>
            <SectionHeader title="Artifacts" subtitle={`${repo.artifacts?.length || 0}`} />
            {repo.artifacts?.length ? (
              <div className="space-y-2">
                {repo.artifacts.slice(0, 6).map((a) => (
                  <div key={a.id} className="flex items-center gap-2.5 rounded-xl bg-lav-50 px-3 py-2 text-xs">
                    <Code2 className="h-3.5 w-3.5 shrink-0 text-brand-500" />
                    <span className="min-w-0 flex-1 truncate font-semibold text-ink">{a.name}</span>
                    <span className="text-[11px] text-muted">{a.expired ? 'expired' : fmtDate(a.created_at, false)}</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="rounded-xl bg-lav-50 px-4 py-4 text-xs text-muted">No artifacts.</p>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

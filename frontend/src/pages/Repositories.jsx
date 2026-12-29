import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { FolderGit2, GitBranch, Globe, Lock, Play, Plus, ArrowUpRight, Loader2, Container } from 'lucide-react';
import { useApi } from '../hooks/useApi';
import { useLiveReload } from '../hooks/useSocket';
import { useAuth } from '../auth/AuthContext';
import { post } from '../services/api';
import { Badge, Button, Card, EmptyState, ErrorBanner, InfoNote, LoadingBlock, PageHead, StatusPill } from '../components/ui';
import { fmtDate, initials, timeAgo } from '../lib/format';

export default function Repositories() {
  const navigate = useNavigate();
  const { admin } = useAuth();
  const { data, loading, error, reload } = useApi('/repositories');
  const { data: settings } = useApi('/settings', { enabled: admin });
  const [runBusy, setRunBusy] = useState(null);
  const [runError, setRunError] = useState(null);
  useLiveReload(['repository:update', 'pipeline:update'], reload);

  const repositories = data?.repositories || [];

  const runPipeline = async (repo) => {
    setRunBusy(repo.id);
    setRunError(null);
    try {
      const res = await post(`/repositories/${repo.id}/pipeline`, { branch: repo.selectedBranch || repo.defaultBranch });
      navigate(`/pipelines/${res.pipeline.id}`);
    } catch (err) {
      setRunError(err?.response?.data?.error?.message || 'Could not trigger the pipeline.');
    } finally {
      setRunBusy(null);
    }
  };

  return (
    <div>
      <PageHead
        eyebrow="GitHub"
        title="Repositories"
        subtitle="Your connected GitHub projects. Open one to analyze its structure, choose a branch and run the pipeline."
        actions={
          admin ? (
            <Link to="/repositories/connect">
              <Button variant="dark" icon={Plus}>Connect Repository</Button>
            </Link>
          ) : null
        }
      />

      {admin && !settings?.settings?.github?.configured ? (
        <InfoNote tone="warn" className="mb-5">
          No GitHub token is configured. Public repositories can be read, but private repositories and pipeline triggers need a token.{' '}
          <Link to="/settings" className="font-bold underline underline-offset-2">Add a token in Settings</Link>.
        </InfoNote>
      ) : null}

      {runError ? <ErrorBanner message={runError} className="mb-5" /> : null}
      {error ? <ErrorBanner message={error} onRetry={reload} className="mb-5" /> : null}

      {loading && !data ? (
        <Card><LoadingBlock label="Loading repositories…" /></Card>
      ) : repositories.length === 0 ? (
        <Card>
          <EmptyState
            icon={FolderGit2}
            title="No repositories connected yet"
            text="Paste a GitHub repository URL, for example https://github.com/username/student-management-system. DevFlow reads its branches, latest commit and project structure."
            action={admin ? <Link to="/repositories/connect"><Button variant="dark" icon={Plus}>Connect your first repository</Button></Link> : null}
          />
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 2xl:grid-cols-3">
          {repositories.map((repo) => (
            <Card key={repo.id} className="flex flex-col gap-4 transition hover:border-ink/20">
              <div className="flex items-start gap-3">
                <span className="grid h-11 w-11 shrink-0 place-items-center rounded-[10px] bg-ink font-mono text-[11px] font-medium text-mint">
                  {initials(repo.name)}
                </span>
                <div className="min-w-0 flex-1">
                  <Link to={`/repositories/${repo.id}`} className="flex items-center gap-2">
                    <h3 className="font-display truncate text-[18px] font-medium tracking-tight text-ink hover:text-brand-600">{repo.name}</h3>
                    <ArrowUpRight className="h-4 w-4 shrink-0 text-lav-400" />
                  </Link>
                  <p className="truncate text-xs text-muted">{repo.owner} · {repo.language || repo.analysis?.projectKind || 'Unknown language'}</p>
                </div>
                <Badge tone={repo.visibility === 'private' ? 'dark' : 'neutral'}>
                  {repo.visibility === 'private' ? <Lock className="h-3 w-3" /> : <Globe className="h-3 w-3" />}
                  {repo.visibility}
                </Badge>
              </div>

              <p className="min-h-[2.4rem] text-xs leading-relaxed text-ink-soft">{repo.description || 'No repository description.'}</p>

              <div className="flex flex-wrap gap-1.5">
                <Badge tone="info">{repo.analysis?.projectKind || 'Unknown project'}</Badge>
                {repo.analysis?.supported ? <Badge tone="success">Supported</Badge> : <Badge tone="warning">Not supported yet</Badge>}
                {repo.ciReady ? <Badge tone="success">Workflow ready</Badge> : <Badge tone="neutral">No DevFlow workflow</Badge>}
              </div>

              <div className="grid grid-cols-3 gap-2 rounded-xl border border-line bg-paper-warm p-3 text-center">
                <div>
                  <p className="font-display text-xl font-medium leading-none tracking-tight text-ink">{repo.pipelineCount}</p>
                  <p className="mt-1.5 font-mono text-[9px] font-medium uppercase tracking-[0.08em] text-muted">Pipelines</p>
                </div>
                <div>
                  <p className="font-display text-xl font-medium leading-none tracking-tight text-emerald-700">{repo.successCount}</p>
                  <p className="mt-1.5 font-mono text-[9px] font-medium uppercase tracking-[0.08em] text-muted">Succeeded</p>
                </div>
                <div>
                  <p className="font-display text-xl font-medium leading-none tracking-tight text-rose-600">{repo.failureCount}</p>
                  <p className="mt-1.5 font-mono text-[9px] font-medium uppercase tracking-[0.08em] text-muted">Failed</p>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 text-[11px] text-muted">
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <GitBranch className="h-3.5 w-3.5 shrink-0 text-lav-500" />
                  <span className="truncate">{repo.selectedBranch || repo.defaultBranch}</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Container className="h-3.5 w-3.5 text-lav-500" />
                  {repo.deploymentStatus ? <StatusPill status={repo.deploymentStatus} /> : <span>Not deployed</span>}
                </span>
              </div>
              <p className="text-[10px] text-muted">Latest commit {repo.latestCommit?.date ? fmtDate(repo.latestCommit.date) : '—'} · updated {timeAgo(repo.updatedAt)}</p>

              <div className="mt-auto flex items-center gap-2">
                <Link to={`/repositories/${repo.id}`} className="flex-1">
                  <Button variant="outline" className="w-full">Open project</Button>
                </Link>
                {admin ? (
                  <Button
                    variant="dark"
                    icon={runBusy === repo.id ? Loader2 : Play}
                    disabled={!repo.ciReady || runBusy !== null}
                    title={repo.ciReady ? 'Run the DevFlow workflow on the selected branch' : 'Add the DevFlow workflow file to enable pipelines'}
                    onClick={() => runPipeline(repo)}
                  >
                    {runBusy === repo.id ? 'Starting…' : 'Run'}
                  </Button>
                ) : null}
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

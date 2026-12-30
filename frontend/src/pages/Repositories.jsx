import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { FolderGit2, GitBranch, Play, Plus, ArrowUpRight, Loader2, Container } from 'lucide-react';
import { useApi } from '../hooks/useApi';
import { useLiveReload } from '../hooks/useSocket';
import { useAuth } from '../auth/AuthContext';
import { post } from '../services/api';
import { Badge, Button, Card, EmptyState, ErrorBanner, LoadingBlock, PageHead, StatusPill } from '../components/ui';
import { initials, timeAgo } from '../lib/format';

export default function Repositories() {
  const navigate = useNavigate();
  const { admin } = useAuth();
  const { data, loading, error, reload } = useApi('/repositories');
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
        actions={
          admin ? (
            <Link to="/repositories/connect">
              <Button variant="dark" icon={Plus}>Connect Repository</Button>
            </Link>
          ) : null
        }
      />

      {runError ? <ErrorBanner message={runError} className="mb-5" /> : null}
      {error ? <ErrorBanner message={error} onRetry={reload} className="mb-5" /> : null}

      {loading && !data ? (
        <Card><LoadingBlock label="Loading repositories…" /></Card>
      ) : repositories.length === 0 ? (
        <Card>
          <EmptyState
            icon={FolderGit2}
            title="No repositories connected"
            text="Connect a GitHub repository to get started."
            action={admin ? <Link to="/repositories/connect"><Button variant="dark" icon={Plus}>Connect repository</Button></Link> : null}
          />
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 2xl:grid-cols-3">
          {repositories.map((repo) => (
            <Card key={repo.id} className="flex flex-col gap-4 p-4 transition hover:border-ink/20 sm:p-5">
              <div className="flex items-start gap-3">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-[10px] bg-ink font-mono text-[11px] font-medium text-mint">
                  {initials(repo.name)}
                </span>
                <div className="min-w-0 flex-1">
                  <Link to={`/repositories/${repo.id}`} className="flex items-center gap-2">
                    <h3 className="font-display truncate text-[17px] font-medium tracking-tight text-ink hover:text-brand-600">{repo.name}</h3>
                    <ArrowUpRight className="h-4 w-4 shrink-0 text-lav-400" />
                  </Link>
                  <p className="truncate text-xs text-muted">{repo.owner} · {repo.language || repo.analysis?.projectKind || 'Unknown'}</p>
                </div>
                <Badge tone={repo.visibility === 'private' ? 'dark' : 'neutral'}>{repo.visibility}</Badge>
              </div>

              {repo.description ? <p className="truncate text-xs text-ink-soft">{repo.description}</p> : null}

              <div className="flex flex-wrap items-center gap-1.5">
                {repo.ciReady ? <Badge tone="success">Workflow ready</Badge> : <Badge tone="neutral">No workflow</Badge>}
                {repo.deploymentStatus ? <StatusPill status={repo.deploymentStatus} /> : null}
              </div>

              <div className="grid grid-cols-3 gap-2 rounded-xl border border-line bg-paper-warm px-3 py-2.5 text-center">
                <div>
                  <p className="font-display text-lg font-medium leading-none text-ink">{repo.pipelineCount}</p>
                  <p className="mt-1 font-mono text-[9px] uppercase tracking-[0.08em] text-muted">Runs</p>
                </div>
                <div>
                  <p className="font-display text-lg font-medium leading-none text-emerald-700">{repo.successCount}</p>
                  <p className="mt-1 font-mono text-[9px] uppercase tracking-[0.08em] text-muted">Succeeded</p>
                </div>
                <div>
                  <p className="font-display text-lg font-medium leading-none text-rose-600">{repo.failureCount}</p>
                  <p className="mt-1 font-mono text-[9px] uppercase tracking-[0.08em] text-muted">Failed</p>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 text-[11px] text-muted">
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <GitBranch className="h-3.5 w-3.5 shrink-0 text-lav-500" />
                  <span className="truncate">{repo.selectedBranch || repo.defaultBranch}</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Container className="h-3.5 w-3.5 text-lav-500" />
                  {timeAgo(repo.updatedAt)}
                </span>
              </div>

              {admin ? (
                <div className="mt-auto">
                  <Button
                    variant="dark"
                    size="sm"
                    className="w-full"
                    icon={runBusy === repo.id ? Loader2 : Play}
                    disabled={!repo.ciReady || runBusy !== null}
                    title={repo.ciReady ? 'Run the DevFlow workflow on the selected branch' : 'Add the DevFlow workflow file to enable pipelines'}
                    onClick={() => runPipeline(repo)}
                  >
                    {runBusy === repo.id ? 'Starting…' : 'Run Pipeline'}
                  </Button>
                </div>
              ) : null}
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, GitBranch, History, Loader2, RefreshCw } from 'lucide-react';
import { useApi } from '../hooks/useApi';
import { useLiveReload } from '../hooks/useSocket';
import { useAuth } from '../auth/AuthContext';
import { getErrorMessage, post } from '../services/api';
import { Button, Card, EmptyState, ErrorBanner, IconTile, InfoNote, LoadingBlock, PageHead, StatusPill } from '../components/ui';
import { firstLine, fmtDate, fmtDuration, runStatus, shortSha, timeAgo } from '../lib/format';

const STATUS_FILTERS = [
  { value: '', label: 'All statuses' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'queued', label: 'Queued' },
  { value: 'completed', label: 'Completed' },
];

const CONCLUSION_FILTERS = [
  { value: '', label: 'Any result' },
  { value: 'success', label: 'Succeeded' },
  { value: 'failure', label: 'Failed' },
  { value: 'cancelled', label: 'Cancelled' },
];

export default function Pipelines() {
  const { admin } = useAuth();
  const [repositoryId, setRepositoryId] = useState('');
  const [status, setStatus] = useState('');
  const [conclusion, setConclusion] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [syncNote, setSyncNote] = useState(null);
  const [syncError, setSyncError] = useState(null);
  const { data: repoData } = useApi('/repositories');
  const path = useMemo(() => {
    const q = new URLSearchParams();
    if (repositoryId) q.set('repositoryId', repositoryId);
    if (status) q.set('status', status);
    if (conclusion) q.set('conclusion', conclusion);
    return `/pipelines?${q.toString()}`;
  }, [repositoryId, status, conclusion]);
  const { data, loading, error, reload } = useApi(path);
  useLiveReload(['pipeline:update', 'pipeline:stages'], reload);

  const pipelines = data?.pipelines || [];

  const syncNow = async () => {
    if (syncing) return;
    setSyncing(true);
    setSyncError(null);
    setSyncNote(null);
    try {
      const res = await post('/pipelines/sync', {}, { timeout: 180000 });
      const summary = res?.sync || {};
      const changes = [];
      if (summary.newRuns) changes.push(`${summary.newRuns} new run${summary.newRuns === 1 ? '' : 's'} imported`);
      if (summary.updatedRuns) changes.push(`${summary.updatedRuns} run${summary.updatedRuns === 1 ? '' : 's'} updated`);
      if (changes.length > 0) {
        setSyncNote(`Synced with GitHub Actions: ${changes.join(', ')} (${summary.total || 0} recent run${summary.total === 1 ? '' : 's'} checked).`);
      } else {
        setSyncNote(`Sync complete. Everything is up to date (${summary.total || 0} recent run${summary.total === 1 ? '' : 's'} checked).`);
      }
      if (Array.isArray(summary.errors) && summary.errors.length > 0) {
        setSyncError(`Some workflow runs could not be synced: ${summary.errors.slice(0, 3).join('; ')}${summary.errors.length > 3 ? ' …' : ''}`);
      }
      reload();
    } catch (err) {
      setSyncError(getErrorMessage(err));
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div>
      <PageHead
        eyebrow="CI/CD"
        title="Pipelines"
        subtitle="Every GitHub Actions run that DevFlow triggered or imported. Open a run to see each stage, step and log."
        actions={
          <div className="flex items-center gap-2">
            <Button variant="soft" icon={RefreshCw} onClick={reload}>Refresh</Button>
            {admin ? (
              <Button variant="dark" icon={syncing ? Loader2 : RefreshCw} onClick={syncNow} disabled={syncing}>
                {syncing ? 'Syncing…' : 'Sync now'}
              </Button>
            ) : null}
          </div>
        }
      />

      <Card className="mb-5 p-4 sm:p-5">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <select className="input" value={repositoryId} onChange={(e) => setRepositoryId(e.target.value)} aria-label="Filter by repository">
            <option value="">All repositories</option>
            {(repoData?.repositories || []).map((r) => (
              <option key={r.id} value={r.id}>{r.fullName}</option>
            ))}
          </select>
          <select className="input" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter by status">
            {STATUS_FILTERS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
          </select>
          <select className="input" value={conclusion} onChange={(e) => setConclusion(e.target.value)} aria-label="Filter by result">
            {CONCLUSION_FILTERS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
          </select>
        </div>
      </Card>

      {error ? <ErrorBanner message={error} onRetry={reload} className="mb-5" /> : null}
      {syncError ? <ErrorBanner message={syncError} className="mb-5" /> : null}
      {syncNote ? <InfoNote tone="success" className="mb-5">{syncNote}</InfoNote> : null}

      {loading && !data ? (
        <Card><LoadingBlock label="Loading pipeline runs…" /></Card>
      ) : pipelines.length === 0 ? (
        <Card>
          <EmptyState
            icon={History}
            title="No pipeline runs match"
            text="Open a connected repository and click Run Pipeline. Existing workflow runs can be imported from the repository page."
            action={<Link to="/repositories"><Button variant="dark">Go to repositories</Button></Link>}
          />
        </Card>
      ) : (
        <div className="space-y-3">
          {pipelines.map((run, i) => {
            const st = runStatus(run);
            return (
              <Link key={run.id} to={`/pipelines/${run.id}`} className="card flex items-center gap-3 p-4 transition hover:-translate-y-0.5 hover:border-ink/25 sm:gap-4 sm:p-5">
                <span className="hidden w-7 shrink-0 font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-muted sm:block">{String(i + 1).padStart(2, '0')}</span>
                <IconTile icon={GitBranch} tone={st === 'success' ? 'ok' : st === 'failure' ? 'bad' : 'brand'} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-sm font-semibold text-ink">{run.repository_full_name}</p>
                    <span className="rounded-md bg-ink px-2 py-1 font-mono text-[10px] font-medium leading-none text-mint">#{run.run_number || run.id}</span>
                    <span className="rounded-md border border-line bg-white px-2 py-1 font-mono text-[10px] leading-none text-ink-soft">{run.branch || '—'}</span>
                  </div>
                  <p className="mt-1 truncate text-xs text-muted">
                    {firstLine(run.commit_message, 70) || 'No commit message'}
                    {run.commit_sha ? ` · ${shortSha(run.commit_sha)}` : ''}
                  </p>
                  <p className="mt-1 text-[11px] text-muted">
                    {run.event ? `${run.event.replace(/_/g, ' ')} · ` : ''}{run.actor ? `${run.actor} · ` : ''}
                    {fmtDate(run.created_at)}{run.duration_ms !== null && run.duration_ms !== undefined ? ` · ${fmtDuration(run.duration_ms)}` : ''} · {timeAgo(run.created_at)}
                  </p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1.5">
                  <StatusPill status={st} pulse={run.status !== 'completed'} />
                  <span className="hidden text-[11px] text-muted sm:block">{run.stage_count} stage{run.stage_count === 1 ? '' : 's'}</span>
                </div>
                <ChevronRight className="hidden h-4 w-4 shrink-0 text-lav-400 sm:block" />
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}

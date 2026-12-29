import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown, ChevronUp, FileText, Filter, RefreshCw, ScrollText, TestTube2, Container, Package, Rocket, Terminal, X } from 'lucide-react';
import { useApi } from '../hooks/useApi';
import { useLiveReload } from '../hooks/useSocket';
import { Badge, Button, Card, EmptyState, ErrorBanner, IconTile, LoadingBlock, PageHead, StatusPill } from '../components/ui';
import { fmtDate, timeAgo } from '../lib/format';

const TYPE_OPTIONS = [
  { value: 'all', label: 'All sources' },
  { value: 'build', label: 'Build logs' },
  { value: 'test', label: 'Test logs' },
  { value: 'pipeline', label: 'CI/CD pipeline logs' },
  { value: 'docker', label: 'Docker image logs' },
  { value: 'deployment', label: 'Deployment logs' },
];

const STATUS_OPTIONS = [
  { value: '', label: 'Any status' },
  { value: 'success', label: 'Succeeded' },
  { value: 'failure', label: 'Failed' },
  { value: 'pushed', label: 'Pushed' },
  { value: 'not_pushed', label: 'Not pushed' },
  { value: 'running', label: 'Running' },
  { value: 'stopped', label: 'Stopped' },
  { value: 'rolled_back', label: 'Rolled back' },
];

const SOURCE_ICON = {
  pipeline: Terminal,
  build: Terminal,
  test: TestTube2,
  docker: Package,
  deployment: Rocket,
  application: Container,
};

function LogEntry({ entry, defaultOpen }) {
  const [open, setOpen] = useState(Boolean(defaultOpen));
  const Icon = SOURCE_ICON[entry.source] || FileText;
  return (
    <Card className="p-4 transition hover:border-ink/20 sm:p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <IconTile icon={Icon} tone={entry.source === 'docker' ? 'brand' : entry.source === 'deployment' ? 'dark' : 'lav'} size="sm" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-bold text-ink">{entry.title}</p>
              <Badge tone="neutral">{entry.source}</Badge>
              <StatusPill status={entry.status} />
            </div>
            <p className="mt-1 text-[11px] text-muted">{entry.subtitle} · {fmtDate(entry.timestamp)} ({timeAgo(entry.timestamp)})</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {entry.pipelineRunId ? (
            <Link to={`/pipelines/${entry.pipelineRunId}`}>
              <Button variant="outline" size="sm">Open run</Button>
            </Link>
          ) : null}
          {entry.url ? (
            <a href={entry.url} target="_blank" rel="noreferrer">
              <Button variant="outline" size="sm">GitHub</Button>
            </a>
          ) : null}
          <Button variant="soft" size="sm" icon={open ? ChevronUp : ChevronDown} onClick={() => setOpen((v) => !v)}>
            {open ? 'Hide' : 'Show log'}
          </Button>
        </div>
      </div>
      {open ? <pre className="code-block mt-3">{entry.body || '(empty log)'}</pre> : null}
    </Card>
  );
}

export default function Logs() {
  const [repositoryId, setRepositoryId] = useState('');
  const [type, setType] = useState('all');
  const [status, setStatus] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [search, setSearch] = useState('');
  const [applied, setApplied] = useState({ repositoryId: '', type: 'all', status: '', from: '', to: '', search: '' });

  const path = useMemo(() => {
    const q = new URLSearchParams();
    if (applied.repositoryId) q.set('repositoryId', applied.repositoryId);
    if (applied.type && applied.type !== 'all') q.set('type', applied.type);
    if (applied.status) q.set('status', applied.status);
    if (applied.from) q.set('from', new Date(`${applied.from}T00:00:00`).toISOString());
    if (applied.to) q.set('to', new Date(`${applied.to}T23:59:59`).toISOString());
    if (applied.search) q.set('search', applied.search);
    q.set('limit', '150');
    return `/logs?${q.toString()}`;
  }, [applied]);

  const { data, loading, error, reload } = useApi(path);
  useLiveReload(['pipeline:update', 'deployment:update', 'docker:image'], reload);

  const apply = (e) => {
    e.preventDefault();
    setApplied({ repositoryId, type, status, from, to, search });
  };
  const clear = () => {
    setRepositoryId('');
    setType('all');
    setStatus('');
    setFrom('');
    setTo('');
    setSearch('');
    setApplied({ repositoryId: '', type: 'all', status: '', from: '', to: '', search: '' });
  };

  const logs = data?.logs || [];
  const hasFilter = applied.repositoryId || applied.type !== 'all' || applied.status || applied.from || applied.to || applied.search;

  return (
    <div>
      <PageHead
        eyebrow="Observability"
        title="Logs & history"
        subtitle="CI/CD execution logs, build and test output, Docker image logs and deployment logs in one timeline."
        actions={<Button variant="soft" icon={RefreshCw} onClick={reload}>Refresh</Button>}
      />

      <Card className="mb-5 p-4 sm:p-5">
        <form onSubmit={apply} className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-6">
          <select className="input" value={repositoryId} onChange={(e) => setRepositoryId(e.target.value)} aria-label="Repository">
            <option value="">All repositories</option>
            {(data?.repositories || []).map((r) => <option key={r.id} value={r.id}>{r.full_name}</option>)}
          </select>
          <select className="input" value={type} onChange={(e) => setType(e.target.value)} aria-label="Log source">
            {TYPE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <select className="input" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
            {STATUS_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From date" />
          <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To date" />
          <div className="flex gap-2">
            <input className="input min-w-0 flex-1" placeholder="Search logs" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search logs" />
            <Button type="submit" variant="dark" icon={Filter}>Apply</Button>
          </div>
        </form>
        {hasFilter ? (
          <button type="button" onClick={clear} className="mt-3 inline-flex items-center gap-1 text-[11px] font-bold text-brand-600 hover:text-brand-700">
            <X className="h-3.5 w-3.5" /> Clear filters
          </button>
        ) : null}
      </Card>

      {error ? <ErrorBanner message={error} onRetry={reload} className="mb-5" /> : null}

      {loading && !data ? (
        <Card><LoadingBlock label="Loading logs…" /></Card>
      ) : logs.length === 0 ? (
        <Card>
          <EmptyState
            icon={ScrollText}
            title="No logs match these filters"
            text="Logs appear after a pipeline run or a deployment completes. Try clearing the filters, or run a pipeline to create logs."
          />
        </Card>
      ) : (
        <div className="space-y-3">
          {logs.map((entry, i) => (
            <LogEntry key={entry.id} entry={entry} defaultOpen={i === 0 && false} />
          ))}
        </div>
      )}
    </div>
  );
}

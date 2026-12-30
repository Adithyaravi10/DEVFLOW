import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ArrowUpRight,
  CheckCircle2,
  FolderGit2,
  GitBranch,
  HeartPulse,
  Play,
  Plus,
  Rocket,
  X,
  Activity,
  XCircle,
  Loader2,
} from 'lucide-react';
import { useApi } from '../hooks/useApi';
import { useLiveReload } from '../hooks/useSocket';
import { useAuth } from '../auth/AuthContext';
import { post } from '../services/api';
import { Button, Card, EmptyState, ErrorBanner, IconTile, SectionHeader, Spinner, StatusPill, ViewAllLink } from '../components/ui';
import { DockerNotice } from '../components/DockerNotice';
import { firstLine, fmtDate, fmtDuration, initials, runStatus, timeAgo } from '../lib/format';

const HEALTH_COLORS = { healthy: '#0e8a5f', unhealthy: '#c4453c', unavailable: '#b06a1f', pending: '#735cff' };
const CHART_SUCCESS = '#735cff';
const CHART_FAILED = '#cf8a80';
const CHART_GRID = '#ece7e3';
const CHART_TICK = '#8b7f7a';

function ChartTooltip({ active, payload, label }) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="rounded-lg bg-ink px-3 py-2 font-mono text-[10.5px] text-white shadow-float">
      <p className="mb-1 font-medium uppercase tracking-[0.08em] text-white/60">{fmtDate(label, false)}</p>
      {payload.map((p) => (
        <p key={p.dataKey} className="flex items-center gap-2">
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: p.color }} />
          <span className="text-white/70">{p.dataKey === 'success' ? 'Succeeded' : 'Failed'}</span>
          <span className="ml-auto font-medium">{p.value}</span>
        </p>
      ))}
    </div>
  );
}

function QuickRun({ repos, onClose }) {
  const navigate = useNavigate();
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState(null);
  const ready = (repos || []).filter((r) => r.ciReady);

  const run = async (repo) => {
    setBusyId(repo.id);
    setError(null);
    try {
      const res = await post(`/repositories/${repo.id}/pipeline`, { branch: repo.selectedBranch });
      onClose();
      navigate(`/pipelines/${res.pipeline.id}`);
    } catch (err) {
      setError(err?.response?.data?.error?.message || err.message || 'Could not trigger the pipeline.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="absolute right-0 z-30 mt-2 w-[340px] max-w-[86vw]">
      <div className="card p-4 shadow-float">
        <div className="mb-3 flex items-center justify-between">
          <p className="overline-label text-muted">Run a pipeline</p>
          <button type="button" onClick={onClose} className="grid h-7 w-7 place-items-center rounded-lg border border-line bg-white text-ink transition hover:bg-lav-100" aria-label="Close">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
        {error ? <ErrorBanner message={error} className="mb-3" /> : null}
        {ready.length === 0 ? (
          <p className="rounded-xl border border-line bg-paper-warm px-4 py-3 text-xs text-muted">
            No repository is ready for CI/CD.{' '}
            <Link to="/repositories/connect" className="font-semibold text-brand-600">Connect a repository</Link>
          </p>
        ) : (
          <div className="thin-scroll max-h-[280px] space-y-2 overflow-y-auto pr-0.5">
            {ready.map((repo) => (
              <div key={repo.id} className="flex items-center gap-3 rounded-xl border border-line bg-paper-warm px-3 py-2.5">
                <span className="grid h-8 w-8 place-items-center rounded-lg bg-ink font-mono text-[10px] font-medium text-mint">
                  {initials(repo.name)}
                </span>
                <div className="min-w-0 flex-1 leading-tight">
                  <p className="truncate text-xs font-semibold text-ink">{repo.fullName}</p>
                  <p className="mt-0.5 truncate font-mono text-[9.5px] uppercase tracking-[0.06em] text-muted">{repo.selectedBranch || repo.defaultBranch}</p>
                </div>
                <Button size="sm" variant="dark" icon={busyId === repo.id ? Loader2 : Play} disabled={busyId !== null} onClick={() => run(repo)}>
                  {busyId === repo.id ? 'Starting…' : 'Run'}
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function StatCard({ icon, tone = 'lav', value, label }) {
  return (
    <Card className="flex items-center gap-3 p-4">
      <IconTile icon={icon} tone={tone} size="sm" />
      <div className="min-w-0">
        <p className="font-display text-[24px] font-medium leading-none tracking-[-0.03em] text-ink">{value}</p>
        <p className="mt-1.5 truncate font-mono text-[9.5px] font-medium uppercase tracking-[0.08em] text-muted">{label}</p>
      </div>
    </Card>
  );
}

export default function Dashboard() {
  const { admin } = useAuth();
  const [runOpen, setRunOpen] = useState(false);
  const { data, loading, error, reload } = useApi('/dashboard');
  const { data: repoData } = useApi('/repositories');
  useLiveReload(['pipeline:update', 'deployment:update', 'container:update', 'health:update', 'docker:image', 'notification:new'], reload);

  const stats = data?.stats;
  const health = stats?.health;
  const series = data?.pipelineSeries || [];
  const healthPie = useMemo(
    () =>
      health
        ? [
            { key: 'healthy', label: 'Healthy', value: health.healthy },
            { key: 'unhealthy', label: 'Unhealthy', value: health.unhealthy },
            { key: 'unavailable', label: 'Unavailable', value: health.unavailable },
            { key: 'pending', label: 'Pending', value: health.pending },
          ].filter((d) => d.value > 0)
        : [],
    [health]
  );

  if (loading && !data) {
    return (
      <Card className="flex items-center justify-center gap-2 py-16 text-sm text-muted">
        <Spinner /> Loading…
      </Card>
    );
  }

  return (
    <div>
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="overline-label text-brand-600">Dashboard</p>
          <h1 className="font-display mt-2 text-[32px] font-medium leading-[1.05] tracking-[-0.035em] text-ink">Overview</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {admin ? (
            <>
              <div className="relative">
                <Button variant="outline" icon={Play} onClick={() => setRunOpen((v) => !v)}>
                  Run Pipeline
                </Button>
                {runOpen ? <QuickRun repos={repoData?.repositories} onClose={() => setRunOpen(false)} /> : null}
              </div>
              <Link to="/repositories/connect">
                <Button variant="dark" icon={Plus}>Connect Repository</Button>
              </Link>
            </>
          ) : (
            <Link to="/login" className="btn btn-outline btn-sm">Admin login</Link>
          )}
        </div>
      </div>

      {error ? <ErrorBanner message={error} onRetry={reload} className="mb-5" /> : null}
      <DockerNotice docker={data?.docker} action="Docker features" />

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1.6fr_1fr]">
        <section className="hero-card flex flex-col justify-between p-6 sm:p-8">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="overline-label text-brand-600">Pipeline overview</p>
              <h2 className="font-display mt-4 text-[32px] font-medium leading-[1.05] tracking-[-0.03em] text-ink sm:text-[42px]">
                {stats?.pipelines?.total
                  ? `${stats.pipelines.successful ?? 0} successful run${stats.pipelines.successful === 1 ? '' : 's'}.`
                  : 'Ready for your first pipeline.'}
              </h2>
              {stats?.pipelines?.total ? (
                <p className="mt-3 text-sm text-ink-soft">
                  {stats.pipelines.failed} failed · {stats.pipelines.active} in progress · {stats.pipelines.total} total
                </p>
              ) : null}
            </div>
            <Link
              to="/pipelines"
              aria-label="Open pipelines"
              className="grid h-11 w-11 shrink-0 place-items-center rounded-[10px] bg-ink text-white transition hover:bg-brand-500"
            >
              <ArrowUpRight className="h-5 w-5" />
            </Link>
          </div>

          <div className="mt-8 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {[
              ['Total runs', stats?.pipelines?.total ?? 0],
              ['Succeeded', stats?.pipelines?.successful ?? 0],
              ['Failed', stats?.pipelines?.failed ?? 0],
              ['In progress', stats?.pipelines?.active ?? 0],
            ].map(([label, value]) => (
              <div key={label} className="rounded-xl border border-line bg-white px-3.5 py-3">
                <p className="font-display text-[24px] font-medium leading-none tracking-tight text-ink">{value}</p>
                <p className="mt-1.5 font-mono text-[9px] font-medium uppercase tracking-[0.1em] text-muted">{label}</p>
              </div>
            ))}
          </div>
        </section>

        <Card className="flex flex-col">
          <SectionHeader title="Application health" action={<ViewAllLink to="/monitoring">Monitoring</ViewAllLink>} />
          {healthPie.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-line bg-paper-warm px-4 py-6 text-center">
              <HeartPulse className="mb-2 h-5 w-5 text-lav-400" />
              <p className="text-xs font-semibold text-ink">No health checks yet</p>
            </div>
          ) : (
            <div className="flex flex-1 items-center gap-4">
              <div className="relative h-[140px] w-[140px] shrink-0">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={healthPie} dataKey="value" nameKey="label" innerRadius={44} outerRadius={64} paddingAngle={4} stroke="none">
                      {healthPie.map((entry) => (
                        <Cell key={entry.key} fill={HEALTH_COLORS[entry.key]} />
                      ))}
                    </Pie>
                  </PieChart>
                </ResponsiveContainer>
                <div className="absolute inset-0 grid place-items-center">
                  <div className="text-center leading-none">
                    <p className="font-display text-3xl font-medium tracking-tight text-ink">{health.healthy}</p>
                    <p className="mt-1.5 font-mono text-[9px] font-medium uppercase tracking-[0.1em] text-muted">healthy</p>
                  </div>
                </div>
              </div>
              <div className="flex-1 space-y-2.5">
                {healthPie.map((entry) => (
                  <div key={entry.key} className="flex items-center gap-2 text-xs">
                    <span className="h-2 w-2 rounded-full" style={{ background: HEALTH_COLORS[entry.key] }} />
                    <span className="text-ink-soft">{entry.label}</span>
                    <span className="ml-auto font-mono text-[11px] font-medium text-ink">{entry.value}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Card>
      </div>

      <div className="mt-5 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard icon={FolderGit2} value={stats?.repositories ?? 0} label="Repositories" />
        <StatCard icon={CheckCircle2} tone="ok" value={stats?.pipelines?.successful ?? 0} label="Successful pipelines" />
        <StatCard icon={XCircle} tone="bad" value={stats?.pipelines?.failed ?? 0} label="Failed pipelines" />
        <StatCard icon={Rocket} tone="brand" value={stats?.deployments?.active ?? 0} label="Active deployments" />
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-[1.6fr_1fr]">
        <Card>
          <SectionHeader
            title="Pipeline activity"
            subtitle="Completed runs per day, last 7 days"
            action={
              <div className="flex items-center gap-3 font-mono text-[9.5px] font-medium uppercase tracking-[0.08em] text-ink-soft">
                <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-brand-500" /> Succeeded</span>
                <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-[#cf8a80]" /> Failed</span>
              </div>
            }
          />
          <div className="h-[230px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={series} margin={{ top: 10, right: 8, left: -22, bottom: 0 }}>
                <defs>
                  <linearGradient id="gradSuccess" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={CHART_SUCCESS} stopOpacity={0.3} />
                    <stop offset="100%" stopColor={CHART_SUCCESS} stopOpacity={0.02} />
                  </linearGradient>
                  <linearGradient id="gradFailed" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={CHART_FAILED} stopOpacity={0.3} />
                    <stop offset="100%" stopColor={CHART_FAILED} stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="4 6" stroke={CHART_GRID} vertical={false} />
                <XAxis dataKey="day" tickFormatter={(d) => fmtDate(d, false).replace(/,.*/, '')} tick={{ fontSize: 10, fill: CHART_TICK, fontFamily: 'IBM Plex Mono' }} axisLine={false} tickLine={false} />
                <YAxis allowDecimals={false} tick={{ fontSize: 10, fill: CHART_TICK, fontFamily: 'IBM Plex Mono' }} axisLine={false} tickLine={false} />
                <Tooltip content={<ChartTooltip />} cursor={{ stroke: '#d7d0ca', strokeDasharray: '4 4' }} />
                <Area type="monotone" dataKey="success" stroke={CHART_SUCCESS} strokeWidth={2.5} fill="url(#gradSuccess)" dot={{ r: 3, fill: CHART_SUCCESS, strokeWidth: 0 }} activeDot={{ r: 5 }} />
                <Area type="monotone" dataKey="failed" stroke={CHART_FAILED} strokeWidth={2.5} fill="url(#gradFailed)" dot={{ r: 3, fill: CHART_FAILED, strokeWidth: 0 }} activeDot={{ r: 5 }} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Card>

        <Card>
          <SectionHeader title="Recent pipeline runs" action={<ViewAllLink to="/pipelines" />} />
          {data?.recentPipelines?.length ? (
            <div className="space-y-1.5">
              {data.recentPipelines.map((run) => (
                <Link key={run.id} to={`/pipelines/${run.id}`} className="flex items-center gap-3 rounded-xl px-2 py-2 transition hover:bg-paper-warm">
                  <IconTile icon={GitBranch} tone={runStatus(run) === 'success' ? 'ok' : runStatus(run) === 'failure' ? 'bad' : 'lav'} size="sm" />
                  <div className="min-w-0 flex-1 leading-tight">
                    <p className="truncate text-sm font-semibold text-ink">
                      {run.repository_name} <span className="font-mono text-[11px] font-normal text-muted">#{run.run_number || run.id}</span>
                    </p>
                    <p className="mt-0.5 truncate text-[11px] text-muted">{firstLine(run.commit_message, 46) || run.branch || '—'}</p>
                  </div>
                  <div className="text-right">
                    <StatusPill status={runStatus(run)} />
                    <p className="mt-1 font-mono text-[9px] uppercase tracking-[0.06em] text-muted">{timeAgo(run.created_at)} · {fmtDuration(run.duration_ms)}</p>
                  </div>
                </Link>
              ))}
            </div>
          ) : (
            <EmptyState icon={Activity} title="No pipeline runs yet" text="Runs appear here after you trigger a pipeline." />
          )}
        </Card>
      </div>
    </div>
  );
}

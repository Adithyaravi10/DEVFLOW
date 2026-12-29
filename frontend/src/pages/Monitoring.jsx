import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Activity, Cpu, ExternalLink, HeartPulse, Loader2, MemoryStick, RefreshCw, Stethoscope } from 'lucide-react';
import { useApi } from '../hooks/useApi';
import { useLiveReload } from '../hooks/useSocket';
import { useAuth } from '../auth/AuthContext';
import { post } from '../services/api';
import { Badge, Button, Card, EmptyState, ErrorBanner, IconTile, LoadingBlock, MetaRow, PageHead, SectionHeader, StatusPill } from '../components/ui';
import { DockerNotice } from '../components/DockerNotice';
import { fmtDate, timeAgo } from '../lib/format';

function ResponseChart({ history }) {
  const points = (history || []).map((h) => ({
    at: h.checked_at,
    ms: h.response_time_ms ?? 0,
    status: h.status,
  }));
  if (points.length < 2) {
    return <p className="rounded-2xl bg-lav-50 px-4 py-5 text-center text-[11px] text-muted">Response time history builds up after a few health checks.</p>;
  }
  return (
    <div className="h-[130px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={points} margin={{ top: 8, right: 6, left: -26, bottom: 0 }}>
          <defs>
            <linearGradient id="rtGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#735cff" stopOpacity={0.3} />
              <stop offset="100%" stopColor="#735cff" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="4 6" stroke="#ece7e3" vertical={false} />
          <XAxis dataKey="at" tickFormatter={(v) => new Date(v).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })} tick={{ fontSize: 10, fill: '#8b7f7a', fontFamily: 'IBM Plex Mono' }} axisLine={false} tickLine={false} />
          <YAxis tick={{ fontSize: 10, fill: '#8b7f7a', fontFamily: 'IBM Plex Mono' }} axisLine={false} tickLine={false} width={46} />
          <Tooltip
            formatter={(value) => [`${value} ms`, 'Response time']}
            labelFormatter={(v) => fmtDate(v)}
            contentStyle={{ borderRadius: 10, border: 'none', background: '#231917', color: '#fff', fontSize: 11, fontFamily: 'IBM Plex Mono' }}
            itemStyle={{ color: '#fff' }}
          />
          <Area type="monotone" dataKey="ms" stroke="#735cff" strokeWidth={2.5} fill="url(#rtGrad)" dot={{ r: 2.5, fill: '#735cff', strokeWidth: 0 }} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

function UsageBar({ label, value, percent, icon: Icon }) {
  const pct = Math.max(0, Math.min(100, Number(percent) || 0));
  const high = pct > 85;
  return (
    <div className="rounded-xl border border-line bg-paper-warm px-3 py-2.5">
      <div className="flex items-center justify-between text-[11px]">
        <span className="inline-flex items-center gap-1.5 font-semibold text-ink-soft"><Icon className="h-3.5 w-3.5 text-brand-500" /> {label}</span>
        <span className="font-mono font-medium text-ink">{value ?? '—'}</span>
      </div>
      <div className="mt-2 h-1.5 rounded-full bg-lav-200">
        <div className={`h-1.5 rounded-full ${high ? 'bg-rose-500' : 'bg-brand-500'}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export default function Monitoring() {
  const { admin } = useAuth();
  const { data, loading, error, reload } = useApi('/monitoring/overview');
  const [busy, setBusy] = useState(null);
  const [actionError, setActionError] = useState(null);
  useLiveReload(['health:update', 'container:update', 'deployment:update'], reload);

  const overview = data;
  const counts = overview?.counts || { healthy: 0, unhealthy: 0, unavailable: 0, pending: 0 };
  const apps = overview?.applications || [];
  const containers = overview?.containers || [];

  const checkAll = async () => {
    setBusy('all');
    setActionError(null);
    try {
      await post('/monitoring/check', {});
      reload();
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Health check failed.');
    } finally {
      setBusy(null);
    }
  };

  const checkOne = async (dep) => {
    setBusy(`dep-${dep.deploymentId}`);
    setActionError(null);
    try {
      await post(`/monitoring/deployments/${dep.deploymentId}/check`, {});
      reload();
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Health check failed.');
    } finally {
      setBusy(null);
    }
  };

  const tiles = [
    { key: 'healthy', label: 'Healthy', tone: 'ok', value: counts.healthy, hint: 'HTTP 2xx–3xx' },
    { key: 'unhealthy', label: 'Unhealthy', tone: 'bad', value: counts.unhealthy, hint: 'Bad HTTP status' },
    { key: 'unavailable', label: 'Unavailable', tone: 'warn', value: counts.unavailable, hint: 'No response' },
    { key: 'pending', label: 'Pending', tone: 'lav', value: counts.pending, hint: 'Waiting for first check' },
  ];

  return (
    <div>
      <PageHead
        eyebrow="Health checks"
        title="Application monitoring"
        subtitle="DevFlow sends real HTTP requests to each running deployment and reads live container usage from the Docker Engine."
        actions={
          admin ? (
            <Button variant="dark" icon={busy === 'all' ? Loader2 : RefreshCw} onClick={checkAll} disabled={busy !== null || apps.length === 0}>
              {busy === 'all' ? 'Checking…' : 'Check now'}
            </Button>
          ) : null
        }
      />

      <DockerNotice docker={overview?.docker} action="Container metrics need Docker" />
      {actionError ? <ErrorBanner message={actionError} className="mb-5" /> : null}
      {error ? <ErrorBanner message={error} onRetry={reload} className="mb-5" /> : null}

      <div className="mb-5 grid grid-cols-2 gap-4 xl:grid-cols-4">
        {tiles.map((t) => (
          <Card key={t.key} className="flex flex-col gap-3 p-5">
            <div className="flex items-center justify-between gap-2">
              <p className="overline-label text-muted">{t.label}</p>
              <IconTile icon={t.key === 'healthy' ? HeartPulse : Activity} tone={t.tone} size="sm" />
            </div>
            <div>
              <p className="font-display text-[34px] font-medium leading-none tracking-[-0.035em] text-ink">{t.value}</p>
              <p className="mt-2 text-[11px] text-muted">{t.hint}</p>
            </div>
          </Card>
        ))}
      </div>

      {loading && !overview ? (
        <Card><LoadingBlock label="Loading monitoring data…" /></Card>
      ) : apps.length === 0 ? (
        <Card>
          <EmptyState
            icon={Stethoscope}
            title="Nothing to monitor yet"
            text="Health checks start when a deployment is running. Deploy an application from the Deployments page, then come back here."
            action={admin ? <Link to="/deployments"><Button variant="soft">Go to deployments</Button></Link> : null}
          />
        </Card>
      ) : (
        <div className="space-y-5">
          <p className="text-[11px] text-muted">
            {overview?.checkedAt ? `Last update ${fmtDate(overview.checkedAt)} (${timeAgo(overview.checkedAt)})` : ''} · checks run every 30 seconds in the background.
          </p>
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
            {apps.map((app) => (
              <Card key={app.deploymentId} className="transition hover:border-ink/20">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex min-w-0 items-start gap-3">
                    <IconTile icon={HeartPulse} tone={app.health === 'healthy' ? 'ok' : app.health === 'unhealthy' || app.health === 'unavailable' ? 'bad' : 'lav'} />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-bold text-ink">{app.repository}</p>
                      {app.url ? (
                        <a href={app.url} target="_blank" rel="noreferrer" className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-semibold text-brand-600 hover:text-brand-700">
                          {app.url} <ExternalLink className="h-3 w-3" />
                        </a>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone="dark">v{app.version}</Badge>
                    <StatusPill status={app.health} pulse={app.status === 'deploying'} />
                  </div>
                </div>

                <div className="mt-4 grid grid-cols-1 gap-2 rounded-2xl bg-lav-50 p-4 sm:grid-cols-2">
                  <MetaRow label="HTTP status">{app.httpStatus ?? '—'}</MetaRow>
                  <MetaRow label="Response time">{app.responseTimeMs !== null && app.responseTimeMs !== undefined ? `${app.responseTimeMs} ms` : '—'}</MetaRow>
                  <MetaRow label="Uptime (recent checks)">{app.uptimePercent !== null && app.uptimePercent !== undefined ? `${app.uptimePercent}%` : '—'}</MetaRow>
                  <MetaRow label="Last checked">{app.checkedAt ? timeAgo(app.checkedAt) : '—'}</MetaRow>
                </div>
                {app.error ? <p className="mt-3 rounded-2xl bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-700">{app.error}</p> : null}

                <div className="mt-4">
                  <p className="mb-2 text-xs font-bold text-ink">Response time</p>
                  <ResponseChart history={app.history} />
                </div>

                <div className="mt-4">
                  <SectionHeader title="Containers" subtitle={`${app.containers.length} container(s) in this deployment`} className="mb-2" />
                  {app.containers.length === 0 ? (
                    <p className="rounded-2xl bg-lav-50 px-4 py-3 text-[11px] text-muted">No container records yet. DevFlow refreshes container state every 15 seconds.</p>
                  ) : (
                    <div className="space-y-2.5">
                      {app.containers.map((c) => (
                        <div key={c.id} className="rounded-2xl border border-line p-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="min-w-0 flex-1 truncate text-xs font-bold text-ink">{c.container_name}</span>
                            <Badge tone={c.role === 'database' ? 'info' : 'dark'}>{c.role || 'container'}</Badge>
                            <StatusPill status={c.status} />
                            {c.health && c.health !== 'none' ? <StatusPill status={c.health} /> : null}
                          </div>
                          <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <UsageBar label="CPU" value={c.cpuPercent !== null && c.cpuPercent !== undefined ? `${c.cpuPercent}%` : '—'} percent={c.cpuPercent} icon={Cpu} />
                            <UsageBar label="Memory" value={c.memUsage || (c.memPercent !== null && c.memPercent !== undefined ? `${c.memPercent}%` : '—')} percent={c.memPercent} icon={MemoryStick} />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {admin ? (
                  <div className="mt-4 flex justify-end">
                    <Button variant="soft" size="sm" icon={busy === `dep-${app.deploymentId}` ? Loader2 : RefreshCw} onClick={() => checkOne(app)} disabled={busy !== null}>
                      {busy === `dep-${app.deploymentId}` ? 'Checking…' : 'Check this app'}
                    </Button>
                  </div>
                ) : null}
              </Card>
            ))}
          </div>

          {containers.length > 0 ? (
            <Card>
              <SectionHeader title="Running managed containers" subtitle="Live CPU and memory from docker stats" />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {containers.map((c) => (
                  <div key={c.containerId} className="rounded-2xl bg-lav-50 p-4">
                    <p className="truncate text-xs font-bold text-ink">{c.name}</p>
                    <p className="mt-0.5 truncate text-[11px] text-muted">{c.image}</p>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <StatusPill status={c.status} />
                      {c.role ? <Badge tone="dark">{c.role}</Badge> : null}
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <UsageBar label="CPU" value={c.cpuPercent !== null && c.cpuPercent !== undefined ? `${c.cpuPercent}%` : '—'} percent={c.cpuPercent} icon={Cpu} />
                      <UsageBar label="Memory" value={c.memUsage || (c.memPercent !== null && c.memPercent !== undefined ? `${c.memPercent}%` : '—')} percent={c.memPercent} icon={MemoryStick} />
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          ) : null}
        </div>
      )}
    </div>
  );
}

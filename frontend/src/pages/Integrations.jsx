import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  Bug,
  CheckCircle2,
  CloudUpload,
  ExternalLink,
  Globe,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Timer,
} from 'lucide-react';
import { useApi } from '../hooks/useApi';
import { get } from '../services/api';
import { Badge, Button, Card, EmptyState, ErrorBanner, IconTile, InfoNote, LoadingBlock, MetaRow, PageHead, SectionHeader } from '../components/ui';
import { cx, fmtBytes, fmtDate, timeAgo } from '../lib/format';

const UPTIME_TONE = {
  up: ['Up', 'success'],
  down: ['Down', 'danger'],
  seems_down: ['Seems down', 'warning'],
  paused: ['Paused', 'neutral'],
  pending: ['Not checked', 'neutral'],
  unknown: ['Unknown', 'neutral'],
};

function UptimeBadge({ status }) {
  const [label, tone] = UPTIME_TONE[status] || [String(status || 'unknown').replace(/_/g, ' '), 'neutral'];
  return <Badge tone={tone} dot>{label}</Badge>;
}

function GateBadge({ status }) {
  const map = {
    OK: ['Passed', 'success'],
    WARN: ['Warning', 'warning'],
    ERROR: ['Failed', 'danger'],
    NONE: ['No analysis', 'neutral'],
  };
  const [label, tone] = map[status] || [status || 'Unknown', 'neutral'];
  return <Badge tone={tone} dot>{label}</Badge>;
}

function formatInterval(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n < 60) return `${n}s`;
  if (n < 3600) return `${Math.round(n / 60)}m`;
  return `${Math.round(n / 3600)}h`;
}

function NotConfigured({ icon, title, text }) {
  return (
    <EmptyState
      icon={icon}
      title={title}
      text={text}
      action={<Link to="/settings"><Button variant="soft">Open Settings</Button></Link>}
    />
  );
}

export default function Integrations() {
  const { data: statusData, loading: statusLoading, error: statusError, reload: reloadStatus } = useApi('/integrations/status');
  const integrations = statusData?.integrations;

  const urConfigured = integrations?.uptimerobot?.configured;
  const sqConfigured = integrations?.sonarqube?.configured;
  const hubConfigured = integrations?.dockerhub?.configured;

  const { data: urData, loading: urLoading, error: urError, reload: reloadUr } = useApi('/integrations/uptimerobot/monitors', { enabled: Boolean(urConfigured) });
  const { data: sqData, loading: sqLoading, error: sqError, reload: reloadSq } = useApi('/integrations/sonarqube/projects?pageSize=50', { enabled: Boolean(sqConfigured) });
  const { data: hubData, loading: hubLoading, error: hubError, reload: reloadHub } = useApi('/integrations/dockerhub/repositories?pageSize=25', { enabled: Boolean(hubConfigured) });

  const [urBusy, setUrBusy] = useState(null);
  const [urDetail, setUrDetail] = useState(null);
  const [urActionError, setUrActionError] = useState(null);

  const [sqSelected, setSqSelected] = useState(null);
  const [sqDetail, setSqDetail] = useState(null);
  const [sqBusy, setSqBusy] = useState(null);
  const [sqActionError, setSqActionError] = useState(null);

  const [hubSelected, setHubSelected] = useState(null);
  const [hubTags, setHubTags] = useState(null);
  const [hubTag, setHubTag] = useState(null);
  const [hubBusy, setHubBusy] = useState(null);
  const [hubActionError, setHubActionError] = useState(null);

  const monitors = urData?.monitors || [];
  const projects = sqData?.projects || [];
  const repositories = hubData?.repositories || [];

  const loadMonitor = async (monitor) => {
    if (urBusy) return;
    setUrActionError(null);
    if (urDetail && urDetail.id === monitor.id) {
      setUrDetail(null);
      return;
    }
    setUrBusy(monitor.id);
    try {
      const res = await get(`/integrations/uptimerobot/monitors/${monitor.id}`);
      setUrDetail(res.monitor);
    } catch (err) {
      setUrActionError(err?.response?.data?.error?.message || 'Could not load monitor details.');
    } finally {
      setUrBusy(null);
    }
  };

  const loadProject = async (project) => {
    if (sqBusy) return;
    setSqActionError(null);
    if (sqSelected === project.key) {
      setSqSelected(null);
      setSqDetail(null);
      return;
    }
    setSqBusy(project.key);
    setSqDetail(null);
    try {
      const [metrics, issues] = await Promise.all([
        get(`/integrations/sonarqube/projects/${encodeURIComponent(project.key)}/metrics`),
        get(`/integrations/sonarqube/projects/${encodeURIComponent(project.key)}/issues?pageSize=50`),
      ]);
      setSqSelected(project.key);
      setSqDetail({ metrics, issues });
    } catch (err) {
      setSqActionError(err?.response?.data?.error?.message || 'Could not load SonarQube project details.');
    } finally {
      setSqBusy(null);
    }
  };

  const loadTags = async (repo) => {
    if (hubBusy) return;
    setHubActionError(null);
    if (hubSelected === repo.name) {
      setHubSelected(null);
      setHubTags(null);
      setHubTag(null);
      return;
    }
    setHubBusy(`repo-${repo.name}`);
    setHubTag(null);
    try {
      const res = await get(`/integrations/dockerhub/repositories/${encodeURIComponent(repo.name)}/tags?pageSize=25`);
      setHubSelected(repo.name);
      setHubTags(res);
    } catch (err) {
      setHubActionError(err?.response?.data?.error?.message || 'Could not load Docker Hub tags.');
    } finally {
      setHubBusy(null);
    }
  };

  const loadTag = async (repoName, tagName) => {
    if (hubBusy) return;
    setHubActionError(null);
    setHubBusy(`tag-${repoName}-${tagName}`);
    try {
      const res = await get(`/integrations/dockerhub/repositories/${encodeURIComponent(repoName)}/tags/${encodeURIComponent(tagName)}`);
      setHubTag(res.tag);
    } catch (err) {
      setHubActionError(err?.response?.data?.error?.message || 'Could not load Docker Hub image details.');
    } finally {
      setHubBusy(null);
    }
  };

  if (statusLoading && !statusData) return <Card><LoadingBlock label="Loading integrations…" /></Card>;
  if (statusError && !statusData) return <ErrorBanner message={statusError} onRetry={reloadStatus} />;

  const metrics = sqDetail?.metrics?.metrics || {};
  const metricTiles = [
    { label: 'Bugs', value: metrics.bugs, tone: metrics.bugs > 0 ? 'bad' : 'ok' },
    { label: 'Vulnerabilities', value: metrics.vulnerabilities, tone: metrics.vulnerabilities > 0 ? 'bad' : 'ok' },
    { label: 'Code smells', value: metrics.code_smells, tone: metrics.code_smells > 0 ? 'warn' : 'ok' },
    { label: 'Coverage', value: metrics.coverage !== undefined ? `${metrics.coverage}%` : '—', tone: 'lav' },
    { label: 'Duplications', value: metrics.duplicated_lines_density !== undefined ? `${metrics.duplicated_lines_density}%` : '—', tone: 'lav' },
    { label: 'Lines of code', value: metrics.ncloc !== undefined ? metrics.ncloc : '—', tone: 'lav' },
  ];

  return (
    <div>
      <PageHead
        eyebrow="Integrations"
        title="Connected tools"
        subtitle="Data from UptimeRobot and SonarQube is read live from their APIs. Docker Hub shows your registry repositories, tags and image metadata. DevFlow internal health checks stay separate."
      />

      <div className="space-y-5">
        {/* UptimeRobot */}
        <Card>
          <SectionHeader
            title="UptimeRobot monitors"
            subtitle="External uptime checks from UptimeRobot API v3"
            action={
              <div className="flex items-center gap-2">
                {urConfigured ? <Badge tone="success" dot>Configured</Badge> : <Badge tone="neutral" dot>Not configured</Badge>}
                {urConfigured ? (
                  <Button variant="soft" size="sm" icon={urLoading ? Loader2 : RefreshCw} onClick={reloadUr} disabled={urLoading}>
                    Refresh
                  </Button>
                ) : null}
              </div>
            }
          />
          {!urConfigured ? (
            <NotConfigured
              icon={Activity}
              title="UptimeRobot is not configured"
              text="Add a UptimeRobot API key on the Settings page to see your external monitors here. DevFlow reads monitors only when you open this page or click Refresh."
            />
          ) : urLoading && !urData ? (
            <LoadingBlock label="Loading UptimeRobot monitors…" />
          ) : urError ? (
            <ErrorBanner message={urError} onRetry={reloadUr} />
          ) : monitors.length === 0 ? (
            <EmptyState icon={Activity} title="No monitors found" text="This UptimeRobot account has no monitors yet. Create one in UptimeRobot, then refresh this page." />
          ) : (
            <>
              {urActionError ? <ErrorBanner message={urActionError} className="mb-4" /> : null}
              <p className="mb-3 text-[11px] text-muted">{urData?.total ?? monitors.length} monitor(s) · read from UptimeRobot API v3</p>
              <div className="space-y-2.5">
                {monitors.map((m) => (
                  <div key={m.id} className="rounded-2xl border border-line bg-paper-warm p-3.5">
                    <div className="flex flex-wrap items-center gap-3">
                      <IconTile icon={Globe} tone={m.status === 'up' ? 'ok' : m.status === 'down' ? 'bad' : 'lav'} size="sm" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-ink">{m.name}</p>
                        {m.url ? (
                          <a href={m.url} target="_blank" rel="noreferrer" className="mt-0.5 inline-flex max-w-full items-center gap-1 truncate font-mono text-[10.5px] text-brand-600 hover:text-brand-700">
                            <span className="truncate">{m.url}</span> <ExternalLink className="h-3 w-3 shrink-0" />
                          </a>
                        ) : (
                          <p className="mt-0.5 text-[10.5px] text-muted">No URL</p>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {m.type ? <Badge tone="dark">{m.type}</Badge> : null}
                        <UptimeBadge status={m.status} />
                      </div>
                      <Button variant="soft" size="sm" icon={urBusy === m.id ? Loader2 : Timer} onClick={() => loadMonitor(m)} disabled={urBusy !== null}>
                        {urBusy === m.id ? 'Loading…' : urDetail?.id === m.id ? 'Hide details' : 'Details'}
                      </Button>
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-2 rounded-xl bg-white px-3 py-2.5 sm:grid-cols-3">
                      <MetaRow label="Interval">{formatInterval(m.intervalSeconds)}</MetaRow>
                      <MetaRow label="Response time">{m.responseTimeMs !== null && m.responseTimeMs !== undefined ? `${m.responseTimeMs} ms` : 'Not available'}</MetaRow>
                      <MetaRow label="Type">{m.type || '—'}</MetaRow>
                    </div>
                    {urDetail && urDetail.id === m.id ? (
                      <div className="mt-3 grid grid-cols-1 gap-2 rounded-xl border border-line bg-white px-3 py-3 sm:grid-cols-2">
                        <MetaRow label="Monitor ID">{urDetail.id}</MetaRow>
                        <MetaRow label="Raw status">{String(urDetail.rawStatus ?? '—')}</MetaRow>
                        <MetaRow label="Interval">{formatInterval(urDetail.intervalSeconds)}</MetaRow>
                        <MetaRow label="Response time">{urDetail.responseTimeMs !== null && urDetail.responseTimeMs !== undefined ? `${urDetail.responseTimeMs} ms` : 'Not available'}</MetaRow>
                        <MetaRow label="Created">{urDetail.createdAt ? fmtDate(urDetail.createdAt) : '—'}</MetaRow>
                        <MetaRow label="Updated">{urDetail.lastUpdated ? fmtDate(urDetail.lastUpdated) : '—'}</MetaRow>
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            </>
          )}
        </Card>

        {/* SonarQube */}
        <Card>
          <SectionHeader
            title="SonarQube projects"
            subtitle="Code quality from the SonarQube Community Build Web API"
            action={
              <div className="flex items-center gap-2">
                {sqConfigured ? <Badge tone="success" dot>Configured</Badge> : <Badge tone="neutral" dot>Not configured</Badge>}
                {sqConfigured ? (
                  <Button variant="soft" size="sm" icon={sqLoading ? Loader2 : RefreshCw} onClick={reloadSq} disabled={sqLoading}>
                    Refresh
                  </Button>
                ) : null}
              </div>
            }
          />
          {!sqConfigured ? (
            <NotConfigured
              icon={ShieldCheck}
              title="SonarQube is not configured"
              text="Add your SonarQube server URL and user token on the Settings page. Local servers such as http://localhost:9000 are supported."
            />
          ) : sqLoading && !sqData ? (
            <LoadingBlock label="Loading SonarQube projects…" />
          ) : sqError ? (
            <ErrorBanner message={sqError} onRetry={reloadSq} />
          ) : projects.length === 0 ? (
            <EmptyState
              icon={ShieldCheck}
              title="No analyzed projects found"
              text="SonarQube returned no analyzed projects for this token. Run a SonarQube analysis on a project first, then refresh this page."
            />
          ) : (
            <>
              {sqActionError ? <ErrorBanner message={sqActionError} className="mb-4" /> : null}
              <p className="mb-3 text-[11px] text-muted">{sqData?.total ?? projects.length} project(s) · the numbers come from the latest real SonarQube analysis</p>
              <div className="space-y-2.5">
                {projects.map((p) => (
                  <div key={p.key} className="rounded-2xl border border-line bg-paper-warm p-3.5">
                    <div className="flex flex-wrap items-center gap-3">
                      <IconTile icon={ShieldCheck} tone="lav" size="sm" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-ink">{p.name}</p>
                        <p className="mt-0.5 truncate font-mono text-[10.5px] text-muted">{p.key}</p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {p.analysisDate ? <Badge tone="neutral">Analyzed {timeAgo(p.analysisDate)}</Badge> : <Badge tone="warning">No analysis date</Badge>}
                      </div>
                      <Button variant="soft" size="sm" icon={sqBusy === p.key ? Loader2 : ShieldCheck} onClick={() => loadProject(p)} disabled={sqBusy !== null}>
                        {sqBusy === p.key ? 'Loading…' : sqSelected === p.key ? 'Hide project' : 'View quality'}
                      </Button>
                    </div>

                    {sqSelected === p.key && sqDetail ? (
                      <div className="mt-4 space-y-4">
                        {!sqDetail.metrics?.analyzed ? (
                          <InfoNote tone="warn">
                            {sqDetail.metrics?.message || 'No SonarQube analysis exists for this project yet.'} DevFlow does not show quality numbers until a real analysis exists.
                          </InfoNote>
                        ) : (
                          <>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-xs font-semibold text-ink">Quality gate</span>
                              <GateBadge status={sqDetail.metrics.qualityGate} />
                              {sqDetail.metrics.analysisDate ? <span className="text-[11px] text-muted">· analysis {fmtDate(sqDetail.metrics.analysisDate)}</span> : null}
                            </div>
                            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-6">
                              {metricTiles.map((t) => (
                                <div key={t.label} className="rounded-xl border border-line bg-white px-3 py-2.5">
                                  <p className="font-display text-[22px] font-medium leading-none text-ink">
                                    {t.value === undefined || t.value === null ? '—' : String(t.value)}
                                  </p>
                                  <p className="mt-1.5 font-mono text-[9px] font-medium uppercase tracking-[0.08em] text-muted">{t.label}</p>
                                </div>
                              ))}
                            </div>
                          </>
                        )}

                        <div>
                          <p className="mb-2 text-xs font-bold text-ink">
                            Open issues <span className="font-normal text-muted">({sqDetail.issues?.total ?? 0})</span>
                          </p>
                          {sqDetail.issues?.issues?.length ? (
                            <ul className="thin-scroll max-h-[280px] space-y-2 overflow-y-auto pr-0.5">
                              {sqDetail.issues.issues.map((issue) => {
                                const sevTone = ['BLOCKER', 'CRITICAL'].includes(issue.severity) ? 'danger' : issue.severity === 'MAJOR' ? 'warning' : 'neutral';
                                const Icon = issue.type === 'BUG' ? Bug : issue.type === 'VULNERABILITY' ? ShieldAlert : AlertTriangle;
                                return (
                                  <li key={issue.key} className="flex items-start gap-2.5 rounded-xl border border-line bg-white px-3 py-2.5">
                                    <Icon className={cx('mt-0.5 h-4 w-4 shrink-0', sevTone === 'danger' ? 'text-rose-500' : sevTone === 'warning' ? 'text-amber-500' : 'text-lav-400')} />
                                    <div className="min-w-0 flex-1">
                                      <p className="break-words text-xs font-semibold text-ink">{issue.message}</p>
                                      <p className="mt-0.5 break-all font-mono text-[10px] text-muted">
                                        {issue.component}{issue.line ? `:${issue.line}` : ''} · {issue.rule}
                                      </p>
                                    </div>
                                    <div className="flex shrink-0 flex-col items-end gap-1">
                                      <Badge tone={sevTone}>{issue.severity}</Badge>
                                      <span className="font-mono text-[9px] uppercase tracking-[0.06em] text-muted">{String(issue.type || '').replace('_', ' ')}</span>
                                    </div>
                                  </li>
                                );
                              })}
                            </ul>
                          ) : (
                            <p className="rounded-xl border border-line bg-white px-3 py-3 text-[11px] text-muted">No open issues returned for this project.</p>
                          )}
                        </div>
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            </>
          )}
        </Card>

        {/* Docker Hub */}
        <Card>
          <SectionHeader
            title="Docker Hub registry"
            subtitle="Authenticated repositories, tags and image metadata"
            action={
              <div className="flex items-center gap-2">
                {hubConfigured ? <Badge tone="success" dot>Configured</Badge> : <Badge tone="neutral" dot>Not configured</Badge>}
                {hubConfigured ? (
                  <Button variant="soft" size="sm" icon={hubLoading ? Loader2 : RefreshCw} onClick={reloadHub} disabled={hubLoading}>
                    Refresh
                  </Button>
                ) : null}
              </div>
            }
          />
          {!hubConfigured ? (
            <NotConfigured
              icon={CloudUpload}
              title="Docker Hub is not configured"
              text="Add your Docker Hub username and access token on the Settings page to view your registry repositories and tags here."
            />
          ) : hubLoading && !hubData ? (
            <LoadingBlock label="Loading Docker Hub repositories…" />
          ) : hubError ? (
            <ErrorBanner message={hubError} onRetry={reloadHub} />
          ) : repositories.length === 0 ? (
            <EmptyState icon={CloudUpload} title="No repositories found" text="This Docker Hub account has no repositories yet. Push an image, then refresh this page." />
          ) : (
            <>
              {hubActionError ? <ErrorBanner message={hubActionError} className="mb-4" /> : null}
              <p className="mb-3 text-[11px] text-muted">
                Registry: <span className="font-mono">{hubData?.registry || 'registry-1.docker.io'}</span> · account <span className="font-semibold text-ink-soft">{hubData?.account}</span> · {hubData?.total ?? repositories.length} repository(ies)
              </p>
              <div className="space-y-2.5">
                {repositories.map((repo) => (
                  <div key={repo.fullName} className="rounded-2xl border border-line bg-paper-warm p-3.5">
                    <div className="flex flex-wrap items-center gap-3">
                      <IconTile icon={CloudUpload} tone="lav" size="sm" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-ink">{repo.fullName}</p>
                        <p className="mt-0.5 truncate text-[11px] text-muted">
                          {repo.description || 'No description'} · {repo.pullCount} pulls · updated {repo.lastUpdated ? timeAgo(repo.lastUpdated) : '—'}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {repo.isPrivate ? <Badge tone="dark">Private</Badge> : <Badge tone="neutral">Public</Badge>}
                        {repo.repositoryType ? <Badge tone="info">{repo.repositoryType}</Badge> : null}
                      </div>
                      <Button variant="soft" size="sm" icon={hubBusy === `repo-${repo.name}` ? Loader2 : RefreshCw} onClick={() => loadTags(repo)} disabled={hubBusy !== null}>
                        {hubBusy === `repo-${repo.name}` ? 'Loading…' : hubSelected === repo.name ? 'Hide tags' : 'View tags'}
                      </Button>
                    </div>

                    {hubSelected === repo.name && hubTags ? (
                      <div className="mt-3 space-y-2">
                        {hubTags.tags.length === 0 ? (
                          <p className="rounded-xl border border-line bg-white px-3 py-3 text-[11px] text-muted">No tags found for this repository.</p>
                        ) : (
                          hubTags.tags.map((t) => (
                            <div key={t.name} className="rounded-xl border border-line bg-white px-3 py-2.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono text-xs font-semibold text-ink">{t.name}</span>
                                {t.status ? <Badge tone={t.status === 'active' ? 'success' : 'neutral'}>{t.status}</Badge> : null}
                                <span className="text-[10.5px] text-muted">{t.fullSize ? fmtBytes(t.fullSize) : '—'} · {t.lastUpdated ? timeAgo(t.lastUpdated) : '—'}</span>
                                <div className="ml-auto">
                                  <Button variant="ghost" size="sm" icon={hubBusy === `tag-${repo.name}-${t.name}` ? Loader2 : CheckCircle2} onClick={() => loadTag(repo.name, t.name)} disabled={hubBusy !== null}>
                                    Details
                                  </Button>
                                </div>
                              </div>
                              <p className="mt-1 truncate font-mono text-[10px] text-muted">{t.digest || 'No digest'}</p>
                              {hubTag && hubTag.name === t.name && hubTag.repository === t.repository ? (
                                <div className="mt-2.5 grid grid-cols-1 gap-2 rounded-lg bg-paper-warm px-3 py-2.5 sm:grid-cols-2">
                                  <MetaRow label="Digest">{hubTag.digest || '—'}</MetaRow>
                                  <MetaRow label="Size">{hubTag.fullSize ? fmtBytes(hubTag.fullSize) : '—'}</MetaRow>
                                  <MetaRow label="OS / architecture">{[hubTag.os, hubTag.architecture].filter(Boolean).join(' / ') || '—'}</MetaRow>
                                  <MetaRow label="Last updated">{hubTag.lastUpdated ? fmtDate(hubTag.lastUpdated) : '—'}</MetaRow>
                                </div>
                              ) : null}
                            </div>
                          ))
                        )}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}

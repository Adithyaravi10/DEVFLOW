import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Boxes,
  Clock,
  FileCode2,
  History,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Server,
  Square,
  Terminal,
} from 'lucide-react';
import { get, post } from '../services/api';
import { Badge, Button, Card, ErrorBanner, Field, InfoNote, LoadingBlock, SectionHeader, StatusPill } from './ui';
import { fmtDate, shortSha, timeAgo } from '../lib/format';

const SIMULATION_BANNER =
  'SIMULATION MODE — No actual containers are being created. Connect a local Docker Engine or remote deployment server for real deployments.';

const SIM_STATUS = {
  ready: { label: 'Ready', tone: 'neutral' },
  validating: { label: 'Validating', tone: 'info' },
  deploying: { label: 'Deploying (Simulation)', tone: 'info' },
  running: { label: 'Running (Simulated)', tone: 'success' },
  stopped: { label: 'Stopped (Simulated)', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'danger' },
};

const STAGE_TONE = {
  success: 'success',
  warning: 'warning',
  failed: 'danger',
  skipped: 'neutral',
  running: 'info',
  pending: 'neutral',
};

function statusMetaFor(status) {
  return SIM_STATUS[status] || { label: String(status || 'Unknown').replace(/_/g, ' '), tone: 'neutral' };
}

function SimulationStatusBadge({ status }) {
  const meta = statusMetaFor(status);
  return <Badge tone={meta.tone} dot>{meta.label}</Badge>;
}

function SimulationBanner() {
  return (
    <div className="mb-5 flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3.5 text-ink">
      <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
      <div className="min-w-0">
        <p className="font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-amber-800">Simulation mode</p>
        <p className="mt-1 text-sm font-semibold leading-relaxed">{SIMULATION_BANNER}</p>
      </div>
    </div>
  );
}

function ServiceCard({ service, simulationId, onViewDetails, detailsLoading }) {
  const [expanded, setExpanded] = useState(false);
  const detail = service.__detail;
  return (
    <div className="rounded-2xl border border-line p-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-xs font-bold text-ink">{service.name}</p>
        <Badge tone="warning">SIMULATED</Badge>
        <StatusPill status={service.status} />
        <Badge tone={service.health === 'healthy' ? 'success' : 'neutral'}>{service.health || 'none'}</Badge>
      </div>
      <p className="mt-1.5 break-all font-mono text-[11px] text-ink-soft">{service.image || 'no image'}</p>
      <div className="mt-2 space-y-1 text-[11px] text-muted">
        <p>
          <span className="font-semibold text-ink-soft">Simulated container ID:</span>{' '}
          <span className="font-mono">{service.containerId}</span>
        </p>
        <p>
          <span className="font-semibold text-ink-soft">Ports:</span>{' '}
          {service.ports?.length
            ? service.ports.map((p) => `${p.host ?? 'auto'}→${p.container}/${p.protocol}`).join(', ')
            : 'no exposed ports'}
        </p>
        <p>
          <span className="font-semibold text-ink-soft">Dependencies:</span>{' '}
          {service.dependsOn?.length ? service.dependsOn.join(', ') : 'none'}
        </p>
        <p>
          <span className="font-semibold text-ink-soft">Image check:</span> SIMULATED — no registry request was made
        </p>
      </div>
      <div className="mt-2">
        <Button
          variant="outline"
          size="sm"
          icon={detailsLoading ? Loader2 : FileCode2}
          onClick={() => {
            const next = !expanded;
            setExpanded(next);
            if (next) onViewDetails(service.name);
          }}
          disabled={detailsLoading}
        >
          {expanded ? 'Hide details' : 'View service details'}
        </Button>
      </div>
      {expanded ? (
        <div className="mt-3 space-y-1.5 rounded-xl bg-lav-50 p-3 text-[11px] text-ink-soft">
          {detailsLoading && !detail ? (
            <p className="text-muted">Loading service details…</p>
          ) : (
            <>
              <p><span className="font-semibold">Simulation:</span> #{simulationId} · SIMULATED</p>
              <p><span className="font-semibold">Image source:</span> {service.imageSource === 'build' ? 'build configuration' : 'image reference'}</p>
              {service.build ? (
                <p><span className="font-semibold">Build:</span> <span className="font-mono">{service.build.context} ({service.build.dockerfile})</span></p>
              ) : null}
              <p><span className="font-semibold">Networks:</span> {service.networks?.length ? service.networks.join(', ') : 'default'}</p>
              <p>
                <span className="font-semibold">Volumes:</span>{' '}
                {service.volumes?.length
                  ? service.volumes.map((v) => `${v.source || 'anonymous'}:${v.target || '?'}`).join(', ')
                  : 'none'}
              </p>
              <p>
                <span className="font-semibold">Environment keys:</span>{' '}
                {service.environmentKeys?.length ? service.environmentKeys.join(', ') : 'none'}
              </p>
              <p>
                <span className="font-semibold">Healthcheck:</span>{' '}
                {service.healthcheckConfigured ? 'configured (simulated healthy)' : 'not configured'}
              </p>
              <p className="text-muted">
                {service.imageCheck?.note || 'Simulated checks only — no Docker Engine call was made.'}
              </p>
              {detail ? <p className="text-muted">Fresh from backend: status {detail.status} at {fmtDate(detail.startedAt)}</p> : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

export default function ComposeSimulation({ repositories = [], open = false, onClose }) {
  const [repoId, setRepoId] = useState('');
  const [branch, setBranch] = useState('');
  const [plan, setPlan] = useState(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [planError, setPlanError] = useState(null);
  const [history, setHistory] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [active, setActive] = useState(null);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [logsOpen, setLogsOpen] = useState(false);
  const [serviceDetails, setServiceDetails] = useState({});
  const [detailsLoading, setDetailsLoading] = useState(null);

  const selectedRepo = repositories.find((r) => String(r.id) === String(repoId));

  const fetchHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const res = await get('/compose-simulations?limit=30');
      setHistory(res.simulations || []);
    } catch (err) {
      // History failure must not hide the rest of the page.
      setHistory([]);
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) fetchHistory();
  }, [open, fetchHistory]);

  const fetchPlan = useCallback(async (id, selectedBranch) => {
    if (!id) {
      setPlan(null);
      return;
    }
    setPlanLoading(true);
    setPlanError(null);
    try {
      const q = selectedBranch ? `?branch=${encodeURIComponent(selectedBranch)}` : '';
      const res = await get(`/repositories/${id}/compose-plan${q}`);
      setPlan(res.plan);
    } catch (err) {
      setPlan(null);
      setPlanError(err?.response?.data?.error?.message || 'Could not read the Compose configuration from GitHub.');
    } finally {
      setPlanLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open || !repoId) return;
    fetchPlan(repoId, branch);
  }, [open, repoId, branch, fetchPlan]);

  const selectRepo = (id) => {
    setRepoId(id);
    setPlan(null);
    setPlanError(null);
    setError(null);
    const repo = repositories.find((r) => String(r.id) === String(id));
    setBranch(repo?.selectedBranch || repo?.defaultBranch || '');
  };

  const startSimulation = async () => {
    if (!repoId) return;
    setBusy('start');
    setError(null);
    try {
      const res = await post(`/repositories/${repoId}/compose-simulations`, { branch: branch || undefined });
      setActive(res.simulation);
      setLogsOpen(false);
      setServiceDetails({});
      await fetchHistory();
      if (res.simulation?.status === 'failed') {
        setError(res.simulation.errorMessage || 'The simulation failed.');
      }
    } catch (err) {
      const sim = err?.response?.data?.error?.details?.simulation;
      if (sim) setActive(sim);
      setError(err?.response?.data?.error?.message || 'Could not start the Compose simulation.');
      await fetchHistory();
    } finally {
      setBusy(null);
    }
  };

  const runControl = async (action) => {
    if (!active) return;
    setBusy(action);
    setError(null);
    try {
      const res = await post(`/compose-simulations/${active.id}/${action}`, {});
      setActive(res.simulation);
      setServiceDetails({});
      await fetchHistory();
    } catch (err) {
      setError(err?.response?.data?.error?.message || `Could not ${action} the simulation.`);
    } finally {
      setBusy(null);
    }
  };

  const refreshActive = async (id = active?.id) => {
    if (!id) return;
    setBusy('refresh');
    setError(null);
    try {
      const res = await get(`/compose-simulations/${id}`);
      setActive(res.simulation);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Could not refresh the simulation.');
    } finally {
      setBusy(null);
    }
  };

  const fetchLogs = async (simulation) => {
    if (!simulation) return;
    if (logsOpen) {
      setLogsOpen(false);
      return;
    }
    setBusy('logs');
    try {
      const res = await get(`/compose-simulations/${simulation.id}/logs`);
      setActive((prev) => (prev ? { ...prev, logs: res.logs, logEntries: res.logEntries } : prev));
      setLogsOpen(true);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Could not load simulation logs.');
    } finally {
      setBusy(null);
    }
  };

  const viewServiceDetails = async (serviceName) => {
    if (!active) return;
    setDetailsLoading(serviceName);
    try {
      const res = await get(`/compose-simulations/${active.id}/services/${encodeURIComponent(serviceName)}`);
      setServiceDetails((prev) => ({ ...prev, [serviceName]: res.service }));
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Could not load service details.');
    } finally {
      setDetailsLoading(null);
    }
  };

  if (!open) return null;

  const canStart = Boolean(repoId) && Boolean(plan?.valid) && Boolean(plan?.found) && busy === null;
  const activeServices = (active?.services || []).map((s) =>
    serviceDetails[s.name] ? { ...s, __detail: serviceDetails[s.name] } : s
  );

  return (
    <div className="space-y-5">
      <SimulationBanner />
      {error ? <ErrorBanner message={error} className="mb-5" /> : null}

      <Card>
        <SectionHeader
          title="Compose Simulation Mode"
          subtitle="Read the Compose file from GitHub, validate it, and simulate the deployment without a Docker Engine."
          action={
            onClose ? (
              <Button variant="outline" size="sm" onClick={onClose}>
                Close
              </Button>
            ) : null
          }
        />

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Repository">
            <select className="input" value={repoId} onChange={(e) => selectRepo(e.target.value)}>
              <option value="">Select repository</option>
              {repositories.map((r) => (
                <option key={r.id} value={r.id}>{r.fullName}</option>
              ))}
            </select>
          </Field>
          <Field label="Branch">
            <select
              className="input"
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              disabled={!selectedRepo}
            >
              {(selectedRepo?.branches?.length ? selectedRepo.branches : [{ name: selectedRepo?.defaultBranch || 'main' }]).map((b) => (
                <option key={b.name} value={b.name}>{b.name}</option>
              ))}
            </select>
          </Field>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button
            variant="soft"
            icon={planLoading ? Loader2 : RefreshCw}
            onClick={() => fetchPlan(repoId, branch)}
            disabled={!repoId || planLoading || busy !== null}
          >
            {planLoading ? 'Reading Compose file…' : 'Analyze repository'}
          </Button>
          <Button
            variant="dark"
            icon={busy === 'start' ? Loader2 : Play}
            onClick={startSimulation}
            disabled={!canStart}
            title={!plan?.valid ? 'Fix the Compose configuration errors before starting the simulation' : 'Start a simulated deployment'}
          >
            {busy === 'start' ? 'Starting simulation…' : 'Start Simulation'}
          </Button>
        </div>

        {planError ? <ErrorBanner message={planError} className="mt-4" /> : null}
        {planLoading && !plan ? <div className="mt-4"><LoadingBlock label="Reading Compose file from GitHub…" /></div> : null}

        {plan ? (
          <div className="mt-5 space-y-4">
            <div className="grid grid-cols-1 gap-3 rounded-2xl bg-lav-50 p-4 text-xs sm:grid-cols-4">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted">Compose file</p>
                <p className="mt-1 font-semibold text-ink">{plan.found ? plan.composeFile : 'Not found'}</p>
              </div>
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted">Branch</p>
                <p className="mt-1 font-semibold text-ink">{plan.branch || '—'}</p>
              </div>
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted">Commit</p>
                <p className="mt-1 font-semibold text-ink">{plan.commitSha ? shortSha(plan.commitSha) : '—'}</p>
              </div>
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted">Configuration</p>
                <p className="mt-1"><SimulationStatusBadge status={plan.status} /></p>
              </div>
            </div>

            {plan.errors?.length ? (
              <InfoNote tone="danger">
                <p className="font-bold">Validation errors</p>
                <ul className="mt-1 list-disc space-y-1 pl-4">
                  {plan.errors.map((e, i) => <li key={i}>{e.message}</li>)}
                </ul>
              </InfoNote>
            ) : null}

            {plan.warnings?.length ? (
              <InfoNote tone="warn">
                <p className="font-bold">Validation warnings</p>
                <ul className="mt-1 list-disc space-y-1 pl-4">
                  {plan.warnings.map((w, i) => <li key={i}>{w.message}</li>)}
                </ul>
              </InfoNote>
            ) : null}

            {plan.valid ? (
              <>
                <div className="flex flex-wrap gap-2 text-[11px]">
                  <Badge tone="neutral">{plan.summary.serviceCount} services</Badge>
                  <Badge tone="neutral">{plan.summary.imageCount} images</Badge>
                  <Badge tone="neutral">{plan.summary.buildCount} builds</Badge>
                  <Badge tone="neutral">{plan.summary.networkCount} networks</Badge>
                  <Badge tone="neutral">{plan.summary.volumeCount} volumes</Badge>
                  <Badge tone="neutral">{plan.summary.envReferenceCount} env references</Badge>
                </div>

                <div>
                  <p className="mb-2 text-xs font-bold text-ink">Services in Compose file</p>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {plan.services.map((s) => (
                      <div key={s.name} className="rounded-xl border border-line p-3 text-[11px]">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-xs font-bold text-ink">{s.name}</p>
                          <Badge tone={s.imageSource === 'build' ? 'info' : 'neutral'}>{s.imageSource || 'unknown'}</Badge>
                        </div>
                        <p className="mt-1 break-all font-mono text-ink-soft">{s.image || 'no image'}</p>
                        <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-muted">
                          <span>ports: {s.ports.length ? s.ports.map((p) => `${p.host ?? 'auto'}→${p.container}/${p.protocol}`).join(', ') : 'none'}</span>
                          <span>depends on: {s.dependsOn.length ? s.dependsOn.join(', ') : 'none'}</span>
                          <span>networks: {s.networks.join(', ')}</span>
                          <span>volumes: {s.volumes.length}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {plan.environmentReferences?.length ? (
                  <div>
                    <p className="mb-2 text-xs font-bold text-ink">Environment variable references</p>
                    <div className="space-y-1.5">
                      {plan.environmentReferences.map((v) => (
                        <div key={v.name} className="flex flex-wrap items-center gap-2 rounded-xl bg-lav-50 px-3 py-2 text-[11px]">
                          <span className="font-mono font-semibold text-ink">{v.name}</span>
                          <Badge tone={v.required ? 'warning' : 'neutral'}>{v.required ? 'required' : 'has default'}</Badge>
                          <span className="text-muted">used by {v.services.join(', ')}</span>
                          {v.required ? <span className="text-amber-700">value not provided in simulation</span> : null}
                        </div>
                      ))}
                      <p className="text-[11px] text-muted">Values are never shown, logged, or stored by Simulation Mode.</p>
                    </div>
                  </div>
                ) : null}

                {plan.dependencyOrder?.length ? (
                  <p className="text-[11px] text-muted">
                    Simulated startup order: <span className="font-mono text-ink-soft">{plan.dependencyOrder.join(' → ')}</span>
                  </p>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}
      </Card>

      {active ? (
        <Card>
          <SectionHeader
            title={`Simulation #${active.id}`}
            subtitle={`${active.repositoryFullName || 'repository'} · ${active.composeFile || 'no compose file'} · branch ${active.branch || '—'}`}
            action={
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="warning">SIMULATED</Badge>
                <SimulationStatusBadge status={active.status} />
              </div>
            }
          />

          {active.errorMessage ? <ErrorBanner message={active.errorMessage} className="mb-4" /> : null}

          <div className="mb-4 flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" icon={busy === 'refresh' ? Loader2 : RefreshCw} onClick={() => refreshActive()} disabled={busy !== null}>
              Refresh
            </Button>
            {active.status === 'running' ? (
              <Button variant="soft" size="sm" icon={busy === 'stop' ? Loader2 : Square} onClick={() => runControl('stop')} disabled={busy !== null}>
                Stop simulation
              </Button>
            ) : null}
            {['running', 'stopped'].includes(active.status) ? (
              <Button variant="soft" size="sm" icon={busy === 'restart' ? Loader2 : RotateCcw} onClick={() => runControl('restart')} disabled={busy !== null}>
                Restart simulation
              </Button>
            ) : null}
            <Button variant="outline" size="sm" icon={busy === 'logs' ? Loader2 : Terminal} onClick={() => fetchLogs(active)} disabled={busy !== null}>
              {logsOpen ? 'Hide logs' : 'View deployment logs'}
            </Button>
            <span className="text-[11px] text-muted">Started {fmtDate(active.startedAt)} · {timeAgo(active.startedAt)}</span>
          </div>

          <div className="mb-5">
            <p className="mb-2 text-xs font-bold text-ink">Deployment stages</p>
            <div className="space-y-2">
              {(active.stages || []).map((stage) => (
                <div key={stage.key} className="rounded-xl bg-lav-50 px-3 py-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Clock className="h-3.5 w-3.5 text-brand-500" />
                    <span className="text-xs font-bold text-ink">{stage.name}</span>
                    <Badge tone={STAGE_TONE[stage.status] || 'neutral'}>{stage.status}</Badge>
                    {stage.simulated ? <Badge tone="warning">SIMULATED</Badge> : null}
                    {stage.startedAt ? (
                      <span className="font-mono text-[10px] text-muted">{fmtDate(stage.startedAt)}</span>
                    ) : null}
                  </div>
                  {stage.message ? <p className="mt-1.5 text-[11px] leading-relaxed text-ink-soft">{stage.message}</p> : null}
                </div>
              ))}
            </div>
          </div>

          <div className="mb-5">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <p className="text-xs font-bold text-ink">Simulated services ({activeServices.length})</p>
              <Badge tone="warning">SIMULATED — not real Docker containers</Badge>
            </div>
            {activeServices.length ? (
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                {activeServices.map((s) => (
                  <ServiceCard
                    key={s.name}
                    service={s}
                    simulationId={active.id}
                    onViewDetails={viewServiceDetails}
                    detailsLoading={detailsLoading === s.name}
                  />
                ))}
              </div>
            ) : (
              <p className="rounded-xl bg-lav-50 px-4 py-4 text-xs text-muted">No simulated services were created.</p>
            )}
          </div>

          {logsOpen ? (
            <div>
              <p className="mb-1.5 flex items-center gap-2 text-[11px] font-bold text-ink">
                <Terminal className="h-3.5 w-3.5 text-brand-500" /> Simulation logs
                <Badge tone="warning">SIMULATED</Badge>
              </p>
              <pre className="code-block max-h-[360px] overflow-y-auto">{active.logs || '(no simulation logs)'}</pre>
            </div>
          ) : null}
        </Card>
      ) : null}

      <Card>
        <SectionHeader
          title="Simulation history"
          subtitle="Persisted hosted simulation runs. These are not real Docker deployments."
          action={
            <Button variant="outline" size="sm" icon={historyLoading ? Loader2 : RefreshCw} onClick={fetchHistory} disabled={historyLoading}>
              Refresh
            </Button>
          }
        />
        {history.length ? (
          <div className="space-y-2">
            {history.map((sim) => (
              <div key={sim.id} className="flex flex-wrap items-center gap-3 rounded-xl bg-lav-50 px-3 py-2.5">
                <Boxes className="h-4 w-4 shrink-0 text-brand-500" />
                <div className="min-w-0 flex-1 leading-tight">
                  <p className="truncate text-xs font-bold text-ink">
                    #{sim.id} · {sim.repositoryFullName || `Repository ${sim.repositoryId}`} · {sim.composeFile || 'no compose file'}
                  </p>
                  <p className="mt-0.5 text-[11px] text-muted">
                    {timeAgo(sim.createdAt)} · {(sim.services || []).length} simulated service(s) · branch {sim.branch || '—'}
                  </p>
                </div>
                <Badge tone="warning">SIMULATED</Badge>
                <SimulationStatusBadge status={sim.status} />
                <Button variant="outline" size="sm" icon={History} onClick={() => { setActive(null); refreshActive(sim.id); setLogsOpen(false); setServiceDetails({}); }}>
                  View
                </Button>
              </div>
            ))}
          </div>
        ) : (
          <p className="rounded-xl bg-lav-50 px-4 py-4 text-xs text-muted">No simulations recorded yet.</p>
        )}
      </Card>
    </div>
  );
}

export { SIMULATION_BANNER, SimulationBanner, SIM_STATUS };

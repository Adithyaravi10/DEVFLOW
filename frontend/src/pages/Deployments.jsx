import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Boxes, CheckCircle2, ExternalLink, Loader2, RefreshCw, Rocket, RotateCcw, Square, Terminal, X, XCircle } from 'lucide-react';
import { useApi } from '../hooks/useApi';
import { useLiveReload, useSocketEvent } from '../hooks/useSocket';
import { get, post, put } from '../services/api';
import { Badge, Button, Card, EmptyState, ErrorBanner, Field, IconTile, InfoNote, LoadingBlock, PageHead, StatusPill } from '../components/ui';
import { DockerNotice } from '../components/DockerNotice';
import ComposeSimulation, { SimulationBanner } from '../components/ComposeSimulation';
import { useAuth } from '../auth/AuthContext';
import { fmtDate, shortSha, timeAgo } from '../lib/format';

function nonEmptyValues(map) {
  return Object.fromEntries(Object.entries(map || {}).filter(([, v]) => String(v ?? '').trim() !== ''));
}

export default function Deployments() {
  const { hosted } = useAuth();
  const [searchParams] = useSearchParams();
  const preselectImage = searchParams.get('imageId');
  const { data, loading, error, reload } = useApi('/deployments?limit=100');
  const { data: repoData } = useApi('/repositories');
  const { data: imageData } = useApi('/images');
  const [formOpen, setFormOpen] = useState(Boolean(preselectImage));
  const [projectOpen, setProjectOpen] = useState(false);
  const [simulationOpen, setSimulationOpen] = useState(false);
  const [repositoryId, setRepositoryId] = useState('');
  const [imageId, setImageId] = useState(preselectImage || '');
  const [hostPort, setHostPort] = useState('');
  const [appPort, setAppPort] = useState('');
  const [healthPath, setHealthPath] = useState('/');
  const [busy, setBusy] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [actionNote, setActionNote] = useState(null);
  const [openLogs, setOpenLogs] = useState({});
  const [liveLogs, setLiveLogs] = useState({});

  // Render deployment target state
  const [renderOpen, setRenderOpen] = useState(false);
  const [renderName, setRenderName] = useState('');
  const [renderImage, setRenderImage] = useState('');
  const [renderRegion, setRenderRegion] = useState('oregon');
  const [renderHealthPath, setRenderHealthPath] = useState('/');
  const [renderBusy, setRenderBusy] = useState(false);
  const [renderError, setRenderError] = useState(null);
  const [renderNote, setRenderNote] = useState(null);
  const [renderService, setRenderService] = useState(null);

  // Deploy Project state
  const [projectRepoId, setProjectRepoId] = useState('');
  const [planData, setPlanData] = useState(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [planError, setPlanError] = useState(null);
  const [envValues, setEnvValues] = useState({});
  const [portOverrides, setPortOverrides] = useState({});

  const cleanPortOverrides = (map) =>
    Object.fromEntries(
      Object.entries(map || {})
        .filter(([from, to]) => /^\d{1,5}$/.test(String(from)) && /^\d{1,5}$/.test(String(to).trim()))
        .map(([from, to]) => [String(from), Number(to)])
    );

  useLiveReload(['deployment:update', 'health:update', 'container:update'], reload);
  useSocketEvent('deployment:log', (payload) => {
    if (!payload || !payload.deploymentId) return;
    setLiveLogs((prev) => ({
      ...prev,
      [payload.deploymentId]: (prev[payload.deploymentId] || '') + (payload.chunk || ''),
    }));
  });

  const deployments = data?.deployments || [];
  const docker = data?.docker;
  const repositories = repoData?.repositories || [];
  const images = imageData?.images || [];

  const preselectRepo = useMemo(() => {
    if (!preselectImage) return '';
    const img = images.find((i) => String(i.id) === String(preselectImage));
    return img ? String(img.repository_id) : '';
  }, [preselectImage, images]);

  useEffect(() => {
    if (preselectRepo && !repositoryId) setRepositoryId(preselectRepo);
  }, [preselectRepo, repositoryId]);

  const repoImages = images.filter((i) => String(i.repository_id) === String(repositoryId) && i.deployable);
  const deployableImages = images.filter((i) => i.deployable);
  const hasDeployableImage = deployableImages.length > 0;

  const fetchPlan = async (repoId, overrides = portOverrides) => {
    if (!repoId) {
      setPlanData(null);
      return;
    }
    setPlanLoading(true);
    setPlanError(null);
    try {
      const clean = cleanPortOverrides(overrides);
      const query = Object.keys(clean).length > 0 ? `?portOverrides=${encodeURIComponent(JSON.stringify(clean))}` : '';
      const res = await get(`/repositories/${repoId}/project-plan${query}`);
      setPlanData(res);
    } catch (err) {
      setPlanData(null);
      setPlanError(err?.response?.data?.error?.message || 'Could not read the Docker Compose project.');
    } finally {
      setPlanLoading(false);
    }
  };

  useEffect(() => {
    if (!projectOpen || !projectRepoId) return;
    setEnvValues({});
    setPortOverrides({});
    fetchPlan(projectRepoId, {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectOpen, projectRepoId]);

  const deploy = async (e) => {
    e.preventDefault();
    if (!repositoryId || !imageId) return;
    setBusy('deploy');
    setActionError(null);
    setActionNote(null);
    try {
      const res = await post('/deployments', {
        repositoryId: Number(repositoryId),
        imageId: Number(imageId),
        hostPort: hostPort ? Number(hostPort) : undefined,
        appPort: appPort ? Number(appPort) : undefined,
        healthPath: healthPath || '/',
      });
      setActionNote(`Deployment v${res.deployment.version} is running at ${res.deployment.url}`);
      reload();
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Deployment failed.');
      reload();
    } finally {
      setBusy(null);
    }
  };

  const saveProjectEnv = async () => {
    if (!projectRepoId) return;
    const values = nonEmptyValues(envValues);
    if (Object.keys(values).length === 0) {
      setActionNote('Enter at least one environment variable value to save.');
      return;
    }
    setBusy('save-env');
    setActionError(null);
    setActionNote(null);
    try {
      await put(`/repositories/${projectRepoId}/project-env`, { values });
      setActionNote('Environment variables saved. Values are encrypted and are not shown again.');
      setEnvValues({});
      await fetchPlan(projectRepoId);
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not save environment variables.');
    } finally {
      setBusy(null);
    }
  };

  const deployProject = async (e) => {
    e.preventDefault();
    if (!projectRepoId) return;
    setBusy('project-deploy');
    setActionError(null);
    setActionNote(null);
    try {
      const res = await post(
        `/repositories/${projectRepoId}/project-deployments`,
        { values: nonEmptyValues(envValues), portOverrides: cleanPortOverrides(portOverrides) },
        { timeout: 20 * 60 * 1000 }
      );
      setActionNote(
        res.deployment.url
          ? `Project deployment v${res.deployment.version} is running at ${res.deployment.url}`
          : `Project deployment v${res.deployment.version} is running.`
      );
      setEnvValues({});
      reload();
      await fetchPlan(projectRepoId, portOverrides);
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Project deployment failed.');
      reload();
      await fetchPlan(projectRepoId);
    } finally {
      setBusy(null);
    }
  };

  const deployToRender = async (e) => {
    e.preventDefault();
    if (!renderName.trim() || !renderImage.trim()) return;
    setRenderBusy(true);
    setRenderError(null);
    setRenderNote(null);
    try {
      const res = await post('/render/deployments', {
        name: renderName.trim(),
        image: renderImage.trim(),
        region: renderRegion,
        healthCheckPath: renderHealthPath || '/',
      });
      setRenderService(res.service || null);
      setRenderNote(`Render service created: ${res.service?.name || renderName}. Initial deploy triggered.`);
    } catch (err) {
      setRenderError(err?.response?.data?.error?.message || 'Render deployment failed.');
    } finally {
      setRenderBusy(false);
    }
  };

  const refreshRenderService = async () => {
    if (!renderService?.id) return;
    setRenderBusy(true);
    setRenderError(null);
    try {
      const res = await get(`/render/services/${renderService.id}`);
      setRenderService(res.service || renderService);
    } catch (err) {
      setRenderError(err?.response?.data?.error?.message || 'Could not refresh Render service.');
    } finally {
      setRenderBusy(false);
    }
  };

  const stopDeployment = async (dep) => {
    setBusy(`stop-${dep.id}`);
    setActionError(null);
    setActionNote(null);
    try {
      await post(`/deployments/${dep.id}/stop`, {});
      reload();
      if (dep.kind === 'project' && projectRepoId) fetchPlan(projectRepoId);
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not stop the deployment.');
    } finally {
      setBusy(null);
    }
  };

  const restartDeployment = async (dep) => {
    setBusy(`restart-${dep.id}`);
    setActionError(null);
    setActionNote(null);
    try {
      await post(`/deployments/${dep.id}/restart`, {}, { timeout: 5 * 60 * 1000 });
      setActionNote(`Deployment v${dep.version} restarted.`);
      reload();
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not restart the deployment.');
      reload();
    } finally {
      setBusy(null);
    }
  };

  const redeploy = async (dep) => {
    setBusy(`redeploy-${dep.id}`);
    setActionError(null);
    setActionNote(null);
    try {
      const res = await post(`/deployments/${dep.id}/redeploy`, {}, { timeout: 20 * 60 * 1000 });
      setActionNote(`Redeployed as v${res.deployment.version}.`);
      reload();
      if (projectRepoId) fetchPlan(projectRepoId);
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Redeploy failed.');
      reload();
      if (projectRepoId) fetchPlan(projectRepoId);
    } finally {
      setBusy(null);
    }
  };

  const rollback = async (dep) => {
    setBusy(`rollback-${dep.id}`);
    setActionError(null);
    setActionNote(null);
    try {
      const res = await post(`/deployments/${dep.id}/rollback`, {});
      setActionNote(`Rolled back: deployment v${res.deployment.version} now runs ${res.deployment.image_ref}.`);
      reload();
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Rollback is not possible.');
    } finally {
      setBusy(null);
    }
  };

  const toggleLogs = async (dep) => {
    if (openLogs[dep.id] !== undefined) {
      setOpenLogs((p) => {
        const next = { ...p };
        delete next[dep.id];
        return next;
      });
      return;
    }
    setBusy(`logs-${dep.id}`);
    try {
      const res = await get(`/deployments/${dep.id}/logs`);
      setOpenLogs((p) => ({ ...p, [dep.id]: res.logs || '' }));
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not load deployment logs.');
    } finally {
      setBusy(null);
    }
  };

  const plan = planData?.plan;
  const planDocker = planData?.docker || docker;
  const enteredEnv = nonEmptyValues(envValues);
  const missingRequired = (plan?.envVars || [])
    .filter((v) => v.required && !v.configured && !enteredEnv[v.name])
    .map((v) => v.name);
  const projectDeployDisabled =
    busy !== null ||
    !plan ||
    !plan.canDeploy ||
    missingRequired.length > 0 ||
    planDocker?.available === false;

  return (
    <div>
      <PageHead
        eyebrow="Docker Compose"
        title="Deployments"
        actions={
          <>
            <Button
              variant={projectOpen ? 'soft' : 'dark'}
              icon={projectOpen ? X : Boxes}
              onClick={() => {
                setProjectOpen((v) => !v);
                setSimulationOpen(false);
                setFormOpen(false);
              }}
            >
              {projectOpen ? 'Close project form' : 'Deploy Project'}
            </Button>
            {hosted ? (
              <Button
                variant={simulationOpen ? 'soft' : 'outline'}
                icon={simulationOpen ? X : Boxes}
                onClick={() => {
                  setSimulationOpen((v) => !v);
                  setProjectOpen(false);
                  setFormOpen(false);
                }}
              >
                {simulationOpen ? 'Close simulation' : 'Compose Simulation'}
              </Button>
            ) : null}
            <Button
              variant="outline"
              icon={formOpen ? X : Rocket}
              onClick={() => {
                setFormOpen((v) => !v);
                setProjectOpen(false);
                setRenderOpen(false);
              }}
              disabled={!hasDeployableImage}
              title={!hasDeployableImage ? 'No deployable Docker image exists yet' : 'Deploy a single image'}
            >
              {formOpen ? 'Close' : 'Single image'}
            </Button>
            <Button
              variant={renderOpen ? 'soft' : 'outline'}
              icon={renderOpen ? X : Rocket}
              onClick={() => {
                setRenderOpen((v) => !v);
                setFormOpen(false);
                setProjectOpen(false);
                setSimulationOpen(false);
              }}
            >
              {renderOpen ? 'Close Render' : 'Render target'}
            </Button>
          </>
        }
      />

      <DockerNotice docker={docker} action="Docker Compose deployment, restart, stop and redeploy actions" />
      {hosted ? <SimulationBanner /> : null}
      {actionError ? <ErrorBanner message={actionError} className="mb-5" /> : null}
      {actionNote ? <div className="mb-5 rounded-2xl bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-700">{actionNote}</div> : null}

      {hosted && simulationOpen ? (
        <div className="mb-5">
          <ComposeSimulation repositories={repositories} open={simulationOpen} onClose={() => setSimulationOpen(false)} />
        </div>
      ) : null}

      {projectOpen ? (
        <Card className="mb-5">
          <p className="text-sm font-bold text-ink">Deploy Project with Docker Compose</p>

          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Repository">
              <select
                className="input"
                value={projectRepoId}
                onChange={(e) => {
                  setProjectRepoId(e.target.value);
                  setPlanData(null);
                  setPlanError(null);
                  setEnvValues({});
                  setPortOverrides({});
                }}
              >
                <option value="">Select repository</option>
                {repositories.map((r) => (
                  <option key={r.id} value={r.id}>{r.fullName}</option>
                ))}
              </select>
            </Field>
            <div className="flex items-end gap-2">
            <Button variant="soft" icon={planLoading ? Loader2 : RefreshCw} onClick={() => fetchPlan(projectRepoId)} disabled={!projectRepoId || planLoading || busy !== null}>
                {planLoading ? 'Reading…' : 'Refresh plan'}
              </Button>
            </div>
          </div>

          {planError ? <ErrorBanner message={planError} className="mt-4" /> : null}
          {planLoading && !plan ? <div className="mt-4"><LoadingBlock label="Reading docker-compose.yml and verifying images…" /></div> : null}

          {plan ? (
            <div className="mt-5 space-y-4">
              <div className="grid grid-cols-1 gap-3 rounded-2xl bg-lav-50 p-4 text-xs sm:grid-cols-3">
                <div>
                  <p className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted">Compose file</p>
                  <p className="mt-1 font-semibold text-ink">{plan.composeFile || 'Not found'}</p>
                </div>
                <div>
                  <p className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted">Commit</p>
                  <p className="mt-1 font-semibold text-ink">{plan.commitSha ? shortSha(plan.commitSha) : '—'}</p>
                </div>
                <div>
                  <p className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted">Branch</p>
                  <p className="mt-1 font-semibold text-ink">{plan.branch || '—'}</p>
                </div>
              </div>

              {plan.blockers?.length ? (
                <InfoNote tone="danger">
                  <p className="font-bold">Deployment is disabled</p>
                  <ul className="mt-1 list-disc space-y-1 pl-4">
                    {plan.blockers.map((b, i) => <li key={i}>{b}</li>)}
                  </ul>
                </InfoNote>
              ) : null}

              {plan.services?.length ? (
                <div>
                  <p className="mb-2 text-xs font-bold text-ink">Compose services ({plan.services.length})</p>
                  <div className="space-y-2">
                    {plan.services.map((s) => (
                      <div key={s.name} className="rounded-2xl border border-line p-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-xs font-bold text-ink">{s.name}</p>
                          <Badge tone={s.role === 'application' ? 'dark' : 'neutral'}>{s.role}</Badge>
                          {s.role === 'application' ? (
                            s.verified ? (
                              <Badge tone="success" dot>Image verified</Badge>
                            ) : (
                              <Badge tone="danger" dot>Image not verified</Badge>
                            )
                          ) : null}
                          {s.healthcheck ? <Badge tone="neutral">health check</Badge> : null}
                        </div>
                        <p className="mt-1.5 break-all font-mono text-[11px] text-ink-soft">{s.resolvedImage || s.originalImage || 'no image'}</p>
                        {s.verifyReason ? <p className="mt-1 text-[11px] text-rose-600">{s.verifyReason}</p> : null}
                        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted">
                          {s.ports?.length ? (
                            <span>ports: {s.ports.map((p) => `${p.host ?? 'auto'}→${p.container}/${p.protocol}`).join(', ')}</span>
                          ) : <span>no published ports</span>}
                          {s.dependsOn?.length ? <span>depends on: {s.dependsOn.join(', ')}</span> : null}
                          {s.networks?.length ? <span>networks: {s.networks.join(', ')}</span> : null}
                          {s.volumes?.length ? <span>{s.volumes.length} volume(s)</span> : null}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {plan.activeDeployment ? (
                <InfoNote tone="warn">
                  Project deployment v{plan.activeDeployment.version} is already {plan.activeDeployment.status}. Stop it or use Redeploy on the deployment card below.
                </InfoNote>
              ) : null}

              {(plan.services || []).some((s) => (s.ports || []).some((p) => p.host)) ? (
                <div>
                  <p className="text-xs font-bold text-ink">Host ports</p>
                  <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    {(plan.services || []).flatMap((s) =>
                      (s.ports || []).filter((p) => p.host).map((p) => {
                        const original = p.originalHost ?? p.host;
                        return (
                          <Field key={`${s.name}-${p.container}`} label={`${s.name} → container ${p.container}`} hint={`Current host port: ${p.host}${p.host !== original ? ` (changed from ${original})` : ''}`}>
                            <input
                              className="input"
                              type="number"
                              min="1"
                              max="65535"
                              value={portOverrides[String(original)] ?? ''}
                              onChange={(e) => setPortOverrides((prev) => ({ ...prev, [String(original)]: e.target.value }))}
                              placeholder={String(p.host)}
                            />
                          </Field>
                        );
                      })
                    )}
                  </div>
                  <div className="mt-3">
                    <Button variant="outline" size="sm" icon={planLoading ? Loader2 : RefreshCw} onClick={() => fetchPlan(projectRepoId, portOverrides)} disabled={planLoading || busy !== null}>
                      {planLoading ? 'Checking…' : 'Apply and recheck'}
                    </Button>
                  </div>
                </div>
              ) : null}

              {plan.envVars?.length ? (
                <div>
                  <p className="text-xs font-bold text-ink">Environment variables</p>
                  <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {plan.envVars.map((v) => (
                      <Field
                        key={v.name}
                        label={v.name}
                        hint={`${v.required ? 'Required' : 'Optional'}${v.services?.length ? ` · used by ${v.services.join(', ')}` : ''}${v.configured ? ' · saved value configured' : ''}`}
                      >
                        <input
                          className="input"
                          type={v.secret ? 'password' : 'text'}
                          autoComplete="off"
                          value={envValues[v.name] || ''}
                          onChange={(e) => setEnvValues((p) => ({ ...p, [v.name]: e.target.value }))}
                          placeholder={v.configured ? 'Saved value (hidden)' : v.required ? 'Required' : 'Optional'}
                        />
                      </Field>
                    ))}
                  </div>
                  <div className="mt-3">
                    <Button variant="outline" size="sm" icon={busy === 'save-env' ? Loader2 : CheckCircle2} onClick={saveProjectEnv} disabled={busy !== null || Object.keys(enteredEnv).length === 0}>
                      {busy === 'save-env' ? 'Saving…' : 'Save variables'}
                    </Button>
                  </div>
                </div>
              ) : null}

              {missingRequired.length > 0 ? (
                <InfoNote tone="warn">Enter values for required variables before deploying: {missingRequired.join(', ')}.</InfoNote>
              ) : null}

              <form onSubmit={deployProject} className="border-t border-line pt-4">
                <Button
                  type="submit"
                  variant="primary"
                  icon={busy === 'project-deploy' ? Loader2 : Rocket}
                  disabled={projectDeployDisabled}
                  title={
                    !plan.canDeploy
                      ? 'Deployment is disabled until every application image is verified and no blockers exist'
                      : 'Deploy the full project with Docker Compose'
                  }
                >
                  {busy === 'project-deploy' ? 'Deploying project with Docker Compose…' : 'Deploy Project'}
                </Button>
              </form>
            </div>
          ) : null}
        </Card>
      ) : null}

      {formOpen ? (
        <Card className="mb-5">
          <p className="text-sm font-bold text-ink">Deploy an image</p>
          <form onSubmit={deploy} className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
            <Field label="Repository">
              <select className="input" value={repositoryId} onChange={(e) => { setRepositoryId(e.target.value); setImageId(''); }} required>
                <option value="">Select repository</option>
                {repositories.map((r) => <option key={r.id} value={r.id}>{r.fullName}</option>)}
              </select>
            </Field>
            <Field label="Docker image" hint={repositoryId && repoImages.length === 0 ? 'No successfully built image for this repository.' : 'Only images with build success are listed.'}>
              <select className="input" value={imageId} onChange={(e) => setImageId(e.target.value)} required disabled={!repositoryId}>
                <option value="">Select image</option>
                {repoImages.map((i) => <option key={i.id} value={i.id}>{i.full_name}{i.push_status === 'pushed' ? ' (Docker Hub)' : ' (local)'}</option>)}
              </select>
            </Field>
            <Field label="Host port" hint="Optional · 4100–4199">
              <input className="input" type="number" min="4100" max="4199" value={hostPort} onChange={(e) => setHostPort(e.target.value)} placeholder="auto" />
            </Field>
            <Field label="App port" hint="Optional">
              <input className="input" type="number" min="1" max="65535" value={appPort} onChange={(e) => setAppPort(e.target.value)} placeholder="auto" />
            </Field>
            <Field label="Health path" hint="HTTP path">
              <input className="input" value={healthPath} onChange={(e) => setHealthPath(e.target.value)} placeholder="/" />
            </Field>
            <div className="sm:col-span-2 xl:col-span-5">
              <Button type="submit" variant="primary" icon={busy === 'deploy' ? Loader2 : Rocket} disabled={busy !== null || !repositoryId || !imageId || repoImages.length === 0 || docker?.available === false}>
                {busy === 'deploy' ? 'Deploying with Docker Compose…' : 'Deploy with Docker Compose'}
              </Button>
              {repositoryId && repoImages.length === 0 ? (
                <p className="mt-2 text-[11px] text-muted">No deployable Docker image exists for this repository. Publish a pipeline image to Docker Hub or build one locally first.</p>
              ) : null}
            </div>
          </form>
        </Card>
      ) : null}

      {renderOpen ? (
        <Card className="mb-5">
          <p className="text-sm font-bold text-ink">Deploy an image to Render (free web service)</p>
          <form onSubmit={deployToRender} className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Field label="Service name">
              <input className="input" value={renderName} onChange={(e) => setRenderName(e.target.value)} placeholder="devflow-app" required />
            </Field>
            <Field label="Docker image" hint="Docker Hub image, e.g. adithya/app:latest">
              <input className="input" value={renderImage} onChange={(e) => setRenderImage(e.target.value)} placeholder="docker.io/adithya/app:latest" required />
            </Field>
            <Field label="Region">
              <select className="input" value={renderRegion} onChange={(e) => setRenderRegion(e.target.value)}>
                <option value="oregon">Oregon</option>
                <option value="ohio">Ohio</option>
                <option value="virginia">Virginia</option>
                <option value="frankfurt">Frankfurt</option>
                <option value="singapore">Singapore</option>
              </select>
            </Field>
            <Field label="Health path">
              <input className="input" value={renderHealthPath} onChange={(e) => setRenderHealthPath(e.target.value)} placeholder="/" />
            </Field>
            <div className="sm:col-span-2 xl:col-span-4">
              <Button type="submit" variant="primary" icon={renderBusy ? Loader2 : Rocket} disabled={renderBusy || !renderName.trim() || !renderImage.trim()}>
                {renderBusy ? 'Creating Render service...' : 'Create free Render service'}
              </Button>
            </div>
          </form>
          {renderError ? <ErrorBanner message={renderError} className="mt-4" /> : null}
          {renderNote ? <div className="mt-4 rounded-2xl bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-700">{renderNote}</div> : null}
          {renderService ? (
            <div className="mt-4 rounded-2xl bg-lav-50 p-4 text-xs">
              <p className="font-bold text-ink">{renderService.name}</p>
              <p className="mt-1 text-muted">ID: {renderService.id}</p>
              {renderService.url ? (
                <a href={renderService.url} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 font-bold text-brand-600 hover:text-brand-700">
                  {renderService.url} <ExternalLink className="h-3 w-3" />
                </a>
              ) : null}
              <div className="mt-3">
                <Button variant="outline" size="sm" icon={renderBusy ? Loader2 : RefreshCw} onClick={refreshRenderService} disabled={renderBusy}>
                  Refresh status
                </Button>
              </div>
            </div>
          ) : null}
        </Card>
      ) : null}

      {error ? <ErrorBanner message={error} onRetry={reload} className="mb-5" /> : null}

      {loading && !data ? (
        <Card><LoadingBlock label="Loading deployments…" /></Card>
      ) : deployments.length === 0 ? (
        <Card>
          <EmptyState
            icon={Rocket}
            title="No deployments yet"
            text={
              hosted
                ? 'Publish the project images, configure a remote Docker server in Settings, then use Deploy Project to start the stack over SSH.'
                : 'Publish the project images, then use Deploy Project to start the full Docker Compose stack on Docker Desktop. Nothing is deployed automatically.'
            }
            action={<Button variant="soft" onClick={() => setProjectOpen(true)}>Deploy Project</Button>}
          />
        </Card>
      ) : (
        <div className="space-y-3">
          {deployments.map((d) => {
            const isProject = d.kind === 'project';
            const showLogs = openLogs[d.id] !== undefined || d.status === 'deploying';
            const streamText = liveLogs[d.id];
            let logText = openLogs[d.id];
            if (streamText) logText = logText ? `${logText}\n${streamText}` : streamText;
            if (logText === undefined && showLogs) logText = d.status === 'deploying' ? 'Waiting for Docker Compose output…' : '(no deployment logs)';
            return (
              <Card key={d.id} className="p-4 transition hover:border-ink/20 sm:p-5">
                <div className="flex flex-col gap-4 xl:flex-row xl:items-start">
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <IconTile icon={isProject ? Boxes : Rocket} tone={d.status === 'running' ? 'brand' : d.status === 'failed' ? 'bad' : 'lav'} />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-bold text-ink">{d.repository_full_name}</p>
                        <Badge tone="dark">v{d.version}</Badge>
                        {isProject ? <Badge tone="neutral">project</Badge> : null}
                        <StatusPill status={d.status} pulse={d.status === 'deploying'} />
                        {d.health_status ? <StatusPill status={d.health_status} /> : null}
                        {d.rollback_of ? <Badge tone="warning">rollback</Badge> : null}
                      </div>
                      <p className="mt-1 break-all font-mono text-[11px] text-muted">
                        {isProject ? `${d.compose_config?.services?.length || d.containers?.length || 0} service(s) · ${d.image_ref || 'no image'}` : (d.image_ref || 'no image')}
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-ink-soft">
                        {d.url ? (
                          <a href={d.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-bold text-brand-600 hover:text-brand-700">
                            {d.url} <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : null}
                        {d.response_time_ms !== null && d.response_time_ms !== undefined ? <span>{d.response_time_ms} ms</span> : null}
                        <span>{fmtDate(d.created_at)} · {timeAgo(d.created_at)}</span>
                        {d.branch ? <span>branch {d.branch}</span> : null}
                        {d.commit_sha ? <span className="font-mono">commit {shortSha(d.commit_sha)}</span> : null}
                      </div>
                      {d.error_message ? <p className="mt-2 rounded-xl bg-rose-50 px-3 py-2 text-[11px] font-semibold text-rose-700">{d.error_message}</p> : null}

                      {isProject && d.containers?.length ? (
                        <div className="mt-3 space-y-2">
                          <p className="text-[11px] font-bold text-ink">Containers</p>
                          {d.containers.map((c) => (
                            <div key={c.id} className="rounded-xl bg-lav-50 px-3 py-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono text-[11px] font-semibold text-ink">{c.role || c.container_name}</span>
                                <StatusPill status={c.status} />
                                {c.health && c.health !== 'none' ? <StatusPill status={c.health} /> : null}
                              </div>
                              <p className="mt-1 break-all font-mono text-[10px] text-muted">{c.container_name} · {c.image}</p>
                              {Array.isArray(c.ports) && c.ports.length ? (
                                <p className="mt-1 break-all font-mono text-[10px] text-ink-soft">ports: {c.ports.join(', ')}</p>
                              ) : null}
                            </div>
                          ))}
                        </div>
                      ) : null}

                      {isProject && d.accessUrls?.length ? (
                        <div className="mt-3">
                          <p className="text-[11px] font-bold text-ink">Access URLs</p>
                          <div className="mt-1 flex flex-wrap gap-2">
                            {d.accessUrls.map((u) => (
                              <a
                                key={`${u.hostPort}-${u.containerPort}-${u.service}`}
                                href={u.url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1.5 rounded-lg bg-[#efecff] px-2.5 py-1.5 text-[11px] font-semibold text-brand-700 hover:bg-lav-100"
                              >
                                {u.service}: {u.url} <ExternalLink className="h-3 w-3" />
                              </a>
                            ))}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 xl:shrink-0">
                    <Button variant="outline" size="sm" icon={busy === `logs-${d.id}` ? Loader2 : Terminal} onClick={() => toggleLogs(d)} disabled={busy !== null}>
                      {openLogs[d.id] !== undefined ? 'Hide logs' : 'Logs'}
                    </Button>
                    {d.status === 'running' ? (
                      <>
                        <Button variant="soft" size="sm" icon={busy === `restart-${d.id}` ? Loader2 : RotateCcw} onClick={() => restartDeployment(d)} disabled={busy !== null}>
                          Restart
                        </Button>
                        <Button variant="soft" size="sm" icon={busy === `stop-${d.id}` ? Loader2 : Square} onClick={() => stopDeployment(d)} disabled={busy !== null}>
                          Stop
                        </Button>
                      </>
                    ) : null}
                    {isProject && d.status !== 'deploying' ? (
                      <Button variant="dark" size="sm" icon={busy === `redeploy-${d.id}` ? Loader2 : RefreshCw} onClick={() => redeploy(d)} disabled={busy !== null} title="Stop this deployment and deploy the same commit and configuration again">
                        {busy === `redeploy-${d.id}` ? 'Redeploying…' : 'Redeploy'}
                      </Button>
                    ) : null}
                    {((!isProject && d.status === 'running') || (isProject && d.rollbackAvailable && d.status !== 'deploying')) ? (
                      <Button variant="dark" size="sm" icon={busy === `rollback-${d.id}` ? Loader2 : RotateCcw} onClick={() => rollback(d)} disabled={busy !== null} title={isProject ? 'Redeploy the previous verified project commit' : 'Restore the previous image if it still exists locally'}>
                        Rollback
                      </Button>
                    ) : null}
                  </div>
                </div>
                {showLogs && logText !== undefined ? (
                  <div className="mt-4">
                    <p className="mb-1.5 flex items-center gap-2 text-[11px] font-bold text-ink">
                      <Terminal className="h-3.5 w-3.5 text-brand-500" /> Deployment logs {d.status === 'deploying' ? <Badge tone="info" dot>Live</Badge> : null}
                    </p>
                    <pre className="code-block max-h-[360px] overflow-y-auto">{logText || '(no deployment logs)'}</pre>
                  </div>
                ) : null}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

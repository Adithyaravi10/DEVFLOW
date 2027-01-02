import { useEffect, useState } from 'react';
import { CheckCircle2, CloudUpload, Cpu, ExternalLink, Github, Loader2, Save, ShieldCheck, Sparkles, Activity, Trash2, Rocket } from 'lucide-react';
import { useApi } from '../hooks/useApi';
import { get, post, put, remove } from '../services/api';
import { Badge, Button, Card, ErrorBanner, Field, IconTile, InfoNote, LoadingBlock, MetaRow, PageHead, SectionHeader } from '../components/ui';

export default function Settings() {
  const { data, loading, error, reload, setData } = useApi('/settings');
  const [token, setToken] = useState('');
  const [hubUser, setHubUser] = useState('');
  const [hubToken, setHubToken] = useState('');
  const [groqKey, setGroqKey] = useState('');
  const [groqModel, setGroqModel] = useState('');
  const [urKey, setUrKey] = useState('');
  const [sqUrl, setSqUrl] = useState('');
  const [sqToken, setSqToken] = useState('');
  const [renderKey, setRenderKey] = useState('');
  const [renderServiceId, setRenderServiceId] = useState('');
  const [renderAutoDeploy, setRenderAutoDeploy] = useState(false);
  const [remoteName, setRemoteName] = useState('');
  const [remoteHost, setRemoteHost] = useState('');
  const [remotePort, setRemotePort] = useState('');
  const [remoteUsername, setRemoteUsername] = useState('');
  const [remotePrivateKey, setRemotePrivateKey] = useState('');
  const [remoteFingerprint, setRemoteFingerprint] = useState('');
  const [remoteCheck, setRemoteCheck] = useState(null);
  const [busy, setBusy] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [note, setNote] = useState(null);

  const settings = data?.settings;
  const github = settings?.github;
  const dockerhub = settings?.dockerhub;
  const groq = settings?.groq;
  const uptimerobot = settings?.uptimerobot;
  const sonarqube = settings?.sonarqube;
  const render = settings?.render;
  const remoteServer = settings?.remoteServer;

  useEffect(() => {
    if (render) {
      setRenderServiceId(render.serviceId || '');
      setRenderAutoDeploy(Boolean(render.autoDeploy));
    }
  }, [render?.serviceId, render?.autoDeploy]);

  const saveGithub = async (e) => {
    e.preventDefault();
    setBusy('github');
    setActionError(null);
    setNote(null);
    try {
      const res = await put('/settings/github', { token: token.trim() });
      setData((prev) => ({ ...prev, settings: res.settings }));
      setToken('');
      setNote(
        res.warning
          ? `GitHub account ${res.account.login} saved, but: ${res.warning}`
          : `GitHub token saved and verified for ${res.account.login}. It is stored encrypted on the backend.`
      );
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not save the GitHub token.');
    } finally {
      setBusy(null);
    }
  };

  const clearGithub = async () => {
    setBusy('github-remove');
    setActionError(null);
    setNote(null);
    try {
      const res = await remove('/settings/github');
      setData((prev) => ({ ...prev, settings: res.settings }));
      setNote('Stored GitHub token removed.');
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not remove the GitHub token.');
    } finally {
      setBusy(null);
    }
  };

  const saveDockerhub = async (e) => {
    e.preventDefault();
    setBusy('dockerhub');
    setActionError(null);
    setNote(null);
    try {
      const res = await put('/settings/dockerhub', { username: hubUser.trim(), token: hubToken.trim() });
      setData((prev) => ({ ...prev, settings: res.settings }));
      setHubToken('');
      setNote('Docker Hub credentials saved. They are stored encrypted on the backend.');
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not save Docker Hub credentials.');
    } finally {
      setBusy(null);
    }
  };

  const clearDockerhub = async () => {
    setBusy('dockerhub-remove');
    setActionError(null);
    setNote(null);
    try {
      const res = await remove('/settings/dockerhub');
      setData((prev) => ({ ...prev, settings: res.settings }));
      setNote('Docker Hub credentials removed.');
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not remove Docker Hub credentials.');
    } finally {
      setBusy(null);
    }
  };

  const verifyDockerhub = async () => {
    setBusy('dockerhub-verify');
    setActionError(null);
    setNote(null);
    try {
      const res = await post('/integrations/dockerhub/verify');
      const account = res.account || {};
      setNote(`Docker Hub connection verified as ${account.username}. Registry: ${account.registry || 'registry-1.docker.io'}${account.fullName ? ` Â· ${account.fullName}` : ''}.`);
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not verify Docker Hub credentials.');
    } finally {
      setBusy(null);
    }
  };

  const saveGroq = async (e) => {
    e.preventDefault();
    setBusy('groq');
    setActionError(null);
    setNote(null);
    try {
      const payload = {};
      if (groqKey.trim()) payload.apiKey = groqKey.trim();
      if (groqModel.trim()) payload.model = groqModel.trim();
      const res = await put('/settings/groq', payload);
      setData((prev) => ({ ...prev, settings: res.settings }));
      setGroqKey('');
      setGroqModel('');
      setNote(
        res.warning
          ? `Groq API key verified and saved, but: ${res.warning}`
          : `Groq connection verified with model ${res.connection?.model || 'selected'}. The API key is stored encrypted on the backend.`
      );
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not save Groq settings.');
    } finally {
      setBusy(null);
    }
  };

  const clearGroq = async () => {
    setBusy('groq-remove');
    setActionError(null);
    setNote(null);
    try {
      const res = await remove('/settings/groq');
      setData((prev) => ({ ...prev, settings: res.settings }));
      setNote('Stored Groq settings removed.');
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not remove Groq settings.');
    } finally {
      setBusy(null);
    }
  };

  const saveUptimeRobot = async (e) => {
    e.preventDefault();
    setBusy('uptimerobot');
    setActionError(null);
    setNote(null);
    try {
      const res = await put('/settings/uptimerobot', { apiKey: urKey.trim() });
      setData((prev) => ({ ...prev, settings: res.settings }));
      setUrKey('');
      setNote(`UptimeRobot API key verified and saved${res.connection?.totalMonitors !== undefined ? ` (${res.connection.totalMonitors} monitor${res.connection.totalMonitors === 1 ? '' : 's'} found)` : ''}. It is stored encrypted on the backend.`);
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not save the UptimeRobot API key.');
    } finally {
      setBusy(null);
    }
  };

  const clearUptimeRobot = async () => {
    setBusy('uptimerobot-remove');
    setActionError(null);
    setNote(null);
    try {
      const res = await remove('/settings/uptimerobot');
      setData((prev) => ({ ...prev, settings: res.settings }));
      setNote('Stored UptimeRobot API key removed.');
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not remove the UptimeRobot API key.');
    } finally {
      setBusy(null);
    }
  };

  const saveSonarQube = async (e) => {
    e.preventDefault();
    setBusy('sonarqube');
    setActionError(null);
    setNote(null);
    try {
      const payload = {};
      if (sqUrl.trim()) payload.url = sqUrl.trim();
      if (sqToken.trim()) payload.token = sqToken.trim();
      const res = await put('/settings/sonarqube', payload);
      setData((prev) => ({ ...prev, settings: res.settings }));
      setSqUrl('');
      setSqToken('');
      setNote(`SonarQube connection verified (server status ${res.connection?.status || 'UP'}${res.connection?.version ? `, version ${res.connection.version}` : ''}). The token is stored encrypted on the backend.`);
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not save SonarQube settings.');
    } finally {
      setBusy(null);
    }
  };

  const clearSonarQube = async () => {
    setBusy('sonarqube-remove');
    setActionError(null);
    setNote(null);
    try {
      const res = await remove('/settings/sonarqube');
      setData((prev) => ({ ...prev, settings: res.settings }));
      setNote('Stored SonarQube settings removed.');
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not remove SonarQube settings.');
    } finally {
      setBusy(null);
    }
  };

  const saveRender = async (e) => {
    e.preventDefault();
    setBusy('render');
    setActionError(null);
    setNote(null);
    try {
      const res = await put('/settings/render', { apiKey: renderKey.trim() });
      setData((prev) => ({ ...prev, settings: res.settings }));
      setRenderKey('');
      setNote(`Render API key verified (${res.connection?.owners || 0} workspace(s) found). It is stored encrypted on the backend.`);
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not save Render API key.');
    } finally {
      setBusy(null);
    }
  };

  const clearRender = async () => {
    setBusy('render-remove');
    setActionError(null);
    setNote(null);
    try {
      const res = await remove('/settings/render');
      setData((prev) => ({ ...prev, settings: res.settings }));
      setNote('Stored Render API key removed.');
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not remove Render API key.');
    } finally {
      setBusy(null);
    }
  };

  const verifyRender = async () => {
    setBusy('render-verify');
    setActionError(null);
    setNote(null);
    try {
      const res = await post('/integrations/render/verify');
      setNote(`Render connection verified (${res.owners || 0} workspace(s) found).`);
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not verify Render API key.');
    } finally {
      setBusy(null);
    }
  };

  const saveRenderDeployment = async (e) => {
    e.preventDefault();
    setBusy('render-config');
    setActionError(null);
    setNote(null);
    try {
      const res = await put('/settings/render', {
        serviceId: renderServiceId.trim(),
        autoDeploy: renderAutoDeploy,
      });
      setData((prev) => ({ ...prev, settings: res.settings }));
      setNote('Render deployment settings saved. Automatic deployment uses the configured existing service.');
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not save Render deployment settings.');
    } finally {
      setBusy(null);
    }
  };

  const saveRemoteServer = async (e) => {
    e.preventDefault();
    setBusy('remote-save');
    setActionError(null);
    setNote(null);
    setRemoteCheck(null);

    try {
      const res = await put('/settings/remote-server', {
        name: remoteName.trim() || remoteServer?.name || '',
        host: remoteHost.trim() || remoteServer?.host || '',
        port: Number(remotePort) || remoteServer?.port || 22,
        username: remoteUsername.trim() || remoteServer?.username || '',
        privateKey: remotePrivateKey.trim() || undefined,
        hostFingerprint: remoteFingerprint.trim() || remoteServer?.hostFingerprint || '',
      });

      setData((prev) => ({ ...prev, settings: res.settings }));
      setRemotePrivateKey('');
      setNote('Remote deployment server configuration saved securely.');
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not save remote server configuration.');
    } finally {
      setBusy(null);
    }
  };

  const testRemoteServer = async () => {
    setBusy('remote-test');
    setActionError(null);
    setNote(null);
    setRemoteCheck(null);

    try {
      const res = await post('/settings/remote-server/test');
      setRemoteCheck({ type: 'connection', data: res.connection });
      setNote(res.connection?.message || 'SSH connection verified.');
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Remote SSH connection failed.');
    } finally {
      setBusy(null);
    }
  };

  const checkRemoteDocker = async () => {
    setBusy('remote-docker');
    setActionError(null);
    setNote(null);
    setRemoteCheck(null);

    try {
      const res = await post('/settings/remote-server/docker-check');
      setRemoteCheck({ type: 'docker', data: res.docker });
      setNote('Remote Docker environment checked.');
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not check remote Docker.');
    } finally {
      setBusy(null);
    }
  };

  const clearRemoteServer = async () => {
    if (!window.confirm('Disconnect and remove the saved remote deployment server configuration?')) return;

    setBusy('remote-remove');
    setActionError(null);
    setNote(null);
    setRemoteCheck(null);

    try {
      const res = await remove('/settings/remote-server');
      setData((prev) => ({ ...prev, settings: res.settings }));
      setRemoteName('');
      setRemoteHost('');
      setRemotePort('');
      setRemoteUsername('');
      setRemotePrivateKey('');
      setRemoteFingerprint('');
      setNote('Remote deployment server configuration removed.');
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not remove remote server configuration.');
    } finally {
      setBusy(null);
    }
  };
  if (loading && !data) return <Card><LoadingBlock label="Loading settingsâ€¦" /></Card>;
  if (error && !data) return <ErrorBanner message={error} onRetry={reload} />;

  const docker = data?.docker;

  return (
    <div>
      <PageHead eyebrow="Configuration" title="Settings" />

      {actionError ? <ErrorBanner message={actionError} className="mb-5" /> : null}
      {note ? <InfoNote tone="success" className="mb-5">{note}</InfoNote> : null}

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <Card>
          <SectionHeader
            title="GitHub"
            action={github?.configured ? <Badge tone="success" dot>Configured</Badge> : <Badge tone="warning" dot>Not configured</Badge>}
          />
          <div className="flex items-center gap-3 rounded-2xl bg-lav-50 p-4">
            <IconTile icon={Github} tone={github?.configured ? 'brand' : 'lav'} />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-ink">{github?.configured ? (github.login ? `Signed in as ${github.login}` : 'Token configured') : 'No GitHub token'}</p>
              <p className="mt-0.5 text-[11px] text-muted">
                {github?.configured
                  ? github.source === 'env' ? 'From environment (GITHUB_TOKEN).' : 'Saved encrypted.'
                  : 'Add a token for private repositories and workflows.'}
              </p>
            </div>
            {github?.tokenMasked ? <span className="font-mono text-[11px] text-ink-soft">{github.tokenMasked}</span> : null}
          </div>

          <form onSubmit={saveGithub} className="mt-4 space-y-3">
            <Field
              label="Personal access token"
              hint={
                <>
                  Needs repo and workflow scopes.{' '}
                  <a href="https://github.com/settings/tokens/new?scopes=repo,workflow&description=DevFlow" target="_blank" rel="noreferrer" className="font-bold text-brand-600 underline underline-offset-2">
                    Create a token <ExternalLink className="inline h-3 w-3" />
                  </a>
                </>
              }
            >
              <input className="input" type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="ghp_â€¦ or github_pat_â€¦" autoComplete="off" spellCheck="false" />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="dark" icon={busy === 'github' ? Loader2 : Save} disabled={busy !== null || token.trim().length < 20}>
                {busy === 'github' ? 'Verifying with GitHubâ€¦' : 'Save and verify token'}
              </Button>
              {github?.source === 'settings' ? (
                <Button variant="outline" icon={busy === 'github-remove' ? Loader2 : Trash2} onClick={clearGithub} disabled={busy !== null}>
                  Remove token
                </Button>
              ) : null}
            </div>
          </form>
        </Card>

        <Card>
          <SectionHeader
            title="Docker Hub"
            action={dockerhub?.configured ? <Badge tone="success" dot>Configured</Badge> : <Badge tone="neutral" dot>Not configured</Badge>}
          />
          <div className="flex items-center gap-3 rounded-2xl bg-lav-50 p-4">
            <IconTile icon={CloudUpload} tone={dockerhub?.configured ? 'brand' : 'lav'} />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-ink">{dockerhub?.username || 'No Docker Hub account'}</p>
              <p className="mt-0.5 text-[11px] text-muted">Also add DOCKERHUB_USERNAME and DOCKERHUB_TOKEN as GitHub secrets.</p>
            </div>
            {dockerhub?.tokenMasked ? <span className="font-mono text-[11px] text-ink-soft">{dockerhub.tokenMasked}</span> : null}
          </div>
          <form onSubmit={saveDockerhub} className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Docker Hub username">
              <input className="input" value={hubUser} onChange={(e) => setHubUser(e.target.value)} placeholder="your-dockerhub-id" autoComplete="off" />
            </Field>
            <Field label="Access token" hint="Read & Write personal access token.">
              <input className="input" type="password" value={hubToken} onChange={(e) => setHubToken(e.target.value)} placeholder="dckr_pat_â€¦" autoComplete="off" />
            </Field>
            <div className="flex flex-wrap gap-2 sm:col-span-2">
              <Button type="submit" variant="dark" icon={busy === 'dockerhub' ? Loader2 : Save} disabled={busy !== null || !hubUser.trim() || hubToken.trim().length < 8}>
                {busy === 'dockerhub' ? 'Savingâ€¦' : 'Save credentials'}
              </Button>
              {dockerhub?.configured ? (
                <Button variant="outline" icon={busy === 'dockerhub-remove' ? Loader2 : Trash2} onClick={clearDockerhub} disabled={busy !== null}>
                  Remove
                </Button>
              ) : null}
              {dockerhub?.configured ? (
                <Button variant="soft" icon={busy === 'dockerhub-verify' ? Loader2 : CheckCircle2} onClick={verifyDockerhub} disabled={busy !== null}>
                  {busy === 'dockerhub-verify' ? 'Checkingâ€¦' : 'Verify account'}
                </Button>
              ) : null}
            </div>
          </form>
        </Card>

        <Card>
          <SectionHeader
            title="Groq"
            action={groq?.configured ? <Badge tone="success" dot>Configured</Badge> : <Badge tone="neutral" dot>Not configured</Badge>}
          />
          <div className="flex items-center gap-3 rounded-2xl bg-lav-50 p-4">
            <IconTile icon={Sparkles} tone={groq?.configured ? 'brand' : 'lav'} />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-ink">{groq?.configured ? `Model: ${groq.model}` : 'No Groq API key'}</p>
              <p className="mt-0.5 text-[11px] text-muted">
                {groq?.configured
                  ? groq.source === 'env' ? 'From environment (GROQ_API_KEY).' : 'Saved encrypted.'
                  : 'Add a key for the AI assistant.'}
              </p>
            </div>
            {groq?.keyMasked ? <span className="font-mono text-[11px] text-ink-soft">{groq.keyMasked}</span> : null}
          </div>
          <form onSubmit={saveGroq} className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field
              label="Groq API key"
              hint={
                <>
                  Leave blank to keep the saved key.{' '}
                  <a href="https://console.groq.com/keys" target="_blank" rel="noreferrer" className="font-bold text-brand-600 underline underline-offset-2">
                    Open Groq keys <ExternalLink className="inline h-3 w-3" />
                  </a>
                </>
              }
            >
              <input className="input" type="password" value={groqKey} onChange={(e) => setGroqKey(e.target.value)} placeholder="gsk_â€¦" autoComplete="off" spellCheck="false" />
            </Field>
            <Field label="Model" hint="Leave blank to keep the current model.">
              <input className="input" value={groqModel} onChange={(e) => setGroqModel(e.target.value)} placeholder={groq?.model || groq?.defaultModel || 'llama-3.3-70b-versatile'} autoComplete="off" spellCheck="false" />
            </Field>
            <div className="flex flex-wrap gap-2 sm:col-span-2">
              <Button type="submit" variant="dark" icon={busy === 'groq' ? Loader2 : Save} disabled={busy !== null || (!groqKey.trim() && !groqModel.trim())}>
                {busy === 'groq' ? 'Verifying with Groqâ€¦' : 'Save and verify'}
              </Button>
              {groq?.source === 'settings' ? (
                <Button variant="outline" icon={busy === 'groq-remove' ? Loader2 : Trash2} onClick={clearGroq} disabled={busy !== null}>
                  Remove credentials
                </Button>
              ) : null}
            </div>
          </form>
        </Card>

        <Card>
          <SectionHeader
            title="UptimeRobot"
            action={uptimerobot?.configured ? <Badge tone="success" dot>Configured</Badge> : <Badge tone="neutral" dot>Not configured</Badge>}
          />
          <div className="flex items-center gap-3 rounded-2xl bg-lav-50 p-4">
            <IconTile icon={Activity} tone={uptimerobot?.configured ? 'brand' : 'lav'} />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-ink">{uptimerobot?.configured ? 'UptimeRobot API key configured' : 'No UptimeRobot API key'}</p>
              <p className="mt-0.5 text-[11px] text-muted">
                {uptimerobot?.configured
                  ? uptimerobot.source === 'env' ? 'From environment (UPTIMEROBOT_API_KEY).' : 'Saved encrypted.'
                  : 'Add a read-only API key.'}
              </p>
            </div>
            {uptimerobot?.keyMasked ? <span className="font-mono text-[11px] text-ink-soft">{uptimerobot.keyMasked}</span> : null}
          </div>
          <form onSubmit={saveUptimeRobot} className="mt-4 space-y-3">
            <Field
              label="UptimeRobot API key"
              hint={
                <>
                  Read-only API key.{' '}
                  <a href="https://uptimerobot.com/dashboard#mySettings" target="_blank" rel="noreferrer" className="font-bold text-brand-600 underline underline-offset-2">
                    Open UptimeRobot settings <ExternalLink className="inline h-3 w-3" />
                  </a>
                </>
              }
            >
              <input className="input" type="password" value={urKey} onChange={(e) => setUrKey(e.target.value)} placeholder="urâ€¦ or uâ€¦" autoComplete="off" spellCheck="false" />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="dark" icon={busy === 'uptimerobot' ? Loader2 : Save} disabled={busy !== null || urKey.trim().length < 8}>
                {busy === 'uptimerobot' ? 'Verifying with UptimeRobotâ€¦' : 'Save and verify'}
              </Button>
              {uptimerobot?.source === 'settings' ? (
                <Button variant="outline" icon={busy === 'uptimerobot-remove' ? Loader2 : Trash2} onClick={clearUptimeRobot} disabled={busy !== null}>
                  Remove credentials
                </Button>
              ) : null}
            </div>
          </form>
        </Card>

        <Card>
          <SectionHeader
            title="SonarQube"
            action={sonarqube?.configured ? <Badge tone="success" dot>Configured</Badge> : <Badge tone="neutral" dot>Not configured</Badge>}
          />
          <div className="flex items-center gap-3 rounded-2xl bg-lav-50 p-4">
            <IconTile icon={ShieldCheck} tone={sonarqube?.configured ? 'brand' : 'lav'} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-bold text-ink">{sonarqube?.url || 'No SonarQube server'}</p>
              <p className="mt-0.5 text-[11px] text-muted">
                {sonarqube?.configured
                  ? sonarqube.source === 'env' ? 'From environment (SONARQUBE_TOKEN).' : 'Saved encrypted.'
                  : 'Add a server URL and token.'}
              </p>
            </div>
            {sonarqube?.tokenMasked ? <span className="font-mono text-[11px] text-ink-soft">{sonarqube.tokenMasked}</span> : null}
          </div>
          <form onSubmit={saveSonarQube} className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Server URL" hint="http://localhost:9000">
              <input className="input" value={sqUrl} onChange={(e) => setSqUrl(e.target.value)} placeholder={sonarqube?.url || 'http://localhost:9000'} autoComplete="off" spellCheck="false" />
            </Field>
            <Field label="User token" hint="Leave blank to keep the saved token.">
              <input className="input" type="password" value={sqToken} onChange={(e) => setSqToken(e.target.value)} placeholder="squ_â€¦" autoComplete="off" spellCheck="false" />
            </Field>
            <div className="flex flex-wrap gap-2 sm:col-span-2">
              <Button
                type="submit"
                variant="dark"
                icon={busy === 'sonarqube' ? Loader2 : Save}
                disabled={
                  busy !== null ||
                  (!sqUrl.trim() && !sqToken.trim()) ||
                  (!sonarqube?.configured && (!sqUrl.trim() || !sqToken.trim()))
                }
              >
                {busy === 'sonarqube' ? 'Verifying with SonarQubeâ€¦' : 'Save and verify'}
              </Button>
              {sonarqube?.source === 'settings' ? (
                <Button variant="outline" icon={busy === 'sonarqube-remove' ? Loader2 : Trash2} onClick={clearSonarQube} disabled={busy !== null}>
                  Remove credentials
                </Button>
              ) : null}
            </div>
          </form>
        </Card>

        <Card>
          <SectionHeader
            title="Remote Deployment Server"
            action={remoteServer?.configured
              ? <Badge tone="success" dot>Configured</Badge>
              : <Badge tone="warning" dot>Not configured</Badge>}
          />

          <div className="flex items-center gap-3 rounded-2xl bg-lav-50 p-4">
            <IconTile icon={Cpu} tone={remoteServer?.configured ? 'brand' : 'lav'} />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-ink">
                {remoteServer?.name || 'Single deployment server'}
              </p>
              <p className="mt-0.5 text-[11px] text-muted">
                Hosted DevFlow connects to this server through verified SSH. Docker runs on the remote server.
              </p>
            </div>
          </div>

          <form onSubmit={saveRemoteServer} className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Server name">
              <input className="input" value={remoteName || remoteServer?.name || ''} onChange={(e) => setRemoteName(e.target.value)} placeholder="Production Server" />
            </Field>

            <Field label="Hostname or public IP">
              <input className="input" value={remoteHost || remoteServer?.host || ''} onChange={(e) => setRemoteHost(e.target.value)} placeholder="server.example.com" autoComplete="off" spellCheck="false" />
            </Field>

            <Field label="SSH port">
              <input className="input" type="number" min="1" max="65535" value={remotePort || String(remoteServer?.port || 22)} onChange={(e) => setRemotePort(e.target.value)} />
            </Field>

            <Field label="SSH username">
              <input className="input" value={remoteUsername || remoteServer?.username || ''} onChange={(e) => setRemoteUsername(e.target.value)} placeholder="ubuntu" autoComplete="off" />
            </Field>

            <Field label="SSH private key" hint="Paste the private key. Leave blank to retain the saved key.">
              <textarea className="input min-h-28 font-mono text-xs" value={remotePrivateKey} onChange={(e) => setRemotePrivateKey(e.target.value)} placeholder={remoteServer?.configured ? 'Private key already saved securely' : '-----BEGIN OPENSSH PRIVATE KEY-----'} autoComplete="off" spellCheck="false" />
            </Field>

            <Field label="SSH host fingerprint" hint="SHA256 fingerprint obtained from the server host key.">
              <input className="input font-mono text-xs" value={remoteFingerprint || remoteServer?.hostFingerprint || ''} onChange={(e) => setRemoteFingerprint(e.target.value)} placeholder="SHA256:..." autoComplete="off" spellCheck="false" />
            </Field>

            <div className="flex flex-wrap gap-2 sm:col-span-2">
              <Button type="submit" variant="dark" icon={busy === 'remote-save' ? Loader2 : Save} disabled={busy !== null}>
                {busy === 'remote-save' ? 'Saving...' : 'Save server'}
              </Button>

              {remoteServer?.configured ? (
                <>
                  <Button type="button" variant="soft" icon={busy === 'remote-test' ? Loader2 : CheckCircle2} onClick={testRemoteServer} disabled={busy !== null}>
                    {busy === 'remote-test' ? 'Testing...' : 'Test SSH'}
                  </Button>

                  <Button type="button" variant="soft" icon={busy === 'remote-docker' ? Loader2 : Cpu} onClick={checkRemoteDocker} disabled={busy !== null}>
                    {busy === 'remote-docker' ? 'Checking...' : 'Check Docker'}
                  </Button>

                  <Button type="button" variant="outline" icon={busy === 'remote-remove' ? Loader2 : Trash2} onClick={clearRemoteServer} disabled={busy !== null}>
                    Disconnect
                  </Button>
                </>
              ) : null}
            </div>
          </form>

          {remoteCheck?.type === 'connection' ? (
            <div className="mt-4 rounded-xl bg-lav-50 p-3 text-xs text-ink">
              SSH identity verified: <strong>{remoteCheck.data.username}</strong>
            </div>
          ) : null}

          {remoteCheck?.type === 'docker' ? (
            <div className="mt-4 space-y-2 rounded-xl bg-lav-50 p-3 text-xs text-ink">
              <p>Docker: <strong>{remoteCheck.data.dockerAvailable ? remoteCheck.data.dockerVersion : 'Not available'}</strong></p>
              <p>Docker Compose: <strong>{remoteCheck.data.composeAvailable ? remoteCheck.data.composeVersion : 'Not available'}</strong></p>
            </div>
          ) : null}
        </Card>
        <Card>
          <SectionHeader
            title="Render"
            action={render?.configured ? <Badge tone="success" dot>Configured</Badge> : <Badge tone="neutral" dot>Not configured</Badge>}
          />
          <div className="flex items-center gap-3 rounded-2xl bg-lav-50 p-4">
            <IconTile icon={Rocket} tone={render?.configured ? 'brand' : 'lav'} />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-ink">{render?.configured ? 'Render API key configured' : 'No Render API key'}</p>
              <p className="mt-0.5 text-[11px] text-muted">
                {render?.configured
                  ? render.source === 'env' ? 'From environment (RENDER_API_KEY).' : 'Saved encrypted.'
                  : 'Add a Render API key for free web service deployments.'}
              </p>
            </div>
            {render?.keyMasked ? <span className="font-mono text-[11px] text-ink-soft">{render.keyMasked}</span> : null}
          </div>
          <form onSubmit={saveRender} className="mt-4 space-y-3">
            <Field label="Render API key" hint="Create one in the Render dashboard (Account Settings -> API Keys).">
              <input className="input" type="password" value={renderKey} onChange={(e) => setRenderKey(e.target.value)} placeholder="rnd_..." autoComplete="off" spellCheck="false" />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="dark" icon={busy === 'render' ? Loader2 : Save} disabled={busy !== null || renderKey.trim().length < 8}>
                {busy === 'render' ? 'Verifying with Render...' : 'Save and verify'}
              </Button>
              {render?.configured ? (
                <Button variant="outline" icon={busy === 'render-remove' ? Loader2 : Trash2} onClick={clearRender} disabled={busy !== null}>
                  Remove
                </Button>
              ) : null}
              {render?.configured ? (
                <Button variant="soft" icon={busy === 'render-verify' ? Loader2 : CheckCircle2} onClick={verifyRender} disabled={busy !== null}>
                  {busy === 'render-verify' ? 'Checking...' : 'Verify'}
                </Button>
              ) : null}
            </div>
          </form>

          <form onSubmit={saveRenderDeployment} className="mt-4 space-y-3">
            <Field label="Render service ID" hint="Use an existing Render web service ID (srv-...). DevFlow deploys to this service; it is never recreated.">
              <input className="input font-mono text-xs" value={renderServiceId} onChange={(e) => setRenderServiceId(e.target.value)} placeholder={render?.serviceId || 'srv-...'} autoComplete="off" spellCheck="false" />
            </Field>
            <div className="flex items-center gap-3 rounded-2xl bg-lav-50 p-4">
              <input
                id="render-auto-deploy"
                type="checkbox"
                className="h-4 w-4"
                checked={renderAutoDeploy}
                onChange={(e) => setRenderAutoDeploy(e.target.checked)}
                disabled={busy !== null}
              />
              <label htmlFor="render-auto-deploy" className="text-sm font-bold text-ink">
                Automatically deploy after a successful Docker image publish
              </label>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="dark" icon={busy === 'render-config' ? Loader2 : Save} disabled={busy !== null || !renderServiceId.trim()}>
                {busy === 'render-config' ? 'Saving...' : 'Save deployment settings'}
              </Button>
            </div>
            {render?.serviceId ? (
              <p className="text-[11px] text-muted">
                Saved service: <span className="font-mono">{render.serviceId}</span> Â· Auto deploy: {render.autoDeploy ? 'on' : 'off'}
              </p>
            ) : null}
          </form>
        </Card>

        <Card>
          <SectionHeader
            title="Docker Engine"
            action={docker?.available ? <Badge tone="success" dot>Connected</Badge> : <Badge tone="danger" dot>Not reachable</Badge>}
          />
          <div className="flex items-center gap-3 rounded-2xl bg-lav-50 p-4">
            <IconTile icon={docker?.available ? CheckCircle2 : Cpu} tone={docker?.available ? 'ok' : 'warn'} />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-ink">
                {docker?.available
                  ? `Docker Engine ${docker.version || ''} is ready`
                  : docker?.hosted || data?.server?.hosted
                    ? 'Docker Engine is not available in hosted mode'
                    : 'Docker CLI is not available on this machine'}
              </p>
              <p className="mt-0.5 text-xs leading-relaxed text-muted">
                {docker?.available
                  ? 'Ready for builds, containers and deployments.'
                  : docker?.hosted || data?.server?.hosted
                    ? 'Available only in local mode.'
                    : `${docker?.reason || 'Docker is not reachable.'} Start Docker Desktop and refresh.`}
              </p>
            </div>
          </div>
        </Card>

        <Card>
          <SectionHeader title="Backend" />
          <div className="space-y-2.5 rounded-xl bg-lav-50 p-4">
            <MetaRow label="Node.js">{data?.server?.node || 'â€”'}</MetaRow>
            <MetaRow label="Hosted mode">{data?.server?.hosted ? 'Yes' : 'No'}</MetaRow>
            <MetaRow label="Token storage">Encrypted in PostgreSQL</MetaRow>
          </div>
        </Card>
      </div>
    </div>
  );
}






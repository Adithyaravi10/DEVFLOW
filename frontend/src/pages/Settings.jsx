import { useState } from 'react';
import { CheckCircle2, CloudUpload, Cpu, ExternalLink, Github, KeyRound, Loader2, Save, Server, ShieldCheck, Sparkles, Activity, Trash2 } from 'lucide-react';
import { useApi } from '../hooks/useApi';
import { get, put, remove } from '../services/api';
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
  const [busy, setBusy] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [note, setNote] = useState(null);

  const settings = data?.settings;
  const github = settings?.github;
  const dockerhub = settings?.dockerhub;
  const groq = settings?.groq;
  const uptimerobot = settings?.uptimerobot;
  const sonarqube = settings?.sonarqube;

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
      const res = await get('/integrations/dockerhub');
      const account = res.account || {};
      setNote(`Docker Hub connection verified as ${account.username}. Registry: ${account.registry || 'registry-1.docker.io'}${account.fullName ? ` · ${account.fullName}` : ''}.`);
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

  if (loading && !data) return <Card><LoadingBlock label="Loading settings…" /></Card>;
  if (error && !data) return <ErrorBanner message={error} onRetry={reload} />;

  const docker = data?.docker;

  return (
    <div>
      <PageHead
        eyebrow="Configuration"
        title="Settings"
        subtitle="Tokens are validated on the backend, encrypted with AES-256-GCM and never sent back to the browser in full."
      />

      {actionError ? <ErrorBanner message={actionError} className="mb-5" /> : null}
      {note ? <InfoNote tone="success" className="mb-5">{note}</InfoNote> : null}

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <Card>
          <SectionHeader
            title="GitHub"
            subtitle="Used for repositories, workflow runs, job logs and artifacts"
            action={github?.configured ? <Badge tone="success" dot>Configured</Badge> : <Badge tone="warning" dot>Not configured</Badge>}
          />
          <div className="flex items-center gap-3 rounded-2xl bg-lav-50 p-4">
            <IconTile icon={Github} tone={github?.configured ? 'brand' : 'lav'} />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-ink">{github?.configured ? (github.login ? `Signed in as ${github.login}` : 'Token configured') : 'No GitHub token'}</p>
              <p className="mt-0.5 text-[11px] text-muted">
                {github?.configured
                  ? github.source === 'env'
                    ? 'Loaded from backend environment (GITHUB_TOKEN).'
                    : 'Saved in the database, encrypted.'
                  : 'Connect private repositories and trigger GitHub Actions workflows.'}
              </p>
            </div>
            {github?.tokenMasked ? <span className="font-mono text-[11px] text-ink-soft">{github.tokenMasked}</span> : null}
          </div>

          <form onSubmit={saveGithub} className="mt-4 space-y-3">
            <Field
              label="Personal access token"
              hint={
                <>
                  Classic token scopes: <b>repo</b> and <b>workflow</b>. Fine-grained token: Contents read, Actions read/write, Workflows read/write.{' '}
                  <a href="https://github.com/settings/tokens/new?scopes=repo,workflow&description=DevFlow" target="_blank" rel="noreferrer" className="font-bold text-brand-600 underline underline-offset-2">
                    Create a token <ExternalLink className="inline h-3 w-3" />
                  </a>
                </>
              }
            >
              <input className="input" type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="ghp_… or github_pat_…" autoComplete="off" spellCheck="false" />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="dark" icon={busy === 'github' ? Loader2 : Save} disabled={busy !== null || token.trim().length < 20}>
                {busy === 'github' ? 'Verifying with GitHub…' : 'Save and verify token'}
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
            subtitle="Used to tag and push images from DevFlow"
            action={dockerhub?.configured ? <Badge tone="success" dot>Configured</Badge> : <Badge tone="neutral" dot>Not configured</Badge>}
          />
          <div className="flex items-center gap-3 rounded-2xl bg-lav-50 p-4">
            <IconTile icon={CloudUpload} tone={dockerhub?.configured ? 'brand' : 'lav'} />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-ink">{dockerhub?.username || 'No Docker Hub account'}</p>
              <p className="mt-0.5 text-[11px] text-muted">For pipeline pushes, add DOCKERHUB_USERNAME and DOCKERHUB_TOKEN as repository secrets in GitHub.</p>
            </div>
            {dockerhub?.tokenMasked ? <span className="font-mono text-[11px] text-ink-soft">{dockerhub.tokenMasked}</span> : null}
          </div>
          <form onSubmit={saveDockerhub} className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Docker Hub username">
              <input className="input" value={hubUser} onChange={(e) => setHubUser(e.target.value)} placeholder="your-dockerhub-id" autoComplete="off" />
            </Field>
            <Field label="Access token" hint="Create one in Docker Hub → Account settings → Personal access tokens (Read & Write).">
              <input className="input" type="password" value={hubToken} onChange={(e) => setHubToken(e.target.value)} placeholder="dckr_pat_…" autoComplete="off" />
            </Field>
            <div className="flex flex-wrap gap-2 sm:col-span-2">
              <Button type="submit" variant="dark" icon={busy === 'dockerhub' ? Loader2 : Save} disabled={busy !== null || !hubUser.trim() || hubToken.trim().length < 8}>
                {busy === 'dockerhub' ? 'Saving…' : 'Save credentials'}
              </Button>
              {dockerhub?.configured ? (
                <Button variant="outline" icon={busy === 'dockerhub-remove' ? Loader2 : Trash2} onClick={clearDockerhub} disabled={busy !== null}>
                  Remove
                </Button>
              ) : null}
              {dockerhub?.configured ? (
                <Button variant="soft" icon={busy === 'dockerhub-verify' ? Loader2 : CheckCircle2} onClick={verifyDockerhub} disabled={busy !== null}>
                  {busy === 'dockerhub-verify' ? 'Checking…' : 'Verify account'}
                </Button>
              ) : null}
            </div>
          </form>
        </Card>

        <Card>
          <SectionHeader
            title="Groq"
            subtitle="AI assistant for failure explanations and log analysis"
            action={groq?.configured ? <Badge tone="success" dot>Configured</Badge> : <Badge tone="neutral" dot>Not configured</Badge>}
          />
          <div className="flex items-center gap-3 rounded-2xl bg-lav-50 p-4">
            <IconTile icon={Sparkles} tone={groq?.configured ? 'brand' : 'lav'} />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-ink">{groq?.configured ? `Model: ${groq.model}` : 'No Groq API key'}</p>
              <p className="mt-0.5 text-[11px] text-muted">
                {groq?.configured
                  ? groq.source === 'env'
                    ? 'API key loaded from backend environment (GROQ_API_KEY).'
                    : 'API key saved in the database, encrypted.'
                  : 'Add a Groq API key to explain pipeline failures and analyze logs.'}
              </p>
            </div>
            {groq?.keyMasked ? <span className="font-mono text-[11px] text-ink-soft">{groq.keyMasked}</span> : null}
          </div>
          <form onSubmit={saveGroq} className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field
              label="Groq API key"
              hint={
                <>
                  Create a key in Groq Cloud → API Keys. Leave blank to keep the saved key.{' '}
                  <a href="https://console.groq.com/keys" target="_blank" rel="noreferrer" className="font-bold text-brand-600 underline underline-offset-2">
                    Open Groq keys <ExternalLink className="inline h-3 w-3" />
                  </a>
                </>
              }
            >
              <input className="input" type="password" value={groqKey} onChange={(e) => setGroqKey(e.target.value)} placeholder="gsk_…" autoComplete="off" spellCheck="false" />
            </Field>
            <Field label="Model" hint="Leave blank to keep the current model. Default: llama-3.3-70b-versatile. Any Groq chat model works.">
              <input className="input" value={groqModel} onChange={(e) => setGroqModel(e.target.value)} placeholder={groq?.model || groq?.defaultModel || 'llama-3.3-70b-versatile'} autoComplete="off" spellCheck="false" />
            </Field>
            <div className="flex flex-wrap gap-2 sm:col-span-2">
              <Button type="submit" variant="dark" icon={busy === 'groq' ? Loader2 : Save} disabled={busy !== null || (!groqKey.trim() && !groqModel.trim())}>
                {busy === 'groq' ? 'Verifying with Groq…' : 'Save and verify'}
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
            subtitle="External uptime monitors (API v3). Separate from DevFlow health checks."
            action={uptimerobot?.configured ? <Badge tone="success" dot>Configured</Badge> : <Badge tone="neutral" dot>Not configured</Badge>}
          />
          <div className="flex items-center gap-3 rounded-2xl bg-lav-50 p-4">
            <IconTile icon={Activity} tone={uptimerobot?.configured ? 'brand' : 'lav'} />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-ink">{uptimerobot?.configured ? 'UptimeRobot API key configured' : 'No UptimeRobot API key'}</p>
              <p className="mt-0.5 text-[11px] text-muted">
                {uptimerobot?.configured
                  ? uptimerobot.source === 'env'
                    ? 'API key loaded from backend environment (UPTIMEROBOT_API_KEY).'
                    : 'API key saved in the database, encrypted.'
                  : 'Add a read-only API key to view your external monitors in DevFlow.'}
              </p>
            </div>
            {uptimerobot?.keyMasked ? <span className="font-mono text-[11px] text-ink-soft">{uptimerobot.keyMasked}</span> : null}
          </div>
          <form onSubmit={saveUptimeRobot} className="mt-4 space-y-3">
            <Field
              label="UptimeRobot API key"
              hint={
                <>
                  Create a read-only API key in UptimeRobot → Integrations &amp; API → API keys. DevFlow reads monitors only when you open the page.{' '}
                  <a href="https://uptimerobot.com/dashboard#mySettings" target="_blank" rel="noreferrer" className="font-bold text-brand-600 underline underline-offset-2">
                    Open UptimeRobot settings <ExternalLink className="inline h-3 w-3" />
                  </a>
                </>
              }
            >
              <input className="input" type="password" value={urKey} onChange={(e) => setUrKey(e.target.value)} placeholder="ur… or u…" autoComplete="off" spellCheck="false" />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="dark" icon={busy === 'uptimerobot' ? Loader2 : Save} disabled={busy !== null || urKey.trim().length < 8}>
                {busy === 'uptimerobot' ? 'Verifying with UptimeRobot…' : 'Save and verify'}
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
            subtitle="SonarQube Community Build Web API for code quality"
            action={sonarqube?.configured ? <Badge tone="success" dot>Configured</Badge> : <Badge tone="neutral" dot>Not configured</Badge>}
          />
          <div className="flex items-center gap-3 rounded-2xl bg-lav-50 p-4">
            <IconTile icon={ShieldCheck} tone={sonarqube?.configured ? 'brand' : 'lav'} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-bold text-ink">{sonarqube?.url || 'No SonarQube server'}</p>
              <p className="mt-0.5 text-[11px] text-muted">
                {sonarqube?.configured
                  ? sonarqube.source === 'env'
                    ? 'Token loaded from backend environment (SONARQUBE_TOKEN).'
                    : 'Token saved in the database, encrypted.'
                  : 'Connect a local or remote SonarQube server to view projects and quality gates.'}
              </p>
            </div>
            {sonarqube?.tokenMasked ? <span className="font-mono text-[11px] text-ink-soft">{sonarqube.tokenMasked}</span> : null}
          </div>
          <form onSubmit={saveSonarQube} className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Server URL" hint="Example: http://localhost:9000. Only http and https URLs are accepted.">
              <input className="input" value={sqUrl} onChange={(e) => setSqUrl(e.target.value)} placeholder={sonarqube?.url || 'http://localhost:9000'} autoComplete="off" spellCheck="false" />
            </Field>
            <Field label="User token" hint="Create a token in SonarQube → My Account → Security → Tokens. Leave blank to keep the saved token.">
              <input className="input" type="password" value={sqToken} onChange={(e) => setSqToken(e.target.value)} placeholder="squ_…" autoComplete="off" spellCheck="false" />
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
                {busy === 'sonarqube' ? 'Verifying with SonarQube…' : 'Save and verify'}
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
            title="Docker Engine"
            subtitle="Needed for images, containers, compose deployments and container metrics"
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
                  ? 'DevFlow talks to the local Docker Engine through the Docker CLI.'
                  : docker?.hosted || data?.server?.hosted
                    ? 'Docker image builds, containers, compose deployments and local workspace operations are disabled on Vercel. Run DevFlow locally for these features.'
                    : `${docker?.reason || 'Docker is not reachable.'} Install Docker Desktop, start it, then refresh this page.`}
              </p>
            </div>
          </div>
          {!docker?.available ? (
            <InfoNote tone="warn" className="mt-4">
              Pipeline runs and monitoring of GitHub data still work without Docker. Local image builds, container control, Docker Compose deployments and container CPU/memory need the Docker Engine.
            </InfoNote>
          ) : null}
        </Card>

        <Card>
          <SectionHeader title="Backend" subtitle="DevFlow server information" />
          <div className="space-y-2.5 rounded-2xl bg-lav-50 p-4">
            <MetaRow label="Node.js">{data?.server?.node || '—'}</MetaRow>
            <MetaRow label="Hosted mode">{data?.server?.hosted ? 'Yes' : 'No (local development)'}</MetaRow>
            <MetaRow label="API base">/api</MetaRow>
            <MetaRow label="Token storage">AES-256-GCM encrypted in PostgreSQL</MetaRow>
          </div>
          <div className="mt-4 flex items-center gap-2 rounded-2xl bg-lav-50 px-4 py-3 text-xs text-ink-soft">
            <KeyRound className="h-4 w-4 text-brand-500" />
            Secrets stay on the backend. The frontend only receives masked token values.
          </div>
        </Card>
      </div>
    </div>
  );
}

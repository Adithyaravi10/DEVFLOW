import { useState } from 'react';
import { CheckCircle2, CloudUpload, Cpu, ExternalLink, Github, KeyRound, Loader2, Save, Server, Trash2 } from 'lucide-react';
import { useApi } from '../hooks/useApi';
import { put, remove } from '../services/api';
import { Badge, Button, Card, ErrorBanner, Field, IconTile, InfoNote, LoadingBlock, MetaRow, PageHead, SectionHeader } from '../components/ui';

export default function Settings() {
  const { data, loading, error, reload, setData } = useApi('/settings');
  const [token, setToken] = useState('');
  const [hubUser, setHubUser] = useState('');
  const [hubToken, setHubToken] = useState('');
  const [busy, setBusy] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [note, setNote] = useState(null);

  const settings = data?.settings;
  const github = settings?.github;
  const dockerhub = settings?.dockerhub;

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
                {docker?.available ? `Docker Engine ${docker.version || ''} is ready` : 'Docker CLI is not available on this machine'}
              </p>
              <p className="mt-0.5 text-xs leading-relaxed text-muted">
                {docker?.available
                  ? 'DevFlow talks to the local Docker Engine through the Docker CLI.'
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
            <MetaRow label="Workspace folder">{data?.server?.workspaceDir || '—'}</MetaRow>
            <MetaRow label="API base">/api (proxied to the Express server)</MetaRow>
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

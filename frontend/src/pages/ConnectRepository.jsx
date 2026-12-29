import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, GitBranch, Github, Loader2, Plus, ShieldCheck, Sparkles } from 'lucide-react';
import { useApi } from '../hooks/useApi';
import { post } from '../services/api';
import { Button, Card, ErrorBanner, IconTile, InfoNote, PageHead } from '../components/ui';
import { WorkflowGuide } from '../components/WorkflowGuide';
import { FlowRibbons } from '../components/FlowArt';

const EXAMPLES = [
  'https://github.com/username/student-management-system',
  'https://github.com/username/react-dashboard',
];

export default function ConnectRepository() {
  const navigate = useNavigate();
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState('');
  const [error, setError] = useState(null);
  const { data: settings } = useApi('/settings');
  const github = settings?.settings?.github;

  const connect = async (e) => {
    e.preventDefault();
    if (!url.trim() || busy) return;
    setBusy(true);
    setError(null);
    setStep('Validating the URL and asking GitHub for repository details…');
    try {
      const res = await post('/repositories', { url: url.trim() });
      setStep('Repository connected. Opening the project…');
      navigate(`/repositories/${res.repository.id}`);
    } catch (err) {
      setError(err?.response?.data?.error?.message || err.message || 'Could not connect the repository.');
    } finally {
      setBusy(false);
      setStep('');
    }
  };

  return (
    <div>
      <PageHead
        eyebrow="GitHub repository integration"
        title="Connect a repository"
        subtitle="Paste the URL of your GitHub repository. DevFlow reads its branches, latest commit and project structure through the GitHub API, without changing your code."
        back={
          <Link to="/repositories" className="mb-3 inline-flex items-center gap-1.5 font-mono text-[10.5px] font-medium uppercase tracking-[0.08em] text-brand-600 hover:text-brand-700">
            <ArrowLeft className="h-3.5 w-3.5" /> All repositories
          </Link>
        }
      />

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1.25fr_1fr]">
        <div className="space-y-5">
          <section className="hero-card p-6 sm:p-8">
            <FlowRibbons className="pointer-events-none absolute inset-y-0 right-0 hidden h-full w-[62%] opacity-75 md:block" />
            <div className="relative">
              <p className="overline-label flex items-center gap-2 text-brand-600">
                <span className="h-1.5 w-1.5 bg-brand-500" /> Repository URL
              </p>
              <h2 className="font-display mt-4 text-[34px] font-medium leading-[1.04] tracking-[-0.03em] text-ink sm:text-[44px]">Paste. Connect. Ship.</h2>
              <p className="mt-3 max-w-lg text-sm leading-relaxed text-ink-soft">
                Public repositories work with any GitHub account. Private repositories need a token with access to them.
              </p>

              <form onSubmit={connect} className="mt-6 max-w-2xl">
                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
                  <div className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg border border-line bg-white px-4 py-3 transition focus-within:border-brand-500 focus-within:shadow-[0_0_0_3px_rgba(115,92,255,0.16)]">
                    <Github className="h-4 w-4 shrink-0 text-ink" />
                    <input
                      id="repo-url"
                      type="text"
                      value={url}
                      onChange={(e) => setUrl(e.target.value)}
                      placeholder="https://github.com/username/project"
                      className="w-full bg-transparent text-sm font-medium text-ink outline-none placeholder:text-lav-400"
                      autoComplete="off"
                      spellCheck="false"
                      disabled={busy}
                    />
                  </div>
                  <Button type="submit" variant="dark" size="lg" icon={busy ? Loader2 : Plus} disabled={busy || !url.trim()} className="shrink-0">
                    {busy ? 'Connecting…' : 'Connect Repository'}
                  </Button>
                </div>
                {step ? <p className="mt-3 font-mono text-[10.5px] uppercase tracking-[0.06em] text-ink-soft">{step}</p> : null}
              </form>

              {error ? (
                <div className="mt-4 max-w-2xl rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-800">{error}</div>
              ) : null}

              <div className="mt-4 flex flex-wrap items-center gap-2">
                <span className="font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-muted">Example:</span>
                {EXAMPLES.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    onClick={() => setUrl(ex)}
                    className="rounded-md border border-line bg-white px-2.5 py-1 font-mono text-[10px] text-ink-soft transition hover:border-ink hover:text-ink"
                  >
                    {ex.replace('https://github.com/', '')}
                  </button>
                ))}
              </div>
            </div>
          </section>

          <Card>
            <WorkflowGuide />
          </Card>
        </div>

        <div className="space-y-5">
          <Card>
            <div className="flex items-center gap-3">
              <IconTile icon={ShieldCheck} tone={github?.configured ? 'ok' : 'warn'} />
              <div className="min-w-0">
                <p className="font-display text-[17px] font-medium leading-tight text-ink">GitHub authentication</p>
                <p className="mt-1 text-xs leading-relaxed text-muted">
                  {github?.configured
                    ? github.source === 'env'
                      ? 'Token loaded from the backend environment (GITHUB_TOKEN).'
                      : `Token stored encrypted on the backend${github.login ? ` · signed in as ${github.login}` : ''}.`
                    : 'No token configured yet.'}
                </p>
              </div>
            </div>
            {github?.configured ? (
              <div className="mt-4 flex items-center justify-between rounded-xl border border-line bg-paper-warm px-4 py-3 text-xs">
                <span className="font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-muted">Token</span>
                <span className="font-mono text-ink">{github.tokenMasked || 'from environment'}</span>
              </div>
            ) : (
              <InfoNote tone="warn" className="mt-4">
                Public repositories work without a token. To connect private repositories and trigger pipelines, add a fine-grained or classic token with <b>repo</b> and <b>workflow</b> permissions.{' '}
                <Link to="/settings" className="font-bold underline underline-offset-2">Open Settings</Link>
              </InfoNote>
            )}
          </Card>

          <Card>
            <p className="font-display text-[17px] font-medium leading-tight text-ink">What DevFlow reads</p>
            <ul className="mt-4 space-y-3 text-xs leading-relaxed text-ink-soft">
              {[
                'Repository name, description, language, visibility and default branch',
                'All branches and the latest commit on each selected branch',
                'package.json dependencies, build and test scripts',
                'Dockerfile, Docker Compose and existing GitHub Actions workflows',
                'Project structure up to three levels deep',
              ].map((line) => (
                <li key={line} className="flex items-start gap-2.5">
                  <span className="mt-[5px] h-1.5 w-1.5 shrink-0 rotate-45 rounded-[1px] bg-brand-500" />
                  {line}
                </li>
              ))}
            </ul>
            <div className="mt-4 flex items-center gap-2.5 rounded-xl border border-line bg-paper-warm px-3.5 py-3 text-[11px] text-ink-soft">
              <GitBranch className="h-3.5 w-3.5 shrink-0 text-brand-500" /> DevFlow never modifies or pushes to your repository.
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}

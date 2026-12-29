import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, KeyRound, Loader2, LockKeyhole, LogOut, ShieldCheck } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { getErrorMessage } from '../services/api';
import { Button, Card, ErrorBanner, Field, IconTile, InfoNote, PageHead } from '../components/ui';

export default function Login() {
  const { admin, loading, authConfigured, localOpen, hosted, login, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const from = location.state?.from?.pathname || '/';

  const submit = async (e) => {
    e.preventDefault();
    if (!password) return;
    setBusy(true);
    setError(null);
    try {
      await login(password);
      setPassword('');
      navigate(from, { replace: true });
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-md pt-10">
        <Card><div className="py-10 text-center text-sm text-muted">Checking admin session…</div></Card>
      </div>
    );
  }

  if (admin) {
    return (
      <div className="mx-auto max-w-md">
        <PageHead eyebrow="Administrator" title="Admin session" subtitle="You are signed in as the DevFlow administrator." />
        <Card>
          <div className="flex items-center gap-3">
            <IconTile icon={ShieldCheck} tone="brand" />
            <div className="min-w-0">
              <p className="text-sm font-bold text-ink">Admin access is active</p>
              <p className="mt-0.5 text-[11px] text-muted">{localOpen ? 'Local development mode.' : 'Protected by a signed HttpOnly session cookie.'}</p>
            </div>
          </div>
          <div className="mt-5 flex flex-wrap gap-2">
            <Link to={from === '/login' ? '/' : from}>
              <Button variant="dark" icon={ArrowRight}>Continue</Button>
            </Link>
            <Link to="/settings">
              <Button variant="soft" icon={KeyRound}>Open settings</Button>
            </Link>
            {!localOpen ? (
              <Button variant="outline" icon={LogOut} onClick={() => logout()}>Sign out</Button>
            ) : null}
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-md">
      <PageHead
        eyebrow="Admin access"
        title="Administrator login"
        subtitle="Public visitors can view the dashboard, repositories, pipelines and monitoring. Sign in to manage integrations, settings and actions."
      />
      <Card>
        <div className="mb-5 flex items-center gap-3">
          <IconTile icon={LockKeyhole} tone="brand" />
          <div className="min-w-0">
            <p className="text-sm font-bold text-ink">DevFlow administrator</p>
            <p className="mt-0.5 text-[11px] text-muted">{hosted ? 'Hosted mode · read-only public view' : 'Local server'}</p>
          </div>
        </div>

        {!authConfigured ? (
          <InfoNote tone="warn">
            Admin login is not configured on this server. Set ADMIN_PASSWORD_HASH and SESSION_SECRET in the backend environment, then restart or redeploy.
          </InfoNote>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            {error ? <ErrorBanner message={error} /> : null}
            <Field label="Admin password" hint="Only the administrator can change settings, integrations and deployments.">
              <input
                className="input"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter admin password"
                autoComplete="current-password"
                autoFocus
              />
            </Field>
            <Button type="submit" variant="dark" icon={busy ? Loader2 : ArrowRight} disabled={busy || !password}>
              {busy ? 'Signing in…' : 'Sign in as admin'}
            </Button>
          </form>
        )}

        <p className="mt-5 text-[11px] leading-relaxed text-muted">
          Sessions use a signed HttpOnly cookie. The cookie is Secure in production and same-site only. Return to the public{' '}
          <Link to="/" className="font-bold text-brand-600 underline underline-offset-2">dashboard</Link>.
        </p>
      </Card>
    </div>
  );
}

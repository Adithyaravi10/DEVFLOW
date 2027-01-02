import { Link } from 'react-router-dom';
import { ServerOff } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';

/** Shown when local Docker or the configured remote Docker Engine is not reachable. */
export function DockerNotice({ docker, action = 'Docker actions' }) {
  const { admin, hosted } = useAuth();
  if (!docker || docker.available) return null;
  if (hosted && docker.hosted && docker.remote === undefined && !docker.reason) return null;
  const hostedRemoteMissing = hosted || docker.hosted;
  return (
    <div className="mb-6 flex flex-col gap-3 rounded-xl border border-line bg-paper-warm px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-start gap-3">
        <ServerOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
        <p className="text-xs leading-relaxed text-ink-soft">
          {hostedRemoteMissing
            ? `Remote Docker is not ready. ${action} are disabled. ${docker.reason || 'Configure a remote deployment server in Settings.'}`
            : `Docker Engine is not reachable. ${action} are disabled. ${docker.reason || ''}`}
        </p>
      </div>
      {admin ? (
        <Link to="/settings" className="btn btn-outline btn-sm shrink-0">
          Settings
        </Link>
      ) : null}
    </div>
  );
}

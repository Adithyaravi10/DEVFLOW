import { Link } from 'react-router-dom';
import { ServerOff } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';

/** Shown on Docker-dependent pages in local mode when the Docker Engine is not reachable. */
export function DockerNotice({ docker, action = 'Docker actions' }) {
  const { admin, hosted } = useAuth();
  if (!docker || docker.available) return null;
  if (docker.hosted || hosted) return null;
  return (
    <div className="mb-6 flex flex-col gap-3 rounded-xl border border-line bg-paper-warm px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-start gap-3">
        <ServerOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
        <p className="text-xs leading-relaxed text-ink-soft">
          Docker Engine is not reachable. {action} are disabled. {docker.reason}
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

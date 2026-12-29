import { Link } from 'react-router-dom';
import { ServerOff } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';

/** Shown on Docker-dependent pages when the Docker Engine is not reachable. */
export function DockerNotice({ docker, action = 'Docker image, container and deployment actions' }) {
  const { admin, hosted } = useAuth();
  if (!docker || docker.available) return null;
  const isHosted = Boolean(docker.hosted || hosted);
  return (
    <div className="mb-6 flex flex-col gap-3 rounded-2xl border border-amber-200 bg-[#fffaf2] px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-start gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] border border-amber-200 bg-white text-amber-700">
          <ServerOff className="h-4 w-4" />
        </span>
        <div>
          <p className="font-display text-[15px] font-medium leading-tight text-ink">
            {isHosted ? 'Docker features are unavailable in hosted mode' : 'Docker Engine is not reachable'}
          </p>
          <p className="mt-1 text-xs leading-relaxed text-ink-soft">
            {isHosted
              ? 'Docker Engine, containers, local builds and compose deployments run only when DevFlow runs on your local machine. The dashboard, repositories and pipelines still work.'
              : `${docker.reason} ${action} are disabled until Docker is running. GitHub repository and pipeline data still work.`}
          </p>
        </div>
      </div>
      {!isHosted && admin ? (
        <Link to="/settings" className="btn btn-outline btn-sm shrink-0">
          Check setup
        </Link>
      ) : null}
    </div>
  );
}

import { Link } from 'react-router-dom';
import { ServerOff } from 'lucide-react';

/** Shown on Docker-dependent pages when the Docker Engine is not reachable. */
export function DockerNotice({ docker, action = 'Docker image, container and deployment actions' }) {
  if (!docker || docker.available) return null;
  return (
    <div className="mb-6 flex flex-col gap-3 rounded-2xl border border-amber-200 bg-[#fffaf2] px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-start gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] border border-amber-200 bg-white text-amber-700">
          <ServerOff className="h-4 w-4" />
        </span>
        <div>
          <p className="font-display text-[15px] font-medium leading-tight text-ink">Docker Engine is not reachable</p>
          <p className="mt-1 text-xs leading-relaxed text-ink-soft">
            {docker.reason} {action} are disabled until Docker is running. GitHub repository and pipeline data still work.
          </p>
        </div>
      </div>
      <Link to="/settings" className="btn btn-outline btn-sm shrink-0">
        Check setup
      </Link>
    </div>
  );
}

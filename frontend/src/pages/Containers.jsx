import { useState } from 'react';
import { Boxes, Loader2, Play, RefreshCw, RotateCcw, Square, Terminal } from 'lucide-react';
import { useApi } from '../hooks/useApi';
import { useLiveReload } from '../hooks/useSocket';
import { get, post } from '../services/api';
import { Badge, Button, Card, EmptyState, ErrorBanner, IconTile, LoadingBlock, PageHead, StatusPill } from '../components/ui';
import { DockerNotice } from '../components/DockerNotice';
import { timeAgo } from '../lib/format';

export default function Containers() {
  const { data, loading, error, reload } = useApi('/containers');
  const [busy, setBusy] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [logs, setLogs] = useState({});
  useLiveReload(['container:update'], reload);

  const containers = data?.containers || [];
  const docker = data?.docker;

  const act = async (container, action) => {
    setBusy(`${action}-${container.container_id}`);
    setActionError(null);
    try {
      await post(`/containers/${container.container_id}/${action}`, {});
      reload();
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || `Could not ${action} the container.`);
    } finally {
      setBusy(null);
    }
  };

  const toggleLogs = async (container) => {
    const id = container.container_id;
    if (logs[id]) {
      setLogs((p) => {
        const next = { ...p };
        delete next[id];
        return next;
      });
      return;
    }
    setBusy(`logs-${id}`);
    setActionError(null);
    try {
      const res = await get(`/containers/${encodeURIComponent(id)}/logs?tail=200`);
      setLogs((p) => ({ ...p, [id]: res.logs || '(no log output)' }));
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Could not read container logs.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div>
      <PageHead
        eyebrow="Docker"
        title="Containers"
        subtitle="Only containers created by DevFlow are listed and controlled. Start, stop, restart and read their logs."
        actions={<Button variant="soft" icon={RefreshCw} onClick={reload}>Refresh</Button>}
      />

      <DockerNotice docker={docker} action="Container start, stop, restart and log actions" />
      {actionError ? <ErrorBanner message={actionError} className="mb-5" /> : null}
      {error ? <ErrorBanner message={error} onRetry={reload} className="mb-5" /> : null}

      {loading && !data ? (
        <Card><LoadingBlock label="Loading containers…" /></Card>
      ) : containers.length === 0 ? (
        <Card>
          <EmptyState
            icon={Boxes}
            title="No managed containers"
            text="Containers appear here after DevFlow deploys an application with Docker Compose. Containers created outside DevFlow are never shown or changed."
          />
        </Card>
      ) : (
        <div className="space-y-3">
          {containers.map((c) => {
            const isRunning = c.status === 'running';
            const hasLogs = Boolean(logs[c.container_id]);
            return (
              <Card key={c.id} className="p-4 transition hover:border-ink/20 sm:p-5">
                <div className="flex flex-col gap-4 xl:flex-row xl:items-center">
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <IconTile icon={Boxes} tone={isRunning ? 'ok' : c.status === 'removed' ? 'bad' : 'lav'} />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate text-sm font-bold text-ink">{c.container_name || '—'}</p>
                        {c.role ? <Badge tone={c.role === 'database' ? 'info' : 'dark'}>{c.role}</Badge> : null}
                        <StatusPill status={c.status} pulse={c.status === 'restarting'} />
                        {c.health && c.health !== 'none' ? <StatusPill status={c.health} /> : null}
                      </div>
                      <p className="mt-1 break-all font-mono text-[11px] text-muted">{c.container_id?.slice(0, 12)} · {c.image || 'unknown image'}</p>
                      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-ink-soft">
                        <span>Ports: <span className="font-mono font-semibold">{c.ports?.length ? c.ports.join(', ') : '—'}</span></span>
                        {c.deployment_version ? <span>Deployment v{c.deployment_version}</span> : null}
                        <span>Seen {timeAgo(c.last_seen_at)}</span>
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 xl:shrink-0">
                    <Button variant="soft" size="sm" icon={busy === `start-${c.container_id}` ? Loader2 : Play} onClick={() => act(c, 'start')} disabled={busy !== null || isRunning || c.status === 'removed'}>
                      Start
                    </Button>
                    <Button variant="outline" size="sm" icon={busy === `restart-${c.container_id}` ? Loader2 : RotateCcw} onClick={() => act(c, 'restart')} disabled={busy !== null || !isRunning}>
                      Restart
                    </Button>
                    <Button variant="outline" size="sm" icon={busy === `stop-${c.container_id}` ? Loader2 : Square} onClick={() => act(c, 'stop')} disabled={busy !== null || !isRunning}>
                      Stop
                    </Button>
                    <Button variant="dark" size="sm" icon={busy === `logs-${c.container_id}` ? Loader2 : Terminal} onClick={() => toggleLogs(c)} disabled={busy !== null || c.status === 'removed'}>
                      {hasLogs ? 'Hide logs' : 'View logs'}
                    </Button>
                  </div>
                </div>
                {hasLogs ? <pre className="code-block mt-4">{logs[c.container_id]}</pre> : null}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Bell, Menu, Cpu, CheckCheck, GitBranch, CircleAlert, Info, Cloud } from 'lucide-react';
import { useApi } from '../hooks/useApi';
import { useSocketEvent, useSocketStatus } from '../hooks/useSocket';
import { post } from '../services/api';
import { cx, timeAgo } from '../lib/format';
import { Logo } from './Logo';
import { useAuth } from '../auth/AuthContext';

const LEVEL_ICON = {
  success: { icon: GitBranch, cls: 'bg-mint-soft text-mint-ink' },
  error: { icon: CircleAlert, cls: 'bg-rose-50 text-rose-600' },
  info: { icon: Info, cls: 'bg-[#efecff] text-brand-600' },
};

export function Topbar({ onMenu }) {
  const [open, setOpen] = useState(false);
  const { admin } = useAuth();
  const live = useSocketStatus();
  const { data: status } = useApi('/public/status');
  const { data: notif, reload, setData } = useApi('/notifications', { enabled: admin });

  useSocketEvent('notification:new', () => reload());

  const docker = status?.docker;
  const unread = notif?.unread || 0;
  const notifications = notif?.notifications || [];

  const markAllRead = async () => {
    try {
      await post('/notifications/read-all');
      setData((prev) => ({
        unread: 0,
        notifications: (prev?.notifications || []).map((n) => ({ ...n, read: true })),
      }));
    } catch {
      // ignore
    }
  };

  return (
    <header className="sticky top-0 z-30 border-b border-line bg-white/90 backdrop-blur-xl">
      <div className="flex items-center justify-between gap-3 px-4 py-3 sm:px-6 lg:px-8">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={onMenu}
            className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-line bg-white text-ink transition hover:bg-lav-100 lg:hidden"
            aria-label="Open navigation"
          >
            <Menu className="h-4 w-4" />
          </button>
          <div className="lg:hidden">
            <Logo compact />
          </div>
          <div className="hidden min-w-0 items-center gap-2.5 lg:flex">
            {live.enabled ? (
              <>
                <span className={cx('h-1.5 w-1.5 rounded-full', live.connected ? 'bg-emerald-500 animate-pulse-dot' : 'bg-amber-400')} />
                <span className="font-mono text-[10.5px] font-medium uppercase tracking-[0.12em] text-muted">
                  {live.connected ? 'Live updates connected' : 'Reconnecting to live updates…'}
                </span>
              </>
            ) : (
              <>
                <Cloud className="h-3.5 w-3.5 text-lav-500" />
                <span className="font-mono text-[10.5px] font-medium uppercase tracking-[0.12em] text-muted">
                  Hosted mode · auto refresh
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Link
            to={admin ? '/monitoring' : '/login'}
            className={cx(
              'hidden items-center gap-1.5 rounded-md border px-2.5 py-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.06em] sm:inline-flex',
              docker?.available
                ? 'border-emerald-200 bg-mint-soft text-mint-ink'
                : 'border-amber-200 bg-amber-50 text-amber-800'
            )}
            title={docker?.available ? `Docker Engine ${docker.version || ''}` : docker?.reason || status?.reason || 'Docker status unknown'}
          >
            <Cpu className="h-3.5 w-3.5" />
            {docker?.available ? `Docker ${docker.version || 'ready'}` : docker?.hosted ? 'Docker hosted off' : 'Docker not detected'}
          </Link>

          {admin ? (
            <div className="relative">
              <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                className="relative grid h-9 w-9 place-items-center rounded-lg border border-line bg-white text-ink transition hover:bg-lav-100"
                aria-label="Notifications"
              >
                <Bell className="h-4 w-4" />
                {unread > 0 ? (
                  <span className="absolute -right-1 -top-1 grid h-4 min-w-4 place-items-center rounded-full bg-brand-500 px-1 font-mono text-[9px] font-medium text-white">
                    {unread > 9 ? '9+' : unread}
                  </span>
                ) : null}
              </button>

              {open ? (
                <>
                  <button type="button" aria-label="Close notifications" className="fixed inset-0 z-10 cursor-default" onClick={() => setOpen(false)} />
                  <div className="card absolute right-0 z-20 mt-2 w-[330px] max-w-[86vw] p-3 shadow-float">
                    <div className="mb-2 flex items-center justify-between px-1">
                      <p className="overline-label text-muted">Notifications</p>
                      {unread > 0 ? (
                        <button type="button" onClick={markAllRead} className="inline-flex items-center gap-1 font-mono text-[10px] font-medium uppercase tracking-[0.06em] text-brand-600 hover:text-brand-700">
                          <CheckCheck className="h-3.5 w-3.5" /> Mark all read
                        </button>
                      ) : null}
                    </div>
                    <div className="thin-scroll max-h-[340px] space-y-1.5 overflow-y-auto pr-0.5">
                      {notifications.length === 0 ? (
                        <p className="rounded-xl bg-lav-100 px-4 py-6 text-center text-xs leading-relaxed text-muted">
                          No notifications yet. Pipeline and deployment events appear here.
                        </p>
                      ) : (
                        notifications.map((n) => {
                          const meta = LEVEL_ICON[n.level] || LEVEL_ICON.info;
                          const Icon = meta.icon;
                          return (
                            <div key={n.id} className={cx('flex gap-3 rounded-xl px-3 py-2.5', n.read ? 'bg-transparent' : 'bg-lav-100')}>
                              <span className={cx('mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg', meta.cls)}>
                                <Icon className="h-4 w-4" />
                              </span>
                              <div className="min-w-0">
                                <p className="text-xs font-semibold text-ink">{n.title}</p>
                                {n.message ? <p className="mt-0.5 break-words text-[11px] leading-relaxed text-muted">{n.message}</p> : null}
                                <p className="mt-1 font-mono text-[9.5px] uppercase tracking-[0.06em] text-muted">{timeAgo(n.created_at)}</p>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                </>
              ) : null}
            </div>
          ) : null}

          <Link
            to={admin ? '/settings' : '/login'}
            className="grid h-9 w-9 place-items-center rounded-lg bg-ink font-mono text-[10px] font-medium text-mint transition hover:bg-brand-500 hover:text-white"
            title={admin ? 'Settings' : 'Admin login'}
          >
            {admin ? 'AD' : 'IN'}
          </Link>
        </div>
      </div>
    </header>
  );
}

export { LEVEL_ICON };

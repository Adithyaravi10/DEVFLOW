import { NavLink, useNavigate, Link } from 'react-router-dom';
import { LogIn, LogOut, Plus, X } from 'lucide-react';
import { NAV_ITEMS } from '../lib/nav';
import { cx } from '../lib/format';
import { Logo } from './Logo';
import { useAuth } from '../auth/AuthContext';

function groupsFor(admin) {
  const items = NAV_ITEMS.filter((item) => !item.adminOnly || admin);
  return [
    { label: 'Workspace', items: items.slice(0, 3) },
    { label: 'Delivery', items: items.slice(3, 7) },
    { label: 'System', items: items.slice(7) },
  ].filter((g) => g.items.length > 0);
}

export function NavList({ items = NAV_ITEMS, onNavigate }) {
  return (
    <nav className="flex flex-col gap-1">
      {items.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          end={item.end}
          onClick={onNavigate}
          className={({ isActive }) =>
            cx(
              'group flex items-center gap-3 rounded-lg px-3 py-2.5 text-[13px] font-medium transition-colors',
              isActive ? 'bg-ink text-white' : 'text-ink-soft hover:bg-lav-100 hover:text-ink'
            )
          }
        >
          {({ isActive }) => (
            <>
              <item.icon className={cx('h-4 w-4 shrink-0', isActive ? 'text-mint' : 'text-muted group-hover:text-ink')} strokeWidth={2} />
              <span className="truncate">{item.label}</span>
              {isActive ? <span className="ml-auto h-1.5 w-1.5 rounded-full bg-mint" /> : null}
            </>
          )}
        </NavLink>
      ))}
    </nav>
  );
}

function SidebarBody({ onNavigate }) {
  const navigate = useNavigate();
  const { admin, loading, localOpen, logout, hosted } = useAuth();
  const groups = groupsFor(admin);

  return (
    <div className="flex h-full flex-col px-4 py-5">
      <div className="px-2">
        <Logo />
      </div>

      <div className="my-5 h-px bg-line" />

      <div className="thin-scroll flex-1 overflow-y-auto pr-0.5">
        <div className="flex flex-col gap-6">
          {groups.map((group) => (
            <div key={group.label}>
              <p className="overline-label mb-2 px-3 text-muted">{group.label}</p>
              <NavList items={group.items} onNavigate={onNavigate} />
            </div>
          ))}
        </div>
      </div>

      {admin ? (
        <div className="relative mt-4 overflow-hidden rounded-2xl bg-ink p-4 text-white">
          <span className="overline-label text-mint">Quick start</span>
          <p className="font-display mt-2 text-[20px] font-medium leading-[1.1]">Ship your next commit.</p>
          <p className="mt-1.5 text-[11px] leading-relaxed text-white/55">Paste a GitHub URL and run the pipeline.</p>
          <button
            type="button"
            onClick={() => {
              if (onNavigate) onNavigate();
              navigate('/repositories/connect');
            }}
            className="btn btn-mint btn-sm mt-4 w-full"
          >
            <Plus className="h-3.5 w-3.5" /> Connect repository
          </button>
        </div>
      ) : (
        <div className="mt-4 rounded-2xl border border-line bg-paper-warm p-4">
          <p className="overline-label text-brand-600">Public view</p>
          <p className="mt-1.5 text-xs leading-relaxed text-ink-soft">
            You can explore the dashboard, repositories, pipelines and monitoring. Sign in for admin actions.
          </p>
          <Link to="/login" onClick={onNavigate} className="btn btn-outline btn-sm mt-3 w-full">
            <LogIn className="h-3.5 w-3.5" /> Admin login
          </Link>
        </div>
      )}

      <div className="mt-3 flex items-center gap-3 rounded-xl border border-line bg-paper-warm px-3 py-2.5">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-ink font-mono text-[10px] font-medium text-mint">
          {admin ? 'AD' : 'ME'}
        </span>
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-xs font-semibold text-ink">{admin ? 'Administrator' : 'Personal workspace'}</p>
          <p className="mt-0.5 font-mono text-[9px] uppercase tracking-[0.08em] text-muted">
            {hosted ? 'Hosted · public read-only' : localOpen ? 'Local · private' : admin ? 'Admin session' : 'Signed out'}
          </p>
        </div>
        {admin && !localOpen && !loading ? (
          <button
            type="button"
            onClick={() => logout()}
            title="Sign out"
            aria-label="Sign out"
            className="grid h-7 w-7 shrink-0 place-items-center rounded-lg border border-line bg-white text-ink-soft transition hover:bg-lav-100"
          >
            <LogOut className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function Sidebar() {
  return (
    <aside className="sticky top-0 hidden h-screen w-[256px] shrink-0 border-r border-line bg-white lg:block">
      <SidebarBody />
    </aside>
  );
}

export function SidebarDrawer({ open, onClose }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 lg:hidden">
      <button type="button" aria-label="Close menu" className="absolute inset-0 bg-ink/40 backdrop-blur-sm" onClick={onClose} />
      <div className="absolute inset-y-0 left-0 w-[290px] max-w-[86vw] border-r border-line bg-white shadow-2xl">
        <button
          type="button"
          onClick={onClose}
          className="absolute right-3 top-4 z-10 grid h-9 w-9 place-items-center rounded-lg border border-line bg-white text-ink transition hover:bg-lav-100"
          aria-label="Close navigation"
        >
          <X className="h-4 w-4" />
        </button>
        <SidebarBody onNavigate={onClose} />
      </div>
    </div>
  );
}

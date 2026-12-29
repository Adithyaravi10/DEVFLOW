import { useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { Sidebar, SidebarDrawer } from '../components/Sidebar';
import { Topbar } from '../components/Topbar';
import { NAV_ITEMS } from '../lib/nav';
import { cx } from '../lib/format';
import { useAuth } from '../auth/AuthContext';

function MobileNav() {
  const { admin } = useAuth();
  const items = NAV_ITEMS.filter((i) => i.primary && (!i.adminOnly || admin));
  return (
    <nav className="fixed bottom-3 left-1/2 z-40 flex w-[calc(100%-1.5rem)] max-w-[460px] -translate-x-1/2 items-center justify-between gap-1 rounded-xl border border-line bg-white/95 px-1.5 py-1.5 shadow-[0_18px_40px_-16px_rgba(35,25,23,0.4)] backdrop-blur-xl lg:hidden">
      {items.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          end={item.end}
          className={({ isActive }) =>
            cx(
              'flex min-w-0 flex-1 flex-col items-center gap-1 rounded-lg px-1 py-2 font-mono text-[9px] font-medium uppercase tracking-[0.04em] transition-colors',
              isActive ? 'bg-ink text-mint' : 'text-ink-soft'
            )
          }
        >
          <item.icon className="h-[17px] w-[17px]" />
          <span className="max-w-full truncate">{item.mobileLabel || item.label}</span>
        </NavLink>
      ))}
    </nav>
  );
}

export function AppLayout() {
  const [drawerOpen, setDrawerOpen] = useState(false);
  return (
    <div className="flex min-h-screen w-full bg-white">
      <Sidebar />
      <SidebarDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} />
      <div className="min-w-0 flex-1">
        <Topbar onMenu={() => setDrawerOpen(true)} />
        <main className="mx-auto w-full max-w-[1440px] px-4 pb-28 pt-6 sm:px-6 lg:px-8 lg:pb-14 lg:pt-9">
          <Outlet />
        </main>
      </div>
      <MobileNav />
    </div>
  );
}

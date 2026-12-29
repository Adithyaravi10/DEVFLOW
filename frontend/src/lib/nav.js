import { LayoutGrid, FolderGit2, GitBranch, Package, Boxes, Rocket, Activity, ScrollText, Settings, Sparkles, Plug } from 'lucide-react';

export const NAV_ITEMS = [
  { to: '/', label: 'Dashboard', icon: LayoutGrid, end: true, primary: true, mobileLabel: 'Home' },
  { to: '/repositories', label: 'Repositories', icon: FolderGit2, primary: true, mobileLabel: 'Repos' },
  { to: '/pipelines', label: 'Pipelines', icon: GitBranch, primary: true, mobileLabel: 'Pipelines' },
  { to: '/images', label: 'Docker Images', icon: Package, mobileLabel: 'Images', adminOnly: true },
  { to: '/containers', label: 'Containers', icon: Boxes, adminOnly: true },
  { to: '/deployments', label: 'Deployments', icon: Rocket, primary: true, mobileLabel: 'Deploy', adminOnly: true },
  { to: '/monitoring', label: 'Monitoring', icon: Activity, primary: true, mobileLabel: 'Monitor' },
  { to: '/logs', label: 'Logs & History', icon: ScrollText, adminOnly: true },
  { to: '/assistant', label: 'AI Assistant', icon: Sparkles, adminOnly: true },
  { to: '/integrations', label: 'Integrations', icon: Plug, adminOnly: true },
  { to: '/settings', label: 'Settings', icon: Settings, adminOnly: true },
];

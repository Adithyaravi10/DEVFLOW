import { LayoutGrid, FolderGit2, GitBranch, Package, Boxes, Rocket, Activity, ScrollText, Settings } from 'lucide-react';

export const NAV_ITEMS = [
  { to: '/', label: 'Dashboard', icon: LayoutGrid, end: true, primary: true, mobileLabel: 'Home' },
  { to: '/repositories', label: 'Repositories', icon: FolderGit2, primary: true, mobileLabel: 'Repos' },
  { to: '/pipelines', label: 'Pipelines', icon: GitBranch, primary: true, mobileLabel: 'Pipelines' },
  { to: '/images', label: 'Docker Images', icon: Package, mobileLabel: 'Images' },
  { to: '/containers', label: 'Containers', icon: Boxes },
  { to: '/deployments', label: 'Deployments', icon: Rocket, primary: true, mobileLabel: 'Deploy' },
  { to: '/monitoring', label: 'Monitoring', icon: Activity, primary: true, mobileLabel: 'Monitor' },
  { to: '/logs', label: 'Logs & History', icon: ScrollText },
  { to: '/settings', label: 'Settings', icon: Settings },
];

export function cx(...parts) {
  return parts.filter(Boolean).join(' ');
}

export function fmtDate(iso, withTime = true) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const date = d.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
  if (!withTime) return date;
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return `${date} · ${time}`;
}

export function timeAgo(iso) {
  if (!iso) return '—';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '—';
  const diff = Date.now() - then;
  const s = Math.round(diff / 1000);
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d}d ago`;
  return fmtDate(iso, false);
}

export function fmtDuration(ms) {
  if (ms === null || ms === undefined) return '—';
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m < 60) return `${m}m ${s}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

export function fmtBytes(bytes) {
  if (bytes === null || bytes === undefined) return '—';
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function shortSha(sha) {
  return sha ? String(sha).slice(0, 7) : '—';
}

export function initials(name) {
  const clean = String(name || 'DevFlow').replace(/[^a-zA-Z0-9 ]/g, ' ').trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'DF';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

export function firstLine(text, max = 80) {
  if (!text) return '';
  const line = String(text).split(/\r?\n/)[0];
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

const STATUS_MAP = {
  success: ['Success', 'success'],
  succeeded: ['Success', 'success'],
  completed: ['Completed', 'success'],
  failure: ['Failed', 'danger'],
  failed: ['Failed', 'danger'],
  timed_out: ['Timed out', 'danger'],
  startup_failure: ['Startup failure', 'danger'],
  cancelled: ['Cancelled', 'neutral'],
  skipped: ['Skipped', 'neutral'],
  neutral: ['Neutral', 'neutral'],
  in_progress: ['Running', 'info'],
  queued: ['Pending', 'neutral'],
  pending: ['Pending', 'neutral'],
  requested: ['Requested', 'info'],
  waiting: ['Waiting', 'info'],
  dispatched: ['Dispatched', 'info'],
  running: ['Running', 'success'],
  deploying: ['Deploying', 'info'],
  stopped: ['Stopped', 'neutral'],
  superseded: ['Superseded', 'neutral'],
  rolled_back: ['Rolled back', 'warning'],
  healthy: ['Healthy', 'success'],
  unhealthy: ['Unhealthy', 'danger'],
  unavailable: ['Unavailable', 'danger'],
  starting: ['Starting', 'warning'],
  ready: ['Ready', 'neutral'],
  validating: ['Validating', 'info'],
  none: ['No health data', 'neutral'],
  building: ['Building', 'info'],
  pushing: ['Pushing', 'info'],
  pushed: ['Pushed', 'success'],
  not_pushed: ['Not pushed', 'neutral'],
  removed: ['Removed', 'neutral'],
  exited: ['Exited', 'neutral'],
  created: ['Created', 'neutral'],
  paused: ['Paused', 'warning'],
  restarting: ['Restarting', 'warning'],
  dead: ['Dead', 'danger'],
  action_required: ['Action required', 'warning'],
  active: ['Active', 'success'],
  stale: ['Stale', 'warning'],
  private: ['Private', 'dark'],
  public: ['Public', 'neutral'],
};

export function statusMeta(status) {
  const key = String(status || '').toLowerCase();
  const found = STATUS_MAP[key];
  if (found) return { label: found[0], tone: found[1] };
  if (!key) return { label: 'Unknown', tone: 'neutral' };
  return { label: key.replace(/_/g, ' '), tone: 'neutral' };
}

/** Run display status: use conclusion once the run is completed. */
export function runStatus(run) {
  if (!run) return 'pending';
  if (run.status === 'completed') return run.conclusion || 'completed';
  return run.status || 'queued';
}

export const TONE_CLASSES = {
  success: 'bg-mint-soft text-mint-ink',
  danger: 'bg-rose-50 text-rose-700',
  warning: 'bg-amber-50 text-amber-800',
  info: 'bg-[#efecff] text-brand-600',
  neutral: 'bg-lav-100 text-ink-soft',
  dark: 'bg-ink text-mint',
};

export const TONE_DOT = {
  success: 'bg-emerald-600',
  danger: 'bg-rose-500',
  warning: 'bg-amber-500',
  info: 'bg-brand-500',
  neutral: 'bg-lav-400',
  dark: 'bg-ink',
};

export function greeting() {
  const h = new Date().getHours();
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

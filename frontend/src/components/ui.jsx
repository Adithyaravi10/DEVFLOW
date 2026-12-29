import { Link } from 'react-router-dom';
import { Loader2, AlertTriangle, Inbox, ArrowRight, CheckCircle2, XCircle, Clock, CircleDot, MinusCircle, Info } from 'lucide-react';
import { cx, statusMeta, TONE_CLASSES, TONE_DOT } from '../lib/format';
import { LogoMark } from './Logo';

export function Card({ className = '', children, ...rest }) {
  return (
    <div className={cx('card p-5 sm:p-6', className)} {...rest}>
      {children}
    </div>
  );
}

const TILE_TONES = {
  lav: 'bg-lav-100 text-ink border border-line',
  brand: 'bg-brand-500 text-white',
  dark: 'bg-ink text-mint',
  ok: 'bg-mint-soft text-mint-ink border border-emerald-100',
  bad: 'bg-rose-50 text-rose-600 border border-rose-100',
  warn: 'bg-amber-50 text-amber-700 border border-amber-100',
  glass: 'bg-white/10 text-white backdrop-blur',
};

const TILE_SIZES = {
  sm: 'h-8 w-8 rounded-lg [&>svg]:h-4 [&>svg]:w-4',
  md: 'h-10 w-10 rounded-[10px] [&>svg]:h-[18px] [&>svg]:w-[18px]',
  lg: 'h-12 w-12 rounded-xl [&>svg]:h-5 [&>svg]:w-5',
};

export function IconTile({ icon: Icon, tone = 'lav', size = 'md', className = '' }) {
  return (
    <span className={cx('inline-grid shrink-0 place-items-center', TILE_TONES[tone] || TILE_TONES.lav, TILE_SIZES[size] || TILE_SIZES.md, className)}>
      <Icon />
    </span>
  );
}

export function Button({ variant = 'primary', size = 'md', icon: Icon, children, className = '', type = 'button', ...rest }) {
  return (
    <button
      type={type}
      className={cx('btn', `btn-${variant}`, size === 'sm' && 'btn-sm', size === 'lg' && 'btn-lg', className)}
      {...rest}
    >
      {Icon ? <Icon className={cx(size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4', Icon === Loader2 && 'animate-spin')} /> : null}
      {children}
    </button>
  );
}

export function Badge({ tone = 'neutral', children, className = '', dot = false }) {
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1.5 rounded-md px-2 py-[5px] font-mono text-[10px] font-medium uppercase leading-none tracking-[0.06em] whitespace-nowrap',
        TONE_CLASSES[tone] || TONE_CLASSES.neutral,
        className
      )}
    >
      {dot ? <span className={cx('h-1.5 w-1.5 rounded-full', TONE_DOT[tone] || TONE_DOT.neutral)} /> : null}
      {children}
    </span>
  );
}

export function StatusPill({ status, className = '', pulse = false }) {
  const meta = statusMeta(status);
  return (
    <Badge tone={meta.tone} dot className={cx(pulse && 'animate-pulse-dot', className)}>
      {meta.label}
    </Badge>
  );
}

export function SectionHeader({ title, subtitle, action, className = '' }) {
  return (
    <div className={cx('mb-4 flex items-end justify-between gap-3', className)}>
      <div>
        <h3 className="font-display text-[17px] font-medium leading-tight tracking-tight text-ink">{title}</h3>
        {subtitle ? <p className="mt-1 text-xs text-muted">{subtitle}</p> : null}
      </div>
      {action}
    </div>
  );
}

export function Spinner({ className = '' }) {
  return <Loader2 className={cx('h-4 w-4 animate-spin', className)} />;
}

export function LoadingBlock({ label = 'Loading…' }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-14" role="status">
      <LogoMark size={34} />
      <span className="inline-flex items-center gap-2 font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-muted">
        <Spinner className="h-3.5 w-3.5" /> {label}
      </span>
    </div>
  );
}

export function ErrorBanner({ message, onRetry, className = '' }) {
  if (!message) return null;
  return (
    <div className={cx('flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800', className)}>
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0 flex-1 break-words">{message}</div>
      {onRetry ? (
        <button type="button" onClick={onRetry} className="shrink-0 font-mono text-[10.5px] font-medium uppercase tracking-[0.06em] underline underline-offset-2">
          Retry
        </button>
      ) : null}
    </div>
  );
}

export function EmptyState({ icon: Icon = Inbox, title, text, action, className = '' }) {
  return (
    <div className={cx('flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-lav-300 bg-paper-warm px-6 py-10 text-center', className)}>
      <span className="grid h-11 w-11 place-items-center rounded-[10px] border border-line bg-white text-ink">
        <Icon className="h-5 w-5" />
      </span>
      <div>
        <p className="font-display text-[17px] font-medium leading-tight text-ink">{title}</p>
        {text ? <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-muted">{text}</p> : null}
      </div>
      {action}
    </div>
  );
}

export function Field({ label, hint, children, className = '', htmlFor }) {
  return (
    <label htmlFor={htmlFor} className={cx('block', className)}>
      {label ? <span className="mb-1.5 block font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-ink-soft">{label}</span> : null}
      {children}
      {hint ? <span className="mt-1.5 block text-[11px] leading-relaxed text-muted">{hint}</span> : null}
    </label>
  );
}

export function PageHead({ eyebrow, title, subtitle, actions, back }) {
  return (
    <div className="mb-7 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {back}
        {eyebrow ? (
          <p className="overline-label flex items-center gap-2 text-brand-600">
            <span className="h-1.5 w-1.5 bg-brand-500" />
            {eyebrow}
          </p>
        ) : null}
        <h1 className="font-display mt-2 text-[32px] font-medium leading-[1.05] tracking-[-0.03em] text-ink sm:text-[44px]">{title}</h1>
        {subtitle ? <p className="mt-3 max-w-2xl text-sm leading-relaxed text-ink-soft">{subtitle}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function StepsStatusIcon({ status }) {
  const meta = statusMeta(status);
  const map = { success: CheckCircle2, danger: XCircle, info: Loader2, warning: Clock, neutral: MinusCircle };
  const Icon = map[meta.tone] || CircleDot;
  const color =
    meta.tone === 'success'
      ? 'text-emerald-600'
      : meta.tone === 'danger'
        ? 'text-rose-500'
        : meta.tone === 'info'
          ? 'text-brand-500'
          : 'text-lav-400';
  return <Icon className={cx('h-4 w-4 shrink-0', color, meta.tone === 'info' && 'animate-spin')} />;
}

export function InfoNote({ children, tone = 'info', className = '' }) {
  const tones = {
    info: 'bg-[#efecff] text-brand-700',
    warn: 'bg-amber-50 text-amber-900',
    danger: 'bg-rose-50 text-rose-800',
    success: 'bg-mint-soft text-mint-ink',
  };
  return (
    <div className={cx('flex items-start gap-2.5 rounded-xl px-4 py-3 text-xs leading-relaxed', tones[tone], className)}>
      <Info className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function ViewAllLink({ to, children = 'View all' }) {
  return (
    <Link to={to} className="inline-flex items-center gap-1 font-mono text-[10.5px] font-medium uppercase tracking-[0.08em] text-brand-600 hover:text-brand-700">
      {children}
      <ArrowRight className="h-3.5 w-3.5" />
    </Link>
  );
}

export function MetaRow({ label, children }) {
  return (
    <div className="flex items-center text-xs text-ink-soft">
      <span className="shrink-0 whitespace-nowrap text-muted">{label}</span>
      <span className="dotted-leader" />
      <span className="min-w-0 truncate text-right font-semibold text-ink" title={typeof children === 'string' ? children : undefined}>{children}</span>
    </div>
  );
}

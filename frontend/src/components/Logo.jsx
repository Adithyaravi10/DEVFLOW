import { Link } from 'react-router-dom';
import { cx } from '../lib/format';

/**
 * DevFlow mark: a pipeline path with a start node, a stage diamond and an end node.
 * `tone="dark"` renders the ink tile for light backgrounds; `tone="light"` renders a white tile for dark backgrounds.
 */
export function LogoMark({ size = 40, tone = 'dark', className = '' }) {
  const tile = tone === 'dark' ? '#231917' : '#ffffff';
  const line = tone === 'dark' ? '#ffffff' : '#231917';
  const endNode = tone === 'dark' ? '#ffffff' : '#231917';
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" fill="none" aria-hidden="true" className={cx('shrink-0', className)}>
      <rect width="40" height="40" rx="11" fill={tile} />
      <path d="M10.5 14H14.5C18 14 20 16.2 20 19.6C20 23 22 26 25.5 26H29.5" stroke={line} strokeWidth="2.4" strokeLinecap="round" />
      <circle cx="10.5" cy="14" r="3.1" fill="#9BFFCD" />
      <rect x="16.8" y="16.8" width="6.4" height="6.4" rx="1.8" transform="rotate(45 20 20)" fill="#735CFF" />
      <circle cx="29.5" cy="26" r="3.1" fill={endNode} />
    </svg>
  );
}

export function Logo({ compact = false, tone = 'dark', className = '' }) {
  const dark = tone === 'dark';
  return (
    <Link to="/" className={cx('inline-flex items-center gap-3', className)} aria-label="DevFlow home">
      <LogoMark size={40} tone={tone} />
      {!compact ? (
        <span className="leading-none">
          <span className={cx('font-display block text-[22px] font-semibold tracking-[-0.04em]', dark ? 'text-ink' : 'text-white')}>
            Dev<span className={dark ? 'text-brand-500' : 'text-mint'}>Flow</span>
          </span>
          <span className={cx('mt-[5px] block whitespace-nowrap font-mono text-[7.5px] font-medium uppercase tracking-[0.1em]', dark ? 'text-muted' : 'text-white/60')}>
            Build. Test. Deploy. Monitor.
          </span>
        </span>
      ) : null}
    </Link>
  );
}

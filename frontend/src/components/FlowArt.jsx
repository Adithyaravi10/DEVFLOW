/** Decorative flowing ribbon artwork inspired by the editorial reference template. */
export function FlowRibbons({ className = '' }) {
  return (
    <svg
      viewBox="0 0 680 420"
      fill="none"
      aria-hidden="true"
      preserveAspectRatio="xMaxYMid slice"
      className={className}
    >
      <defs>
        <linearGradient id="fr-a" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#735cff" />
          <stop offset="52%" stopColor="#e8896b" />
          <stop offset="100%" stopColor="#9bffcd" />
        </linearGradient>
        <linearGradient id="fr-b" x1="1" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#e8896b" stopOpacity="0.85" />
          <stop offset="100%" stopColor="#735cff" stopOpacity="0.12" />
        </linearGradient>
        <linearGradient id="fr-c" x1="0" y1="1" x2="1" y2="0">
          <stop offset="0%" stopColor="#a68784" />
          <stop offset="100%" stopColor="#9bffcd" />
        </linearGradient>
        <linearGradient id="fr-d" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#735cff" stopOpacity="0.1" />
          <stop offset="100%" stopColor="#735cff" stopOpacity="0.55" />
        </linearGradient>
      </defs>
      <path d="M-30 330 C 110 250, 210 386, 345 252 S 530 84, 710 168" stroke="url(#fr-a)" strokeWidth="26" strokeLinecap="round" />
      <path d="M-50 392 C 96 336, 236 404, 390 284 S 566 146, 720 228" stroke="url(#fr-b)" strokeWidth="11" strokeLinecap="round" />
      <path d="M74 424 C 190 336, 322 362, 424 244 S 566 96, 676 62" stroke="url(#fr-c)" strokeWidth="5.5" strokeLinecap="round" />
      <path d="M20 118 C 134 58, 246 150, 340 88" stroke="url(#fr-d)" strokeWidth="2.5" strokeDasharray="1 9" strokeLinecap="round" />
      <circle cx="558" cy="114" r="7" fill="#9bffcd" />
      <circle cx="610" cy="252" r="5" fill="#735cff" />
      <rect x="392" y="58" width="10" height="10" rx="2" transform="rotate(45 397 63)" fill="#e8896b" />
    </svg>
  );
}

/** Thin top strip with the DevFlow wordmark, used on hero panels. */
export function BrandStrip({ className = '' }) {
  return (
    <div className={`flex items-center gap-2 font-mono text-[10px] font-medium uppercase tracking-[0.18em] text-muted ${className}`}>
      <span className="h-1.5 w-1.5 rounded-full bg-brand-500" />
      DevFlow
      <span className="text-lav-300">/</span>
      <span>Build. Test. Deploy. Monitor.</span>
    </div>
  );
}

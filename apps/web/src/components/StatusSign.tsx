import type { StatusKind } from '@cake/shared';

export const STATUS_LABELS: Record<StatusKind, string> = {
  running: 'Running',
  'needs-you': 'Needs you',
  paused: 'Paused',
  finished: 'Finished',
  failed: 'Failed',
};

export interface StatusSignProps {
  status: StatusKind;
  size?: number;
  showLabel?: boolean;
  className?: string;
}

/**
 * Renders the canonical Cake status sign inline so --cake-* CSS tokens adapt across themes.
 */
export function StatusSign({
  status,
  size = 22,
  showLabel = false,
  className,
}: StatusSignProps) {
  const label = STATUS_LABELS[status];
  const width = Math.round(((size * 16) / 24) * 100) / 100;

  const svg = (
    <svg
      role={showLabel ? undefined : 'img'}
      aria-label={showLabel ? undefined : label}
      aria-hidden={showLabel ? true : undefined}
      viewBox="0 0 16 24"
      width={width}
      height={size}
      className={className ? `cake-status-svg ${className}` : 'cake-status-svg'}
    >
      <title>{label}</title>
      {status === 'running' && (
        <>
          <rect x="5.5" y="12" width="5" height="11.5" rx="1.5" fill="var(--cake-wax)" />
          <path
            className="cake-flame"
            d="M8 .8c2.6 3 3.7 4.5 3.7 6.3a3.7 3.7 0 0 1-7.4 0C4.3 5.3 5.4 3.8 8 .8Z"
            fill="var(--cake-flame)"
          />
        </>
      )}
      {status === 'needs-you' && (
        <>
          <path
            d="M8 21.5C4.5 19.5 1.2 15 1.2 11.3 1.2 8.7 3.2 7.4 5.2 7.4c1.2 0 2 .3 2.8.8.8-.5 1.6-.8 2.8-.8 2 0 4 1.3 4 3.9 0 3.7-3.3 8.2-6.8 10.2Z"
            fill="var(--cake-strawberry)"
          />
          <path
            d="M8 8.6V4.2M8 8.4L4.3 5.6M8 8.4l3.7-2.8"
            fill="none"
            stroke="var(--cake-added)"
            strokeWidth="1.9"
            strokeLinecap="round"
          />
          <g fill="var(--cake-bg)">
            <circle cx="5.6" cy="12.3" r=".9" />
            <circle cx="10.4" cy="12.3" r=".9" />
            <circle cx="8" cy="16" r=".9" />
          </g>
        </>
      )}
      {status === 'paused' && (
        <>
          <rect x="5.5" y="12" width="5" height="11.5" rx="1.5" fill="var(--cake-wax)" />
          <path
            d="M8 10.5c-2.4-2.2 2.4-3.6 0-6s1-2.4.6-3.7"
            fill="none"
            stroke="var(--cake-wax)"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </>
      )}
      {status === 'finished' && (
        <>
          <rect x="5.5" y="8" width="5" height="11.5" rx="1.5" fill="var(--cake-wax)" />
          <path
            d="M8 8V5.5"
            stroke="var(--cake-wax)"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </>
      )}
      {status === 'failed' && (
        <g fill="var(--cake-removed)">
          <rect x="2" y="13" width="4.6" height="10.5" rx="1.4" />
          <g transform="translate(9.3 7.8) rotate(52)">
            <rect x="-2.3" y="-3.9" width="4.6" height="7.8" rx="1.4" />
            <rect x="-.7" y="-6.3" width="1.4" height="3.2" rx=".7" />
          </g>
        </g>
      )}
    </svg>
  );

  if (!showLabel) {
    return svg;
  }

  const labelClass =
    status === 'needs-you'
      ? 'cake-status-label cake-status-label--needs-you'
      : status === 'failed'
        ? 'cake-status-label cake-status-label--failed'
        : 'cake-status-label';

  return (
    <span className="cake-status-wrap">
      {svg}
      <span className={labelClass}>{label}</span>
    </span>
  );
}

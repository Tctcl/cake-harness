export interface IconProps {
  size?: number;
}

const baseProps = (size: number) => ({
  'aria-hidden': true as const,
  viewBox: '0 0 24 24',
  width: size,
  height: size,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.9,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  style: { flex: 'none', display: 'block' },
});

export function StartIcon({ size = 18 }: IconProps) {
  return (
    <svg {...baseProps(size)}>
      <path d="M4 11l8-7 8 7v8a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z" />
    </svg>
  );
}

export function ChatIcon({ size = 18 }: IconProps) {
  return (
    <svg {...baseProps(size)}>
      <path d="M4 5h16v11H10l-5 4v-4H4z" />
    </svg>
  );
}

export function ChangesIcon({ size = 18 }: IconProps) {
  return (
    <svg {...baseProps(size)}>
      <path d="M12 4v9M7.5 8.5h9M7.5 18h9" />
    </svg>
  );
}

export function EnvironmentsIcon({ size = 18 }: IconProps) {
  return (
    <svg {...baseProps(size)}>
      <path d="M3 5h18v11H3zM9 20h6M12 16v4" />
    </svg>
  );
}

export function LearningIcon({ size = 18 }: IconProps) {
  return (
    <svg {...baseProps(size)}>
      <path d="M5 20V11M12 20V4M19 20v-6" />
    </svg>
  );
}

export function SettingsIcon({ size = 18 }: IconProps) {
  return (
    <svg {...baseProps(size)}>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </svg>
  );
}

export function AttachIcon({ size = 18 }: IconProps) {
  return (
    <svg {...baseProps(size)}>
      <path d="M8 12.5l6-6a3 3 0 0 1 4.5 4.2l-8 8a5 5 0 0 1-7-7L11 4" />
    </svg>
  );
}

export function SendIcon({ size = 18 }: IconProps) {
  return (
    <svg {...baseProps(size)}>
      <path d="M12 19V5M6 11l6-6 6 6" />
    </svg>
  );
}

export function StopIcon({ size = 18 }: IconProps) {
  return (
    <svg {...baseProps(size)}>
      <path d="M7 7h10v10H7z" fill="currentColor" />
    </svg>
  );
}

export function ChevronIcon({ size = 14 }: IconProps) {
  return (
    <svg {...baseProps(size)}>
      <path d="M6 9.5l6 6 6-6" />
    </svg>
  );
}

export function ShareIcon({ size = 16 }: IconProps) {
  return (
    <svg {...baseProps(size)}>
      <path d="M12 15V4M8 7.5L12 4l4 3.5M5 13v6h14v-6" />
    </svg>
  );
}

export function BackIcon({ size = 21 }: IconProps) {
  return (
    <svg {...baseProps(size)}>
      <path d="M15 5l-7 7 7 7" />
    </svg>
  );
}

export function PlusIcon({ size = 15 }: IconProps) {
  return (
    <svg {...baseProps(size)}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function InfoIcon({ size = 15 }: IconProps) {
  return (
    <svg {...baseProps(size)}>
      <path d="M12 8v5M12 16.5v.1" />
      <circle cx="12" cy="12" r="9" />
    </svg>
  );
}

export function CloseIcon({ size = 17 }: IconProps) {
  return (
    <svg {...baseProps(size)}>
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

export function LockIcon({ size = 15 }: IconProps) {
  return (
    <svg {...baseProps(size)}>
      <path d="M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3" />
    </svg>
  );
}

export function RevertIcon({ size = 15 }: IconProps) {
  return (
    <svg {...baseProps(size)}>
      <path d="M8 5L4 9l4 4M4 9h10a5 5 0 0 1 0 10h-3" />
    </svg>
  );
}

export function CheckIcon({ size = 16 }: IconProps) {
  return (
    <svg {...baseProps(size)}>
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}

export function WorktreeIcon({ size = 15 }: IconProps) {
  return (
    <svg {...baseProps(size)}>
      <circle cx="6" cy="6" r="2.5" />
      <circle cx="18" cy="8" r="2.5" />
      <circle cx="6" cy="18" r="2.5" />
      <path d="M6 8.5v7M18 10.5c0 4-3 5.5-12 5.5" />
    </svg>
  );
}

export function OpenBesideIcon({ size = 17 }: IconProps) {
  return (
    <svg {...baseProps(size)}>
      <path d="M13 5h6v6M19 5l-8 8M10 6H5v13h13v-5" />
    </svg>
  );
}

export function SessionPeopleIcon({ size = 17 }: IconProps) {
  return (
    <svg {...baseProps(size)}>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3 19c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5M16 5.2a3.2 3.2 0 0 1 0 5.7M17.5 13.9c2.1.7 3.5 2.6 3.5 5.1" />
    </svg>
  );
}

export function MicIcon({ size = 18 }: IconProps) {
  return (
    <svg {...baseProps(size)}>
      <rect x="9" y="3" width="6" height="10" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6" />
    </svg>
  );
}

export function SearchIcon({ size = 17 }: IconProps) {
  return (
    <svg {...baseProps(size)}>
      <circle cx="11" cy="11" r="7" />
      <path d="M16.5 16.5L21 21" />
    </svg>
  );
}

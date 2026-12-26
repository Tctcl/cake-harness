'use client';
import type { CakeStatus } from '../data/showcaseData.ts';
import { useT } from './Language.tsx';

interface IconProps {
  readonly className?: string;
  readonly size?: number;
}

export function CakeMark({ className, size = 30 }: IconProps) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
    >
      <g strokeLinejoin="round">
        <path
          d="M9 34H55V53a4 4 0 0 1-4 4H13a4 4 0 0 1-4-4Z"
          fill="var(--cake-mark-sponge)"
        />
        <path d="M9 41.5H55V47.5H9Z" fill="var(--cake-mark-vanilla)" />
        <path
          d="M9 33.5Q9 31.7 10.7 31.1L41 20.6Q43.5 19.8 45.3 21.6L54 30.6Q55 31.7 55 33.2V37a3.5 3.5 0 0 1-7 0a3 3 0 0 0-6 0V40.5a3.5 3.5 0 0 1-7 0V37.5a3 3 0 0 0-6 0a3.5 3.5 0 0 1-7 0a3 3 0 0 0-6 0V39a3.5 3.5 0 0 1-7 0Z"
          fill="var(--cake-mark-frosting)"
        />
        <rect
          x="36"
          y="15.5"
          width="5.5"
          height="14"
          rx="1.6"
          fill="var(--cake-mark-candle)"
        />
        <path
          className="cake-flame"
          d="M38.75 1.5C42.2 5.6 43.6 7.7 43.6 10.2a4.85 4.85 0 0 1-9.7 0C33.9 7.7 35.3 5.6 38.75 1.5Z"
          fill="var(--cake-mark-flame)"
        />
        <path
          className="cake-flame"
          d="M38.75 7.3c1.5 1.8 2.1 2.7 2.1 3.9a2.1 2.1 0 0 1-4.2 0c0-1.2.6-2.1 2.1-3.9Z"
          fill="var(--cake-mark-flame-core)"
        />
      </g>
    </svg>
  );
}

export function CakeWord({ className }: { readonly className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 215.50 77.40"
      fill="none"
      role="img"
      aria-label="cake"
    >
      <path
        transform="translate(-1.80 77.10) scale(1)"
        d="M28.40 0.30L28.40 0.30Q20.60 0.30 14.60-2.95Q8.60-6.20 5.20-12.20Q1.80-18.20 1.80-26.30L1.80-26.30Q1.80-34.40 5.20-40.40Q8.60-46.40 14.65-49.70Q20.70-53 28.60-53L28.60-53Q34.80-53 39.55-51.70Q44.30-50.40 47.05-47.80Q49.80-45.20 49.80-41.30L49.80-41.30Q49.80-36.60 47.40-33.95Q45-31.30 40.50-31.30L40.50-31.30Q37.50-31.30 34.55-32.20Q31.60-33.10 27-33.10L27-33.10Q23.20-33.10 20.60-31.90Q18-30.70 18-27.50L18-27.50Q18-24.20 20.60-22.75Q23.20-21.30 27-21.30L27-21.30Q30.10-21.30 32.20-21.90Q34.30-22.50 36.20-23.10Q38.10-23.70 40.50-23.70L40.50-23.70Q45.60-23.70 48.05-20.75Q50.50-17.80 50.50-13.20L50.50-13.20Q50.50-9.30 47.60-6.25Q44.70-3.20 39.70-1.45Q34.70 0.30 28.40 0.30ZM69.30 0L69.30 0Q61.90 0 57.75-4Q53.60-8 53.60-15.20L53.60-15.20Q53.60-22.40 58.40-25.65Q63.20-28.90 70.70-28.90L70.70-28.90Q75.10-28.90 78.70-28.30Q82.30-27.70 85.20-26.60L85.20-26.60L85.50-26.60L85.50-28.10Q85.50-30.40 83.80-31.75Q82.10-33.10 79.50-33L79.50-33Q77-33 75.25-32.70Q73.50-32.40 70.90-31.70L70.90-31.70Q66.10-30.50 62.60-31.90Q59.10-33.30 57.80-37.40L57.80-37.40Q56.60-41.70 58.35-44.60Q60.10-47.50 63.70-49.10L63.70-49.10Q66.80-50.60 70.65-51.60Q74.50-52.60 79-52.60L79-52.60Q92.10-52.60 98.25-46.25Q104.40-39.90 104.40-25L104.40-25L104.40-9.50Q104.40-5.40 101.90-2.70Q99.40 0 95 0L95 0Q90.20 0 87.85-2.70Q85.50-5.40 85.50-9.30L85.50-9.30L85.50-11.60L83.50-11.60Q83.50-9 82.55-6.30Q81.60-3.60 78.65-1.80Q75.70 0 69.30 0ZM70.30-21.90L70.30-21.90Q70.30-20.20 71.55-19.50Q72.80-18.80 77-18.80L77-18.80Q80.80-18.80 82.30-19.50Q83.80-20.20 83.80-21.90L83.80-21.90Q83.80-23.50 82.30-24.15Q80.80-24.80 77-24.80L77-24.80Q72.80-24.80 71.55-24.15Q70.30-23.50 70.30-21.90ZM119.20 0L119.20 0Q114.80 0 112.20-2.65Q109.60-5.30 109.60-9.20L109.60-9.20L109.60-67.10Q109.60-71.30 112.15-74.20Q114.70-77.10 119.40-77.10L119.40-77.10Q124-77.10 126.35-74.20Q128.70-71.30 128.70-67L128.70-67L128.70-36.70L129-36.60Q129.50-40.80 131.60-44.35Q133.70-47.90 137.50-50.10Q141.30-52.30 146.80-52.30L146.80-52.30Q154.20-52.30 158.70-48.20Q163.20-44.10 163.20-37L163.20-37Q163.20-32.10 161.25-29.25Q159.30-26.40 156-25.30Q152.70-24.20 148.70-24.30L148.70-24.30L148.70-22.60Q157.60-22.60 161.35-19.05Q165.10-15.50 165.10-10.10L165.10-10.10Q165.10-5.10 162.10-2.40Q159.10 0.30 154.90 0.20L154.90 0.20Q150.30 0.10 147.30-2.50Q144.30-5.10 142.30-9.50L142.30-9.50L138-18.60Q136.70-21.30 134.65-22.50Q132.60-23.70 128.70-23.40L128.70-23.40L128.70-9.20Q128.70-5.30 126.15-2.65Q123.60 0 119.20 0ZM130.80-30.20L130.80-30.20Q130.80-28.80 132.25-28.15Q133.70-27.50 138.30-27.50L138.30-27.50Q142.80-27.50 144.30-28.10Q145.80-28.70 145.80-30.20L145.80-30.20Q145.80-31.60 144.30-32.30Q142.80-33 138.40-33L138.40-33Q133.70-33 132.25-32.30Q130.80-31.60 130.80-30.20ZM168.80-26L168.80-26Q168.80-33.90 171.95-39.90Q175.10-45.90 180.95-49.30Q186.80-52.70 194.90-52.70L194.90-52.70Q201.20-52.70 206.25-50.40Q211.30-48.10 214.20-44.25Q217.10-40.40 217.10-35.80L217.10-35.80Q217.10-31 214.30-29Q211.50-27 206-27L206-27L185-27Q185-24.40 187.05-22.70Q189.10-21 194-21L194-21Q196.50-21 198.65-21.50Q200.80-22 203.05-22.45Q205.30-22.90 208.10-22.90L208.10-22.90Q212.10-22.90 214.70-20.05Q217.30-17.20 217.30-12.20L217.30-12.20Q217.30-6.30 211.25-3Q205.20 0.30 195.40 0.30L195.40 0.30Q188.50 0.30 182.45-2.40Q176.40-5.10 172.60-10.95Q168.80-16.80 168.80-26ZM185.30-30.30L201.20-30.30Q202.70-30.30 202.20-31.70L202.20-31.70Q201.80-33.10 199.80-34.60Q197.80-36.10 194-36.10L194-36.10Q189.60-36.10 187.45-34.20Q185.30-32.30 185.30-30.30L185.30-30.30Z"
        fill="currentColor"
      />
    </svg>
  );
}

export function CakeStatusSign({
  status,
  size = 16,
}: {
  readonly status: CakeStatus;
  readonly size?: number;
}) {
  const t = useT();
  const height = Math.round((size * 24) / 16);
  switch (status) {
    case 'running':
      return (
        <svg width={size} height={height} viewBox="0 0 16 24" role="img" aria-label={t('Running')}>
          <rect x="5.5" y="12" width="5" height="11.5" rx="1.5" fill="var(--cake-wax)" />
          <path
            className="cake-flame"
            d="M8 .8c2.6 3 3.7 4.5 3.7 6.3a3.7 3.7 0 0 1-7.4 0C4.3 5.3 5.4 3.8 8 .8Z"
            fill="var(--cake-flame)"
          />
        </svg>
      );
    case 'needs-you':
      return (
        <svg width={size} height={height} viewBox="0 0 16 24" role="img" aria-label={t('Needs you')}>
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
        </svg>
      );
    case 'paused':
      return (
        <svg width={size} height={height} viewBox="0 0 16 24" role="img" aria-label={t('Paused')}>
          <rect x="5.5" y="12" width="5" height="11.5" rx="1.5" fill="var(--cake-wax)" />
          <path
            d="M8 10.5c-2.4-2.2 2.4-3.6 0-6s1-2.4.6-3.7"
            fill="none"
            stroke="var(--cake-wax)"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'finished':
      return (
        <svg width={size} height={height} viewBox="0 0 16 24" role="img" aria-label={t('Finished')}>
          <rect x="5.5" y="8" width="5" height="11.5" rx="1.5" fill="var(--cake-wax)" />
          <path
            d="M8 8V5.5"
            stroke="var(--cake-wax)"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'failed':
      return (
        <svg width={size} height={height} viewBox="0 0 16 24" role="img" aria-label={t('Failed')}>
          <g fill="var(--cake-removed)">
            <rect x="2" y="13" width="4.6" height="10.5" rx="1.4" />
            <g transform="translate(9.3 7.8) rotate(52)">
              <rect x="-2.3" y="-3.9" width="4.6" height="7.8" rx="1.4" />
              <rect x="-.7" y="-6.3" width="1.4" height="3.2" rx=".7" />
            </g>
          </g>
        </svg>
      );
  }
}

export function SunIcon({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
    </svg>
  );
}

export function MoonIcon({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z" />
    </svg>
  );
}

export function GitHubIcon({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 .5C5.37.5 0 5.87 0 12.5c0 5.3 3.44 9.8 8.21 11.39.6.11.82-.26.82-.58v-2.04c-3.34.73-4.04-1.61-4.04-1.61-.55-1.39-1.34-1.76-1.34-1.76-1.09-.75.08-.73.08-.73 1.2.09 1.84 1.24 1.84 1.24 1.07 1.84 2.81 1.31 3.5 1 .11-.78.42-1.31.76-1.61-2.67-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.12-.3-.54-1.52.12-3.17 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6.01 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.65.24 2.87.12 3.17.77.84 1.24 1.91 1.24 3.22 0 4.61-2.81 5.62-5.49 5.92.43.37.81 1.1.81 2.22v3.29c0 .32.22.7.83.58C20.57 22.3 24 17.8 24 12.5 24 5.87 18.63.5 12 .5Z" />
    </svg>
  );
}

export function MonitorIcon({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="3" width="20" height="14" rx="2" />
      <path d="M8 21h8M12 17v4" />
    </svg>
  );
}

export function PhoneIcon({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="6" y="2" width="12" height="20" rx="2.5" />
      <path d="M10 18h4" />
    </svg>
  );
}

export function TerminalIcon({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="4" width="20" height="16" rx="2.5" />
      <path d="m7 9 3 3-3 3M12 15h5" />
    </svg>
  );
}

export function CopyIcon({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="9" width="13" height="13" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

export function CheckIcon({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m5 12 5 5L20 7" />
    </svg>
  );
}

export function PauseIcon({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="6" y="4" width="4" height="16" rx="1" />
      <rect x="14" y="4" width="4" height="16" rx="1" />
    </svg>
  );
}

export function PlayIcon({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polygon points="6 4 20 12 6 20 6 4" />
    </svg>
  );
}

export function DatabaseIcon({ size = 18 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <ellipse cx="12" cy="5" rx="8" ry="3" />
      <path d="M4 5v14c0 1.66 3.58 3 8 3s8-1.34 8-3V5" />
      <path d="M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3" />
    </svg>
  );
}

export function KeyIcon({ size = 18 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="7.5" cy="15.5" r="4.5" />
      <path d="m11 12 9-9M17 6l2.5 2.5M14.5 8.5l2 2" />
    </svg>
  );
}

export function ShieldIcon({ size = 18 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}

export function NetworkIcon({ size = 18 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="3" width="7" height="6" rx="1.5" />
      <rect x="15" y="3" width="7" height="6" rx="1.5" />
      <rect x="8.5" y="15" width="7" height="6" rx="1.5" />
      <path d="M5.5 9v3h13V9M12 12v3" />
    </svg>
  );
}

export function ArrowRightIcon({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12h14M13 5l7 7-7 7" />
    </svg>
  );
}

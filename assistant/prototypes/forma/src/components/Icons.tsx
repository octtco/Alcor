import React from 'react';

interface NavIconProps {
  active?: boolean;
  size?: number;
}

/**
 * Custom 1.3px architectural icons with subtle dual-tone fill on active state.
 */
export function NavChatIcon({ active, size = 15 }: NavIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path
        d="M3.25 8.5c0-3 2.55-5.25 5.75-5.25s5.75 2.25 5.75 5.25-2.55 5.25-5.75 5.25c-.75 0-1.45-.12-2.1-.35L3.8 14.5l.72-2.58c-.8-.92-1.27-2.12-1.27-3.42Z"
        fill={active ? 'var(--fa-accent-soft)' : 'none'}
        stroke="currentColor"
        strokeWidth="1.32"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function NavMomentsIcon({ active, size = 15 }: NavIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <circle
        cx="9"
        cy="9"
        r="5.8"
        fill={active ? 'var(--fa-accent-soft)' : 'none'}
        stroke="currentColor"
        strokeWidth="1.32"
      />
      <circle cx="9" cy="9" r="1.65" fill="currentColor" />
    </svg>
  );
}

export function NavSpacesIcon({ active, size = 15 }: NavIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <rect
        x="3.2"
        y="3.2"
        width="4.8"
        height="4.8"
        rx="1.4"
        fill={active ? 'var(--fa-accent-soft)' : 'none'}
        stroke="currentColor"
        strokeWidth="1.32"
      />
      <rect
        x="10"
        y="3.2"
        width="4.8"
        height="4.8"
        rx="1.4"
        stroke="currentColor"
        strokeWidth="1.32"
      />
      <rect
        x="3.2"
        y="10"
        width="4.8"
        height="4.8"
        rx="1.4"
        stroke="currentColor"
        strokeWidth="1.32"
      />
      <rect
        x="10"
        y="10"
        width="4.8"
        height="4.8"
        rx="1.4"
        fill={active ? 'var(--fa-accent-soft)' : 'none'}
        stroke="currentColor"
        strokeWidth="1.32"
      />
    </svg>
  );
}

export function NavInboxIcon({ active, size = 15 }: NavIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path
        d="M3.25 10.2 5 4.4c.16-.5.6-.85 1.12-.85h5.76c.52 0 .96.35 1.12.85l1.75 5.8v3.1c0 .65-.5 1.15-1.15 1.15H4.4c-.65 0-1.15-.5-1.15-1.15v-3.1Z"
        fill={active ? 'var(--fa-accent-soft)' : 'none'}
        stroke="currentColor"
        strokeWidth="1.32"
        strokeLinejoin="round"
      />
      <path
        d="M3.4 10.2h3.1l.95 1.65h3.1l.95-1.65h3.1"
        stroke="currentColor"
        strokeWidth="1.32"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function NavLabIcon({ active, size = 15 }: NavIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path
        d="M7 3.2v4.1L3.6 13.1c-.48.82.12 1.7 1.05 1.7h8.7c.93 0 1.53-.88 1.05-1.7L11 7.3V3.2"
        fill={active ? 'var(--fa-accent-soft)' : 'none'}
        stroke="currentColor"
        strokeWidth="1.32"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M6.2 3.2h5.6" stroke="currentColor" strokeWidth="1.32" strokeLinecap="round" />
    </svg>
  );
}

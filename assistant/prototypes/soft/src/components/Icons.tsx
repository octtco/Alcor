import React from 'react';

interface NavIconProps {
  active?: boolean;
  size?: number;
}

/**
 * Precision-drawn minimal line icons (20x20 grid, optical breathing room).
 * Zero solid color blocks — relies purely on clean continuous linework.
 */
export function NavChatIcon({ active, size = 16 }: NavIconProps) {
  const sw = active ? 1.72 : 1.48;
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path
        d="M10 3.2c-3.9 0-7 2.65-7 6 0 1.48.62 2.84 1.65 3.9l-.72 2.48a.55.55 0 0 0 .7.68l2.58-.84c.85.3 1.8.46 2.79.46 3.9 0 7-2.65 7-6s-3.1-6.68-7-6.68Z"
        stroke="currentColor"
        strokeWidth={sw}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M7.4 9.5h5.2"
        stroke="currentColor"
        strokeWidth={sw}
        strokeLinecap="round"
      />
    </svg>
  );
}

export function NavMomentsIcon({ active, size = 16 }: NavIconProps) {
  const sw = active ? 1.72 : 1.48;
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path
        d="M10 2.9c.22 2.95 1.15 5.12 2.04 6.02.9.9 3.07 1.82 6.02 2.04-2.95.22-5.12 1.15-6.02 2.04-.9.9-1.82 3.07-2.04 6.02-.22-2.95-1.15-5.12-2.04-6.02-.9-.9-3.07-1.82-6.02-2.04 2.95-.22 5.12-1.15 6.02-2.04.9-.9 1.82-3.07 2.04-6.02Z"
        stroke="currentColor"
        strokeWidth={sw}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function NavSpacesIcon({ active, size = 16 }: NavIconProps) {
  const sw = active ? 1.72 : 1.48;
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <rect x="3.2" y="3.2" width="5.5" height="5.5" rx="1.8" stroke="currentColor" strokeWidth={sw} />
      <rect x="11.3" y="3.2" width="5.5" height="5.5" rx="1.8" stroke="currentColor" strokeWidth={sw} />
      <rect x="3.2" y="11.3" width="5.5" height="5.5" rx="1.8" stroke="currentColor" strokeWidth={sw} />
      <rect x="11.3" y="11.3" width="5.5" height="5.5" rx="1.8" stroke="currentColor" strokeWidth={sw} />
    </svg>
  );
}

export function NavInboxIcon({ active, size = 16 }: NavIconProps) {
  const sw = active ? 1.72 : 1.48;
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path
        d="M3.2 11.2 4.85 5.1c.22-.82.96-1.4 1.82-1.4h6.66c.86 0 1.6.58 1.82 1.4l1.65 6.1v3.3c0 1.05-.85 1.9-1.9 1.9H5.1c-1.05 0-1.9-.85-1.9-1.9v-3.3Z"
        stroke="currentColor"
        strokeWidth={sw}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M3.4 11.2h3.55l1.05 1.85h4l1.05-1.85h3.55"
        stroke="currentColor"
        strokeWidth={sw}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function NavLabIcon({ active, size = 16 }: NavIconProps) {
  const sw = active ? 1.72 : 1.48;
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path
        d="M7.6 3.2v4.3l-3.7 6.35c-.58.98.13 2.25 1.27 2.25h9.66c1.14 0 1.85-1.27 1.27-2.25L12.4 7.5V3.2"
        stroke="currentColor"
        strokeWidth={sw}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M6.6 3.2h6.8" stroke="currentColor" strokeWidth={sw} strokeLinecap="round" />
      <path d="M5.9 12.2h8.2" stroke="currentColor" strokeWidth={sw} strokeLinecap="round" opacity={0.7} />
    </svg>
  );
}

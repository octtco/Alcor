import React from 'react';

export type DocKind = 'memory' | 'space' | 'code' | 'identity';

export interface DiaDocStackProps {
  kind?: DocKind;
  title: string;
  subtitle?: string;
  count?: number;
  onClick?: () => void;
  className?: string;
}

/**
 * Crisp 11.5px line glyph inside the porcelain floating corner tile (unified single accent).
 */
function BadgeLineGlyph({ kind }: { kind: DocKind }) {
  if (kind === 'space') {
    return (
      <svg width="11.5" height="11.5" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M2.6 4.4c0-.8.65-1.45 1.45-1.45h3.15c.44 0 .8.36.8.8v8.9c0-.44-.36-.8-.8-.8H4.05c-.8 0-1.45.65-1.45 1.45V4.4ZM13.4 4.4c0-.8-.65-1.45-1.45-1.45H8.8c-.44 0-.8.36-.8.8v8.9c0-.44.36-.8.8-.8h3.15c.8 0 1.45.65 1.45 1.45V4.4Z"
          stroke="currentColor"
          strokeWidth="1.55"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (kind === 'code') {
    return (
      <svg width="11.5" height="11.5" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M5.6 4.7 2.5 8l3.1 3.3M10.4 4.7 13.5 8l-3.1 3.3M8.9 3.8l-1.8 8.4"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (kind === 'identity') {
    return (
      <svg width="11.5" height="11.5" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M8 2.2c.2 2.4.95 4.2 1.7 4.95.75.75 2.55 1.5 4.95 1.7-2.4.2-4.2.95-4.95 1.7-.75.75-1.5 2.55-1.7 4.95-.2-2.4-.95-4.2-1.7-4.95-.75-.75-2.55-1.5-4.95-1.7 2.4-.2 4.2-.95 4.95-1.7.75-.75 1.5-2.55 1.7-4.95Z"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  return (
    <svg width="11.5" height="11.5" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3.2 6.6v2.8M6.4 4.4v7.2M9.6 3.2v9.6M12.8 5.8v4.4"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Dia-inspired crisp miniature document fan (sharp 3.5px pages, dense micro-text cadence).
 */
export function DiaStackGraphic({
  kind = 'memory',
  count = 3,
}: {
  kind?: DocKind;
  count?: number;
}) {
  const pages = Math.max(1, Math.min(3, count));
  return (
    <span className="s-dia-stack" data-kind={kind} aria-hidden="true">
      {pages >= 3 && (
        <span className="s-dia-page p1">
          <i className="title" style={{ width: '58%' }} />
          <i style={{ width: '88%' }} />
          <i style={{ width: '76%' }} />
          <i style={{ width: '64%' }} />
        </span>
      )}
      {pages >= 2 && (
        <span className="s-dia-page p2">
          <i className="title" style={{ width: '66%' }} />
          <i style={{ width: '92%' }} />
          <i className="accent" style={{ width: '70%' }} />
          <i style={{ width: '84%' }} />
          <i style={{ width: '52%' }} />
        </span>
      )}
      <span className="s-dia-page p3">
        <i className="title" style={{ width: '62%' }} />
        <i style={{ width: '92%' }} />
        <i style={{ width: '84%' }} />
        <i style={{ width: '90%' }} />
        <i className="accent" style={{ width: '68%' }} />
        <i style={{ width: '78%' }} />
        <i style={{ width: '48%' }} />
      </span>
      <span className="s-dia-badge">
        <BadgeLineGlyph kind={kind} />
      </span>
    </span>
  );
}

export function DiaDocItem({
  kind = 'memory',
  title,
  subtitle,
  count = 3,
  onClick,
  className,
}: DiaDocStackProps) {
  return (
    <button
      type="button"
      className={className ? `s-dia-item ${className}` : 's-dia-item'}
      onClick={onClick}
    >
      <DiaStackGraphic kind={kind} count={count} />
      <span style={{ minWidth: 0, flex: 1 }}>
        <span className="s-dia-title" style={{ display: 'block' }}>
          {title}
        </span>
        {subtitle && (
          <span className="s-dia-sub" style={{ display: 'block' }}>
            {subtitle}
          </span>
        )}
      </span>
    </button>
  );
}

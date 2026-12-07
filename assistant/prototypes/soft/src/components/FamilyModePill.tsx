import React from 'react';
import { TEMPO_COPY, type Locale } from '../i18n';

export type TempoMode = 'guarded' | 'balanced' | 'research';

/**
 * Calm, non-alarmist precision line glyphs inside the Family tactile ringed orb.
 * Zero red warning bolts — "Explore" uses a serene 4-point compass star.
 */
function ModeGlyph({ id }: { id: TempoMode }) {
  if (id === 'guarded') {
    return (
      <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M8 2.1 12.5 3.9c.32.12.52.43.52.78v2.6c0 3-2 5-4.68 5.95a1 1 0 0 1-.68 0C4.98 12.28 2.98 10.28 2.98 7.28v-2.6c0-.35.2-.66.52-.78L8 2.1Z"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (id === 'balanced') {
    return (
      <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M8 3.6v4.4l2.9 1.9"
          stroke="currentColor"
          strokeWidth="1.85"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  return (
    <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 2.2c.2 2.4.95 4.2 1.7 4.95.75.75 2.55 1.5 4.95 1.7-2.4.2-4.2.95-4.95 1.7-.75.75-1.5 2.55-1.7 4.95-.2-2.4-.95-4.2-1.7-4.95-.75-.75-2.55-1.5-4.95-1.7 2.4-.2 4.2-.95 4.95-1.7.75-.75 1.5-2.55 1.7-4.95Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const MODE_ORDER: Array<{ id: TempoMode; tone: 'calm' | 'accent' | 'explore' }> = [
  { id: 'guarded', tone: 'calm' },
  { id: 'balanced', tone: 'accent' },
  { id: 'research', tone: 'explore' },
];

export interface FamilyModePillProps {
  value: TempoMode;
  locale: Locale;
  onChange: (next: TempoMode) => void;
}

export function FamilyModePill({ value, locale, onChange }: FamilyModePillProps) {
  const idx = Math.max(
    0,
    MODE_ORDER.findIndex((m) => m.id === value)
  );
  const currentId = MODE_ORDER[idx].id;
  const copy = TEMPO_COPY[locale][currentId];

  const handleCycle = () => {
    const next = MODE_ORDER[(idx + 1) % MODE_ORDER.length];
    onChange(next.id);
  };

  return (
    <button
      type="button"
      className="s-family-pill"
      onClick={handleCycle}
      title={
        locale === 'en'
          ? 'Collaboration pace — click to cycle (Careful / Balanced / Explore)'
          : '协作节奏 — 点击切换（审慎 / 均衡 / 探索）'
      }
      aria-label={
        locale === 'en'
          ? `Collaboration pace: ${copy.label}`
          : `当前协作节奏：${copy.label}`
      }
    >
      <span className="s-family-readout">
        <span className="s-roll-window">
          <span key={`${locale}-${currentId}`} className="s-roll-label">
            {copy.label}
          </span>
        </span>
        <span key={`${locale}-${currentId}-sub`} className="s-roll-sub">
          {copy.sub}
        </span>
      </span>

      <span className="s-dot-capsule" aria-hidden="true">
        {MODE_ORDER.map((m) => (
          <span
            key={m.id}
            className="s-dot-node"
            data-tone={m.tone}
            data-active={m.id === value ? 'true' : 'false'}
          >
            <ModeGlyph id={m.id} />
          </span>
        ))}
      </span>
    </button>
  );
}

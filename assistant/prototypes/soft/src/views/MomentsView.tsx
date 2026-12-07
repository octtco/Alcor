import React, { useMemo, useState } from 'react';
import { HStack } from '@astryxdesign/core/HStack';
import { Markdown } from '@astryxdesign/core/Markdown';
import { PanelLeft } from 'lucide-react';
import { CosmosTabs } from '../components/CosmosTabs';
import type { MockMoment } from '../data';
import { UI_STRINGS, type Locale } from '../i18n';

type MomentFilter = 'all' | 'reading' | 'organize' | 'note';

export interface MomentsViewProps {
  chrome?: 'board' | 'canvas' | 'sheet';
  locale: Locale;
  navCollapsed: boolean;
  onExpandNav: () => void;
  moments: MockMoment[];
  lastCheckNote: string;
  onReact: (id: string, reaction: 'more' | 'noted') => void;
  onBranchFromMoment: (moment: MockMoment) => void;
  onSaveToSpace: (moment: MockMoment) => void;
  onTriggerCheck: () => void;
}

export function MomentsView(props: MomentsViewProps) {
  const t = UI_STRINGS[props.locale];
  const [filter, setFilter] = useState<MomentFilter>('all');
  const [checking, setChecking] = useState(false);

  const filterOptions: Array<{ value: MomentFilter; label: string }> = [
    { value: 'all', label: t.moments.tabs.all },
    { value: 'reading', label: t.moments.tabs.reading },
    { value: 'organize', label: t.moments.tabs.organize },
    { value: 'note', label: t.moments.tabs.note },
  ];

  const visible =
    filter === 'all'
      ? props.moments
      : props.moments.filter((m) => m.category === filter);

  // Group moments chronologically by day label for open editorial timeline flow
  const grouped = useMemo(() => {
    const order: Array<{ day: string; items: MockMoment[] }> = [];
    for (const item of visible) {
      const existing = order.find((g) => g.day === item.dayLabel);
      if (existing) existing.items.push(item);
      else order.push({ day: item.dayLabel, items: [item] });
    }
    return order;
  }, [visible]);

  const handleCheck = () => {
    setChecking(true);
    window.setTimeout(() => {
      props.onTriggerCheck();
      setChecking(false);
    }, 420);
  };

  const chrome = props.chrome || 'board';
  const isEmbedded = chrome === 'canvas' || chrome === 'sheet';

  return (
    <section
      className={
        chrome === 'board' ? 's-board' : chrome === 'sheet' ? 's-sheet-body' : 's-canvas-pane'
      }
    >
      {!isEmbedded && (
        <header className="s-board-head">
          <div className="s-top-left">
            {props.navCollapsed && (
              <button
                type="button"
                className="s-icon-btn"
                title={t.rail.expand}
                aria-label={t.rail.expand}
                onClick={props.onExpandNav}
              >
                <PanelLeft size={15} strokeWidth={1.55} />
              </button>
            )}
            <span className="s-top-title">{t.moments.title}</span>
            <span className="s-top-meta">· {props.lastCheckNote}</span>
          </div>

          <HStack gap={1.5} align="center" style={{ flexShrink: 0 }}>
            <CosmosTabs options={filterOptions} value={filter} onChange={setFilter} />
            <button
              type="button"
              className="s-ghost-action"
              disabled={checking}
              onClick={handleCheck}
            >
              {checking ? t.moments.checking : t.moments.checkNow}
            </button>
          </HStack>
        </header>
      )}

      <div className="s-page-scroll">
        <div key={filter} className="s-page" style={isEmbedded ? { paddingTop: 14 } : undefined}>
          {isEmbedded && (
            <div className="s-editorial-head">
              <div>
                <h1 className="s-editorial-title">{t.moments.title}</h1>
                <p className="s-editorial-sub">{props.lastCheckNote}</p>
              </div>
              <HStack gap={1.5} align="center" style={{ flexShrink: 0 }}>
                <CosmosTabs options={filterOptions} value={filter} onChange={setFilter} />
                <button
                  type="button"
                  className="s-ghost-action"
                  disabled={checking}
                  onClick={handleCheck}
                >
                  {checking ? t.moments.checking : t.moments.checkNow}
                </button>
              </HStack>
            </div>
          )}
          {grouped.length === 0 ? (
            <div
              style={{
                padding: '64px 0',
                textAlign: 'center',
                color: 'var(--color-text-disabled)',
                fontSize: 13.5,
              }}
            >
              {t.moments.empty}
            </div>
          ) : (
            grouped.map((group) => (
              <section key={group.day} className="s-day-group">
                <div className="s-day-label">{group.day}</div>

                {group.items.map((m) => {
                  // Quiet check-ins collapse into a single calm line (honoring "stay quiet")
                  if (m.category === 'note') {
                    return (
                      <div key={m.id} className="s-moment-quiet">
                        <span className="s-num" style={{ flexShrink: 0 }}>
                          {m.createdAt}
                        </span>
                        <span>·</span>
                        <span>
                          {m.title} — {m.content}
                        </span>
                      </div>
                    );
                  }

                  // Featured reading insight gets a serene tonal spotlight
                  if (m.category === 'reading') {
                    return (
                      <article key={m.id} className="s-moment-featured">
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 7,
                            marginBottom: 5,
                          }}
                        >
                          <span className="s-kicker" style={{ color: 'var(--s-accent-strong)' }}>
                            <span className="s-kicker-dot" />
                            {m.categoryLabel}
                          </span>
                          <span
                            className="s-num"
                            style={{ fontSize: 11.5, color: 'var(--color-text-disabled)' }}
                          >
                            {m.createdAt}
                          </span>
                        </div>

                        <h2
                          style={{
                            margin: '0 0 5px',
                            fontFamily: 'var(--font-family-heading)',
                            fontSize: 15,
                            fontWeight: 600,
                            letterSpacing: '-0.02em',
                            color: 'var(--color-text-primary)',
                          }}
                        >
                          {m.title}
                        </h2>

                        <div
                          className="s-prose"
                          style={{ fontSize: 13.5, color: 'var(--color-text-secondary)' }}
                        >
                          <Markdown>{m.content}</Markdown>
                        </div>

                        <div className="s-moment-actions">
                          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                            <button
                              type="button"
                              className="s-feedback-btn"
                              data-active={m.reaction === 'more' ? 'true' : 'false'}
                              onClick={() => props.onReact(m.id, 'more')}
                            >
                              {t.moments.reactions.more}
                            </button>
                            <button
                              type="button"
                              className="s-feedback-btn"
                              data-active={m.reaction === 'noted' ? 'true' : 'false'}
                              onClick={() => props.onReact(m.id, 'noted')}
                            >
                              {t.moments.reactions.noted}
                            </button>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                            <button
                              type="button"
                              className="s-feedback-btn"
                              onClick={() => props.onBranchFromMoment(m)}
                            >
                              {t.moments.pullSide}
                            </button>
                            <button
                              type="button"
                              className="s-feedback-btn"
                              onClick={() => props.onSaveToSpace(m)}
                            >
                              {t.moments.saveToSpace}
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  }

                  // Routine organization lives directly on pure white canvas (no card box!)
                  return (
                    <article key={m.id} className="s-moment-row">
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'baseline',
                          justifyContent: 'space-between',
                          gap: 10,
                          marginBottom: 4,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                          <span className="s-kicker">{m.categoryLabel}</span>
                          <span
                            className="s-num"
                            style={{ fontSize: 11.5, color: 'var(--color-text-disabled)' }}
                          >
                            {m.createdAt}
                          </span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                          <button
                            type="button"
                            className="s-feedback-btn"
                            onClick={() => props.onBranchFromMoment(m)}
                          >
                            {t.moments.pullSide}
                          </button>
                          <button
                            type="button"
                            className="s-feedback-btn"
                            onClick={() => props.onSaveToSpace(m)}
                          >
                            {t.moments.saveToSpace}
                          </button>
                        </div>
                      </div>

                      <h2
                        style={{
                          margin: '0 0 4px',
                          fontFamily: 'var(--font-family-heading)',
                          fontSize: 14.5,
                          fontWeight: 580,
                          letterSpacing: '-0.015em',
                          color: 'var(--color-text-primary)',
                        }}
                      >
                        {m.title}
                      </h2>

                      <div
                        className="s-prose"
                        style={{ fontSize: 13.2, color: 'var(--color-text-secondary)' }}
                      >
                        <Markdown>{m.content}</Markdown>
                      </div>
                    </article>
                  );
                })}
              </section>
            ))
          )}
        </div>
      </div>
    </section>
  );
}

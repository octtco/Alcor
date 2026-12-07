import React from 'react';
import { Button } from '@astryxdesign/core/Button';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { HStack } from '@astryxdesign/core/HStack';
import { Text } from '@astryxdesign/core/Text';
import { Check, PanelLeft, RotateCcw } from 'lucide-react';
import { DiaStackGraphic } from '../components/DiaDocStack';
import type { MockApproval } from '../data';
import { UI_STRINGS, type Locale } from '../i18n';

export interface InboxViewProps {
  chrome?: 'board' | 'canvas' | 'sheet';
  locale: Locale;
  navCollapsed: boolean;
  onExpandNav: () => void;
  approvals: MockApproval[];
  onDecide: (id: string, decision: 'approved' | 'rejected') => void;
  onUndo: (id: string) => void;
}

export function InboxView(props: InboxViewProps) {
  const t = UI_STRINGS[props.locale];
  const pending = props.approvals.filter((a) => a.status === 'pending');
  const settled = props.approvals.filter((a) => a.status !== 'pending');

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
            <span className="s-top-title">{t.inbox.title}</span>
            <span className="s-top-meta">· {t.inbox.subtitle}</span>
          </div>

          {pending.length > 0 && (
            <span className="s-kicker s-num" style={{ color: 'var(--s-accent-strong)' }}>
              <span className="s-kicker-dot" />
              {t.inbox.pendingBadge(pending.length)}
            </span>
          )}
        </header>
      )}

      <div className="s-page-scroll">
        <div className="s-page" style={isEmbedded ? { paddingTop: 14 } : undefined}>
          {isEmbedded && (
            <div className="s-editorial-head">
              <div>
                <h1 className="s-editorial-title">{t.inbox.title}</h1>
                <p className="s-editorial-sub">{t.inbox.subtitle}</p>
              </div>
              {pending.length > 0 && (
                <span className="s-kicker s-num" style={{ color: 'var(--s-accent-strong)' }}>
                  <span className="s-kicker-dot" />
                  {t.inbox.pendingBadge(pending.length)}
                </span>
              )}
            </div>
          )}
          {pending.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '72px 24px' }}>
              <div
                style={{
                  fontFamily: 'var(--font-family-heading)',
                  fontSize: 15.5,
                  fontWeight: 600,
                  color: 'var(--color-text-primary)',
                }}
              >
                {t.inbox.emptyTitle}
              </div>
              <div
                style={{
                  marginTop: 6,
                  fontSize: 13,
                  color: 'var(--color-text-disabled)',
                }}
              >
                {t.inbox.emptySub}
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {pending.map((apr) => (
                /* Compact razor-crisp decision block */
                <article key={apr.id} className="s-decision-item">
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 13,
                      marginBottom: 6,
                    }}
                  >
                    <DiaStackGraphic kind={apr.docKind} count={2} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 10,
                          marginBottom: 2,
                        }}
                      >
                        <span className="s-kicker">{apr.kindLabel}</span>
                        <span
                          className="s-num"
                          style={{ fontSize: 11.5, color: 'var(--color-text-disabled)' }}
                        >
                          {apr.createdAt}
                        </span>
                      </div>

                      <h2
                        style={{
                          margin: '2px 0 4px',
                          fontFamily: 'var(--font-family-heading)',
                          fontSize: 15,
                          fontWeight: 600,
                          letterSpacing: '-0.02em',
                          color: 'var(--color-text-primary)',
                        }}
                      >
                        {apr.title}
                      </h2>

                      <p
                        style={{
                          margin: 0,
                          fontSize: 13,
                          lineHeight: 1.58,
                          color: 'var(--color-text-secondary)',
                        }}
                      >
                        {apr.summary}
                      </p>

                      {apr.evidence && (
                        <div className="s-evidence-line">
                          <span>{apr.evidence}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  {apr.diff && (
                    <div className="s-code-nest">
                      <CodeBlock
                        code={apr.diff}
                        language={apr.kind === 'experiment' ? 'typescript' : 'markdown'}
                        isDiff
                        maxHeight={220}
                      />
                    </div>
                  )}

                  <div style={{ marginTop: 8 }}>
                    <Collapsible
                      defaultIsOpen={false}
                      trigger={
                        <span
                          className="s-num"
                          style={{ fontSize: 12, color: 'var(--color-text-disabled)' }}
                        >
                          {t.inbox.checksum} · {apr.hash.slice(0, 10)}…
                        </span>
                      }
                    >
                      <div style={{ paddingTop: 6 }}>
                        <Text type="code" size="xsm" color="secondary">
                          SHA-256: {apr.hash}
                        </Text>
                      </div>
                    </Collapsible>
                  </div>

                  <div className="s-decision-foot">
                    <span style={{ fontSize: 12, color: 'var(--color-text-disabled)' }}>
                      {t.inbox.snapshotHint}
                    </span>
                    <HStack gap={1.5} align="center">
                      <button
                        type="button"
                        className="s-ghost-action"
                        onClick={() => props.onDecide(apr.id, 'rejected')}
                      >
                        {t.inbox.notNow}
                      </button>
                      <Button
                        label={
                          apr.kind === 'experiment'
                            ? t.inbox.approveRollout
                            : t.inbox.approveWrite
                        }
                        variant="primary"
                        size="sm"
                        onClick={() => props.onDecide(apr.id, 'approved')}
                      />
                    </HStack>
                  </div>
                </article>
              ))}
            </div>
          )}

          {/* Settled items: flat hairline list rows — ZERO card-inside-card! */}
          {settled.length > 0 && (
            <div className="s-settled-wrap">
              <Collapsible
                defaultIsOpen={pending.length === 0}
                trigger={
                  <span
                    className="s-num"
                    style={{
                      fontSize: 12.5,
                      fontWeight: 540,
                      color: 'var(--color-text-secondary)',
                    }}
                  >
                    {t.inbox.settledCount(settled.length)}
                  </span>
                }
              >
                <div style={{ paddingTop: 8 }}>
                  {settled.map((apr) => (
                    <div key={apr.id} className="s-settled-row">
                      <HStack gap={2} align="center">
                        <Check size={13} strokeWidth={2} style={{ color: 'var(--s-accent)' }} />
                        <span style={{ fontWeight: 500, color: 'var(--color-text-primary)' }}>
                          {apr.title}
                        </span>
                      </HStack>
                      <HStack gap={2} align="center">
                        <span className="s-kicker">
                          {apr.status === 'approved' ? t.inbox.approved : t.inbox.deferred}
                        </span>
                        <button
                          type="button"
                          className="s-micro"
                          onClick={() => props.onUndo(apr.id)}
                        >
                          <RotateCcw size={11.5} strokeWidth={1.6} />
                          {t.inbox.undo}
                        </button>
                      </HStack>
                    </div>
                  ))}
                </div>
              </Collapsible>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

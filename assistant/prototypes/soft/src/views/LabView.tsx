import React, { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { HStack } from '@astryxdesign/core/HStack';
import { ChevronDown, ChevronRight, PanelLeft } from 'lucide-react';
import { CosmosTabs } from '../components/CosmosTabs';
import { MOCK_TRACES, type MockExperiment } from '../data';
import { UI_STRINGS, type Locale } from '../i18n';

type LabTab = 'ledger' | 'traces';

// Honest 6-run recall trajectory (including E02 dip at 70.3% before recovery to 78.0%)
const RECALL_HISTORY = [
  { label: 'Base', val: 71.4, h: 9 },
  { label: 'E01', val: 72.1, h: 10 },
  { label: 'E02', val: 70.3, h: 7 },
  { label: 'E03', val: 74.2, h: 13 },
  { label: 'E04', val: 76.1, h: 15 },
  { label: 'E05', val: 78.0, h: 18 },
];

export interface LabViewProps {
  chrome?: 'board' | 'canvas' | 'sheet';
  locale: Locale;
  navCollapsed: boolean;
  onExpandNav: () => void;
  experiments: MockExperiment[];
  onRunAblation: () => void;
  onRunExperiment: () => void;
  onOpenInbox: () => void;
  onRollback: (id: string) => void;
}

export function LabView(props: LabViewProps) {
  const t = UI_STRINGS[props.locale];
  const [tab, setTab] = useState<LabTab>('ledger');
  const [openDiffs, setOpenDiffs] = useState<Record<string, boolean>>({});
  const [running, setRunning] = useState(false);

  const labTabs: Array<{ value: LabTab; label: string }> = [
    { value: 'ledger', label: t.lab.tabs.ledger },
    { value: 'traces', label: t.lab.tabs.traces },
  ];

  const toggleDiff = (id: string) => {
    setOpenDiffs((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleRun = (kind: 'ablation' | 'experiment') => {
    setRunning(true);
    window.setTimeout(() => {
      if (kind === 'ablation') props.onRunAblation();
      else props.onRunExperiment();
      setRunning(false);
    }, 420);
  };

  const latest = props.experiments[0];
  const heldOut =
    latest?.splits.find((s) => s.split === 'held_out') || latest?.splits[0];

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
            <span className="s-top-title">{t.lab.title}</span>
            <span className="s-top-meta">· {t.lab.subtitle}</span>
          </div>

          <HStack gap={1.5} align="center" style={{ flexShrink: 0 }}>
            <CosmosTabs options={labTabs} value={tab} onChange={setTab} />
            <button
              type="button"
              className="s-ghost-action"
              disabled={running}
              onClick={() => handleRun('ablation')}
            >
              {t.lab.ablation}
            </button>
            <Button
              label={running ? t.lab.running : t.lab.runExperiment}
              size="sm"
              variant="primary"
              isDisabled={running}
              onClick={() => handleRun('experiment')}
            />
          </HStack>
        </header>
      )}

      <div className="s-page-scroll">
        <div className="s-page wide" style={isEmbedded ? { paddingTop: 14 } : undefined}>
          {isEmbedded && (
            <div className="s-editorial-head">
              <div>
                <h1 className="s-editorial-title">{t.lab.title}</h1>
                <p className="s-editorial-sub">{t.lab.subtitle}</p>
              </div>
              <HStack gap={1.5} align="center" style={{ flexShrink: 0 }}>
                <CosmosTabs options={labTabs} value={tab} onChange={setTab} />
                <button
                  type="button"
                  className="s-ghost-action"
                  disabled={running}
                  onClick={() => handleRun('ablation')}
                >
                  {t.lab.ablation}
                </button>
                <Button
                  label={running ? t.lab.running : t.lab.runExperiment}
                  size="sm"
                  variant="primary"
                  isDisabled={running}
                  onClick={() => handleRun('experiment')}
                />
              </HStack>
            </div>
          )}
          {/* Cardless Typographic Metric Strip directly on pure white — NO SaaS KPI boxes! */}
          <section className="s-metric-strip" aria-label={t.lab.title}>
            <div className="s-metric-col">
              <div className="s-kicker">{t.lab.metrics.recall}</div>
              <div className="s-metric-val">
                <span>{heldOut?.recallAfter || '78.0%'}</span>
                <span
                  className="s-spark"
                  title={RECALL_HISTORY.map((p) => `${p.label}: ${p.val}%`).join(' · ')}
                  aria-hidden="true"
                >
                  {RECALL_HISTORY.map((p, idx) => (
                    <i
                      key={p.label}
                      className={idx === RECALL_HISTORY.length - 1 ? 'is-peak' : undefined}
                      style={{ height: p.h }}
                    />
                  ))}
                </span>
              </div>
              <div className="s-metric-sub" style={{ color: 'var(--s-accent-strong)' }}>
                {heldOut?.delta || '+6.6pp'} {t.lab.metrics.vsBaseline}
              </div>
            </div>

            <div className="s-metric-col">
              <div className="s-kicker">{t.lab.metrics.resurrection}</div>
              <div className="s-metric-val">{heldOut?.resurrection || '0.0%'}</div>
              <div className="s-metric-sub">{t.lab.metrics.zeroLeak}</div>
            </div>

            <div className="s-metric-col">
              <div className="s-kicker">{t.lab.metrics.avgContext}</div>
              <div className="s-metric-val">425</div>
              <div className="s-metric-sub">{t.lab.metrics.tokensPerQuery}</div>
            </div>

            <div className="s-metric-col">
              <div className="s-kicker">{t.lab.metrics.todayCost}</div>
              <div className="s-metric-val">$0.0071</div>
              <div className="s-metric-sub">{t.lab.metrics.cacheHit}</div>
            </div>
          </section>

          {tab === 'ledger' ? (
            <div key="ledger">
              {props.experiments.map((exp) => {
                const diffOpen = Boolean(openDiffs[exp.id]);
                return (
                  <article key={exp.id} className="s-exp-entry">
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'baseline',
                        justifyContent: 'space-between',
                        gap: 12,
                        flexWrap: 'wrap',
                        marginBottom: 6,
                      }}
                    >
                      <HStack gap={2} align="center">
                        <span
                          style={{
                            fontFamily: 'var(--font-family-code)',
                            fontSize: 13,
                            fontWeight: 600,
                            color: 'var(--color-text-primary)',
                          }}
                        >
                          {exp.module}
                        </span>
                        <span
                          className="s-kicker"
                          style={{
                            color:
                              exp.decision === 'recorded'
                                ? 'var(--color-text-disabled)'
                                : 'var(--s-accent-strong)',
                          }}
                        >
                          {exp.decision !== 'recorded' && <span className="s-kicker-dot" />}
                          {t.lab.decisions[exp.decision]}
                        </span>
                      </HStack>
                      <span
                        className="s-num"
                        style={{ fontSize: 12, color: 'var(--color-text-disabled)' }}
                      >
                        {exp.id} · {t.lab.baseline} {exp.baselineHash} · {exp.createdAt}
                      </span>
                    </div>

                    <p
                      style={{
                        margin: '0 0 10px',
                        fontSize: 13,
                        lineHeight: 1.6,
                        color: 'var(--color-text-secondary)',
                      }}
                    >
                      {exp.hypothesis}
                    </p>

                    <div style={{ overflowX: 'auto' }}>
                      <table className="s-table">
                        <thead>
                          <tr>
                            <th>{t.lab.cols.split}</th>
                            <th>{t.lab.cols.before}</th>
                            <th>{t.lab.cols.after}</th>
                            <th>{t.lab.cols.delta}</th>
                            <th>{t.lab.cols.mrr}</th>
                            <th>{t.lab.cols.resurrection}</th>
                            <th>{t.lab.cols.tokens}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {exp.splits.map((row) => (
                            <tr key={row.split}>
                              <td style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}>
                                {row.split}
                              </td>
                              <td>{row.recallBefore}</td>
                              <td style={{ fontWeight: 560 }}>{row.recallAfter}</td>
                              <td style={{ color: 'var(--s-accent-strong)', fontWeight: 560 }}>
                                {row.delta}
                              </td>
                              <td style={{ color: 'var(--color-text-secondary)' }}>{row.mrr}</td>
                              <td>{row.resurrection}</td>
                              <td style={{ color: 'var(--color-text-secondary)' }}>{row.tokens}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {exp.diff && (
                      <div style={{ marginTop: 7 }}>
                        <button
                          type="button"
                          className="s-micro"
                          style={{ paddingLeft: 0 }}
                          onClick={() => toggleDiff(exp.id)}
                        >
                          {diffOpen ? (
                            <ChevronDown size={13} strokeWidth={1.6} />
                          ) : (
                            <ChevronRight size={13} strokeWidth={1.6} />
                          )}
                          <span>{diffOpen ? t.lab.hideDiff : t.lab.viewDiff}</span>
                        </button>
                        <div className="s-dia-expand" data-open={diffOpen ? 'true' : 'false'}>
                          <div>
                            <div className="s-code-nest" style={{ marginTop: 8 }}>
                              <CodeBlock
                                code={exp.diff}
                                language="typescript"
                                isDiff
                                maxHeight={200}
                              />
                            </div>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Single-source approval gate: Lab observes & links to Inbox instead of duplicating Approve! */}
                    {exp.decision === 'live_trial' && (
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 10,
                          marginTop: 10,
                          flexWrap: 'wrap',
                        }}
                      >
                        <span style={{ fontSize: 12, color: 'var(--color-text-disabled)' }}>
                          {t.lab.trialHint}
                        </span>
                        <HStack gap={1} align="center">
                          <button
                            type="button"
                            className="s-ghost-action"
                            onClick={() => props.onRollback(exp.id)}
                          >
                            {t.lab.rollback}
                          </button>
                          <button
                            type="button"
                            className="s-ghost-action"
                            style={{ color: 'var(--s-accent-strong)', fontWeight: 550 }}
                            onClick={props.onOpenInbox}
                          >
                            {t.lab.goInbox}
                          </button>
                        </HStack>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          ) : (
            <div key="traces">
              <div className="s-kicker" style={{ marginBottom: 12 }}>
                {t.lab.tracesTitle}
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table className="s-table">
                  <thead>
                    <tr>
                      <th>{t.lab.traceCols.slot}</th>
                      <th>{t.lab.traceCols.model}</th>
                      <th>{t.lab.traceCols.latency}</th>
                      <th>{t.lab.traceCols.tokens}</th>
                      <th>{t.lab.traceCols.cost}</th>
                      <th>{t.lab.traceCols.time}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {MOCK_TRACES.map((tr) => (
                      <tr key={tr.id}>
                        <td style={{ fontWeight: 520, color: 'var(--color-text-secondary)' }}>
                          {tr.slot}
                        </td>
                        <td style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}>
                          {tr.model}
                        </td>
                        <td>{tr.latency}</td>
                        <td style={{ color: 'var(--color-text-secondary)' }}>{tr.tokens}</td>
                        <td>{tr.cost}</td>
                        <td style={{ color: 'var(--color-text-disabled)' }}>{tr.time}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

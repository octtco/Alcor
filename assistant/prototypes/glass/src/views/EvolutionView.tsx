import React, { useState } from 'react';
import { Button, Progress, ScrollArea, SegmentedControl } from 'glisse';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { RECALL_SERIES, TRACE_ROWS, type ExperimentRecord, type Locale } from '../data';
import { DiffBlock } from '../components/DiffBlock';

export interface EvolutionViewProps {
  locale: Locale;
  experiments: ExperimentRecord[];
  onRunAblation: () => void;
  onRunExperiment: () => void;
  onOpenApprovals: () => void;
  onRollback: (id: string) => void;
}

export function EvolutionView(props: EvolutionViewProps) {
  const { locale } = props;
  const [tab, setTab] = useState<'ledger' | 'traces'>('ledger');
  const [running, setRunning] = useState(false);
  const [openDiffs, setOpenDiffs] = useState<Record<string, boolean>>({});

  const latest = props.experiments[0];
  const heldOut = latest?.splits.find((s) => s.split === 'held_out') || latest?.splits[0];

  const triggerRun = (kind: 'ablation' | 'experiment') => {
    setRunning(true);
    window.setTimeout(() => {
      if (kind === 'ablation') props.onRunAblation();
      else props.onRunExperiment();
      setRunning(false);
    }, 450);
  };

  const statusLabel = (st: ExperimentRecord['status']) => {
    if (locale === 'en') {
      if (st === 'live_trial') return 'Live trial';
      if (st === 'promoted') return 'Promoted';
      return 'Recorded';
    }
    if (st === 'live_trial') return '隔离试运行';
    if (st === 'promoted') return '已转正';
    return '已记录';
  };

  return (
    <ScrollArea bar={64} className="g-scroll-root">
      <div className="g-page-column wide">
        <div className="g-section-head">
          <div>
            <h1 className="g-h1">{locale === 'en' ? 'Evolution Console' : '演化实验'}</h1>
            <p className="g-subtitle">
              {locale === 'en'
                ? 'Isolated replay ledger and model inference traces.'
                : '隔离副本回放账本与推理成本留痕。'}
            </p>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <SegmentedControl
              aria-label={locale === 'en' ? 'Evolution view' : '演化视图'}
              size="sm"
              items={[
                { value: 'ledger', label: locale === 'en' ? 'Ledger' : '演化账本' },
                { value: 'traces', label: locale === 'en' ? 'Traces' : '推理留痕' },
              ]}
              value={tab}
              onValueChange={(v) => setTab(v as 'ledger' | 'traces')}
            />
            <Button
              size="sm"
              variant="glass"
              disabled={running}
              onClick={() => triggerRun('ablation')}
            >
              {locale === 'en' ? 'Ablation' : '抽检消融'}
            </Button>
            <Button
              size="sm"
              variant="filled"
              loading={running}
              onClick={() => triggerRun('experiment')}
            >
              {locale === 'en' ? 'Run replay' : '运行回放'}
            </Button>
          </div>
        </div>

        <section className="g-metric-row" aria-label={locale === 'en' ? 'Key metrics' : '关键指标'}>
          <div className="g-metric-cell">
            <span className="g-kv-label">{locale === 'en' ? 'Held-out recall' : '最新召回率'}</span>
            <div className="g-metric-num">
              <span>{heldOut?.after || '78.0%'}</span>
              <span className="g-spark" aria-hidden="true">
                {RECALL_SERIES.map((p, idx) => (
                  <i
                    key={p.label}
                    className={idx === RECALL_SERIES.length - 1 ? 'is-peak' : undefined}
                    style={{ height: p.h }}
                  />
                ))}
              </span>
            </div>
            <div className="g-metric-note" style={{ color: 'var(--g-accent-ink)' }}>
              {heldOut?.delta || '+6.6pp'} {locale === 'en' ? 'vs baseline' : '相对基线'}
            </div>
          </div>

          <div className="g-metric-cell">
            <span className="g-kv-label">{locale === 'en' ? 'Resurrection' : '旧错复生率'}</span>
            <div className="g-metric-num">{heldOut?.resurrection || '0.0%'}</div>
            <div className="g-metric-note">
              {locale === 'en' ? 'Zero revoked leakage' : '已撤销事实零回流'}
            </div>
          </div>

          <div className="g-metric-cell">
            <span className="g-kv-label">{locale === 'en' ? 'Avg context' : '平均上下文'}</span>
            <div className="g-metric-num">425</div>
            <div className="g-metric-note">
              {locale === 'en' ? 'tokens per query' : 'tokens 每次检索'}
            </div>
          </div>

          <div className="g-metric-cell">
            <span className="g-kv-label">{locale === 'en' ? 'Today cost' : '今日推理成本'}</span>
            <div className="g-metric-num">$0.0071</div>
            <div className="g-metric-note">
              {locale === 'en' ? '84% prompt cache hit' : '缓存命中率 84%'}
            </div>
          </div>
        </section>

        {tab === 'ledger' ? (
          <div>
            {props.experiments.map((exp) => {
              const diffOpen = Boolean(openDiffs[exp.id]);
              return (
                <article key={exp.id} className="g-exp-card">
                  <div className="g-pulse-meta-row" style={{ marginBottom: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <span
                        style={{
                          fontFamily: 'var(--g-font-mono)',
                          fontSize: 13.5,
                          fontWeight: 600,
                          color: 'var(--g-ink)',
                        }}
                      >
                        {exp.module}
                      </span>
                      <span className={exp.status === 'recorded' ? 'g-tag-muted' : 'g-tag-plain'}>
                        {statusLabel(exp.status)}
                      </span>
                    </div>
                    <div
                      className="g-num"
                      style={{ display: 'flex', gap: 12, fontSize: 12, color: 'var(--g-ink-3)' }}
                    >
                      <span>{exp.id}</span>
                      <span style={{ fontFamily: 'var(--g-font-mono)' }}>{exp.baselineHash}</span>
                      <span>{exp.time}</span>
                    </div>
                  </div>

                  <p className="g-body-copy">{exp.hypothesis}</p>

                  <div style={{ overflowX: 'auto' }}>
                    <table className="g-table">
                      <thead>
                        <tr>
                          <th>{locale === 'en' ? 'Split' : '切分'}</th>
                          <th>{locale === 'en' ? 'Before' : '改前'}</th>
                          <th>{locale === 'en' ? 'After' : '改后'}</th>
                          <th>{locale === 'en' ? 'Delta' : '变化'}</th>
                          <th>MRR</th>
                          <th>{locale === 'en' ? 'Resurrection' : '复生率'}</th>
                          <th>Tokens</th>
                        </tr>
                      </thead>
                      <tbody>
                        {exp.splits.map((row) => (
                          <tr key={row.split}>
                            <td style={{ fontFamily: 'var(--g-font-mono)', fontSize: 12 }}>
                              {row.split}
                            </td>
                            <td>{row.before}</td>
                            <td style={{ fontWeight: 600 }}>{row.after}</td>
                            <td style={{ color: 'var(--g-accent-ink)', fontWeight: 600 }}>
                              {row.delta}
                            </td>
                            <td style={{ color: 'var(--g-ink-2)' }}>{row.mrr}</td>
                            <td>{row.resurrection}</td>
                            <td style={{ color: 'var(--g-ink-2)' }}>{row.tokens}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {exp.diffLines && (
                    <div>
                      <button
                        type="button"
                        className="g-micro-btn"
                        style={{ paddingLeft: 0 }}
                        onClick={() =>
                          setOpenDiffs((prev) => ({ ...prev, [exp.id]: !prev[exp.id] }))
                        }
                      >
                        {diffOpen ? (
                          <ChevronDown size={13} strokeWidth={1.6} />
                        ) : (
                          <ChevronRight size={13} strokeWidth={1.6} />
                        )}
                        <span>
                          {diffOpen
                            ? locale === 'en'
                              ? 'Hide patch diff'
                              : '收起补丁对比'
                            : locale === 'en'
                              ? 'Inspect patch diff'
                              : '查看补丁对比'}
                        </span>
                      </button>
                      {diffOpen && (
                        <div style={{ marginTop: 8 }}>
                          <DiffBlock
                            filename={exp.module}
                            lang="typescript"
                            lines={exp.diffLines}
                            locale={locale}
                          />
                        </div>
                      )}
                    </div>
                  )}

                  {exp.status === 'live_trial' && exp.trialHours && (
                    <div className="g-trial-bar">
                      <div className="g-trial-progress">
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            fontSize: 12,
                            color: 'var(--g-ink-2)',
                          }}
                        >
                          <span>
                            {locale === 'en'
                              ? 'Observation window — promote in Approvals'
                              : '隔离试运行观察中，统一在「待确认」决定转正'}
                          </span>
                          <span className="g-num">
                            {exp.trialHours.current} / {exp.trialHours.total} h
                          </span>
                        </div>
                        <Progress
                          aria-label={locale === 'en' ? 'Trial observation' : '试运行进度'}
                          value={exp.trialHours.current}
                          max={exp.trialHours.total}
                        />
                      </div>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <Button size="sm" variant="glass" onClick={() => props.onRollback(exp.id)}>
                          {locale === 'en' ? 'Rollback' : '回滚基线'}
                        </Button>
                        <Button size="sm" variant="filled" onClick={props.onOpenApprovals}>
                          {locale === 'en' ? 'Open Approvals' : '前往待确认'}
                        </Button>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="g-table">
              <thead>
                <tr>
                  <th>{locale === 'en' ? 'Slot' : '调用槽位'}</th>
                  <th>{locale === 'en' ? 'Model' : '模型'}</th>
                  <th>{locale === 'en' ? 'Latency' : '耗时'}</th>
                  <th>Tokens</th>
                  <th>{locale === 'en' ? 'Cost' : '成本'}</th>
                  <th>{locale === 'en' ? 'Time' : '时间'}</th>
                </tr>
              </thead>
              <tbody>
                {TRACE_ROWS.map((tr) => (
                  <tr key={tr.id}>
                    <td style={{ fontWeight: 540 }}>{tr.slot}</td>
                    <td style={{ fontFamily: 'var(--g-font-mono)', fontSize: 12 }}>{tr.model}</td>
                    <td>{tr.latency}</td>
                    <td style={{ color: 'var(--g-ink-2)' }}>{tr.tokens}</td>
                    <td>{tr.cost}</td>
                    <td style={{ color: 'var(--g-ink-3)' }}>{tr.time}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </ScrollArea>
  );
}

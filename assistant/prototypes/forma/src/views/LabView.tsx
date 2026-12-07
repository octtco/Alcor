import React, { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { HStack } from '@astryxdesign/core/HStack';
import { Text } from '@astryxdesign/core/Text';
import { PanelLeft, RotateCcw } from 'lucide-react';
import { MOCK_TRACES, type MockExperiment } from '../data';

export interface LabViewProps {
  navCollapsed: boolean;
  onExpandNav: () => void;
  experiments: MockExperiment[];
  onRunExperiment: () => void;
  onPromote: (id: string) => void;
  onRollback: (id: string) => void;
}

const DECISION_TEXT: Record<MockExperiment['decision'], string> = {
  live_trial: '试运行中',
  promoted: '已转正',
  recorded: '基线归档',
};

export function LabView(props: LabViewProps) {
  const [running, setRunning] = useState(false);
  const [openDiffIds, setOpenDiffIds] = useState<Record<string, boolean>>({});
  const [traceTab, setTraceTab] = useState<'turns' | 'audit'>('turns');

  const triggerRun = () => {
    setRunning(true);
    setTimeout(() => {
      props.onRunExperiment();
      setRunning(false);
    }, 650);
  };

  return (
    <div className="fa-stage-shell" data-nav-collapsed={props.navCollapsed ? 'true' : 'false'}>
      <section className="fa-plane">
        {props.navCollapsed && (
          <header className="fa-top-bar">
            <button
              type="button"
              className="fa-icon-btn"
              title="展开侧栏"
              aria-label="展开侧栏"
              onClick={props.onExpandNav}
            >
              <PanelLeft size={15} strokeWidth={1.45} />
            </button>
          </header>
        )}

        <div className="fa-page-scroll">
          <div className="fa-page-inner wide">
            <header className="fa-page-head">
              <div>
                <h1 className="fa-page-title">实验室</h1>
                <p className="fa-page-sub">
                  隔离副本回放验证，所有代码改动均支持单步回滚。
                </p>
              </div>
              <HStack gap={2} wrap="wrap">
                <Button
                  label="抽检四维消融"
                  variant="secondary"
                  size="sm"
                  className="fa-keycap-secondary"
                  isDisabled={running}
                  onClick={triggerRun}
                />
                <Button
                  label={running ? '回放中…' : '运行检索实验'}
                  variant="primary"
                  size="sm"
                  className="fa-keycap-primary"
                  isDisabled={running}
                  onClick={triggerRun}
                />
              </HStack>
            </header>

            {/* Single unified Tier +1 instrument bar with hairline cell dividers */}
            <section className="fa-instrument-bar" aria-label="运行状态">
              <div className="fa-instrument-cell">
                <div className="fa-metric-label">前台对话预算</div>
                <div className="fa-metric-value">$0.14 / $2.00</div>
                <div className="fa-metric-sub">缓存命中 84.2%</div>
              </div>
              <div className="fa-instrument-cell">
                <div className="fa-metric-label">后台研究预算</div>
                <div className="fa-metric-value">$0.03 / $0.20</div>
                <div className="fa-metric-sub">缓存命中 79.6%</div>
              </div>
              <div className="fa-instrument-cell">
                <div className="fa-metric-label">沙箱隔离校验</div>
                <div className="fa-metric-value">6 / 6 通过</div>
                <div className="fa-metric-sub">macOS Seatbelt</div>
              </div>
              <div className="fa-instrument-cell">
                <div className="fa-metric-label">Day 0 基线</div>
                <div className="fa-metric-value">已封存</div>
                <div className="fa-metric-sub">4 份档案 · SQLite</div>
              </div>
            </section>

            {/* Evolution ledger */}
            <section style={{ marginBottom: 36 }}>
              <div
                style={{
                  fontSize: 11.5,
                  fontWeight: 500,
                  color: 'var(--color-text-disabled)',
                  marginBottom: 12,
                  paddingLeft: 4,
                }}
              >
                演化账本
              </div>

              <div className="fa-slab-stack">
                {props.experiments.map((exp) => {
                  const diffOpen = Boolean(openDiffIds[exp.id]);
                  return (
                    <div key={exp.id} className="fa-slab">
                    <HStack
                      justify="between"
                      align="center"
                      wrap="wrap"
                      gap={2}
                      style={{ marginBottom: 8 }}
                    >
                      <HStack gap={2} align="baseline">
                        <Text type="code" size="sm" weight="semibold">
                          {exp.module}
                        </Text>
                        <span className="fa-nav-subtle fa-num">
                          {exp.id} · {exp.baselineHash}
                        </span>
                      </HStack>
                      <HStack gap={2} align="center">
                        <span
                          style={{
                            fontSize: 12,
                            fontWeight: 510,
                            color:
                              exp.decision === 'live_trial'
                                ? 'var(--fa-accent-strong)'
                                : 'var(--color-text-secondary)',
                          }}
                        >
                          {DECISION_TEXT[exp.decision]}
                        </span>
                        <span className="fa-nav-subtle fa-num">{exp.createdAt}</span>
                      </HStack>
                    </HStack>

                    <p
                      style={{
                        margin: '0 0 14px',
                        fontSize: 13.5,
                        lineHeight: 1.72,
                        color: 'var(--color-text-secondary)',
                      }}
                    >
                      {exp.hypothesis}
                    </p>

                    {exp.splits && (
                      <div className="fa-table-well">
                        <table className="fa-table">
                          <thead>
                            <tr>
                              <th>切分</th>
                              <th>Recall@K</th>
                              <th>变化</th>
                              <th>MRR</th>
                              <th>复生率</th>
                              <th>平均 Token</th>
                            </tr>
                          </thead>
                          <tbody>
                            {exp.splits.map((row) => (
                              <tr key={row.split}>
                                <td>
                                  <Text type="code" size="xsm">
                                    {row.split}
                                  </Text>
                                </td>
                                <td>
                                  {row.recallBefore} → <strong>{row.recallAfter}</strong>
                                </td>
                                <td>
                                  <span className="fa-delta">{row.delta}</span>
                                </td>
                                <td>{row.mrr}</td>
                                <td>{row.resurrection}</td>
                                <td>{row.tokens}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {diffOpen && exp.diff && (
                      <div className="fa-recessed-well" style={{ marginBottom: 14 }}>
                        <CodeBlock code={exp.diff} language="typescript" isDiff maxHeight={240} />
                      </div>
                    )}

                    <HStack gap={2} wrap="wrap">
                      {exp.diff && (
                        <Button
                          label={diffOpen ? '收起补丁' : '查看补丁'}
                          variant="secondary"
                          size="sm"
                          className="fa-keycap-secondary"
                          onClick={() =>
                            setOpenDiffIds((prev) => ({ ...prev, [exp.id]: !prev[exp.id] }))
                          }
                        />
                      )}
                      {exp.decision === 'live_trial' && (
                        <>
                          <Button
                            label="确认转正"
                            variant="primary"
                            size="sm"
                            className="fa-keycap-primary"
                            onClick={() => props.onPromote(exp.id)}
                          />
                          <Button
                            label="回滚"
                            variant="ghost"
                            size="sm"
                            icon={<RotateCcw size={12} strokeWidth={1.5} />}
                            onClick={() => props.onRollback(exp.id)}
                          />
                        </>
                      )}
                    </HStack>
                  </div>
                );
              })}
              </div>
            </section>

            <section className="fa-slab">
              <div className="fa-underline-tabs">
                <button
                  type="button"
                  className="fa-underline-tab"
                  data-active={traceTab === 'turns' ? 'true' : 'false'}
                  onClick={() => setTraceTab('turns')}
                >
                  推理留痕
                </button>
                <button
                  type="button"
                  className="fa-underline-tab"
                  data-active={traceTab === 'audit' ? 'true' : 'false'}
                  onClick={() => setTraceTab('audit')}
                >
                  内核审计
                </button>
              </div>

              {traceTab === 'turns' ? (
                <table className="fa-table">
                  <thead>
                    <tr>
                      <th>槽位</th>
                      <th>模型</th>
                      <th>Token</th>
                      <th>耗时</th>
                      <th>费用</th>
                      <th>时间</th>
                    </tr>
                  </thead>
                  <tbody>
                    {MOCK_TRACES.map((tr) => (
                      <tr key={tr.id}>
                        <td>
                          <Text type="code" size="xsm">
                            {tr.slot}
                          </Text>
                        </td>
                        <td>{tr.model}</td>
                        <td style={{ color: 'var(--color-text-secondary)' }}>{tr.tokens}</td>
                        <td>{tr.latency}</td>
                        <td>{tr.cost}</td>
                        <td style={{ color: 'var(--color-text-disabled)' }}>{tr.time}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <table className="fa-table">
                  <thead>
                    <tr>
                      <th>主体</th>
                      <th>事件</th>
                      <th>时间</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>kernel</td>
                      <td>
                        <Text type="code" size="xsm">
                          trial.sandbox_verified
                        </Text>
                      </td>
                      <td style={{ color: 'var(--color-text-disabled)' }}>09:42</td>
                    </tr>
                    <tr>
                      <td>assistant</td>
                      <td>
                        <Text type="code" size="xsm">
                          identity.proposal_queued
                        </Text>
                      </td>
                      <td style={{ color: 'var(--color-text-disabled)' }}>09:24</td>
                    </tr>
                    <tr>
                      <td>scheduler</td>
                      <td>
                        <Text type="code" size="xsm">
                          wake.check_silent
                        </Text>
                      </td>
                      <td style={{ color: 'var(--color-text-disabled)' }}>08:30</td>
                    </tr>
                  </tbody>
                </table>
              )}
            </section>
          </div>
        </div>
      </section>
    </div>
  );
}

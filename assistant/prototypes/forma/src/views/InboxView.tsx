import React from 'react';
import { Button } from '@astryxdesign/core/Button';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { HStack } from '@astryxdesign/core/HStack';
import { Text } from '@astryxdesign/core/Text';
import { Check, PanelLeft } from 'lucide-react';
import type { MockApproval } from '../data';

export interface InboxViewProps {
  navCollapsed: boolean;
  onExpandNav: () => void;
  approvals: MockApproval[];
  onDecide: (id: string, decision: 'approved' | 'rejected') => void;
}

export function InboxView(props: InboxViewProps) {
  const pending = props.approvals.filter((a) => a.status === 'pending');
  const settled = props.approvals.filter((a) => a.status !== 'pending');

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
          <div className="fa-page-inner">
            <header className="fa-page-head">
              <div>
                <h1 className="fa-page-title">待确认</h1>
                <p className="fa-page-sub">需要你点头才会落盘的变更，其余日常项自动静默运行。</p>
              </div>
              {pending.length > 0 && (
                <span className="fa-nav-subtle fa-num">{pending.length} 项待处理</span>
              )}
            </header>

            {pending.length === 0 ? (
              <div style={{ padding: '72px 0', textAlign: 'center' }}>
                <Text size="md" weight="medium">
                  没有待处理事项
                </Text>
                <div style={{ marginTop: 6 }}>
                  <Text size="sm" color="secondary">
                    有需要你确认的变更时，会安静停在这里。
                  </Text>
                </div>
              </div>
            ) : (
              <div className="fa-slab-stack">
                {pending.map((apr) => (
                  <article key={apr.id} className="fa-slab">
                    <HStack justify="between" align="center" style={{ marginBottom: 8 }}>
                      <span
                        style={{
                          fontSize: 12,
                          color: 'var(--color-text-secondary)',
                          fontWeight: 500,
                        }}
                      >
                        {apr.kindLabel}
                      </span>
                      <span className="fa-nav-subtle fa-num">{apr.createdAt}</span>
                    </HStack>

                    <h2 className="fa-stream-title">{apr.title}</h2>
                    <p
                      style={{
                        margin: '0 0 14px',
                        fontSize: 14,
                        lineHeight: 1.72,
                        color: 'var(--color-text-secondary)',
                      }}
                    >
                      {apr.summary}
                    </p>

                    {apr.diff && (
                      <div className="fa-recessed-well" style={{ marginBottom: 16 }}>
                        <CodeBlock
                          code={apr.diff}
                          language={apr.kind === 'experiment' ? 'typescript' : 'markdown'}
                          isDiff
                          maxHeight={220}
                        />
                      </div>
                    )}

                    <HStack justify="between" align="center" wrap="wrap" gap={3}>
                      <Collapsible
                        defaultIsOpen={false}
                        trigger={
                          <span className="fa-nav-subtle fa-num">
                            校验摘要 · {apr.hash.slice(0, 10)}…
                          </span>
                        }
                      >
                        <div style={{ paddingTop: 6 }}>
                          <Text type="code" size="xsm" color="secondary">
                            SHA-256: {apr.hash}
                          </Text>
                        </div>
                      </Collapsible>

                      <HStack gap={2}>
                        <Button
                          label="暂不"
                          variant="ghost"
                          size="sm"
                          onClick={() => props.onDecide(apr.id, 'rejected')}
                        />
                        <Button
                          label={apr.kind === 'experiment' ? '批准转正' : '批准写入'}
                          variant="primary"
                          size="sm"
                          className="fa-keycap-primary"
                          onClick={() => props.onDecide(apr.id, 'approved')}
                        />
                      </HStack>
                    </HStack>
                  </article>
                ))}
              </div>
            )}

            {settled.length > 0 && (
              <div
                style={{
                  marginTop: 28,
                  paddingTop: 18,
                  borderTop: '1px solid var(--color-border)',
                }}
              >
                <Collapsible
                  defaultIsOpen={pending.length === 0}
                  trigger={
                    <span className="fa-nav-subtle fa-num">已处理（{settled.length}）</span>
                  }
                >
                  <div className="fa-slab-stack" style={{ paddingTop: 12 }}>
                    {settled.map((apr) => (
                      <div key={apr.id} className="fa-settled-row">
                        <HStack justify="between" align="center" gap={2}>
                          <HStack gap={2} align="center">
                            <Check size={13} style={{ color: 'var(--fa-accent)' }} />
                            <Text size="sm" weight="medium">
                              {apr.title}
                            </Text>
                          </HStack>
                          <span className="fa-nav-subtle">
                            {apr.status === 'approved' ? '已批准' : '已搁置'}
                          </span>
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
    </div>
  );
}

import React, { useState } from 'react';
import { Button, Progress, ScrollArea } from 'glisse';
import { Check, ChevronDown, ChevronRight, RotateCcw } from 'lucide-react';
import type { ApprovalRecord, Locale } from '../data';
import { DiffBlock } from '../components/DiffBlock';

export interface ApprovalsViewProps {
  locale: Locale;
  approvals: ApprovalRecord[];
  onDecide: (id: string, decision: 'approved' | 'deferred') => void;
  onUndo: (id: string) => void;
}

export function ApprovalsView(props: ApprovalsViewProps) {
  const { locale } = props;
  const pending = props.approvals.filter((a) => a.status === 'pending');
  const settled = props.approvals.filter((a) => a.status !== 'pending');
  const [openHashes, setOpenHashes] = useState<Record<string, boolean>>({});
  const [settledOpen, setSettledOpen] = useState(pending.length === 0);

  return (
    <ScrollArea bar={64} className="g-scroll-root">
      <div className="g-page-column">
        <div className="g-section-head">
          <div>
            <h1 className="g-h1">{locale === 'en' ? 'Approvals' : '待确认'}</h1>
            <p className="g-subtitle">
              {locale === 'en'
                ? 'Only cognition profile and source-code changes pause for your nod.'
                : '只有涉及认知档案或源码变更时才暂停等待你的点头，其余日常保持安静。'}
            </p>
          </div>
          {pending.length > 0 && (
            <span className="g-tag-plain g-num">
              {locale === 'en' ? `${pending.length} awaiting review` : `${pending.length} 项待确认`}
            </span>
          )}
        </div>

        {pending.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '56px 20px' }}>
            <h2 className="g-h2">{locale === 'en' ? 'All clear' : '没有需要点头的改动'}</h2>
            <p className="g-body-copy">
              {locale === 'en'
                ? 'Your agent will stay quiet until a file or code proposal is ready.'
                : '当前没有待处理的档案或源码提案。'}
            </p>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {pending.map((apr) => {
              const hashOpen = Boolean(openHashes[apr.id]);
              return (
                <article key={apr.id} className="g-decision-card">
                  <div className="g-pulse-meta-row" style={{ marginBottom: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <span className="g-tag-plain">{apr.kindLabel}</span>
                      <span
                        style={{
                          fontFamily: 'var(--g-font-mono)',
                          fontSize: 12,
                          color: 'var(--g-ink-3)',
                        }}
                      >
                        {apr.targetFile}
                      </span>
                    </div>
                    <span className="g-tag-muted g-num">{apr.time}</span>
                  </div>

                  <div>
                    <h2 className="g-h2">{apr.title}</h2>
                    <p className="g-body-copy">{apr.summary}</p>
                  </div>

                  <div className="g-kv-strip">
                    {apr.metrics.map((m) => (
                      <div key={m.label} className="g-kv-pair">
                        <span className="g-kv-label">{m.label}</span>
                        <span className={`g-kv-val${m.accent ? ' is-accent' : ''}`}>{m.value}</span>
                      </div>
                    ))}
                  </div>

                  {apr.trialHours && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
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
                            ? 'Isolated trial observation window'
                            : '隔离试运行观察进度'}
                        </span>
                        <span className="g-num">
                          {apr.trialHours.current} / {apr.trialHours.total} h
                        </span>
                      </div>
                      <Progress
                        aria-label={locale === 'en' ? 'Trial progress' : '试运行进度'}
                        value={apr.trialHours.current}
                        max={apr.trialHours.total}
                      />
                    </div>
                  )}

                  <DiffBlock
                    filename={apr.targetFile}
                    lang={apr.diffLang}
                    lines={apr.diffLines}
                    locale={locale}
                  />

                  <div>
                    <button
                      type="button"
                      className="g-micro-btn"
                      style={{ paddingLeft: 0 }}
                      onClick={() =>
                        setOpenHashes((prev) => ({ ...prev, [apr.id]: !prev[apr.id] }))
                      }
                    >
                      {hashOpen ? (
                        <ChevronDown size={13} strokeWidth={1.6} />
                      ) : (
                        <ChevronRight size={13} strokeWidth={1.6} />
                      )}
                      <span className="g-num">
                        {locale === 'en' ? 'Checksum' : '校验摘要'} {apr.hash.slice(0, 12)}
                      </span>
                    </button>
                    {hashOpen && (
                      <div
                        style={{
                          marginTop: 6,
                          fontFamily: 'var(--g-font-mono)',
                          fontSize: 11.5,
                          color: 'var(--g-ink-3)',
                          wordBreak: 'break-all',
                        }}
                      >
                        SHA-256: {apr.hash}
                      </div>
                    )}
                  </div>

                  <div className="g-decision-foot">
                    <span style={{ fontSize: 12, color: 'var(--g-ink-3)' }}>
                      {locale === 'en'
                        ? 'Local snapshot saved automatically on approval'
                        : '批准后自动保留本地快照，随时可退回'}
                    </span>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <Button
                        size="sm"
                        variant="glass"
                        onClick={() => props.onDecide(apr.id, 'deferred')}
                      >
                        {locale === 'en' ? 'Defer' : '暂缓'}
                      </Button>
                      <Button
                        size="sm"
                        variant="filled"
                        onClick={() => props.onDecide(apr.id, 'approved')}
                      >
                        {apr.kind === 'code'
                          ? locale === 'en'
                            ? 'Promote early'
                            : '提前转正'
                          : locale === 'en'
                            ? 'Approve write'
                            : '批准写入'}
                      </Button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {settled.length > 0 && (
          <div style={{ marginTop: 28, paddingTop: 14, borderTop: '1px solid var(--g-hairline)' }}>
            <button
              type="button"
              className="g-micro-btn"
              style={{ paddingLeft: 0 }}
              onClick={() => setSettledOpen((v) => !v)}
            >
              {settledOpen ? (
                <ChevronDown size={13} strokeWidth={1.7} />
              ) : (
                <ChevronRight size={13} strokeWidth={1.7} />
              )}
              <span className="g-num">
                {locale === 'en'
                  ? `Settled (${settled.length})`
                  : `已处理记录（${settled.length}）`}
              </span>
            </button>

            {settledOpen && (
              <div style={{ marginTop: 8 }}>
                {settled.map((apr) => (
                  <div
                    key={apr.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                      padding: '10px 2px',
                      borderBottom: '1px solid var(--g-hairline)',
                      fontSize: 13,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <Check size={13} strokeWidth={2} style={{ color: 'var(--g-accent-ink)' }} />
                      <span>{apr.title}</span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <span className="g-tag-muted">
                        {apr.status === 'approved'
                          ? locale === 'en'
                            ? 'Approved'
                            : '已批准'
                          : locale === 'en'
                            ? 'Deferred'
                            : '已暂缓'}
                      </span>
                      <button
                        type="button"
                        className="g-micro-btn"
                        onClick={() => props.onUndo(apr.id)}
                      >
                        <RotateCcw size={12} strokeWidth={1.6} />
                        <span>{locale === 'en' ? 'Undo' : '撤销'}</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </ScrollArea>
  );
}

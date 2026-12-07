import React, { useState } from 'react';
import { Button, Checkbox, Progress, SegmentedControl } from 'glisse';
import { ArrowUp, Check, GitBranch, Plus, ShieldCheck, X } from 'lucide-react';
import type { ApprovalRecord, Locale, SideBranch, SpaceRecord } from '../data';
import { DiffBlock } from './DiffBlock';
import { RichParagraph } from './RichText';

export type InspectorTarget =
  | { kind: 'branch'; id: string }
  | { kind: 'approval'; id: string }
  | { kind: 'space'; id: string };

export interface CompanionInspectorProps {
  locale: Locale;
  target: InspectorTarget;
  threadBranches: SideBranch[];
  approvals: ApprovalRecord[];
  spaces: SpaceRecord[];
  onSwitchTarget: (next: InspectorTarget) => void;
  onClose: () => void;
  onCreateBranch: () => void;
  onSendBranchMessage: (branchId: string, content: string) => void;
  onDistillBranch: (branchId: string, summary: string, spaceId: string | null) => void;
  onDecideApproval: (approvalId: string, decision: 'approved' | 'deferred') => void;
  onToggleChecklist: (spaceId: string, itemId: string) => void;
}

export function CompanionInspector(props: CompanionInspectorProps) {
  const { locale, target } = props;
  const [branchDraft, setBranchDraft] = useState('');
  const [distillOpen, setDistillOpen] = useState(false);
  const [distillText, setDistillText] = useState('');

  const activeBranch =
    target.kind === 'branch'
      ? props.threadBranches.find((b) => b.id === target.id) || props.threadBranches[0] || null
      : props.threadBranches[0] || null;

  const activeApproval =
    target.kind === 'approval'
      ? props.approvals.find((a) => a.id === target.id) || props.approvals[0] || null
      : props.approvals.find((a) => a.status === 'pending') || props.approvals[0] || null;

  const activeSpace =
    target.kind === 'space'
      ? props.spaces.find((s) => s.id === target.id) || props.spaces[0] || null
      : props.spaces[0] || null;

  const pendingApprovalsCount = props.approvals.filter((a) => a.status === 'pending').length;

  const modeItems = [
    { value: 'branch', label: locale === 'en' ? 'Branch' : '旁聊' },
    {
      value: 'approval',
      label:
        pendingApprovalsCount > 0
          ? `${locale === 'en' ? 'Review' : '待批'} ${pendingApprovalsCount}`
          : locale === 'en'
            ? 'Review'
            : '待批',
    },
    { value: 'space', label: locale === 'en' ? 'Space' : '空间' },
  ];

  const handleModeChange = (val: string) => {
    setDistillOpen(false);
    if (val === 'branch' && activeBranch) {
      props.onSwitchTarget({ kind: 'branch', id: activeBranch.id });
    } else if (val === 'approval' && activeApproval) {
      props.onSwitchTarget({ kind: 'approval', id: activeApproval.id });
    } else if (val === 'space' && activeSpace) {
      props.onSwitchTarget({ kind: 'space', id: activeSpace.id });
    }
  };

  const openDistillPanel = () => {
    if (!activeBranch) return;
    const lastReply = [...activeBranch.turns].reverse().find((t) => t.role === 'assistant');
    setDistillText(lastReply ? lastReply.paragraphs.join(' ').slice(0, 140) : '');
    setDistillOpen((v) => !v);
  };

  const submitBranch = () => {
    const trimmed = branchDraft.trim();
    if (!trimmed || !activeBranch || activeBranch.status === 'distilled') return;
    setBranchDraft('');
    props.onSendBranchMessage(activeBranch.id, trimmed);
  };

  return (
    <aside
      className="g-inspector-wrap"
      aria-label={locale === 'en' ? 'Live Context Workbench' : '联动工作面板'}
    >
      <div className="g-inspector-glass">
        <div className="g-inspector-head">
          <div className="g-inspector-title-row">
            <SegmentedControl
              aria-label={locale === 'en' ? 'Inspector mode' : '工作面板模式'}
              size="sm"
              items={modeItems}
              value={target.kind}
              onValueChange={handleModeChange}
            />
            <button
              type="button"
              className="g-micro-btn"
              aria-label={locale === 'en' ? 'Close workbench' : '关闭联动面板'}
              onClick={props.onClose}
            >
              <X size={15} strokeWidth={1.7} />
            </button>
          </div>

          {target.kind === 'branch' && (
            <>
              <div className="g-branch-pills">
                {props.threadBranches.map((br) => (
                  <button
                    key={br.id}
                    type="button"
                    className="g-branch-pill"
                    data-active={activeBranch?.id === br.id ? 'true' : 'false'}
                    onClick={() => {
                      setDistillOpen(false);
                      props.onSwitchTarget({ kind: 'branch', id: br.id });
                    }}
                  >
                    {br.topic}
                  </button>
                ))}
                <button
                  type="button"
                  className="g-branch-pill"
                  aria-label={locale === 'en' ? 'New branch' : '新建旁聊'}
                  onClick={props.onCreateBranch}
                >
                  <Plus size={12} strokeWidth={1.8} />
                </button>
              </div>

              {activeBranch && (
                <div className="g-inspector-title-row">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                    <GitBranch size={14} strokeWidth={1.7} style={{ color: 'var(--g-accent-ink)', flexShrink: 0 }} />
                    <h2 className="g-inspector-title">{activeBranch.topic}</h2>
                  </div>
                  {activeBranch.status === 'active' ? (
                    <button
                      type="button"
                      className="g-micro-btn"
                      data-active={distillOpen ? 'true' : 'false'}
                      onClick={openDistillPanel}
                    >
                      {distillOpen
                        ? locale === 'en'
                          ? 'Hide'
                          : '收起'
                        : locale === 'en'
                          ? 'Distill'
                          : '沉淀回主线'}
                    </button>
                  ) : (
                    <span className="g-tag-muted">
                      {locale === 'en' ? 'Distilled' : '已沉淀'}
                    </span>
                  )}
                </div>
              )}

              {activeBranch?.anchorExcerpt && (
                <div className="g-branch-quote">{activeBranch.anchorExcerpt}</div>
              )}
            </>
          )}

          {target.kind === 'approval' && activeApproval && (
            <div className="g-inspector-title-row">
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                <ShieldCheck size={14} strokeWidth={1.7} style={{ color: 'var(--g-accent-ink)', flexShrink: 0 }} />
                <h2 className="g-inspector-title">{activeApproval.targetFile}</h2>
              </div>
              <span className="g-tag-muted g-num">{activeApproval.time}</span>
            </div>
          )}

          {target.kind === 'space' && activeSpace && (
            <div className="g-inspector-title-row">
              <h2 className="g-inspector-title">{activeSpace.title}</h2>
              <span className="g-tag-muted g-num">
                {activeSpace.checklist.filter((c) => c.done).length}/{activeSpace.checklist.length}
              </span>
            </div>
          )}
        </div>

        {/* BODY */}
        <div className="g-inspector-body">
          {target.kind === 'branch' && activeBranch && (
            <>
              {distillOpen && activeBranch.status === 'active' && (
                <div className="g-decision-card" style={{ padding: '12px 14px' }}>
                  <span className="g-tag-plain">
                    {locale === 'en' ? 'Takeaway to write back' : '提炼结论写入主线'}
                  </span>
                  <textarea
                    className="g-textarea-clean"
                    rows={3}
                    value={distillText}
                    onChange={(e) => setDistillText(e.target.value)}
                    placeholder={locale === 'en' ? 'Summarize the conclusion...' : '总结要带回主线的结论...'}
                  />
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button
                      type="button"
                      className="g-micro-btn"
                      onClick={() => setDistillOpen(false)}
                    >
                      {locale === 'en' ? 'Cancel' : '取消'}
                    </button>
                    <button
                      type="button"
                      className="g-micro-btn"
                      data-active="true"
                      onClick={() => {
                        if (!distillText.trim()) return;
                        props.onDistillBranch(activeBranch.id, distillText.trim(), props.spaces[0]?.id || null);
                        setDistillOpen(false);
                      }}
                    >
                      <Check size={12} strokeWidth={2} />
                      <span>{locale === 'en' ? 'Distill now' : '确认沉淀'}</span>
                    </button>
                  </div>
                </div>
              )}

              {activeBranch.turns.map((turn) => (
                <div key={turn.id} className={`g-turn ${turn.role === 'user' ? 'is-user' : ''}`}>
                  {turn.role === 'user' ? (
                    <div className="g-user-msg" style={{ maxWidth: '88%', fontSize: 13.5 }}>
                      {turn.paragraphs.map((p, idx) => (
                        <RichParagraph key={idx} text={p} />
                      ))}
                    </div>
                  ) : (
                    <div className="g-assistant-prose" style={{ fontSize: 13.8 }}>
                      {turn.paragraphs.map((p, idx) => (
                        <RichParagraph key={idx} text={p} />
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </>
          )}

          {target.kind === 'approval' && activeApproval && (
            <>
              <div>
                <h3 className="g-h2" style={{ fontSize: 15 }}>
                  {activeApproval.title}
                </h3>
                <p className="g-body-copy" style={{ fontSize: 13.2 }}>
                  {activeApproval.summary}
                </p>
              </div>

              <div className="g-kv-strip">
                {activeApproval.metrics.map((m) => (
                  <div key={m.label} className="g-kv-pair">
                    <span className="g-kv-label">{m.label}</span>
                    <span className={`g-kv-val${m.accent ? ' is-accent' : ''}`}>{m.value}</span>
                  </div>
                ))}
              </div>

              {activeApproval.trialHours && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 11.8,
                      color: 'var(--g-ink-2)',
                    }}
                  >
                    <span>{locale === 'en' ? 'Observation window' : '隔离试运行观察进度'}</span>
                    <span className="g-num">
                      {activeApproval.trialHours.current} / {activeApproval.trialHours.total} h
                    </span>
                  </div>
                  <Progress
                    aria-label={locale === 'en' ? 'Trial observation progress' : '试运行观察进度'}
                    value={activeApproval.trialHours.current}
                    max={activeApproval.trialHours.total}
                  />
                </div>
              )}

              <DiffBlock
                filename={activeApproval.targetFile}
                lang={activeApproval.diffLang}
                lines={activeApproval.diffLines}
                locale={locale}
              />

              <div
                style={{
                  fontFamily: 'var(--g-font-mono)',
                  fontSize: 11,
                  color: 'var(--g-ink-3)',
                }}
              >
                SHA-256 {activeApproval.hash.slice(0, 16)}
              </div>
            </>
          )}

          {target.kind === 'space' && activeSpace && (
            <>
              <p className="g-body-copy" style={{ fontSize: 13.2 }}>
                {activeSpace.subtitle}
              </p>

              <div className="g-brief-box" style={{ fontSize: 13.2, cursor: 'default' }}>
                {activeSpace.brief}
              </div>

              <div>
                <div
                  style={{
                    fontSize: 11.5,
                    fontWeight: 600,
                    color: 'var(--g-ink-3)',
                    marginBottom: 6,
                  }}
                >
                  {locale === 'en' ? 'Checklist' : '推进清单'}
                </div>
                {activeSpace.checklist.map((item) => (
                  <label
                    key={item.id}
                    className="g-check-item"
                    data-done={item.done ? 'true' : 'false'}
                  >
                    <Checkbox
                      checked={item.done}
                      onCheckedChange={() => props.onToggleChecklist(activeSpace.id, item.id)}
                    />
                    <span>{item.text}</span>
                  </label>
                ))}
              </div>
            </>
          )}
        </div>

        {/* FOOTER */}
        {target.kind === 'branch' && activeBranch && (
          <div className="g-inspector-foot">
            <div className="g-inspector-input-row">
              <textarea
                className="g-composer-input"
                rows={1}
                style={{ fontSize: 13.2, padding: '4px 0' }}
                disabled={activeBranch.status === 'distilled'}
                value={branchDraft}
                onChange={(e) => setBranchDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    submitBranch();
                  }
                }}
                placeholder={
                  activeBranch.status === 'distilled'
                    ? locale === 'en'
                      ? 'This branch has been distilled'
                      : '该旁聊已沉淀归档'
                    : locale === 'en'
                      ? 'Explore in this branch...'
                      : '在旁聊里继续讨论，不打扰主线...'
                }
              />
              <button
                type="button"
                aria-label={locale === 'en' ? 'Send branch reply' : '发送旁聊消息'}
                disabled={!branchDraft.trim() || activeBranch.status === 'distilled'}
                onClick={submitBranch}
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: '50%',
                  border: 0,
                  background: branchDraft.trim() ? 'var(--g-ink)' : 'var(--g-well)',
                  color: branchDraft.trim() ? 'var(--g-surface-solid)' : 'var(--g-ink-3)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: branchDraft.trim() ? 'pointer' : 'default',
                  flexShrink: 0,
                }}
              >
                <ArrowUp size={14} strokeWidth={2} />
              </button>
            </div>
          </div>
        )}

        {target.kind === 'approval' && activeApproval && (
          <div className="g-inspector-foot">
            {activeApproval.status === 'pending' ? (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 11.5, color: 'var(--g-ink-3)' }}>
                  {locale === 'en' ? 'Snapshot saved automatically' : '自动保留快照可回退'}
                </span>
                <div style={{ display: 'flex', gap: 8 }}>
                  <Button
                    size="sm"
                    variant="glass"
                    onClick={() => props.onDecideApproval(activeApproval.id, 'deferred')}
                  >
                    {locale === 'en' ? 'Defer' : '暂缓'}
                  </Button>
                  <Button
                    size="sm"
                    variant="filled"
                    onClick={() => props.onDecideApproval(activeApproval.id, 'approved')}
                  >
                    {activeApproval.kind === 'code'
                      ? locale === 'en'
                        ? 'Promote'
                        : '提前转正'
                      : locale === 'en'
                        ? 'Approve'
                        : '批准写入'}
                  </Button>
                </div>
              </div>
            ) : (
              <div style={{ fontSize: 12.5, color: 'var(--g-accent-ink)', fontWeight: 550 }}>
                {activeApproval.status === 'approved'
                  ? locale === 'en'
                    ? 'Approved and written with local snapshot.'
                    : '已批准写入并留存本地快照。'
                  : locale === 'en'
                    ? 'Deferred — no changes applied.'
                    : '已暂缓，未改动任何文件。'}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}

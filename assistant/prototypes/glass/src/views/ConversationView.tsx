import React, { useEffect, useRef, useState } from 'react';
import { Glass, ScrollArea } from 'glisse';
import {
  ArrowUp,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  FolderKanban,
  GitBranch,
  X,
} from 'lucide-react';
import type {
  ApprovalRecord,
  ArtifactLink,
  ChatTurn,
  Locale,
  SideBranch,
  SpaceRecord,
  StarterPrompt,
  ThreadRecord,
} from '../data';
import { CompanionInspector, type InspectorTarget } from '../components/CompanionInspector';
import { RichParagraph } from '../components/RichText';

export interface ConversationViewProps {
  locale: Locale;
  thread: ThreadRecord;
  threadBranches: SideBranch[];
  approvals: ApprovalRecord[];
  spaces: SpaceRecord[];
  starters: StarterPrompt[];
  inspector: InspectorTarget | null;
  branchDraftOpen: boolean;
  onOpenInspector: (target: InspectorTarget | null) => void;
  onToggleBranchDraft: (open: boolean) => void;
  onSendMain: (content: string) => void;
  onCreateBranch: (topic: string, anchor?: ChatTurn) => void;
  onSendBranchMessage: (branchId: string, content: string) => void;
  onDistillBranch: (branchId: string, summary: string, spaceId: string | null) => void;
  onDecideApproval: (approvalId: string, decision: 'approved' | 'deferred') => void;
  onToggleChecklist: (spaceId: string, itemId: string) => void;
}

function artifactIcon(kind: ArtifactLink['kind']) {
  if (kind === 'approval') return <FileCode2 size={14} strokeWidth={1.7} />;
  if (kind === 'branch') return <GitBranch size={14} strokeWidth={1.7} />;
  return <FolderKanban size={14} strokeWidth={1.7} />;
}

function starterIcon(kind: StarterPrompt['kind']) {
  if (kind === 'approval') return <FileCode2 size={14} strokeWidth={1.7} />;
  if (kind === 'branch') return <GitBranch size={14} strokeWidth={1.7} />;
  if (kind === 'reading') return <BookOpen size={14} strokeWidth={1.7} />;
  return <FolderKanban size={14} strokeWidth={1.7} />;
}

function greetingForNow(locale: Locale): string {
  const h = new Date().getHours();
  if (locale === 'en') {
    if (h < 12) return 'Good morning';
    if (h < 18) return 'Good afternoon';
    return 'Good evening';
  }
  if (h < 12) return '早上好';
  if (h < 18) return '午后好';
  return '晚上好';
}

export function ConversationView(props: ConversationViewProps) {
  const { locale, thread, inspector } = props;
  const [draft, setDraft] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [openDistills, setOpenDistills] = useState<Record<string, boolean>>({});
  const [branchTopic, setBranchTopic] = useState('');
  const [pendingAnchor, setPendingAnchor] = useState<ChatTurn | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 136)}px`;
  }, [draft]);

  const anchoredTurnId =
    inspector?.kind === 'branch'
      ? props.threadBranches.find((b) => b.id === inspector.id)?.anchorTurnId
      : undefined;

  const submitMain = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    setDraft('');
    props.onSendMain(trimmed);
  };

  const openBranchForTurn = (turn?: ChatTurn) => {
    setPendingAnchor(turn || null);
    if (turn) {
      const clean = turn.paragraphs.join(' ').replace(/[*`]/g, '').trim();
      setBranchTopic(clean.slice(0, locale === 'en' ? 28 : 14));
    } else {
      setBranchTopic('');
    }
    props.onToggleBranchDraft(true);
  };

  const confirmBranch = () => {
    const topic =
      branchTopic.trim() || (locale === 'en' ? 'Exploratory branch' : '临时旁聊');
    props.onCreateBranch(topic, pendingAnchor || undefined);
    setBranchTopic('');
    setPendingAnchor(null);
    props.onToggleBranchDraft(false);
  };

  const handleCopyTurn = (turn: ChatTurn) => {
    try {
      navigator.clipboard?.writeText(turn.paragraphs.join('\n\n'));
    } catch {
      // ignore
    }
    setCopiedId(turn.id);
    window.setTimeout(() => setCopiedId((cur) => (cur === turn.id ? null : cur)), 1400);
  };

  const isEmpty = thread.turns.length === 0;

  return (
    <div className="g-workspace-split">
      <div className="g-primary-pane">
        {isEmpty ? (
          <div className="g-empty-stage">
            <div className="g-empty-head">
              <h1 className="g-empty-greeting">{greetingForNow(locale)}</h1>
              <p className="g-empty-sub">
                {locale === 'en'
                  ? 'Start a thread, or pick up where your spaces and pending reviews left off.'
                  : '从任意想法开始，或直接接上你的空间与待确认变更。'}
              </p>
            </div>

            <div className="g-starter-grid">
              {props.starters.map((st) => (
                <button
                  key={st.id}
                  type="button"
                  className="g-starter-card"
                  onClick={() => props.onSendMain(st.prompt)}
                >
                  <span className="g-artifact-ico">{starterIcon(st.kind)}</span>
                  <span className="g-artifact-text">
                    <span className="g-artifact-title">{st.title}</span>
                    <span className="g-artifact-meta">{st.meta}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <ScrollArea bar={64} foot={92} className="g-scroll-root">
            <div className="g-chat-column">
              {thread.turns.map((turn) => {
                if (turn.role === 'distill' && turn.distill) {
                  const open = Boolean(openDistills[turn.id]);
                  const d = turn.distill;
                  return (
                    <React.Fragment key={turn.id}>
                      <div className="g-time-break g-num">{turn.time}</div>
                      <div
                        className="g-distill-card"
                        role="button"
                        tabIndex={0}
                        onClick={() =>
                          setOpenDistills((prev) => ({ ...prev, [turn.id]: !prev[turn.id] }))
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setOpenDistills((prev) => ({ ...prev, [turn.id]: !prev[turn.id] }));
                          }
                        }}
                      >
                        <div className="g-distill-top">
                          <div className="g-distill-left">
                            {open ? (
                              <ChevronDown size={13} strokeWidth={1.7} />
                            ) : (
                              <ChevronRight size={13} strokeWidth={1.7} />
                            )}
                            <span>{locale === 'en' ? 'Distilled' : '旁聊沉淀'}</span>
                            <span className="g-distill-topic">{d.topic}</span>
                            {d.spaceTitle && (
                              <span className="g-distill-space">{d.spaceTitle}</span>
                            )}
                          </div>
                          <button
                            type="button"
                            className="g-micro-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              props.onOpenInspector({ kind: 'branch', id: d.branchId });
                            }}
                          >
                            {locale === 'en' ? 'Open branch' : '查看旁聊'}
                          </button>
                        </div>
                        {open && <div className="g-distill-body">{d.summary}</div>}
                      </div>
                    </React.Fragment>
                  );
                }

                const isUser = turn.role === 'user';
                const isAnchored = anchoredTurnId === turn.id;
                const isDimmed = Boolean(anchoredTurnId && !isAnchored);

                return (
                  <div
                    key={turn.id}
                    className={`g-turn${isUser ? ' is-user' : ''}${isAnchored ? ' is-anchored' : ''}${isDimmed ? ' is-dimmed' : ''}`}
                  >
                    {isUser ? (
                      <div className="g-user-msg">
                        {turn.paragraphs.map((p, idx) => (
                          <RichParagraph key={idx} text={p} />
                        ))}
                      </div>
                    ) : (
                      <div className="g-assistant-prose">
                        {turn.paragraphs.map((p, idx) => (
                          <RichParagraph key={idx} text={p} />
                        ))}
                      </div>
                    )}

                    {turn.artifacts && turn.artifacts.length > 0 && (
                      <div className="g-artifact-list">
                        {turn.artifacts.map((art) => {
                          const isOpen =
                            inspector?.kind === art.kind && inspector.id === art.targetId;
                          return (
                            <button
                              key={`${art.kind}-${art.targetId}`}
                              type="button"
                              className="g-artifact-chip"
                              data-open={isOpen ? 'true' : 'false'}
                              onClick={() =>
                                props.onOpenInspector(
                                  isOpen ? null : { kind: art.kind, id: art.targetId }
                                )
                              }
                            >
                              <span className="g-artifact-ico">{artifactIcon(art.kind)}</span>
                              <span className="g-artifact-text">
                                <span className="g-artifact-title">{art.title}</span>
                                <span className="g-artifact-meta">{art.meta}</span>
                              </span>
                              <span className="g-artifact-cta">{art.cta}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    <div className="g-turn-foot">
                      <span className="g-turn-time g-num">{turn.time}</span>
                      <button
                        type="button"
                        className="g-micro-btn"
                        onClick={() => handleCopyTurn(turn)}
                      >
                        {copiedId === turn.id ? (
                          <Check size={12} strokeWidth={1.8} />
                        ) : (
                          <Copy size={12} strokeWidth={1.6} />
                        )}
                        <span>
                          {copiedId === turn.id
                            ? locale === 'en'
                              ? 'Copied'
                              : '已复制'
                            : locale === 'en'
                              ? 'Copy'
                              : '复制'}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="g-micro-btn"
                        data-active={isAnchored ? 'true' : 'false'}
                        onClick={() => openBranchForTurn(turn)}
                      >
                        <GitBranch size={12} strokeWidth={1.6} />
                        <span>
                          {isAnchored
                            ? locale === 'en'
                              ? 'Branch linked'
                              : '旁聊已锚定'
                            : locale === 'en'
                              ? 'Branch'
                              : '拉出旁聊'}
                        </span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </ScrollArea>
        )}

        {/* Bespoke Single-Surface Floating Liquid Glass Composer */}
        <div className="g-composer-overlay">
          <div className="g-composer-shell">
            {props.branchDraftOpen && (
              <Glass variant="regular" className="g-branch-bar">
                <div className="g-inspector-title-row">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 560 }}>
                    <GitBranch size={13} strokeWidth={1.7} style={{ color: 'var(--g-accent-ink)' }} />
                    <span>{locale === 'en' ? 'Open parallel branch' : '开启平行旁聊'}</span>
                  </div>
                  <button
                    type="button"
                    className="g-micro-btn"
                    aria-label={locale === 'en' ? 'Cancel' : '取消'}
                    onClick={() => {
                      props.onToggleBranchDraft(false);
                      setPendingAnchor(null);
                    }}
                  >
                    <X size={13} strokeWidth={1.7} />
                  </button>
                </div>
                {pendingAnchor && (
                  <div className="g-branch-quote">{pendingAnchor.paragraphs.join(' ')}</div>
                )}
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input
                    type="text"
                    className="g-composer-input"
                    style={{
                      padding: '6px 10px',
                      borderRadius: 10,
                      background: 'var(--g-surface-solid)',
                      border: '1px solid var(--g-hairline)',
                      fontSize: 13,
                    }}
                    value={branchTopic}
                    onChange={(e) => setBranchTopic(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        confirmBranch();
                      } else if (e.key === 'Escape') {
                        props.onToggleBranchDraft(false);
                      }
                    }}
                    placeholder={locale === 'en' ? 'Topic for this branch...' : '输入旁聊议题...'}
                  />
                  <button
                    type="button"
                    onClick={confirmBranch}
                    style={{
                      height: 31,
                      padding: '0 13px',
                      borderRadius: 9,
                      border: 0,
                      background: 'var(--g-ink)',
                      color: 'var(--g-surface-solid)',
                      fontSize: 12.5,
                      fontWeight: 540,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {locale === 'en' ? 'Start' : '开始'}
                  </button>
                </div>
              </Glass>
            )}

            <Glass variant="regular" className="g-composer-glass">
              <button
                type="button"
                className="g-micro-btn"
                style={{ width: 30, height: 30, padding: 0, justifyContent: 'center', borderRadius: 999 }}
                title={locale === 'en' ? 'Open parallel branch' : '开启平行旁聊'}
                aria-label={locale === 'en' ? 'Open parallel branch' : '开启平行旁聊'}
                onClick={() => openBranchForTurn()}
              >
                <GitBranch size={15} strokeWidth={1.65} />
              </button>

              <textarea
                ref={textareaRef}
                className="g-composer-input"
                rows={1}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    submitMain();
                  }
                }}
                placeholder={
                  locale === 'en'
                    ? 'Ask anything, or branch a thought...'
                    : '说点什么，或从任意消息拉出旁聊...'
                }
              />

              <div className="g-composer-meta">
                <span className="g-model-tag">gpt-5.4</span>
                <button
                  type="button"
                  aria-label={locale === 'en' ? 'Send message' : '发送消息'}
                  disabled={!draft.trim()}
                  onClick={submitMain}
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: '50%',
                    border: 0,
                    background: draft.trim() ? 'var(--g-ink)' : 'var(--g-well)',
                    color: draft.trim() ? 'var(--g-surface-solid)' : 'var(--g-ink-3)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: draft.trim() ? 'pointer' : 'default',
                    transition: 'background 150ms ease, transform 140ms ease',
                  }}
                >
                  <ArrowUp size={15} strokeWidth={2} />
                </button>
              </div>
            </Glass>
          </div>
        </div>
      </div>

      {inspector && (
        <CompanionInspector
          locale={locale}
          target={inspector}
          threadBranches={props.threadBranches}
          approvals={props.approvals}
          spaces={props.spaces}
          onSwitchTarget={props.onOpenInspector}
          onClose={() => props.onOpenInspector(null)}
          onCreateBranch={() => openBranchForTurn()}
          onSendBranchMessage={props.onSendBranchMessage}
          onDistillBranch={props.onDistillBranch}
          onDecideApproval={props.onDecideApproval}
          onToggleChecklist={props.onToggleChecklist}
        />
      )}
    </div>
  );
}

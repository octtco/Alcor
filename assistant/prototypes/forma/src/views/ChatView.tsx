import React, { useState, type CSSProperties } from 'react';
import {
  ChatComposer,
  ChatComposerDrawer,
  ChatLayout,
  ChatMessage,
  ChatMessageBubble,
  ChatMessageList,
  ChatMessageMetadata,
  ChatSystemMessage,
  ChatToolCalls,
} from '@astryxdesign/core/Chat';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { HStack } from '@astryxdesign/core/HStack';
import { Markdown } from '@astryxdesign/core/Markdown';
import { ResizeHandle, useResizable } from '@astryxdesign/core/Resizable';
import { Selector } from '@astryxdesign/core/Selector';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VStack } from '@astryxdesign/core/VStack';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  GitBranch,
  PanelLeft,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { timeGreeting, type MockBranch, type MockMessage, type MockSpace } from '../data';

export interface ChatViewProps {
  navCollapsed: boolean;
  onExpandNav: () => void;
  threadTitle: string;
  messages: MockMessage[];
  streaming: boolean;
  onSend: (content: string) => void;
  onStop: () => void;
  onOpenCommand: () => void;
  onOpenSettings: () => void;
  modelSummary: string;

  // Parallel side-chat track
  activeBranch: MockBranch | null;
  branchStreaming: boolean;
  spaces: MockSpace[];
  onCreateBranch: (topic: string, anchorMsg?: MockMessage) => void;
  onSelectBranchById: (branchId: string) => void;
  onCloseBranch: () => void;
  onSendBranchMessage: (content: string) => void;
  onDistillBranch: (payload: { summary: string; toMemory: boolean; spaceId: string | null }) => void;
}

const DAILY_HINTS = [
  '理一下这周剩下的两件事',
  '复查昨天那组检索实验结果',
  '把刚想到的点子记下来',
];

function DistilledBookmark({
  msg,
  onOpenBranch,
}: {
  msg: MockMessage;
  onOpenBranch?: (branchId: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="fa-distilled-wrap">
      <ChatSystemMessage variant="divider">
        <span className="fa-num">{msg.createdAt}</span>
      </ChatSystemMessage>
      <div
        className="fa-distilled-node"
        role="button"
        tabIndex={0}
        onClick={() => setExpanded((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setExpanded((v) => !v);
          }
        }}
      >
        <div className="fa-distilled-head">
          {expanded ? (
            <ChevronDown size={13} strokeWidth={1.5} />
          ) : (
            <ChevronRight size={13} strokeWidth={1.5} />
          )}
          <span>支线沉淀</span>
          <strong>{msg.distillMeta?.topic || '平行讨论'}</strong>
          {msg.distillMeta?.spaceTitle && (
            <span style={{ opacity: 0.6 }}>· {msg.distillMeta.spaceTitle}</span>
          )}
          {msg.distillMeta?.branchId && onOpenBranch && (
            <button
              type="button"
              className="fa-micro-btn"
              style={{ marginLeft: 'auto' }}
              onClick={(e) => {
                e.stopPropagation();
                onOpenBranch(msg.distillMeta!.branchId);
              }}
            >
              打开支线
            </button>
          )}
        </div>
        <div className="fa-distilled-expand" data-open={expanded ? 'true' : 'false'}>
          <div>
            <div className="fa-distilled-body">{msg.content}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function ChatView(props: ChatViewProps) {
  const [draft, setDraft] = useState('');
  const [sideDraft, setSideDraft] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [pendingAnchor, setPendingAnchor] = useState<MockMessage | null>(null);
  const [branchTopicDraft, setBranchTopicDraft] = useState('');
  const [composerBranchMode, setComposerBranchMode] = useState(false);

  const [distillSummary, setDistillSummary] = useState('');
  const [distillToMemory, setDistillToMemory] = useState(true);
  const [distillSpaceId, setDistillSpaceId] = useState('');

  const sideResize = useResizable({
    defaultSize: 380,
    minSize: 316,
    maxSize: 520,
    edge: 'start',
  });

  const startBranchDrawer = (msg?: MockMessage) => {
    setPendingAnchor(msg ?? null);
    setBranchTopicDraft(
      msg?.content ? msg.content.replace(/\s+/g, ' ').trim().slice(0, 20) : ''
    );
    setComposerBranchMode(true);
  };

  const confirmBranchDrawer = () => {
    const topic = branchTopicDraft.trim() || '支线讨论';
    props.onCreateBranch(topic, pendingAnchor ?? undefined);
    setComposerBranchMode(false);
    setPendingAnchor(null);
    setBranchTopicDraft('');
  };

  const handleCopy = (msg: MockMessage) => {
    navigator.clipboard?.writeText(msg.content).catch(() => {});
    setCopiedId(msg.id);
    setTimeout(() => setCopiedId((cur) => (cur === msg.id ? null : cur)), 1400);
  };

  const composerElement = (
    <ChatComposer
      className="fa-composer-card"
      value={draft}
      onChange={setDraft}
      onSubmit={(val) => {
        const trimmed = val.trim();
        if (!trimmed || props.streaming) return;
        setDraft('');
        props.onSend(trimmed);
      }}
      onStop={props.onStop}
      isStopShown={props.streaming}
      isDisabled={props.streaming}
      placeholder="说点什么…"
      drawer={
        composerBranchMode ? (
          <ChatComposerDrawer label="新建支线">
            <div className="fa-branch-drawer">
              <HStack justify="between" align="center">
                <HStack gap={1.5} align="center">
                  <GitBranch size={13} strokeWidth={1.5} style={{ color: 'var(--fa-accent)' }} />
                  <Text size="xsm" weight="medium">
                    拉出平行支线
                  </Text>
                </HStack>
                <Button
                  label="取消"
                  variant="ghost"
                  size="sm"
                  isIconOnly
                  icon={<X size={13} strokeWidth={1.5} />}
                  onClick={() => {
                    setComposerBranchMode(false);
                    setPendingAnchor(null);
                  }}
                />
              </HStack>
              {pendingAnchor && <div className="fa-branch-quote">{pendingAnchor.content}</div>}
              <HStack gap={2} align="center">
                <div style={{ flex: 1 }}>
                  <TextInput
                    label="支线主题"
                    isLabelHidden
                    size="sm"
                    value={branchTopicDraft}
                    onChange={setBranchTopicDraft}
                    placeholder="输入简短主题…"
                    onKeyDown={(e: any) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        confirmBranchDrawer();
                      } else if (e.key === 'Escape') {
                        setComposerBranchMode(false);
                      }
                    }}
                  />
                </div>
                <Button
                  label="开启"
                  variant="primary"
                  size="sm"
                  className="fa-keycap-primary"
                  onClick={confirmBranchDrawer}
                />
              </HStack>
            </div>
          </ChatComposerDrawer>
        ) : undefined
      }
      footerActions={
        <HStack gap={1} align="center">
          <button type="button" className="fa-composer-cue" onClick={() => startBranchDrawer()}>
            <GitBranch size={13} strokeWidth={1.45} />
            <span>支线</span>
          </button>
          <button type="button" className="fa-composer-cue" onClick={props.onOpenSettings}>
            <SlidersHorizontal size={12} strokeWidth={1.45} />
            <span>{props.modelSummary}</span>
          </button>
        </HStack>
      }
    />
  );

  // Unbroken left reading spine — NO avatar icon repeated next to every reply
  const renderMessages = (list: MockMessage[], isMain: boolean) =>
    list.map((msg) => {
      if (msg.role === 'system_distill') {
        return (
          <DistilledBookmark
            key={msg.id}
            msg={msg}
            onOpenBranch={isMain ? props.onSelectBranchById : undefined}
          />
        );
      }

      const isUser = msg.role === 'user';
      const isAnchored =
        isMain && Boolean(props.activeBranch && props.activeBranch.anchorMessageId === msg.id);

      return (
        <div
          key={msg.id}
          className="fa-msg-wrap"
          data-anchored={isAnchored ? 'true' : 'false'}
        >
          <ChatMessage
            sender={isUser ? 'user' : 'assistant'}
            avatar={null}
            name={null}
            metadata={
              <ChatMessageMetadata
                timestamp={
                  <span className="fa-msg-actions">
                    <span className="fa-num" style={{ paddingRight: 4 }}>
                      {msg.createdAt}
                    </span>
                    <button
                      type="button"
                      className="fa-micro-btn"
                      onClick={() => handleCopy(msg)}
                    >
                      {copiedId === msg.id ? (
                        <Check size={12} strokeWidth={1.6} />
                      ) : (
                        <Copy size={12} strokeWidth={1.4} />
                      )}
                      {copiedId === msg.id ? '已复制' : '复制'}
                    </button>
                    {isMain && !msg.streaming && (
                      <button
                        type="button"
                        className="fa-micro-btn"
                        data-active={isAnchored ? 'true' : 'false'}
                        onClick={() => startBranchDrawer(msg)}
                      >
                        <GitBranch size={12} strokeWidth={1.4} />
                        {isAnchored ? '支线已连接' : '拉出支线'}
                      </button>
                    )}
                  </span>
                }
              />
            }
          >
            {msg.toolCalls && (
              <ChatToolCalls
                calls={msg.toolCalls.items}
                label={msg.toolCalls.label}
                defaultIsExpanded={false}
              />
            )}

            <ChatMessageBubble
              variant={isUser ? 'filled' : 'ghost'}
              width={isUser ? undefined : '100%'}
              className={isUser ? 'fa-user-bubble' : 'fa-assistant-prose'}
            >
              <Markdown isStreaming={Boolean(msg.streaming)}>
                {msg.content || (msg.streaming ? '…' : '')}
              </Markdown>
            </ChatMessageBubble>
          </ChatMessage>
        </div>
      );
    });

  const sideStyle: CSSProperties = { width: sideResize.size };
  const spaceOptions = [
    { value: '', label: '不关联空间' },
    ...props.spaces
      .filter((s) => s.owner === 'user')
      .map((s) => ({ value: s.id, label: s.title })),
  ];

  const isEmpty = props.messages.length === 0;

  return (
    <div className="fa-stage-shell" data-nav-collapsed={props.navCollapsed ? 'true' : 'false'}>
      <section className="fa-plane">
        <header className="fa-top-bar">
          <div className="fa-crumb">
            {props.navCollapsed && (
              <button
                type="button"
                className="fa-icon-btn"
                title="展开侧栏"
                aria-label="展开侧栏"
                onClick={props.onExpandNav}
              >
                <PanelLeft size={15} strokeWidth={1.45} />
              </button>
            )}
            <span>{props.threadTitle}</span>
            {props.activeBranch && (
              <>
                <span className="fa-crumb-sep">/</span>
                <span style={{ color: 'var(--fa-accent-strong)' }}>
                  {props.activeBranch.topic}
                </span>
              </>
            )}
          </div>
          <HStack gap={0.5} align="center">
            <button
              type="button"
              className="fa-icon-btn"
              title="快速跳转 ⌘K"
              aria-label="快速跳转"
              onClick={props.onOpenCommand}
            >
              <Search size={14} strokeWidth={1.45} />
            </button>
            <button
              type="button"
              className="fa-icon-btn"
              title="拉出平行支线"
              aria-label="拉出平行支线"
              onClick={() => startBranchDrawer()}
            >
              <GitBranch size={14} strokeWidth={1.45} />
            </button>
          </HStack>
        </header>

        {/* Gravity-centered empty state (Greeting + Composer unified as one calm center) */}
        {isEmpty ? (
          <div className="fa-empty-stage">
            <div className="fa-empty-inner">
              <h1 className="fa-empty-greeting">{timeGreeting()}</h1>
              {composerElement}
              <div className="fa-empty-hints">
                {DAILY_HINTS.map((hint) => (
                  <button
                    key={hint}
                    type="button"
                    className="fa-hint-link"
                    onClick={() => props.onSend(hint)}
                  >
                    {hint}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="fa-chat-body">
            <ChatLayout
              density="balanced"
              composer={<div className="fa-composer-shell">{composerElement}</div>}
            >
              <div
                className="fa-col-main"
                data-branch-open={
                  props.activeBranch && props.activeBranch.anchorMessageId ? 'true' : 'false'
                }
              >
                <ChatMessageList align="top" isStreaming={props.streaming}>
                  {renderMessages(props.messages, true)}
                </ChatMessageList>
              </div>
            </ChatLayout>
          </div>
        )}
      </section>

      {props.activeBranch && (
        <>
          <ResizeHandle {...sideResize.handleProps} aria-label="调整支线宽度" />
          <aside className="fa-plane-side" style={sideStyle} aria-label="平行支线面板">
            <div className="fa-side-head">
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="fa-side-kicker">
                  支线 · {props.activeBranch.status === 'distilled' ? '已沉淀' : '进行中'}
                </div>
                <div className="fa-side-title">{props.activeBranch.topic}</div>
                {props.activeBranch.anchorExcerpt && (
                  <div className="fa-side-anchor">{props.activeBranch.anchorExcerpt}</div>
                )}
              </div>
              <button
                type="button"
                className="fa-icon-btn"
                title="收起支线"
                aria-label="收起支线"
                onClick={props.onCloseBranch}
              >
                <X size={14} strokeWidth={1.5} />
              </button>
            </div>

            <div className="fa-chat-body">
              <ChatLayout
                density="compact"
                emptyState={
                  <div className="fa-empty-stage" style={{ paddingBottom: '6vh' }}>
                    <Text size="sm" color="secondary" align="center">
                      这里的讨论独立于主线，聊完可沉淀回去。
                    </Text>
                  </div>
                }
                composer={
                  <ChatComposer
                    density="compact"
                    elevation="none"
                    value={sideDraft}
                    onChange={setSideDraft}
                    onSubmit={(val) => {
                      const trimmed = val.trim();
                      if (!trimmed || props.branchStreaming) return;
                      setSideDraft('');
                      props.onSendBranchMessage(trimmed);
                    }}
                    isDisabled={props.branchStreaming}
                    placeholder="在支线里继续…"
                  />
                }
              >
                {props.activeBranch.messages.length > 0 ? (
                  <ChatMessageList
                    density="compact"
                    align="top"
                    isStreaming={props.branchStreaming}
                  >
                    {renderMessages(props.activeBranch.messages, false)}
                  </ChatMessageList>
                ) : null}
              </ChatLayout>
            </div>

            <div className="fa-side-distill">
              <Collapsible
                defaultIsOpen={false}
                trigger={
                  <Text size="sm" weight="medium">
                    沉淀结论回主线
                  </Text>
                }
              >
                <VStack gap={2} paddingBlockStart={2}>
                  <TextArea
                    label="核心结论"
                    isLabelHidden
                    rows={2}
                    value={distillSummary}
                    onChange={setDistillSummary}
                    placeholder="写一两句结论（留空自动取最新回复）…"
                  />
                  <CheckboxInput
                    label="同步记入长期记忆"
                    size="sm"
                    value={distillToMemory}
                    onChange={setDistillToMemory}
                  />
                  <Selector
                    label="关联空间"
                    isLabelHidden
                    size="sm"
                    value={distillSpaceId || props.activeBranch.spaceId || ''}
                    onChange={(v) => setDistillSpaceId(v ?? '')}
                    options={spaceOptions}
                  />
                  <Button
                    label="确认沉淀"
                    variant="primary"
                    size="sm"
                    className="fa-keycap-primary"
                    onClick={() => {
                      const lastAssist = [...props.activeBranch!.messages]
                        .reverse()
                        .find((m) => m.role === 'assistant');
                      const finalText =
                        distillSummary.trim() ||
                        lastAssist?.content.slice(0, 140) ||
                        `已完成「${props.activeBranch!.topic}」推演。`;
                      props.onDistillBranch({
                        summary: finalText,
                        toMemory: distillToMemory,
                        spaceId: distillSpaceId || props.activeBranch!.spaceId || null,
                      });
                      setDistillSummary('');
                    }}
                  />
                </VStack>
              </Collapsible>
            </div>
          </aside>
        </>
      )}
    </div>
  );
}

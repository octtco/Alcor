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
} from '@astryxdesign/core/Chat';
import { Button } from '@astryxdesign/core/Button';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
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
  Plus,
  Search,
  X,
} from 'lucide-react';
import { DiaDocItem } from '../components/DiaDocStack';
import { FamilyModePill, type TempoMode } from '../components/FamilyModePill';
import {
  EMPTY_STATE_DOCS,
  type MockBranch,
  type MockMessage,
  type MockSpace,
} from '../data';
import {
  EN_EMPTY_STATE_DOCS,
  localizedGreeting,
  UI_STRINGS,
  type Locale,
} from '../i18n';

export interface ChatViewProps {
  shellMode?: 'a' | 'b';
  locale: Locale;
  navCollapsed: boolean;
  onExpandNav: () => void;
  threadTitle: string;
  messages: MockMessage[];
  streaming: boolean;
  tempoMode: TempoMode;
  onTempoChange: (next: TempoMode) => void;
  onSend: (content: string) => void;
  onStop: () => void;
  onOpenCommand: () => void;
  onOpenSettings: () => void;
  modelSummary: string;

  threadBranches?: MockBranch[];
  activeBranch: MockBranch | null;
  branchStreaming: boolean;
  spaces: MockSpace[];
  onCreateBranch: (topic: string, anchorMsg?: MockMessage) => void;
  onSelectBranchById: (branchId: string) => void;
  onCloseBranch: () => void;
  onSendBranchMessage: (content: string) => void;
  onDistillBranch: (payload: {
    summary: string;
    toMemory: boolean;
    spaceId: string | null;
  }) => void;
}

function suggestTopic(msg: MockMessage, locale: Locale): string {
  if (msg.docRefs?.items?.[0]?.title) {
    return msg.docRefs.items[0].title.split('·')[0].trim();
  }
  const stripped = msg.content
    .replace(/^(好，记下了。|明白，|收到，|Noted\.\s*|Got it\.\s*)/i, '')
    .replace(/[*`#\n]/g, ' ')
    .trim();
  return stripped.slice(0, locale === 'en' ? 28 : 14);
}

function InlineDocRef({
  docRefs,
  locale,
}: {
  docRefs: NonNullable<MockMessage['docRefs']>;
  locale: Locale;
}) {
  const [open, setOpen] = useState(false);
  const t = UI_STRINGS[locale].chat;
  return (
    <div className="s-dia-inline-wrap">
      <DiaDocItem
        kind={docRefs.kind}
        count={docRefs.items.length}
        title={docRefs.summary}
        subtitle={open ? t.collapseRef : t.expandRef}
        onClick={() => setOpen((v) => !v)}
      />
      <div className="s-dia-expand" data-open={open ? 'true' : 'false'}>
        <div>
          <div className="s-dia-detail-box">
            {docRefs.items.map((item) => (
              <div key={item.id} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <div className="s-dia-detail-row">
                  <span style={{ fontWeight: 560, color: 'var(--color-text-primary)' }}>
                    {item.title}
                  </span>
                  <span
                    className="s-num"
                    style={{ fontSize: 11.5, color: 'var(--color-text-disabled)', flexShrink: 0 }}
                  >
                    {item.meta}
                  </span>
                </div>
                <div
                  style={{
                    fontSize: 12.5,
                    lineHeight: 1.55,
                    color: 'var(--color-text-secondary)',
                  }}
                >
                  {item.excerpt}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function DistilledCard({
  msg,
  locale,
  onOpenBranch,
}: {
  msg: MockMessage;
  locale: Locale;
  onOpenBranch?: (branchId: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const t = UI_STRINGS[locale].chat;
  return (
    <div>
      <ChatSystemMessage variant="divider">
        <span className="s-num">{msg.createdAt}</span>
      </ChatSystemMessage>
      <div
        className="s-distill-row"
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
        <div className="s-distill-head">
          {expanded ? (
            <ChevronDown size={13} strokeWidth={1.6} style={{ flexShrink: 0 }} />
          ) : (
            <ChevronRight size={13} strokeWidth={1.6} style={{ flexShrink: 0 }} />
          )}
          <span style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>{t.distilledTag}</span>
          <strong>{msg.distillMeta?.topic || t.sideChat}</strong>
          {msg.distillMeta?.spaceTitle && (
            <span
              className="s-ellipsis"
              style={{ color: 'var(--color-text-disabled)' }}
            >
              · {msg.distillMeta.spaceTitle}
            </span>
          )}
          {msg.distillMeta?.branchId && onOpenBranch && (
            <button
              type="button"
              className="s-micro"
              style={{ marginLeft: 'auto', flexShrink: 0 }}
              onClick={(e) => {
                e.stopPropagation();
                onOpenBranch(msg.distillMeta!.branchId);
              }}
            >
              {t.openSide}
            </button>
          )}
        </div>
        <div className="s-dia-expand" data-open={expanded ? 'true' : 'false'}>
          <div>
            <div className="s-distill-body">{msg.content}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function ChatView(props: ChatViewProps) {
  const t = UI_STRINGS[props.locale];
  const emptyDocs = props.locale === 'en' ? EN_EMPTY_STATE_DOCS : EMPTY_STATE_DOCS;

  const [draft, setDraft] = useState('');
  const [branchDraft, setBranchDraft] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [branchDrawerOpen, setBranchDrawerOpen] = useState(false);
  const [branchTopicDraft, setBranchTopicDraft] = useState('');
  const [pendingAnchor, setPendingAnchor] = useState<MockMessage | null>(null);

  const [distillOpen, setDistillOpen] = useState(false);
  const [distillSummary, setDistillSummary] = useState('');
  const [distillToMemory, setDistillToMemory] = useState(true);
  const [distillSpaceId, setDistillSpaceId] = useState<string>('');

  const sideResize = useResizable({
    direction: 'horizontal',
    defaultSize: 396,
    minSize: 330,
    maxSize: 540,
  });

  const handleCopy = (msg: MockMessage) => {
    try {
      navigator.clipboard?.writeText(msg.content);
    } catch {
      // ignore
    }
    setCopiedId(msg.id);
    window.setTimeout(() => setCopiedId((cur) => (cur === msg.id ? null : cur)), 1400);
  };

  const openBranchDrawer = (anchor?: MockMessage) => {
    setPendingAnchor(anchor || null);
    setBranchTopicDraft(anchor ? suggestTopic(anchor, props.locale) : '');
    setBranchDrawerOpen(true);
  };

  const confirmBranchDrawer = () => {
    const topic = branchTopicDraft.trim() || t.chat.defaultBranchTopic;
    props.onCreateBranch(topic, pendingAnchor || undefined);
    setBranchDrawerOpen(false);
    setBranchTopicDraft('');
    setPendingAnchor(null);
  };

  const openDistill = () => {
    if (!props.activeBranch) return;
    const lastAssistant = [...props.activeBranch.messages]
      .reverse()
      .find((m) => m.role === 'assistant');
    setDistillSummary(lastAssistant ? lastAssistant.content.slice(0, 140) : '');
    setDistillSpaceId(props.activeBranch.spaceId || '');
    setDistillToMemory(true);
    setDistillOpen((v) => !v);
  };

  const confirmDistill = () => {
    if (!distillSummary.trim()) return;
    props.onDistillBranch({
      summary: distillSummary.trim(),
      toMemory: distillToMemory,
      spaceId: distillSpaceId || null,
    });
    setDistillOpen(false);
  };

  const composerElement = (
    <ChatComposer
      density="compact"
      className="s-composer"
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
      placeholder={t.chat.placeholder}
      drawer={
        branchDrawerOpen ? (
          <ChatComposerDrawer label={t.chat.newSideChat}>
            <div className="s-branch-drawer">
              <HStack justify="between" align="center">
                <HStack gap={1.5} align="center">
                  <GitBranch
                    size={13}
                    strokeWidth={1.6}
                    style={{ color: 'var(--s-accent)' }}
                  />
                  <Text size="xsm" weight="medium">
                    {t.chat.startSideChat}
                  </Text>
                </HStack>
                <button
                  type="button"
                  className="s-icon-btn"
                  style={{ width: 24, height: 24 }}
                  aria-label={t.chat.cancel}
                  onClick={() => {
                    setBranchDrawerOpen(false);
                    setPendingAnchor(null);
                  }}
                >
                  <X size={13} strokeWidth={1.6} />
                </button>
              </HStack>
              {pendingAnchor && (
                <div className="s-branch-quote">{pendingAnchor.content}</div>
              )}
              <HStack gap={2} align="center">
                <div style={{ flex: 1 }}>
                  <TextInput
                    label={t.chat.sideChat}
                    isLabelHidden
                    size="sm"
                    value={branchTopicDraft}
                    onChange={setBranchTopicDraft}
                    placeholder={t.chat.sideTopicPlaceholder}
                    onKeyDown={(e: React.KeyboardEvent) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        confirmBranchDrawer();
                      } else if (e.key === 'Escape') {
                        setBranchDrawerOpen(false);
                      }
                    }}
                  />
                </div>
                <Button
                  label={t.chat.start}
                  variant="primary"
                  size="sm"
                  onClick={confirmBranchDrawer}
                />
              </HStack>
            </div>
          </ChatComposerDrawer>
        ) : undefined
      }
      footerActions={
        <HStack gap={0.5} align="center">
          <button
            type="button"
            className="s-composer-cue"
            onClick={() => openBranchDrawer()}
          >
            <span>{t.chat.sideChat}</span>
          </button>
          <button
            type="button"
            className="s-composer-cue"
            onClick={props.onOpenSettings}
          >
            <span>{props.modelSummary}</span>
          </button>
        </HStack>
      }
    />
  );

  const renderMessages = (list: MockMessage[], isMain: boolean) =>
    list.map((msg) => {
      if (msg.role === 'system_distill') {
        return (
          <DistilledCard
            key={msg.id}
            msg={msg}
            locale={props.locale}
            onOpenBranch={isMain ? props.onSelectBranchById : undefined}
          />
        );
      }

      const isUser = msg.role === 'user';
      const isAnchored =
        isMain &&
        Boolean(props.activeBranch && props.activeBranch.anchorMessageId === msg.id);

      return (
        <div
          key={msg.id}
          className="s-msg-wrap"
          data-anchored={isAnchored ? 'true' : 'false'}
        >
          <ChatMessage
            sender={isUser ? 'user' : 'assistant'}
            avatar={null}
            name={null}
            metadata={
              <ChatMessageMetadata
                timestamp={
                  <span className="s-msg-actions">
                    <span className="s-num" style={{ paddingRight: 4 }}>
                      {msg.createdAt}
                    </span>
                    <button
                      type="button"
                      className="s-micro"
                      onClick={() => handleCopy(msg)}
                    >
                      {copiedId === msg.id ? (
                        <Check size={12} strokeWidth={1.7} />
                      ) : (
                        <Copy size={12} strokeWidth={1.5} />
                      )}
                      {copiedId === msg.id ? t.chat.copied : t.chat.copy}
                    </button>
                    {isMain && !msg.streaming && (
                      <button
                        type="button"
                        className="s-micro"
                        data-active={isAnchored ? 'true' : 'false'}
                        onClick={() => openBranchDrawer(msg)}
                      >
                        <GitBranch size={12} strokeWidth={1.5} />
                        {isAnchored ? t.chat.sideLinked : t.chat.pullSide}
                      </button>
                    )}
                  </span>
                }
              />
            }
          >
            {msg.docRefs && <InlineDocRef docRefs={msg.docRefs} locale={props.locale} />}

            <ChatMessageBubble
              variant={isUser ? 'filled' : 'ghost'}
              width={isUser ? undefined : '100%'}
              className={isUser ? 's-user-bubble' : 's-prose'}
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
    { value: '', label: t.chat.noSpace },
    ...props.spaces
      .filter((s) => s.owner === 'user')
      .map((s) => ({ value: s.id, label: s.title })),
  ];

  const isEmpty = props.messages.length === 0;
  const shellMode = props.shellMode || 'b';
  const isGalleryShell = shellMode === 'a';
  const threadBranches = props.threadBranches || [];

  return (
    <>
      <section className={isGalleryShell ? 's-canvas-pane' : 's-board'}>
        {!isGalleryShell && (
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
              <span className="s-top-title">{props.threadTitle}</span>
              {props.activeBranch && (
                <>
                  <span style={{ color: 'var(--color-text-disabled)', fontSize: 12 }}>/</span>
                  <span className="s-crumb-branch" title={props.activeBranch.topic}>
                    {props.activeBranch.topic}
                  </span>
                </>
              )}
            </div>

            <HStack gap={1} align="center" style={{ flexShrink: 0 }}>
              <FamilyModePill
                value={props.tempoMode}
                locale={props.locale}
                onChange={props.onTempoChange}
              />
              <button
                type="button"
                className="s-icon-btn"
                title={t.chat.searchTip}
                aria-label={t.chat.searchTip}
                onClick={props.onOpenCommand}
              >
                <Search size={14} strokeWidth={1.6} />
              </button>
              <button
                type="button"
                className="s-icon-btn"
                title={t.chat.branchTip}
                aria-label={t.chat.branchTip}
                onClick={() => openBranchDrawer()}
              >
                <GitBranch size={14} strokeWidth={1.6} />
              </button>
            </HStack>
          </header>
        )}

        {/* Right-edge floating Side-Chat Bookmarks in Gallery Shells (Cosmos A & Dot C) */}
        {isGalleryShell && !isEmpty && !props.activeBranch && (
          <div className="s-bookmark-rail" aria-label={props.locale === 'en' ? 'Side Chats' : '旁聊'}>
            {threadBranches.length > 0 && (
              <div className="s-bookmark-kicker s-num">
                {props.locale === 'en' ? 'Side Chats' : '旁聊'} · {threadBranches.length}
              </div>
            )}
            {threadBranches.map((br) => (
              <button
                key={br.id}
                type="button"
                className="s-bookmark-tab"
                data-distilled={br.status === 'distilled' ? 'true' : 'false'}
                onClick={() => props.onSelectBranchById(br.id)}
              >
                <span className="s-bookmark-bar" />
                <span style={{ minWidth: 0, flex: 1 }}>
                  <span
                    className="s-ellipsis"
                    style={{ display: 'block', fontSize: 12, fontWeight: 540 }}
                  >
                    {br.topic}
                  </span>
                  <span
                    className="s-num"
                    style={{
                      display: 'block',
                      fontSize: 10.5,
                      color: 'var(--color-text-disabled)',
                      marginTop: 1,
                    }}
                  >
                    {br.status === 'distilled'
                      ? t.chat.distilledBadge
                      : props.locale === 'en'
                        ? `${br.messages.length} notes · Active`
                        : `${br.messages.length} 条 · 进行中`}
                  </span>
                </span>
              </button>
            ))}
            <button
              type="button"
              className="s-bookmark-new"
              onClick={() => openBranchDrawer()}
            >
              <Plus size={12} strokeWidth={1.8} />
              <span>{t.chat.newSideChat}</span>
            </button>
          </div>
        )}

        {isEmpty ? (
          <div className="s-empty-center">
            <div className="s-empty-box">
              <h1 className="s-empty-hello">{localizedGreeting(props.locale)}</h1>
              {composerElement}
              <div className="s-dia-grid">
                {emptyDocs.map((doc) => (
                  <DiaDocItem
                    key={doc.id}
                    kind={doc.kind}
                    count={doc.count}
                    title={doc.title}
                    subtitle={doc.subtitle}
                    onClick={() => props.onSend(doc.prompt)}
                  />
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="s-chat-scroll">
            <ChatLayout
              density="compact"
              composer={<div className="s-composer-dock">{composerElement}</div>}
            >
              <div
                className="s-col"
                style={{ paddingBottom: 20 }}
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
          <div className="s-board-gutter">
            <ResizeHandle
              resizable={sideResize}
              isReversed
              isAlwaysVisible={false}
              label={t.chat.sideChat}
            />
          </div>
          <aside
            className={isGalleryShell ? 's-float-side' : 's-board-side'}
            style={sideStyle}
            aria-label={t.chat.sideChat}
          >
            {isGalleryShell && threadBranches.length > 0 && (
              <div className="s-side-tabs">
                {threadBranches.map((br) => (
                  <button
                    key={br.id}
                    type="button"
                    className="s-side-tab-chip"
                    data-active={br.id === props.activeBranch?.id ? 'true' : 'false'}
                    onClick={() => props.onSelectBranchById(br.id)}
                  >
                    <span className="s-ellipsis">{br.topic}</span>
                  </button>
                ))}
                <button
                  type="button"
                  className="s-side-tab-chip"
                  title={t.chat.newSideChat}
                  aria-label={t.chat.newSideChat}
                  onClick={() => openBranchDrawer()}
                >
                  <Plus size={11.5} strokeWidth={1.8} />
                </button>
              </div>
            )}
            <div className="s-side-head">
              <div style={{ minWidth: 0, flex: 1 }}>
                <HStack gap={1.5} align="center">
                  <GitBranch
                    size={13}
                    strokeWidth={1.65}
                    style={{ color: 'var(--s-accent)', flexShrink: 0 }}
                  />
                  <span
                    className="s-ellipsis"
                    style={{
                      fontFamily: 'var(--font-family-heading)',
                      fontSize: 13.5,
                      fontWeight: 600,
                      color: 'var(--color-text-primary)',
                    }}
                  >
                    {props.activeBranch.topic}
                  </span>
                  {props.activeBranch.status === 'distilled' && (
                    <span className="s-kicker" style={{ color: 'var(--s-accent-strong)' }}>
                      · {t.chat.distilledBadge}
                    </span>
                  )}
                </HStack>
                {props.activeBranch.anchorExcerpt && (
                  <div className="s-side-anchor">
                    <span>{props.activeBranch.anchorExcerpt}</span>
                  </div>
                )}
              </div>

              <HStack gap={1} align="center" style={{ flexShrink: 0 }}>
                {props.activeBranch.status === 'active' && (
                  <Button
                    label={distillOpen ? t.chat.collapse : t.chat.distill}
                    size="sm"
                    variant={distillOpen ? 'secondary' : 'primary'}
                    onClick={openDistill}
                  />
                )}
                <button
                  type="button"
                  className="s-icon-btn"
                  title={t.chat.closeSide}
                  aria-label={t.chat.closeSide}
                  onClick={() => {
                    setDistillOpen(false);
                    props.onCloseBranch();
                  }}
                >
                  <X size={14} strokeWidth={1.6} />
                </button>
              </HStack>
            </div>

            {distillOpen && props.activeBranch.status === 'active' && (
              <div className="s-side-distill">
                <VStack gap={2}>
                  <Text size="xsm" weight="medium" color="secondary">
                    {t.chat.distillHeading}
                  </Text>
                  <TextArea
                    label={t.chat.distill}
                    isLabelHidden
                    value={distillSummary}
                    onChange={setDistillSummary}
                    rows={3}
                    placeholder={t.chat.distillPlaceholder}
                  />
                  <Selector
                    label={t.spaces.title}
                    isLabelHidden
                    size="sm"
                    options={spaceOptions}
                    value={distillSpaceId}
                    onChange={(v) => setDistillSpaceId(v ?? '')}
                  />
                  <HStack justify="between" align="center">
                    <CheckboxInput
                      label={t.chat.saveMemory}
                      size="sm"
                      value={distillToMemory}
                      onChange={setDistillToMemory}
                    />
                    <Button
                      label={t.chat.confirmDistill}
                      size="sm"
                      variant="primary"
                      onClick={confirmDistill}
                    />
                  </HStack>
                </VStack>
              </div>
            )}

            <div className="s-side-body">
              <ChatLayout
                density="compact"
                composer={
                  <div className="s-composer-dock is-side">
                    <ChatComposer
                      density="compact"
                      className="s-composer"
                      value={branchDraft}
                      onChange={setBranchDraft}
                      onSubmit={(val) => {
                        const trimmed = val.trim();
                        if (!trimmed || props.branchStreaming) return;
                        setBranchDraft('');
                        props.onSendBranchMessage(trimmed);
                      }}
                      isDisabled={
                        props.branchStreaming ||
                        props.activeBranch.status === 'distilled'
                      }
                      placeholder={
                        props.activeBranch.status === 'distilled'
                          ? t.chat.sidePlaceholderDone
                          : t.chat.sidePlaceholderActive
                      }
                    />
                  </div>
                }
              >
                <div style={{ padding: '0 10px 20px' }}>
                  <ChatMessageList align="top" isStreaming={props.branchStreaming}>
                    {renderMessages(props.activeBranch.messages, false)}
                  </ChatMessageList>
                </div>
              </ChatLayout>
            </div>
          </aside>
        </>
      )}
    </>
  );
}

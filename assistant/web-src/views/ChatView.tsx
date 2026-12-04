/* eslint-disable @typescript-eslint/no-explicit-any */
import { useState, type CSSProperties } from 'react';
import {
  ChatComposer,
  ChatLayout,
  ChatMessage,
  ChatMessageBubble,
  ChatMessageList,
  ChatMessageMetadata,
  ChatToolCalls,
  type ChatToolCallItem,
} from '@astryxdesign/core/Chat';
import { Avatar, AvatarStatusDot } from '@astryxdesign/core/Avatar';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { ClickableCard } from '@astryxdesign/core/ClickableCard';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { HStack } from '@astryxdesign/core/HStack';
import { Markdown } from '@astryxdesign/core/Markdown';
import { ResizeHandle, useResizable } from '@astryxdesign/core/Resizable';
import { Selector } from '@astryxdesign/core/Selector';
import { Text, Heading } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { VStack } from '@astryxdesign/core/VStack';
import { GitBranch, SlidersHorizontal, Sparkles, X, Code2, Briefcase } from 'lucide-react';
import { formatShortTime, timeGreeting } from '../utils';

export interface ChatViewProps {
  assistantName: string;
  sessionTitle: string;
  isPrimary: boolean;
  displayModel: string;
  autonomyLabel: string;
  messages: any[];
  streaming: boolean;
  onSend: (content: string) => Promise<void>;
  onAbort: () => Promise<void>;
  onBranchFromMessage: (msg: any) => void;
  onPromptNewSideChat: () => void;
  onOpenWork: (workSessionId: string, spaceId?: string | null) => void;
  onOpenModelsDrawer: () => void;

  // Side chat split pane
  activeSideChat: any | null;
  sideMessages: any[];
  sideStreaming: boolean;
  userSpaces: any[];
  onCloseSideChat: () => void;
  onSendSideMessage: (content: string) => Promise<void>;
  onDistillSideChat: (payload: { summary: string; toMemory: boolean; spaceId: string | null }) => Promise<void>;
}

function mapFactCardToToolCalls(card: any): ChatToolCallItem[] {
  const items = Array.isArray(card.items) ? card.items : [];
  if (items.length === 0) {
    return [
      {
        name: card.title || '系统执行摘要',
        status: card.status === 'failed' || card.status === 'error' ? 'error' : 'complete',
        target: `成功 ${Number(card.succeededCount ?? 0)} · 失败 ${Number(card.failedCount ?? 0)}`,
      },
    ];
  }
  return items.map((item: any, idx: number) => ({
    key: `${item.label}-${idx}`,
    name: String(item.label || '检查项'),
    status:
      item.status === 'failed' || item.status === 'error'
        ? 'error'
        : item.status === 'pending' || item.status === 'running'
          ? 'running'
          : 'complete',
    target: item.detail ? String(item.detail) : String(item.status || ''),
  }));
}

function renderMessageListContent(
  messages: any[],
  assistantName: string,
  allowBranch: boolean,
  onBranchFromMessage: (msg: any) => void,
  onOpenWork: (workId: string, spaceId?: string | null) => void
) {
  return messages.map((msg) => {
    const isUser = msg.role === 'user';
    const isDistilled = Boolean(
      msg.metadata?.sideChatDistillation || msg.metadata?.sideChatId || msg.metadata?.distilledFromSideChat
    );
    const isProactive = Boolean(msg.metadata?.proactive);
    const factCard = msg.role === 'assistant' ? msg.metadata?.factCard : null;
    const wc = msg.role === 'assistant' ? msg.metadata?.workSessionCard : null;

    const statusBadges = (
      <HStack gap={1.5} align="center" wrap="wrap">
        {isProactive && <Badge variant="green" label="主动进展" />}
        {isDistilled && <Badge variant="info" label="支线沉淀" />}
        {msg.dataClass && msg.dataClass !== 'personal' && (
          <Badge variant={msg.dataClass === 'restricted' ? 'warning' : 'neutral'} label={msg.dataClass} />
        )}
        {msg.status === 'streaming' && <Badge variant="blue" label="思考中…" />}
        {msg.status === 'interrupted' && <Badge variant="warning" label="已中断" />}
        {msg.status === 'error' && <Badge variant="error" label="异常" />}
        {msg.role === 'assistant' && msg.metadata?.isMock && <Badge variant="neutral" label="Mock" />}
        {allowBranch && msg.status === 'committed' && (
          <Button
            label="拉支线"
            variant="ghost"
            size="sm"
            icon={<GitBranch size={13} />}
            onClick={() => onBranchFromMessage(msg)}
          />
        )}
      </HStack>
    );

    return (
      <ChatMessage
        key={msg.id}
        sender={isUser ? 'user' : 'assistant'}
        avatar={
          isUser ? null : (
            <Avatar
              name={assistantName}
              size="sm"
              status={msg.status === 'streaming' ? <AvatarStatusDot variant="success" label="生成中" /> : undefined}
            />
          )
        }
        name={isUser ? null : assistantName}
        metadata={
          <ChatMessageMetadata
            timestamp={formatShortTime(msg.createdAt)}
            footer={statusBadges}
            status={msg.status === 'error' ? 'error' : undefined}
          />
        }
      >
        {factCard && (
          <ChatToolCalls
            calls={mapFactCardToToolCalls(factCard)}
            label={`${factCard.title || '执行事实记录'}（成功 ${Number(factCard.succeededCount ?? 0)} / 失败 ${Number(factCard.failedCount ?? 0)}）`}
            defaultIsExpanded={false}
          />
        )}

        {wc && (
          <ClickableCard
            label={`打开工作台 ${wc.title}`}
            variant="muted"
            padding={3}
            onClick={() => onOpenWork(wc.workSessionId, wc.spaceId)}
          >
            <HStack justify="between" align="center" gap={3}>
              <HStack gap={2} align="center">
                {wc.profile === 'coding' ? <Code2 size={15} /> : <Briefcase size={15} />}
                <VStack gap={0.5}>
                  <Text weight="semibold" size="sm">
                    {wc.profile === 'coding' ? 'Coding 会话' : '后台事务'} · {wc.title}
                  </Text>
                  <Text type="supporting" size="xsm" color="secondary">
                    点击进入工作台查看过程与归档产物
                  </Text>
                </VStack>
              </HStack>
              <Badge variant={wc.status === 'completed' ? 'success' : 'info'} label={wc.status || 'active'} />
            </HStack>
          </ClickableCard>
        )}

        <ChatMessageBubble
          variant={isUser ? 'filled' : 'ghost'}
          width={isUser ? undefined : '100%'}
        >
          <Markdown isStreaming={msg.status === 'streaming'}>
            {msg.content || (msg.status === 'streaming' ? '正在思考…' : '')}
          </Markdown>
        </ChatMessageBubble>
      </ChatMessage>
    );
  });
}

export function ChatView(props: ChatViewProps) {
  const [draft, setDraft] = useState('');
  const [sideDraft, setSideDraft] = useState('');
  const [distillSummary, setDistillSummary] = useState('');
  const [distillToMemory, setDistillToMemory] = useState(true);
  const [distillSpaceId, setDistillSpaceId] = useState<string>('');

  const sidePanelResize = useResizable({
    defaultSize: 400,
    minSize: 320,
    maxSize: 580,
    edge: 'start',
  });

  const handleMainSubmit = async (val: string) => {
    const trimmed = val.trim();
    if (!trimmed || props.streaming) return;
    setDraft('');
    try {
      await props.onSend(trimmed);
    } catch {
      setDraft(trimmed);
    }
  };

  const handleSideSubmit = async (val: string) => {
    const trimmed = val.trim();
    if (!trimmed || props.sideStreaming) return;
    setSideDraft('');
    try {
      await props.onSendSideMessage(trimmed);
    } catch {
      setSideDraft(trimmed);
    }
  };

  const sidePaneStyle: CSSProperties = {
    width: sidePanelResize.size,
  };

  const spaceOptions = [
    { value: '', label: '不关联特定 Space' },
    ...(props.userSpaces || []).map((s: any) => ({
      value: s.id,
      label: `${s.icon || '◈'} ${s.title}`,
    })),
  ];

  return (
    <div className="pa-chat-shell">
      <div className="pa-chat-main">
        <div className="pa-chat-header">
          <HStack gap={2} align="center">
            <Heading level={4}>{props.sessionTitle}</Heading>
            <Badge variant="neutral" label={props.displayModel} />
          </HStack>
          <HStack gap={2} align="center">
            <Button
              label="拉支线"
              variant="ghost"
              size="sm"
              icon={<GitBranch size={14} />}
              onClick={props.onPromptNewSideChat}
            />
          </HStack>
        </div>

        <div className="pa-chat-body">
          <ChatLayout
            density="balanced"
            emptyState={
              <EmptyState
                icon={<Sparkles size={28} />}
                title={props.isPrimary ? timeGreeting() : props.sessionTitle}
                description="聊想法、看项目代码，或者交代一个长期课题；随时可以从任意一句拉出独立支线深聊。"
              />
            }
            composer={
              <ChatComposer
                value={draft}
                onChange={setDraft}
                onSubmit={handleMainSubmit}
                onStop={props.onAbort}
                isStopShown={props.streaming}
                isDisabled={props.streaming}
                placeholder={`和${props.assistantName}说点什么…`}
                footerActions={
                  <HStack gap={1.5} align="center">
                    <Button
                      label="支线"
                      variant="ghost"
                      size="sm"
                      icon={<GitBranch size={14} />}
                      onClick={props.onPromptNewSideChat}
                    />
                    <Button
                      label={`${props.displayModel} · ${props.autonomyLabel}`}
                      variant="ghost"
                      size="sm"
                      icon={<SlidersHorizontal size={14} />}
                      onClick={props.onOpenModelsDrawer}
                    />
                  </HStack>
                }
              />
            }
          >
            {props.messages.length > 0 ? (
              <ChatMessageList align="top" isStreaming={props.streaming}>
                {renderMessageListContent(
                  props.messages,
                  props.assistantName,
                  true,
                  props.onBranchFromMessage,
                  props.onOpenWork
                )}
              </ChatMessageList>
            ) : null}
          </ChatLayout>
        </div>
      </div>

      {props.activeSideChat && (
        <>
          <ResizeHandle {...sidePanelResize.handleProps} aria-label="调整支线面板宽度" />
          <aside className="pa-side-pane" style={sidePaneStyle} aria-label="支线深聊面板">
            <div className="pa-chat-header">
              <VStack gap={0.5}>
                <Text type="supporting" size="xsm" color="secondary">
                  SIDE CHAT · 独立支线
                </Text>
                <Heading level={5}>{props.activeSideChat.topic || '支线讨论'}</Heading>
              </VStack>
              <Button
                label="收起支线"
                isIconOnly
                variant="ghost"
                size="sm"
                icon={<X size={16} />}
                onClick={props.onCloseSideChat}
              />
            </div>

            <div className="pa-chat-body">
              <ChatLayout
                density="compact"
                emptyState={
                  <EmptyState
                    isCompact
                    title="展开支线讨论"
                    description="在这里推演细节，不会污染主线上下文；完成后可一键沉淀回主线或记忆。"
                  />
                }
                composer={
                  <ChatComposer
                    density="compact"
                    value={sideDraft}
                    onChange={setSideDraft}
                    onSubmit={handleSideSubmit}
                    isDisabled={props.sideStreaming}
                    placeholder="在支线里继续讨论…"
                  />
                }
              >
                {props.sideMessages.length > 0 ? (
                  <ChatMessageList density="compact" align="top" isStreaming={props.sideStreaming}>
                    {renderMessageListContent(
                      props.sideMessages,
                      props.assistantName,
                      false,
                      props.onBranchFromMessage,
                      props.onOpenWork
                    )}
                  </ChatMessageList>
                ) : null}
              </ChatLayout>
            </div>

            <div style={{ padding: '10px 14px', borderTop: '1px solid var(--color-border-subtle, rgba(128,128,128,0.16))' }}>
              <Collapsible
                defaultIsOpen={false}
                trigger={
                  <Text weight="semibold" size="sm">
                    沉淀支线结论回主线 / 记忆 / Space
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
                    placeholder="提炼一两句核心结论（留空自动截取最新回复）…"
                  />
                  <CheckboxInput
                    label="同步写入长期记忆"
                    size="sm"
                    value={distillToMemory}
                    onChange={setDistillToMemory}
                  />
                  <Selector
                    label="关联空间"
                    isLabelHidden
                    size="sm"
                    value={distillSpaceId || props.activeSideChat.spaceId || ''}
                    onChange={(v) => setDistillSpaceId(v ?? '')}
                    options={spaceOptions}
                  />
                  <Button
                    label="确认沉淀并闭合支线"
                    variant="primary"
                    size="sm"
                    clickAction={async () => {
                      const lastAssistant = [...props.sideMessages]
                        .reverse()
                        .find((m) => m.role === 'assistant' && m.content);
                      const finalSummary =
                        distillSummary.trim() ||
                        (lastAssistant?.content ? String(lastAssistant.content).slice(0, 260) : '') ||
                        `已完成支线「${props.activeSideChat.topic}」讨论。`;
                      await props.onDistillSideChat({
                        summary: finalSummary,
                        toMemory: distillToMemory,
                        spaceId: (distillSpaceId || props.activeSideChat.spaceId || '') || null,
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

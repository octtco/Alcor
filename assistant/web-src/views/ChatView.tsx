/* eslint-disable @typescript-eslint/no-explicit-any */
import { useRef, useState, type CSSProperties, type DragEvent } from 'react';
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
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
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
import { GitBranch, SlidersHorizontal, X, Code2, Briefcase, Paperclip, ShieldAlert, FileText } from 'lucide-react';
import { getActiveBotId } from '../api';
import { formatBytes, formatShortTime, timeGreeting } from '../utils';

export interface PendingAttachment {
  workspacePath: string;
  basename: string;
  hostPath?: string;
  sizeBytes: number;
  preview: string;
  fullIncluded?: boolean;
  content?: string;
}

export interface ChatViewProps {
  assistantName: string;
  sessionTitle: string;
  isPrimary: boolean;
  displayModel: string;
  autonomyLabel: string;
  messages: any[];
  streaming: boolean;
  approvalStatusById: Record<string, string>;
  onSend: (content: string) => Promise<void>;
  onAbort: () => Promise<void>;
  onBranchFromMessage: (msg: any) => void;
  onPromptNewSideChat: () => void;
  onOpenWork: (workSessionId: string, spaceId?: string | null) => void;
  onOpenModelsDrawer: () => void;
  onApproveInline: (approvalId: string, continueInChat: boolean) => Promise<void>;
  onRejectInline: (approvalId: string) => Promise<void>;
  onImportUpload: (filename: string, content: string) => Promise<PendingAttachment>;
  onImportLocalPath: (hostPath: string) => Promise<PendingAttachment>;

  // Side chat split pane
  activeSideChat: any | null;
  sideMessages: any[];
  sideStreaming: boolean;
  userSpaces: any[];
  onCloseSideChat: () => void;
  onSendSideMessage: (content: string) => Promise<void>;
  onDistillSideChat: (payload: { summary: string; toMemory: boolean; spaceId: string | null }) => Promise<void>;
}

function detectLocalPathInDraft(text: string): string | null {
  const quoted = text.match(/['"](\/(?:Users|Volumes|tmp)\/[^'"\n\r]{3,500})['"]/);
  if (quoted?.[1]) return quoted[1].trim();
  const bare = text.match(/(?:^|\s)(\/(?:Users|Volumes|tmp)\/[^\s'"<>|]{3,500})/);
  if (bare?.[1]) return bare[1].replace(/[，。,.;；)）]+$/, '').trim();
  return null;
}

function extractBasename(p: string): string {
  const parts = p.split('/').filter(Boolean);
  return parts[parts.length - 1] || p;
}

function buildMessageWithAttachments(text: string, attachments: PendingAttachment[]): string {
  if (attachments.length === 0) return text;
  const blocks = attachments.map((att) => {
    const header = `[已附带本地文件：${att.basename} | 工作区路径：${att.workspacePath}${att.hostPath ? ` | 原路径：${att.hostPath}` : ''} | ${formatBytes(att.sizeBytes)}]`;
    if (att.fullIncluded && att.content) {
      return `${header}\n\`\`\`\n${att.content}\n\`\`\``;
    }
    return `${header}\n（文件较长，已完整导入专属工作区，可用 workspace_read("${att.workspacePath}") 查看全文；前段预览如下）\n\`\`\`\n${att.preview}\n\`\`\``;
  });
  const body = text.trim() || '请帮我阅读并分析这份附带的文件。';
  return `${blocks.join('\n\n')}\n\n${body}`;
}

function mapLiveToolsToCalls(liveTools: any[]): ChatToolCallItem[] {
  return liveTools.map((t: any, idx: number) => ({
    key: t.callId || `${t.toolName}-${idx}`,
    name: String(t.toolName || '工具'),
    status:
      t.status === 'running'
        ? 'running'
        : t.status === 'failed' || t.status === 'error'
          ? 'error'
          : 'complete',
    target: String(t.detail || t.summary || t.status || ''),
  }));
}

function mapPersistedTraceToToolCalls(trace: any[]): ChatToolCallItem[] {
  return trace.map((t: any, idx: number) => ({
    key: t.callId || `${t.toolName}-${idx}`,
    name: String(t.toolName || '工具'),
    status:
      t.status === 'failed' || t.status === 'error'
        ? 'error'
        : t.status === 'pending' || t.status === 'running' || t.status === 'awaiting_approval'
          ? 'running'
          : 'complete',
    target: String(
      t.errorText
        ? `${t.argsPreview ? `${t.argsPreview} · ` : ''}${t.errorText}`
        : t.argsPreview || t.status || ''
    ),
  }));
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
  approvalStatusById: Record<string, string>,
  onBranchFromMessage: (msg: any) => void,
  onOpenWork: (workId: string, spaceId?: string | null) => void,
  onApproveInline: (approvalId: string, continueInChat: boolean) => Promise<void>,
  onRejectInline: (approvalId: string) => Promise<void>
) {
  return messages.map((msg) => {
    const isUser = msg.role === 'user';
    const isDistilled = Boolean(
      msg.metadata?.sideChatDistillation || msg.metadata?.sideChatId || msg.metadata?.distilledFromSideChat
    );
    const isProactive = Boolean(msg.metadata?.proactive);
    const isWorkerDigest = Boolean(msg.metadata?.workerDigest);
    const workClarification = msg.role === 'assistant' ? msg.metadata?.workClarification : null;
    const reasoningText = String(msg.liveReasoning || msg.metadata?.reasoningSummary || '').trim();
    const images: any[] = Array.isArray(msg.metadata?.images) ? msg.metadata.images : [];
    const factCard = msg.role === 'assistant' ? msg.metadata?.factCard : null;
    const persistedTrace: any[] =
      msg.role === 'assistant' && Array.isArray(msg.metadata?.toolTrace) ? msg.metadata.toolTrace : [];
    const liveTools: any[] = msg.role === 'assistant' && Array.isArray(msg.liveTools) ? msg.liveTools : [];
    const runningTool = [...liveTools].reverse().find((t) => t.status === 'running');
    const wc = msg.role === 'assistant' ? msg.metadata?.workSessionCard : null;

    const rawApprovals: any[] = [
      ...(Array.isArray(msg.liveApprovals) ? msg.liveApprovals : []),
      ...(Array.isArray(msg.metadata?.inlineApprovals) ? msg.metadata.inlineApprovals : []),
    ];
    const seenApprovalIds = new Set<string>();
    const inlineApprovals = rawApprovals.filter((a) => {
      if (!a?.id || seenApprovalIds.has(a.id)) return false;
      seenApprovalIds.add(a.id);
      return true;
    });

    const statusBadges = (
      <HStack gap={1.5} align="center" wrap="wrap">
        {workClarification && <Badge variant="warning" label="等待你确认（直接回复继续）" />}
        {isWorkerDigest && <Badge variant="info" label="后台事务汇报" />}
        {isProactive && <Badge variant="green" label="主动进展" />}
        {isDistilled && <Badge variant="info" label="支线沉淀" />}
        {msg.dataClass && msg.dataClass !== 'personal' && (
          <Badge variant={msg.dataClass === 'restricted' ? 'warning' : 'neutral'} label={msg.dataClass} />
        )}
        {msg.status === 'streaming' && (
          <Badge
            variant="blue"
            label={runningTool ? `执行中：${runningTool.summary || runningTool.toolName}` : '思考中…'}
          />
        )}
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
            <span className="pa-halo" data-alive={msg.status === 'streaming' ? 'true' : 'false'}>
              <Avatar
                name={assistantName}
                size="sm"
                status={
                  msg.status === 'streaming' ? (
                    <AvatarStatusDot variant="success" label={runningTool ? '执行工具中' : '生成中'} />
                  ) : undefined
                }
              />
            </span>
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
        {msg.status === 'streaming' && liveTools.length > 0 && (
          <ChatToolCalls
            calls={mapLiveToolsToCalls(liveTools)}
            label={
              runningTool
                ? `正在执行（${liveTools.length} 步）：${runningTool.summary || runningTool.toolName}`
                : `已完成 ${liveTools.length} 项工具步骤，正在组织回复…`
            }
            defaultIsExpanded={true}
          />
        )}

        {msg.status !== 'streaming' && (persistedTrace.length > 0 || factCard) && (
          <ChatToolCalls
            calls={persistedTrace.length > 0 ? mapPersistedTraceToToolCalls(persistedTrace) : mapFactCardToToolCalls(factCard)}
            label={
              factCard
                ? `${factCard.title || '执行事实记录'}（成功 ${Number(factCard.succeededCount ?? 0)} / 失败 ${Number(factCard.failedCount ?? 0)}）`
                : `本轮工具链路（共 ${persistedTrace.length} 步）`
            }
            defaultIsExpanded={false}
          />
        )}

        {inlineApprovals.map((apr) => {
          const effStatus = approvalStatusById[apr.id] || apr.status || 'pending';
          const isPending = effStatus === 'pending';
          const args = apr.details?.args || {};
          const targetPath = typeof args.path === 'string' ? args.path : null;
          const targetCmd = typeof args.command === 'string'
            ? `${args.command}${Array.isArray(args.args) && args.args.length ? ` ${args.args.join(' ')}` : ''}`
            : null;
          const reason = typeof args.reason === 'string' ? args.reason : null;
          const isIdentity = Boolean(apr.details?.docKey || apr.toolName === 'identity_proposal');

          return (
            <Card key={apr.id} padding={3} variant="muted">
              <VStack gap={2}>
                <HStack justify="between" align="center" wrap="wrap" gap={2}>
                  <HStack gap={1.5} align="center">
                    <ShieldAlert size={15} />
                    <Text weight="semibold" size="sm">
                      提权申请 · {apr.title || apr.toolName || '敏感操作'}
                    </Text>
                  </HStack>
                  <Badge
                    variant={effStatus === 'approved' ? 'success' : effStatus === 'rejected' ? 'neutral' : 'warning'}
                    label={effStatus === 'approved' ? '已批准并执行' : effStatus === 'rejected' ? '已拒绝' : '待你拍板'}
                  />
                </HStack>
                {targetPath && (
                  <Text type="code" size="xsm">
                    目标路径：{targetPath}
                  </Text>
                )}
                {targetCmd && (
                  <Text type="code" size="xsm">
                    宿主机命令：$ {targetCmd}
                  </Text>
                )}
                {reason && (
                  <Text type="supporting" size="xsm" color="secondary">
                    申请原因：{reason}
                  </Text>
                )}
                {apr.details?.nonSandboxWarning && (
                  <Text type="supporting" size="xsm" color="secondary">
                    {String(apr.details.nonSandboxWarning)}
                  </Text>
                )}
                {apr.bindingHash && (
                  <Text type="code" size="xsm" color="secondary">
                    绑定哈希 SHA-256: {String(apr.bindingHash).slice(0, 18)}…
                  </Text>
                )}
                {isPending && !isIdentity && (
                  <HStack gap={1.5} wrap="wrap">
                    <Button
                      label="批准并继续回答"
                      variant="primary"
                      size="sm"
                      clickAction={() => onApproveInline(apr.id, true)}
                    />
                    <Button
                      label="仅批准执行"
                      variant="secondary"
                      size="sm"
                      clickAction={() => onApproveInline(apr.id, false)}
                    />
                    <Button
                      label="拒绝"
                      variant="destructive"
                      size="sm"
                      clickAction={() => onRejectInline(apr.id)}
                    />
                  </HStack>
                )}
                {isPending && isIdentity && (
                  <Text type="supporting" size="xsm" color="secondary">
                    核心认知档案提案请前往左侧「待拍板」查看 Diff 后批准。
                  </Text>
                )}
              </VStack>
            </Card>
          );
        })}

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

        {reasoningText && (
          <Collapsible
            defaultIsOpen={msg.status === 'streaming'}
            trigger={
              <Text type="supporting" size="xsm" color="secondary">
                {msg.status === 'streaming' ? '正在深度思考…' : '已折叠思考摘要'}
              </Text>
            }
          >
            <Card padding={2.5} variant="muted">
              <Text size="xsm" color="secondary" style={{ whiteSpace: 'pre-wrap' }}>
                {reasoningText}
              </Text>
            </Card>
          </Collapsible>
        )}

        {images.length > 0 && (
          <HStack gap={2} wrap="wrap">
            {images.map((img: any) => (
              <img
                key={img.workspacePath}
                src={`/api/workspace/image?path=${encodeURIComponent(img.workspacePath)}&botId=${encodeURIComponent(getActiveBotId())}`}
                alt={img.basename || 'image'}
                style={{ maxWidth: 220, maxHeight: 160, borderRadius: 10, objectFit: 'cover' }}
              />
            ))}
          </HStack>
        )}

        <ChatMessageBubble
          variant={isUser ? 'filled' : 'ghost'}
          width={isUser ? undefined : '100%'}
        >
          <Markdown isStreaming={msg.status === 'streaming'}>
            {msg.content ||
              (msg.status === 'streaming'
                ? runningTool
                  ? `正在执行 ${runningTool.summary || runningTool.toolName}…`
                  : liveTools.length > 0
                    ? '工具步骤已返回，正在整理回复…'
                    : '正在思考…'
                : '')}
          </Markdown>
        </ChatMessageBubble>
      </ChatMessage>
    );
  });
}

export function ChatView(props: ChatViewProps) {
  const [draft, setDraft] = useState('');
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [importingPath, setImportingPath] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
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

  const detectedLocalPath = detectLocalPathInDraft(draft);
  const alreadyAttachedDetected =
    detectedLocalPath != null && attachments.some((a) => a.hostPath === detectedLocalPath);

  const importFilesList = async (files: FileList | File[]) => {
    for (const file of Array.from(files)) {
      if (file.size > 512_000) continue;
      const text = await file.text();
      const att = await props.onImportUpload(file.name, text);
      setAttachments((prev) => [...prev, att]);
    }
  };

  const handleMainSubmit = async (val: string) => {
    const trimmed = val.trim();
    if ((!trimmed && attachments.length === 0) || props.streaming) return;
    const payload = buildMessageWithAttachments(trimmed, attachments);
    const savedAtts = attachments;
    setDraft('');
    setAttachments([]);
    try {
      await props.onSend(payload);
    } catch {
      setDraft(trimmed);
      setAttachments(savedAtts);
    }
  };

  const handleDragOver = (e: DragEvent) => {
    e.preventDefault();
    if (!isDragging) setIsDragging(true);
  };
  const handleDragLeave = (e: DragEvent) => {
    if (e.currentTarget === e.target) setIsDragging(false);
  };
  const handleDrop = async (e: DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer?.files?.length) {
      await importFilesList(e.dataTransfer.files);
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
      <div
        className="pa-chat-main"
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={(e) => void handleDrop(e)}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".md,.txt,.json,.ts,.tsx,.js,.jsx,.py,.sh,.yaml,.yml,.toml,.csv,.html,.css,.sql,.log"
          style={{ display: 'none' }}
          onChange={(e) => {
            if (e.target.files?.length) {
              void importFilesList(e.target.files);
              e.target.value = '';
            }
          }}
        />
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
                icon={<span className="pa-greeting-mark" aria-hidden="true" />}
                title={props.isPrimary ? timeGreeting() : props.sessionTitle}
                description="聊想法、拖入本地笔记/代码文件，或者交代一个长期课题；随时可以从任意一句拉出独立支线深聊。"
              />
            }
            composer={
              <VStack gap={2} width="100%">
                {isDragging && (
                  <Banner
                    status="info"
                    title="松开鼠标以附带本地文件"
                    description="支持 Markdown / 文本 / 代码 / JSON（≤512KB），仅读取你主动拖入的文件。"
                  />
                )}
                {detectedLocalPath && !alreadyAttachedDetected && (
                  <Card padding={2.5} variant="muted">
                    <HStack justify="between" align="center" wrap="wrap" gap={2}>
                      <HStack gap={1.5} align="center">
                        <FileText size={14} />
                        <Text size="xsm">
                          检测到本地路径：<strong>{extractBasename(detectedLocalPath)}</strong>
                        </Text>
                      </HStack>
                      <Button
                        label={importingPath ? '读取中…' : `读取并附带给${props.assistantName}`}
                        variant="secondary"
                        size="sm"
                        isDisabled={importingPath}
                        clickAction={async () => {
                          setImportingPath(true);
                          try {
                            const att = await props.onImportLocalPath(detectedLocalPath);
                            setAttachments((prev) => [...prev, att]);
                          } finally {
                            setImportingPath(false);
                          }
                        }}
                      />
                    </HStack>
                  </Card>
                )}
                {attachments.length > 0 && (
                  <HStack gap={1.5} wrap="wrap">
                    {attachments.map((att, idx) => (
                      <Card key={`${att.workspacePath}-${idx}`} padding={1.5} variant="muted">
                        <HStack gap={1.5} align="center">
                          <FileText size={13} />
                          <Text size="xsm" weight="medium">
                            {att.basename}
                          </Text>
                          <Text type="supporting" size="xsm" color="secondary">
                            {formatBytes(att.sizeBytes)}
                          </Text>
                          <Button
                            label="移除附件"
                            isIconOnly
                            variant="ghost"
                            size="sm"
                            icon={<X size={12} />}
                            onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                          />
                        </HStack>
                      </Card>
                    ))}
                  </HStack>
                )}
                <ChatComposer
                  value={draft}
                  onChange={setDraft}
                  onSubmit={handleMainSubmit}
                  onStop={props.onAbort}
                  isStopShown={props.streaming}
                  isDisabled={props.streaming}
                  placeholder={`和${props.assistantName}说点什么…（可直接拖入文件或粘贴本地路径）`}
                  footerActions={
                    <HStack gap={1.5} align="center">
                      <Button
                        label="附带文件"
                        variant="ghost"
                        size="sm"
                        icon={<Paperclip size={14} />}
                        onClick={() => fileInputRef.current?.click()}
                      />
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
              </VStack>
            }
          >
            {props.messages.length > 0 ? (
              <ChatMessageList align="top" isStreaming={props.streaming}>
                {renderMessageListContent(
                  props.messages,
                  props.assistantName,
                  true,
                  props.approvalStatusById,
                  props.onBranchFromMessage,
                  props.onOpenWork,
                  props.onApproveInline,
                  props.onRejectInline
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
                      props.approvalStatusById,
                      props.onBranchFromMessage,
                      props.onOpenWork,
                      props.onApproveInline,
                      props.onRejectInline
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
                    placeholder="留空由伴侣自动总结整段支线，也可手写微调…"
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
                      await props.onDistillSideChat({
                        summary: distillSummary.trim(),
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

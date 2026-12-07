import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AppShell } from '@astryxdesign/core/AppShell';
import { Button } from '@astryxdesign/core/Button';
import { CommandPalette } from '@astryxdesign/core/CommandPalette';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Drawer, DrawerHeader } from '@astryxdesign/core/Drawer';
import { HStack } from '@astryxdesign/core/HStack';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { Popover } from '@astryxdesign/core/Popover';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { SideNav } from '@astryxdesign/core/SideNav';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Theme } from '@astryxdesign/core/theme';
import { useToast } from '@astryxdesign/core/Toast';
import { createStaticSource, type SearchableItem } from '@astryxdesign/core/Typeahead';
import { VStack } from '@astryxdesign/core/VStack';
import { neutralTheme } from '@astryxdesign/theme-neutral/built';
import {
  Check,
  CornerDownRight,
  Moon,
  PanelLeft,
  Plus,
  Settings,
  SquarePen,
  Sun,
} from 'lucide-react';
import {
  NavChatIcon,
  NavInboxIcon,
  NavLabIcon,
  NavMomentsIcon,
  NavSpacesIcon,
} from './components/Icons';
import {
  ACCENT_OPTIONS,
  generateDemoReply,
  INITIAL_APPROVALS,
  INITIAL_BRANCHES,
  INITIAL_EXPERIMENTS,
  INITIAL_MOMENTS,
  INITIAL_SPACES,
  INITIAL_THREADS,
  INITIAL_WORKS,
  type AccentId,
  type ColorMode,
  type MockApproval,
  type MockBranch,
  type MockExperiment,
  type MockMessage,
  type MockMoment,
  type MockSpace,
  type MockThread,
  type MockWorkItem,
} from './data';
import { ChatView } from './views/ChatView';
import { InboxView } from './views/InboxView';
import { LabView } from './views/LabView';
import { MomentsView } from './views/MomentsView';
import { SpacesView } from './views/SpacesView';

type ViewId = 'chat' | 'moments' | 'spaces' | 'inbox' | 'lab';
type CommandAux = { group: string; run: () => void; hint?: string };

function nowShort(): string {
  return new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
}

function InnerPrototype({
  accent,
  colorMode,
  onAccentChange,
  onColorModeChange,
}: {
  accent: AccentId;
  colorMode: ColorMode;
  onAccentChange: (id: AccentId) => void;
  onColorModeChange: (m: ColorMode) => void;
}) {
  const showToast = useToast();
  const notify = (msg: string) => showToast({ body: msg, type: 'info' });

  const [view, setView] = useState<ViewId>('chat');
  const [navCollapsed, setNavCollapsed] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [hasUnreadMoment, setHasUnreadMoment] = useState(true);
  const [commandOpen, setCommandOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [newThreadOpen, setNewThreadOpen] = useState(false);
  const [newThreadTitle, setNewThreadTitle] = useState('');

  // Preferences
  const [autonomy, setAutonomy] = useState<'guarded' | 'balanced' | 'research'>('balanced');
  const [pauseBg, setPauseBg] = useState(false);
  const [allowSelfEdit, setAllowSelfEdit] = useState(true);

  // Domain state
  const [threads, setThreads] = useState<MockThread[]>(INITIAL_THREADS);
  const [activeThreadId, setActiveThreadId] = useState<string>('main');
  const [branches, setBranches] = useState<MockBranch[]>(INITIAL_BRANCHES);
  const [activeBranchId, setActiveBranchId] = useState<string | null>(null);
  const [moments, setMoments] = useState<MockMoment[]>(INITIAL_MOMENTS);
  const [lastCheckNote, setLastCheckNote] = useState('上次巡检 09:40 · 暂无新进展');
  const [spaces, setSpaces] = useState<MockSpace[]>(INITIAL_SPACES);
  const [works, setWorks] = useState<MockWorkItem[]>(INITIAL_WORKS);
  const [approvals, setApprovals] = useState<MockApproval[]>(INITIAL_APPROVALS);
  const [experiments, setExperiments] = useState<MockExperiment[]>(INITIAL_EXPERIMENTS);

  // Simulated streaming
  const [streaming, setStreaming] = useState(false);
  const [branchStreaming, setBranchStreaming] = useState(false);
  const streamTimerRef = useRef<number | null>(null);
  const branchTimerRef = useRef<number | null>(null);

  const activeThread = threads.find((t) => t.id === activeThreadId) || threads[0];
  const activeBranch = activeBranchId
    ? branches.find((b) => b.id === activeBranchId) || null
    : null;
  const pendingCount = approvals.filter((a) => a.status === 'pending').length;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((prev) => !prev);
      } else if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
        e.preventDefault();
        setNavCollapsed((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const stopMainStream = () => {
    if (streamTimerRef.current) {
      window.clearInterval(streamTimerRef.current);
      streamTimerRef.current = null;
    }
    setStreaming(false);
    setThreads((prev) =>
      prev.map((t) =>
        t.id === activeThreadId
          ? {
              ...t,
              messages: t.messages.map((m) => (m.streaming ? { ...m, streaming: false } : m)),
            }
          : t
      )
    );
  };

  const sendMainMessage = (content: string) => {
    const userMsg: MockMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      content,
      createdAt: nowShort(),
    };
    const replyId = `a_${Date.now() + 1}`;
    const fullReply = generateDemoReply(content);
    const assistantMsg: MockMessage = {
      id: replyId,
      role: 'assistant',
      content: '',
      createdAt: nowShort(),
      streaming: true,
    };

    const targetId = activeThreadId;
    setThreads((prev) =>
      prev.map((t) =>
        t.id === targetId
          ? {
              ...t,
              title: t.messages.length === 0 && t.title === '新对话' ? content.slice(0, 14) : t.title,
              updatedAt: '刚刚',
              messages: [...t.messages, userMsg, assistantMsg],
            }
          : t
      )
    );
    setStreaming(true);

    let cursor = 0;
    streamTimerRef.current = window.setInterval(() => {
      cursor = Math.min(fullReply.length, cursor + 4);
      const chunk = fullReply.slice(0, cursor);
      const done = cursor >= fullReply.length;
      setThreads((prev) =>
        prev.map((t) =>
          t.id === targetId
            ? {
                ...t,
                messages: t.messages.map((m) =>
                  m.id === replyId ? { ...m, content: chunk, streaming: !done } : m
                ),
              }
            : t
        )
      );
      if (done && streamTimerRef.current) {
        window.clearInterval(streamTimerRef.current);
        streamTimerRef.current = null;
        setStreaming(false);
      }
    }, 24);
  };

  const sendBranchMessage = (content: string) => {
    if (!activeBranchId) return;
    const bId = activeBranchId;
    const userMsg: MockMessage = {
      id: `bu_${Date.now()}`,
      role: 'user',
      content,
      createdAt: nowShort(),
    };
    const replyId = `ba_${Date.now() + 1}`;
    const fullReply = `这条支线保持独立上下文。关于「${content.slice(0, 24)}」，建议先把边界条件确认清楚，再把结论沉淀回主线。`;

    setBranches((prev) =>
      prev.map((b) =>
        b.id === bId
          ? {
              ...b,
              messages: [
                ...b.messages,
                userMsg,
                { id: replyId, role: 'assistant', content: '', createdAt: nowShort(), streaming: true },
              ],
            }
          : b
      )
    );
    setBranchStreaming(true);

    let cursor = 0;
    branchTimerRef.current = window.setInterval(() => {
      cursor = Math.min(fullReply.length, cursor + 5);
      const done = cursor >= fullReply.length;
      setBranches((prev) =>
        prev.map((b) =>
          b.id === bId
            ? {
                ...b,
                messages: b.messages.map((m) =>
                  m.id === replyId
                    ? { ...m, content: fullReply.slice(0, cursor), streaming: !done }
                    : m
                ),
              }
            : b
        )
      );
      if (done && branchTimerRef.current) {
        window.clearInterval(branchTimerRef.current);
        branchTimerRef.current = null;
        setBranchStreaming(false);
      }
    }, 22);
  };

  const createBranch = (topic: string, anchorMsg?: MockMessage) => {
    const newBranch: MockBranch = {
      id: `br_${Date.now()}`,
      parentThreadId: activeThreadId,
      anchorMessageId: anchorMsg?.id,
      anchorExcerpt: anchorMsg?.content.replace(/\s+/g, ' ').trim().slice(0, 88),
      topic,
      status: 'active',
      messages: [],
    };
    setBranches((prev) => [newBranch, ...prev]);
    setActiveBranchId(newBranch.id);
    setView('chat');
  };

  const distillBranch = (payload: { summary: string; toMemory: boolean; spaceId: string | null }) => {
    if (!activeBranch) return;
    const spaceTitle = payload.spaceId
      ? spaces.find((s) => s.id === payload.spaceId)?.title
      : undefined;

    const distillNode: MockMessage = {
      id: `dist_${Date.now()}`,
      role: 'system_distill',
      content: payload.summary,
      createdAt: nowShort(),
      distillMeta: {
        branchId: activeBranch.id,
        topic: activeBranch.topic,
        spaceTitle,
        toMemory: payload.toMemory,
      },
    };

    setThreads((prev) =>
      prev.map((t) =>
        t.id === activeBranch.parentThreadId
          ? { ...t, messages: [...t.messages, distillNode] }
          : t
      )
    );
    setBranches((prev) =>
      prev.map((b) => (b.id === activeBranch.id ? { ...b, status: 'distilled' } : b))
    );
    setActiveBranchId(null);
    notify('已沉淀支线结论回主线');
  };

  const commandItems = useMemo<SearchableItem<CommandAux>[]>(() => {
    return [
      ...threads.map((t) => ({
        id: `thread-${t.id}`,
        label: t.title,
        auxiliaryData: {
          group: '对话',
          hint: t.updatedAt,
          run: () => {
            setActiveThreadId(t.id);
            setActiveBranchId(null);
            setView('chat');
          },
        },
      })),
      ...branches.map((b) => ({
        id: `branch-${b.id}`,
        label: b.topic,
        auxiliaryData: {
          group: '支线',
          hint: b.status === 'distilled' ? '已沉淀' : '进行中',
          run: () => {
            setActiveThreadId(b.parentThreadId);
            setActiveBranchId(b.id);
            setView('chat');
          },
        },
      })),
      {
        id: 'go-moments',
        label: '前往动态',
        auxiliaryData: {
          group: '视图',
          run: () => {
            setHasUnreadMoment(false);
            setView('moments');
          },
        },
      },
      {
        id: 'go-spaces',
        label: '前往空间',
        auxiliaryData: { group: '视图', run: () => setView('spaces') },
      },
      {
        id: 'go-inbox',
        label: '前往待确认',
        auxiliaryData: {
          group: '视图',
          hint: pendingCount > 0 ? `${pendingCount} 项` : undefined,
          run: () => setView('inbox'),
        },
      },
      {
        id: 'go-lab',
        label: '前往实验室',
        auxiliaryData: { group: '视图', run: () => setView('lab') },
      },
      ...ACCENT_OPTIONS.map((opt) => ({
        id: `accent-${opt.id}`,
        label: `点缀色：${opt.label}`,
        auxiliaryData: {
          group: '外观',
          hint: accent === opt.id ? '当前' : undefined,
          run: () => onAccentChange(opt.id),
        },
      })),
      {
        id: 'toggle-mode',
        label: colorMode === 'dark' ? '切换浅色外观' : '切换深色外观',
        auxiliaryData: {
          group: '外观',
          run: () => onColorModeChange(colorMode === 'dark' ? 'light' : 'dark'),
        },
      },
    ];
  }, [threads, branches, pendingCount, accent, colorMode, onAccentChange, onColorModeChange]);

  const commandSource = useMemo(() => createStaticSource(commandItems), [commandItems]);
  const autonomyText =
    autonomy === 'guarded' ? '审慎' : autonomy === 'balanced' ? '均衡' : '自由研究';
  const activeAccentOption =
    ACCENT_OPTIONS.find((o) => o.id === accent) || ACCENT_OPTIONS[0];

  const palettePopoverContent = (
    <div className="fa-pop-palette">
      <div className="fa-pop-grid">
        {ACCENT_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            className="fa-pop-swatch"
            data-active={accent === opt.id ? 'true' : 'false'}
            onClick={() => {
              onAccentChange(opt.id);
              setPaletteOpen(false);
            }}
          >
            <span className="fa-pop-dot" style={{ backgroundColor: opt.swatch }} />
            <span>{opt.label}</span>
          </button>
        ))}
      </div>
    </div>
  );

  // Clean 3-zone native macOS sidebar (NO lonely bottom collapse chevron!)
  const sideNav = (
    <SideNav
      resizable={{ defaultWidth: 232, minWidth: 208, maxWidth: 280, autoSaveId: 'forma-nav-v3' }}
      header={
        <div className="fa-rail-top">
          <div className="fa-rail-brand">
            <span
              className="fa-presence"
              data-alive={streaming || branchStreaming ? 'true' : 'false'}
            />
            <span>个人空间</span>
          </div>
          <HStack gap={0.5} align="center">
            <button
              type="button"
              className="fa-icon-btn"
              title="新对话"
              aria-label="新对话"
              onClick={() => setNewThreadOpen(true)}
            >
              <SquarePen size={14} strokeWidth={1.45} />
            </button>
            <button
              type="button"
              className="fa-icon-btn"
              title="收起侧栏 ⌘\\"
              aria-label="收起侧栏"
              onClick={() => setNavCollapsed(true)}
            >
              <PanelLeft size={14} strokeWidth={1.45} />
            </button>
          </HStack>
        </div>
      }
      footer={
        <div className="fa-rail-footer">
          <button
            type="button"
            className="fa-settings-btn"
            onClick={() => setSettingsOpen(true)}
          >
            <Settings size={14} strokeWidth={1.45} />
            <span>设置</span>
          </button>
          <HStack gap={0.5} align="center">
            <Popover
              isOpen={paletteOpen}
              onOpenChange={setPaletteOpen}
              placement="above"
              alignment="end"
              padding={0}
              content={palettePopoverContent}
            >
              <button
                type="button"
                className="fa-icon-btn"
                title={`点缀色：${activeAccentOption.label}`}
                aria-label="切换点缀色"
              >
                <span className="fa-swatch-ring">
                  <i />
                </span>
              </button>
            </Popover>
            <button
              type="button"
              className="fa-icon-btn"
              title={colorMode === 'dark' ? '浅色外观' : '深色外观'}
              aria-label="切换浅色或深色外观"
              onClick={() => onColorModeChange(colorMode === 'dark' ? 'light' : 'dark')}
            >
              {colorMode === 'dark' ? (
                <Sun size={14} strokeWidth={1.45} />
              ) : (
                <Moon size={14} strokeWidth={1.45} />
              )}
            </button>
          </HStack>
        </div>
      }
    >
      {/* Zone 1: Primary views */}
      <div className="fa-rail-group">
        <button
          type="button"
          className="fa-nav-row"
          data-active={view === 'chat' ? 'true' : 'false'}
          onClick={() => setView('chat')}
        >
          <span className="fa-nav-ico">
            <NavChatIcon active={view === 'chat'} />
          </span>
          <span>对话</span>
        </button>
        <button
          type="button"
          className="fa-nav-row"
          data-active={view === 'moments' ? 'true' : 'false'}
          onClick={() => {
            setHasUnreadMoment(false);
            setView('moments');
          }}
        >
          <span className="fa-nav-ico">
            <NavMomentsIcon active={view === 'moments'} />
          </span>
          <span>动态</span>
          {hasUnreadMoment && <span className="fa-nav-dot" aria-label="有新动态" />}
        </button>
        <button
          type="button"
          className="fa-nav-row"
          data-active={view === 'spaces' ? 'true' : 'false'}
          onClick={() => setView('spaces')}
        >
          <span className="fa-nav-ico">
            <NavSpacesIcon active={view === 'spaces'} />
          </span>
          <span>空间</span>
        </button>

        <div className="fa-nav-spacer" />

        <button
          type="button"
          className="fa-nav-row"
          data-active={view === 'inbox' ? 'true' : 'false'}
          onClick={() => setView('inbox')}
        >
          <span className="fa-nav-ico">
            <NavInboxIcon active={view === 'inbox'} />
          </span>
          <span>待确认</span>
          {pendingCount > 0 && <span className="fa-nav-count">{pendingCount}</span>}
        </button>
        <button
          type="button"
          className="fa-nav-row"
          data-active={view === 'lab' ? 'true' : 'false'}
          onClick={() => setView('lab')}
        >
          <span className="fa-nav-ico">
            <NavLabIcon active={view === 'lab'} />
          </span>
          <span>实验室</span>
        </button>
      </div>

      <div className="fa-nav-hairline" />

      {/* Zone 2: Recent threads with parallel branches nested naturally beneath parent */}
      <div className="fa-rail-section-title">
        <span>最近对话</span>
        <button
          type="button"
          className="fa-icon-btn"
          style={{ width: 22, height: 22 }}
          title="新建对话"
          aria-label="新建对话"
          onClick={() => setNewThreadOpen(true)}
        >
          <Plus size={12} strokeWidth={1.5} />
        </button>
      </div>
      <div className="fa-rail-group">
        {threads.map((t) => {
          const isCurrentThread = view === 'chat' && activeThreadId === t.id && !activeBranchId;
          const childBranches = branches.filter((b) => b.parentThreadId === t.id);
          return (
            <React.Fragment key={t.id}>
              <button
                type="button"
                className="fa-thread-row"
                data-active={isCurrentThread ? 'true' : 'false'}
                onClick={() => {
                  setActiveThreadId(t.id);
                  setActiveBranchId(null);
                  setView('chat');
                }}
              >
                <span className="fa-thread-label">{t.title}</span>
              </button>
              {childBranches.map((b) => {
                const isCurrentBranch = view === 'chat' && activeBranchId === b.id;
                return (
                  <button
                    key={b.id}
                    type="button"
                    className="fa-thread-row is-branch"
                    data-active={isCurrentBranch ? 'true' : 'false'}
                    data-distilled={b.status === 'distilled' ? 'true' : 'false'}
                    onClick={() => {
                      setActiveThreadId(b.parentThreadId);
                      setActiveBranchId(b.id);
                      setView('chat');
                    }}
                  >
                    <CornerDownRight
                      size={11}
                      strokeWidth={1.45}
                      style={{ flexShrink: 0, opacity: 0.65 }}
                    />
                    <span className="fa-thread-label">{b.topic}</span>
                    {b.status === 'distilled' && (
                      <Check
                        size={11}
                        strokeWidth={1.6}
                        style={{ color: 'var(--color-text-disabled)', flexShrink: 0 }}
                      />
                    )}
                  </button>
                );
              })}
            </React.Fragment>
          );
        })}
      </div>
    </SideNav>
  );

  return (
    <>
      <AppShell variant="wash" height="fill" sideNav={navCollapsed ? undefined : sideNav}>
        {view === 'chat' && (
          <ChatView
            navCollapsed={navCollapsed}
            onExpandNav={() => setNavCollapsed(false)}
            threadTitle={activeThread.title}
            messages={activeThread.messages}
            streaming={streaming}
            onSend={sendMainMessage}
            onStop={stopMainStream}
            onOpenCommand={() => setCommandOpen(true)}
            onOpenSettings={() => setSettingsOpen(true)}
            modelSummary={`默认模型 · ${autonomyText}`}
            activeBranch={activeBranch}
            branchStreaming={branchStreaming}
            spaces={spaces}
            onCreateBranch={createBranch}
            onSelectBranchById={(id) => setActiveBranchId(id)}
            onCloseBranch={() => setActiveBranchId(null)}
            onSendBranchMessage={sendBranchMessage}
            onDistillBranch={distillBranch}
          />
        )}

        {view === 'moments' && (
          <MomentsView
            navCollapsed={navCollapsed}
            onExpandNav={() => setNavCollapsed(false)}
            moments={moments}
            lastCheckNote={lastCheckNote}
            onTriggerExplore={() => {
              setLastCheckNote(`上次巡检 ${nowShort()} · 记录了 1 条新进展`);
              setMoments((prev) => [
                {
                  id: `mo_${Date.now()}`,
                  category: '整理',
                  title: '核对完昨天两段通勤录音的时间轴',
                  content:
                    '两段弱网下补传的分片已经按录制时间对齐，没有重复切片，原始音频归档完整。',
                  createdAt: nowShort(),
                  dayLabel: '刚刚',
                  originCount: 1,
                },
                ...prev,
              ]);
              notify('已完成一次巡检');
            }}
            onReact={(id, reaction) => {
              setMoments((prev) =>
                prev.map((m) =>
                  m.id === id
                    ? { ...m, reaction: m.reaction === reaction ? undefined : reaction }
                    : m
                )
              );
            }}
            onToBranch={(moment) => {
              const nb: MockBranch = {
                id: `br_${Date.now()}`,
                parentThreadId: activeThreadId,
                anchorExcerpt: moment.title,
                topic: moment.title.slice(0, 16),
                status: 'active',
                messages: [
                  {
                    id: `bm_${Date.now()}`,
                    role: 'assistant',
                    content: `从动态「${moment.title}」延伸出来的讨论：\n\n${moment.content}`,
                    createdAt: nowShort(),
                  },
                ],
              };
              setBranches((prev) => [nb, ...prev]);
              setActiveBranchId(nb.id);
              setView('chat');
            }}
            onToSpace={(moment) => {
              setSpaces((prev) =>
                prev.map((sp, i) =>
                  i === 0 ? { ...sp, brief: `${sp.brief}\n\n— 来自动态：${moment.title}` } : sp
                )
              );
              setView('spaces');
              notify('已收进空间笔记');
            }}
          />
        )}

        {view === 'spaces' && (
          <SpacesView
            navCollapsed={navCollapsed}
            onExpandNav={() => setNavCollapsed(false)}
            spaces={spaces}
            works={works}
            onCreateSpace={(owner, title, subtitle) => {
              const ns: MockSpace = {
                id: `sp_${Date.now()}`,
                owner,
                title,
                subtitle,
                brief: '记录背景、线索与阶段性结论…',
                checklist: [],
                artifacts: [],
              };
              setSpaces((prev) => [ns, ...prev]);
              notify(`已创建「${title}」`);
            }}
            onSaveBrief={(spaceId, brief) => {
              setSpaces((prev) => prev.map((s) => (s.id === spaceId ? { ...s, brief } : s)));
              notify('已保存简报');
            }}
            onToggleCheck={(spaceId, itemId) => {
              setSpaces((prev) =>
                prev.map((s) =>
                  s.id === spaceId
                    ? {
                        ...s,
                        checklist: s.checklist.map((c) =>
                          c.id === itemId ? { ...c, done: !c.done } : c
                        ),
                      }
                    : s
                )
              );
            }}
            onAddCheck={(spaceId, text) => {
              setSpaces((prev) =>
                prev.map((s) =>
                  s.id === spaceId
                    ? {
                        ...s,
                        checklist: [...s.checklist, { id: `chk_${Date.now()}`, text, done: false }],
                      }
                    : s
                )
              );
            }}
            onToggleWorkStatus={(workId) => {
              setWorks((prev) =>
                prev.map((w) =>
                  w.id === workId
                    ? { ...w, status: w.status === 'running' ? 'paused' : 'running' }
                    : w
                )
              );
            }}
          />
        )}

        {view === 'inbox' && (
          <InboxView
            navCollapsed={navCollapsed}
            onExpandNav={() => setNavCollapsed(false)}
            approvals={approvals}
            onDecide={(id, decision) => {
              setApprovals((prev) =>
                prev.map((a) => (a.id === id ? { ...a, status: decision } : a))
              );
              notify(decision === 'approved' ? '已批准并落盘' : '已搁置');
            }}
          />
        )}

        {view === 'lab' && (
          <LabView
            navCollapsed={navCollapsed}
            onExpandNav={() => setNavCollapsed(false)}
            experiments={experiments}
            onRunExperiment={() => {
              const ne: MockExperiment = {
                id: `exp-${205 + experiments.length}`,
                kind: 'code',
                module: 'src/agent/memory.ts',
                hypothesis: '降低停用词片段对短查询 BM25 评分的稀释，复测 held_out 边界。',
                verdict: 'improved',
                decision: 'live_trial',
                createdAt: nowShort(),
                baselineHash: 'c7f19d3e04',
                splits: [
                  {
                    split: 'held_out',
                    recallBefore: '78.0%',
                    recallAfter: '80.2%',
                    delta: '+2.2%',
                    mrr: '0.78 → 0.81',
                    resurrection: '0.0%',
                    tokens: '425 → 422',
                  },
                ],
              };
              setExperiments((prev) => [ne, ...prev]);
              notify('隔离副本回放完成');
            }}
            onPromote={(id) => {
              setExperiments((prev) =>
                prev.map((e) => (e.id === id ? { ...e, decision: 'promoted' } : e))
              );
              notify('已转正为稳定基线');
            }}
            onRollback={(id) => {
              setExperiments((prev) =>
                prev.map((e) => (e.id === id ? { ...e, decision: 'recorded' } : e))
              );
              notify('已回滚至原基线');
            }}
          />
        )}
      </AppShell>

      <CommandPalette
        isOpen={commandOpen}
        onOpenChange={setCommandOpen}
        searchSource={commandSource}
        label="快速跳转"
        emptySearchText="没有匹配的对话或指令"
        onValueChange={(val) => {
          const hit = commandItems.find((i) => i.id === val);
          if (hit?.auxiliaryData?.run) {
            hit.auxiliaryData.run();
            setCommandOpen(false);
          }
        }}
        renderItem={(item) => (
          <HStack justify="between" align="center" width="100%" gap={3}>
            <Text size="sm">{item.label}</Text>
            {item.auxiliaryData?.hint && (
              <span className="fa-nav-subtle fa-num">{item.auxiliaryData.hint}</span>
            )}
          </HStack>
        )}
      />

      <Dialog isOpen={newThreadOpen} onOpenChange={setNewThreadOpen} width={400}>
        <Layout
          header={<DialogHeader title="新建对话" onOpenChange={setNewThreadOpen} />}
          content={
            <LayoutContent>
              <TextInput
                label="话题标题"
                value={newThreadTitle}
                onChange={setNewThreadTitle}
                placeholder="留空则直接开始"
                onKeyDown={(e: any) => {
                  if (e.key === 'Enter') {
                    const nt: MockThread = {
                      id: `t_${Date.now()}`,
                      title: newThreadTitle.trim() || '新对话',
                      updatedAt: '刚刚',
                      messages: [],
                    };
                    setThreads((prev) => [nt, ...prev]);
                    setActiveThreadId(nt.id);
                    setActiveBranchId(null);
                    setView('chat');
                    setNewThreadTitle('');
                    setNewThreadOpen(false);
                  }
                }}
              />
            </LayoutContent>
          }
          footer={
            <LayoutFooter>
              <HStack gap={2} justify="end" width="100%">
                <Button
                  label="取消"
                  variant="ghost"
                  size="sm"
                  onClick={() => setNewThreadOpen(false)}
                />
                <Button
                  label="开始"
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    const nt: MockThread = {
                      id: `t_${Date.now()}`,
                      title: newThreadTitle.trim() || '新对话',
                      updatedAt: '刚刚',
                      messages: [],
                    };
                    setThreads((prev) => [nt, ...prev]);
                    setActiveThreadId(nt.id);
                    setActiveBranchId(null);
                    setView('chat');
                    setNewThreadTitle('');
                    setNewThreadOpen(false);
                  }}
                />
              </HStack>
            </LayoutFooter>
          }
        />
      </Dialog>

      <Drawer
        isOpen={settingsOpen}
        onOpenChange={setSettingsOpen}
        side="right"
        width={400}
        label="设置"
      >
        <Layout
          header={<DrawerHeader title="设置" onOpenChange={setSettingsOpen} />}
          content={
            <LayoutContent>
              <VStack gap={5} style={{ paddingTop: 10 }}>
                <VStack gap={2}>
                  <Text size="xsm" weight="medium" color="secondary">
                    点缀色
                  </Text>
                  <div className="fa-accent-grid">
                    {ACCENT_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className="fa-accent-option"
                        data-active={accent === opt.id ? 'true' : 'false'}
                        onClick={() => onAccentChange(opt.id)}
                      >
                        <span
                          className="fa-accent-option-dot"
                          style={{ backgroundColor: opt.swatch }}
                        />
                        <span>{opt.label}</span>
                      </button>
                    ))}
                  </div>
                </VStack>

                <VStack gap={2}>
                  <Text size="xsm" weight="medium" color="secondary">
                    外观
                  </Text>
                  <SegmentedControl
                    label="外观模式"
                    layout="fill"
                    size="sm"
                    value={colorMode}
                    onChange={(v) => onColorModeChange(v as ColorMode)}
                  >
                    <SegmentedControlItem value="light" label="浅色" />
                    <SegmentedControlItem value="dark" label="深色" />
                    <SegmentedControlItem value="system" label="跟随系统" />
                  </SegmentedControl>
                </VStack>

                <div style={{ height: 1, background: 'var(--color-border)' }} />

                <VStack gap={2}>
                  <Text size="xsm" weight="medium" color="secondary">
                    自主边界
                  </Text>
                  <SegmentedControl
                    label="自主权限"
                    layout="fill"
                    size="sm"
                    value={autonomy}
                    onChange={(v) => setAutonomy(v as any)}
                  >
                    <SegmentedControlItem value="guarded" label="审慎" />
                    <SegmentedControlItem value="balanced" label="均衡" />
                    <SegmentedControlItem value="research" label="自由研究" />
                  </SegmentedControl>
                </VStack>

                <VStack gap={3}>
                  <HStack justify="between" align="center" gap={3}>
                    <VStack gap={0.5}>
                      <Text size="sm" weight="medium">
                        允许自主提议档案微调
                      </Text>
                      <Text size="xsm" color="secondary">
                        变更保留历史快照，进入待确认
                      </Text>
                    </VStack>
                    <Switch
                      label="允许自主提议档案微调"
                      isLabelHidden
                      value={allowSelfEdit}
                      onChange={setAllowSelfEdit}
                    />
                  </HStack>

                  <HStack justify="between" align="center" gap={3}>
                    <VStack gap={0.5}>
                      <Text size="sm" weight="medium">
                        暂停后台调度
                      </Text>
                      <Text size="xsm" color="secondary">
                        停止例行唤醒与热缓存顺风车
                      </Text>
                    </VStack>
                    <Switch
                      label="暂停后台调度"
                      isLabelHidden
                      value={pauseBg}
                      onChange={setPauseBg}
                    />
                  </HStack>
                </VStack>
              </VStack>
            </LayoutContent>
          }
        />
      </Drawer>
    </>
  );
}

export function App() {
  const [accent, setAccent] = useState<AccentId>(() => {
    const saved = localStorage.getItem('forma_accent') as AccentId | null;
    return saved && ACCENT_OPTIONS.some((o) => o.id === saved) ? saved : 'slate';
  });
  const [colorMode, setColorMode] = useState<ColorMode>(() => {
    const saved = localStorage.getItem('forma_mode') as ColorMode | null;
    return saved === 'light' || saved === 'dark' || saved === 'system' ? saved : 'light';
  });

  useEffect(() => {
    document.documentElement.dataset.formaAccent = accent;
    localStorage.setItem('forma_accent', accent);
  }, [accent]);

  useEffect(() => {
    localStorage.setItem('forma_mode', colorMode);
  }, [colorMode]);

  return (
    <Theme theme={neutralTheme} mode={colorMode}>
      <InnerPrototype
        accent={accent}
        colorMode={colorMode}
        onAccentChange={setAccent}
        onColorModeChange={setColorMode}
      />
    </Theme>
  );
}

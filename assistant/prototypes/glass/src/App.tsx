import React, { useEffect, useMemo, useState } from 'react';
import {
  Button,
  Glass,
  Input,
  Modal,
  SegmentedControl,
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarSeparator,
  SidebarTrigger,
  Switch,
  Toolbar,
  ToolbarTitle,
} from 'glisse';
import {
  Activity,
  FlaskConical,
  FolderKanban,
  GitBranch,
  MessageSquare,
  Moon,
  PanelRight,
  Plus,
  Settings,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import { AmbientBackdrop, type AtmosphereId } from './components/AmbientBackdrop';
import type { InspectorTarget } from './components/CompanionInspector';
import {
  createSeedData,
  type ApprovalRecord,
  type ChatTurn,
  type ExperimentRecord,
  type Locale,
  type PulseItem,
  type SideBranch,
  type SpaceRecord,
  type TempoMode,
  type ThreadRecord,
} from './data';
import { ApprovalsView } from './views/ApprovalsView';
import { ConversationView } from './views/ConversationView';
import { EvolutionView } from './views/EvolutionView';
import { PulseView } from './views/PulseView';
import { SpacesView } from './views/SpacesView';

type SectionId = 'chat' | 'pulse' | 'spaces' | 'approvals' | 'evolution';

function shortNow(locale: Locale): string {
  return new Date().toLocaleTimeString(locale === 'en' ? 'en-US' : 'zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function App() {
  const [locale, setLocale] = useState<Locale>(() => {
    try {
      const qs = new URLSearchParams(window.location.search).get('lang');
      if (qs === 'en' || qs === 'zh') return qs;
      const saved = localStorage.getItem('glass_locale');
      if (saved === 'en' || saved === 'zh') return saved;
    } catch {
      // ignore
    }
    return 'zh';
  });

  const [atmosphere, setAtmosphere] = useState<AtmosphereId>(() => {
    try {
      const qs = new URLSearchParams(window.location.search).get('atm');
      if (qs === 'limestone' || qs === 'mist' || qs === 'obsidian') return qs;
      const saved = localStorage.getItem('glass_atmosphere');
      if (saved === 'limestone' || saved === 'mist' || saved === 'obsidian') return saved;
    } catch {
      // ignore
    }
    return 'limestone';
  });

  const isDark = atmosphere === 'obsidian';

  useEffect(() => {
    document.documentElement.lang = locale === 'en' ? 'en' : 'zh-CN';
    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
    document.title = locale === 'en' ? 'Studio — Personal Agent' : 'Studio — 个人助手工作台';
    try {
      localStorage.setItem('glass_locale', locale);
      localStorage.setItem('glass_atmosphere', atmosphere);
    } catch {
      // ignore
    }
  }, [locale, atmosphere, isDark]);

  const initial = useMemo(() => createSeedData(locale), []);
  const [section, setSection] = useState<SectionId>('chat');
  const [tempo, setTempo] = useState<TempoMode>('balanced');
  const [threads, setThreads] = useState<ThreadRecord[]>(initial.threads);
  const [activeThreadId, setActiveThreadId] = useState<string>('main');
  const [branches, setBranches] = useState<SideBranch[]>(initial.branches);
  const [pulse, setPulse] = useState<PulseItem[]>(initial.pulse);
  const [spaces, setSpaces] = useState<SpaceRecord[]>(initial.spaces);
  const [approvals, setApprovals] = useState<ApprovalRecord[]>(initial.approvals);
  const [experiments, setExperiments] = useState<ExperimentRecord[]>(initial.experiments);
  const [starters, setStarters] = useState(initial.starters);
  const [lastCheckTime, setLastCheckTime] = useState('09:40');
  const [unreadPulse, setUnreadPulse] = useState(true);

  const [inspector, setInspector] = useState<InspectorTarget | null>(null);
  const [branchDraftOpen, setBranchDraftOpen] = useState(false);
  const [focusedSpaceId, setFocusedSpaceId] = useState<string | null>(null);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [newThreadOpen, setNewThreadOpen] = useState(false);
  const [newThreadTitle, setNewThreadTitle] = useState('');
  const [quietWatch, setQuietWatch] = useState(true);
  const [isolatedTrial, setIsolatedTrial] = useState(true);
  const [toast, setToast] = useState<string | null>(null);

  // Sync seed language when locale toggles
  const [seededLocale, setSeededLocale] = useState<Locale>(locale);
  useEffect(() => {
    if (seededLocale === locale) return;
    setSeededLocale(locale);
    const next = createSeedData(locale);
    setThreads(next.threads);
    setBranches(next.branches);
    setPulse(next.pulse);
    setSpaces(next.spaces);
    setApprovals(next.approvals);
    setExperiments(next.experiments);
    setStarters(next.starters);
    setActiveThreadId('main');
    setInspector(null);
  }, [locale, seededLocale]);

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2400);
  };

  const activeThread = threads.find((t) => t.id === activeThreadId) || threads[0];
  const threadBranches = branches.filter((b) => b.parentThreadId === activeThread.id);
  const pendingApprovals = approvals.filter((a) => a.status === 'pending').length;

  const handleSendMain = (content: string) => {
    const tNow = shortNow(locale);
    const reply =
      locale === 'en'
        ? `Noted. Keeping "${content.slice(0, 48)}" aligned with your active spaces. You can pull a parallel branch from this message anytime without polluting the main timeline.`
        : `记下了。已将「${content.slice(0, 32)}」纳入当前主线上下文；如果想针对某一点发散拆解，可以随时从这条消息拉出旁聊。`;

    setThreads((prev) =>
      prev.map((th) =>
        th.id === activeThread.id
          ? {
              ...th,
              title:
                th.turns.length === 0 && (th.title === '新对话' || th.title === 'New Thread')
                  ? content.slice(0, locale === 'en' ? 24 : 14)
                  : th.title,
              updatedAt: locale === 'en' ? 'Now' : '刚刚',
              turns: [
                ...th.turns,
                { id: `u_${Date.now()}`, role: 'user', time: tNow, paragraphs: [content] },
                { id: `a_${Date.now() + 1}`, role: 'assistant', time: tNow, paragraphs: [reply] },
              ],
            }
          : th
      )
    );
  };

  const handleCreateBranch = (topic: string, anchor?: ChatTurn) => {
    const nb: SideBranch = {
      id: `br_${Date.now()}`,
      parentThreadId: activeThread.id,
      anchorTurnId: anchor?.id,
      anchorExcerpt: anchor ? anchor.paragraphs.join(' ').slice(0, 96) : undefined,
      topic,
      status: 'active',
      turns: [
        {
          id: `ba_${Date.now()}`,
          role: 'assistant',
          time: shortNow(locale),
          paragraphs: [
            locale === 'en'
              ? `Opened an isolated branch for **${topic}**. Explore freely here and distill the takeaway back whenever you are ready.`
              : `已为「**${topic}**」拉出独立旁聊。这里的推演不会污染主线上下文，聊出结论后可一键沉淀回去。`,
          ],
        },
      ],
    };
    setBranches((prev) => [nb, ...prev]);
    setSection('chat');
    setInspector({ kind: 'branch', id: nb.id });
  };

  const handleSendBranchMessage = (branchId: string, content: string) => {
    const tNow = shortNow(locale);
    const reply =
      locale === 'en'
        ? `Logged inside this branch. If this resolves your question on "${content.slice(0, 36)}", click Distill at the top to fold a concise summary back into the main thread.`
        : `已在旁聊里记录。如果关于「${content.slice(0, 26)}」的边界已经核对清楚，随时点上方「沉淀回主线」带回精简结论。`;

    setBranches((prev) =>
      prev.map((br) =>
        br.id === branchId
          ? {
              ...br,
              turns: [
                ...br.turns,
                { id: `bu_${Date.now()}`, role: 'user', time: tNow, paragraphs: [content] },
                { id: `ba_${Date.now() + 1}`, role: 'assistant', time: tNow, paragraphs: [reply] },
              ],
            }
          : br
      )
    );
  };

  const handleDistillBranch = (branchId: string, summary: string, spaceId: string | null) => {
    const br = branches.find((b) => b.id === branchId);
    if (!br) return;
    const sp = spaceId ? spaces.find((s) => s.id === spaceId) : undefined;
    const distillTurn: ChatTurn = {
      id: `d_${Date.now()}`,
      role: 'distill',
      time: shortNow(locale),
      paragraphs: [],
      distill: {
        branchId: br.id,
        topic: br.topic,
        spaceTitle: sp?.title,
        summary,
      },
    };
    setThreads((prev) =>
      prev.map((th) =>
        th.id === br.parentThreadId ? { ...th, turns: [...th.turns, distillTurn] } : th
      )
    );
    setBranches((prev) =>
      prev.map((b) => (b.id === br.id ? { ...b, status: 'distilled', spaceId: sp?.id } : b))
    );
    if (sp) {
      setSpaces((prev) =>
        prev.map((s) =>
          s.id === sp.id
            ? {
                ...s,
                docs: [
                  {
                    id: `doc_${Date.now()}`,
                    title: br.topic,
                    version: 'v1',
                    summary: locale === 'en' ? 'Distilled from parallel branch' : '从平行旁聊沉淀',
                    content: summary,
                  },
                  ...s.docs,
                ],
              }
            : s
        )
      );
    }
    notify(locale === 'en' ? 'Distilled back into main thread' : '已将结论沉淀回主线');
  };

  const handleDecideApproval = (id: string, decision: 'approved' | 'deferred') => {
    setApprovals((prev) => prev.map((a) => (a.id === id ? { ...a, status: decision } : a)));
    if (id === 'apr-2' && decision === 'approved') {
      setExperiments((prev) =>
        prev.map((e) => (e.id === 'exp-204' ? { ...e, status: 'promoted' } : e))
      );
    }
    notify(
      decision === 'approved'
        ? locale === 'en'
          ? 'Approved with local snapshot'
          : '已批准写入并留存本地快照'
        : locale === 'en'
          ? 'Deferred for now'
          : '已暂缓处理'
    );
  };

  const handleUndoApproval = (id: string) => {
    setApprovals((prev) => prev.map((a) => (a.id === id ? { ...a, status: 'pending' } : a)));
    if (id === 'apr-2') {
      setExperiments((prev) =>
        prev.map((e) => (e.id === 'exp-204' ? { ...e, status: 'live_trial' } : e))
      );
    }
    notify(locale === 'en' ? 'Reverted to pending' : '已撤回至待确认');
  };

  const handleToggleChecklist = (spaceId: string, itemId: string) => {
    setSpaces((prev) =>
      prev.map((s) =>
        s.id === spaceId
          ? {
              ...s,
              checklist: s.checklist.map((c) => (c.id === itemId ? { ...c, done: !c.done } : c)),
            }
          : s
      )
    );
  };

  const handleCreateNewThread = () => {
    const nt: ThreadRecord = {
      id: `t_${Date.now()}`,
      title: newThreadTitle.trim() || (locale === 'en' ? 'New Thread' : '新对话'),
      updatedAt: locale === 'en' ? 'Now' : '刚刚',
      turns: [],
    };
    setThreads((prev) => [nt, ...prev]);
    setActiveThreadId(nt.id);
    setInspector(null);
    setSection('chat');
    setNewThreadTitle('');
    setNewThreadOpen(false);
  };

  const toolbarTitleMap: Record<SectionId, { title: string; subtitle?: string }> = {
    chat: {
      title: activeThread.title,
      subtitle:
        inspector?.kind === 'branch'
          ? branches.find((b) => b.id === inspector.id)?.topic
          : threadBranches.length > 0
            ? locale === 'en'
              ? `${threadBranches.length} branches`
              : `${threadBranches.length} 条旁聊`
            : undefined,
    },
    pulse: { title: locale === 'en' ? 'Pulse' : '动态' },
    spaces: { title: locale === 'en' ? 'Spaces' : '空间' },
    approvals: { title: locale === 'en' ? 'Approvals' : '待确认' },
    evolution: { title: locale === 'en' ? 'Evolution' : '演化实验' },
  };

  return (
    <>
      <AmbientBackdrop atmosphere={atmosphere} />

      <div className="g-root">
        <SidebarProvider defaultOpen>
          <Sidebar collapsible="offcanvas">
            <SidebarHeader>
              <div className="g-sidebar-brand">
                <span className="g-wordmark">
                  {locale === 'en' ? 'Studio' : 'Studio 工作台'}
                </span>
                <Button
                  size="sm"
                  variant="glass"
                  icon={<Plus />}
                  aria-label={locale === 'en' ? 'New conversation' : '新建对话'}
                  onClick={() => setNewThreadOpen(true)}
                />
              </div>
            </SidebarHeader>

            <SidebarContent>
              {/* Primary Daily Living Space (Strictly 3 core items) */}
              <SidebarGroup>
                <SidebarGroupLabel>{locale === 'en' ? 'Daily' : '日常'}</SidebarGroupLabel>
                <SidebarGroupContent>
                  <SidebarMenu>
                    <SidebarMenuItem>
                      <SidebarMenuButton
                        isActive={section === 'chat'}
                        onClick={() => setSection('chat')}
                      >
                        <MessageSquare size={15} strokeWidth={1.7} />
                        <span>{locale === 'en' ? 'Conversation' : '对话'}</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>

                    <SidebarMenuItem>
                      <SidebarMenuButton
                        isActive={section === 'pulse'}
                        onClick={() => {
                          setSection('pulse');
                          setUnreadPulse(false);
                        }}
                      >
                        <Activity size={15} strokeWidth={1.7} />
                        <span>{locale === 'en' ? 'Pulse' : '动态'}</span>
                        {unreadPulse && <SidebarMenuBadge>1</SidebarMenuBadge>}
                      </SidebarMenuButton>
                    </SidebarMenuItem>

                    <SidebarMenuItem>
                      <SidebarMenuButton
                        isActive={section === 'spaces'}
                        onClick={() => setSection('spaces')}
                      >
                        <FolderKanban size={15} strokeWidth={1.7} />
                        <span>{locale === 'en' ? 'Spaces' : '空间'}</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>

              {/* Active Threads & Nested Parallel Side Chats */}
              <SidebarGroup>
                <SidebarGroupLabel>
                  {locale === 'en' ? 'Threads & Branches' : '对话与旁聊'}
                </SidebarGroupLabel>
                <SidebarGroupContent>
                  <SidebarMenu>
                    {threads.map((th) => {
                      const subs = branches.filter((b) => b.parentThreadId === th.id);
                      const isCurrent =
                        section === 'chat' && activeThread.id === th.id && !inspector;
                      return (
                        <SidebarMenuItem key={th.id}>
                          <SidebarMenuButton
                            isActive={isCurrent}
                            onClick={() => {
                              setActiveThreadId(th.id);
                              setInspector(null);
                              setSection('chat');
                            }}
                          >
                            <span className="g-ellipsis" style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {th.title}
                            </span>
                            <SidebarMenuBadge>{th.updatedAt}</SidebarMenuBadge>
                          </SidebarMenuButton>

                          {subs.length > 0 && (
                            <SidebarMenuSub>
                              {subs.map((br) => (
                                <SidebarMenuSubItem key={br.id}>
                                  <SidebarMenuSubButton
                                    isActive={
                                      section === 'chat' &&
                                      inspector?.kind === 'branch' &&
                                      inspector.id === br.id
                                    }
                                    className={br.status === 'distilled' ? 'g-branch-dim' : undefined}
                                    onClick={() => {
                                      setActiveThreadId(th.id);
                                      setSection('chat');
                                      setInspector({ kind: 'branch', id: br.id });
                                    }}
                                  >
                                    <GitBranch size={12} strokeWidth={1.6} />
                                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                      {br.topic}
                                    </span>
                                  </SidebarMenuSubButton>
                                </SidebarMenuSubItem>
                              ))}
                            </SidebarMenuSub>
                          )}
                        </SidebarMenuItem>
                      );
                    })}
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
            </SidebarContent>

            {/* Separated Trust & Evolution Backroom Footer */}
            <SidebarFooter>
              <SidebarSeparator />
              <SidebarGroup>
                <SidebarGroupLabel>
                  {locale === 'en' ? 'Trust & Evolution' : '信任与演化'}
                </SidebarGroupLabel>
                <SidebarGroupContent>
                  <SidebarMenu>
                    <SidebarMenuItem>
                      <SidebarMenuButton
                        isActive={section === 'approvals'}
                        onClick={() => setSection('approvals')}
                      >
                        <ShieldCheck size={15} strokeWidth={1.7} />
                        <span>{locale === 'en' ? 'Approvals' : '待确认'}</span>
                        {pendingApprovals > 0 && (
                          <SidebarMenuBadge>{pendingApprovals}</SidebarMenuBadge>
                        )}
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                    <SidebarMenuItem>
                      <SidebarMenuButton
                        isActive={section === 'evolution'}
                        onClick={() => setSection('evolution')}
                      >
                        <FlaskConical size={15} strokeWidth={1.7} />
                        <span>{locale === 'en' ? 'Evolution' : '演化实验'}</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>

              <div className="g-sidebar-foot-bar">
                <Button
                  size="sm"
                  variant="glass"
                  icon={<Settings />}
                  onClick={() => setSettingsOpen(true)}
                >
                  {locale === 'en' ? 'Preferences' : '偏好设置'}
                </Button>
                <div style={{ display: 'flex', gap: 6 }}>
                  <Button
                    size="sm"
                    variant="glass"
                    aria-label={locale === 'en' ? 'Switch to Chinese' : '切换为英文'}
                    onClick={() => setLocale(locale === 'en' ? 'zh' : 'en')}
                  >
                    {locale === 'en' ? '中' : 'EN'}
                  </Button>
                  <Button
                    size="sm"
                    variant="glass"
                    icon={isDark ? <Sun /> : <Moon />}
                    aria-label={isDark ? 'Light mode' : 'Dark mode'}
                    onClick={() => setAtmosphere(isDark ? 'limestone' : 'obsidian')}
                  />
                </div>
              </div>
            </SidebarFooter>
          </Sidebar>

          <SidebarInset>
            <div className="g-stage">
              {/* Native Apple Liquid Glass Floating Window Toolbar */}
              <div
                className="g-toolbar-overlay"
                data-inspector-open={section === 'chat' && Boolean(inspector) ? 'true' : 'false'}
              >
                <Toolbar
                  aria-label={locale === 'en' ? 'Window controls' : '窗口工具栏'}
                  items={[
                    <SidebarTrigger key="sb-trig" />,
                    <ToolbarTitle
                      key="title"
                      title={toolbarTitleMap[section].title}
                      subtitle={toolbarTitleMap[section].subtitle}
                    />,
                    'spacer',
                    section === 'chat' ? (
                      <SegmentedControl
                        key="tempo"
                        aria-label={locale === 'en' ? 'Autonomy cadence' : '协作节奏'}
                        size="sm"
                        items={[
                          { value: 'cautious', label: locale === 'en' ? 'Quiet' : '审慎' },
                          { value: 'balanced', label: locale === 'en' ? 'Balanced' : '均衡' },
                          { value: 'autonomous', label: locale === 'en' ? 'Explore' : '探索' },
                        ]}
                        value={tempo}
                        onValueChange={(v) => {
                          setTempo(v as TempoMode);
                          notify(
                            locale === 'en'
                              ? `Cadence switched to ${v}`
                              : `已切换为${v === 'cautious' ? '审慎' : v === 'balanced' ? '均衡' : '探索'}节奏`
                          );
                        }}
                      />
                    ) : null,
                    section === 'chat'
                      ? [
                          {
                            label: locale === 'en' ? 'Toggle workbench' : '展开或收起联动面板',
                            icon: <PanelRight />,
                            pressed: Boolean(inspector),
                            onSelect: () => {
                              if (inspector) setInspector(null);
                              else if (threadBranches[0]) {
                                setInspector({ kind: 'branch', id: threadBranches[0].id });
                              } else if (approvals[0]) {
                                setInspector({ kind: 'approval', id: approvals[0].id });
                              }
                            },
                          },
                        ]
                      : null,
                  ].filter(Boolean) as any}
                />
              </div>

              {section === 'chat' && (
                <ConversationView
                  locale={locale}
                  thread={activeThread}
                  threadBranches={threadBranches}
                  approvals={approvals}
                  spaces={spaces}
                  starters={starters}
                  inspector={inspector}
                  branchDraftOpen={branchDraftOpen}
                  onOpenInspector={setInspector}
                  onToggleBranchDraft={setBranchDraftOpen}
                  onSendMain={handleSendMain}
                  onCreateBranch={handleCreateBranch}
                  onSendBranchMessage={handleSendBranchMessage}
                  onDistillBranch={handleDistillBranch}
                  onDecideApproval={handleDecideApproval}
                  onToggleChecklist={handleToggleChecklist}
                />
              )}

              {section === 'pulse' && (
                <PulseView
                  locale={locale}
                  items={pulse}
                  lastCheckTime={lastCheckTime}
                  onReact={(id, reaction) =>
                    setPulse((prev) =>
                      prev.map((p) =>
                        p.id === id
                          ? { ...p, reaction: p.reaction === reaction ? undefined : reaction }
                          : p
                      )
                    )
                  }
                  onBranchFromPulse={(item) =>
                    handleCreateBranch(item.title.slice(0, locale === 'en' ? 28 : 14))
                  }
                  onOpenApproval={(aprId) => {
                    setSection('chat');
                    setInspector({ kind: 'approval', id: aprId });
                  }}
                  onOpenSpace={(spaceId) => {
                    setFocusedSpaceId(spaceId);
                    setSection('spaces');
                  }}
                  onCheckNow={() => {
                    const now = shortNow(locale);
                    setLastCheckTime(now);
                    notify(locale === 'en' ? `Checked at ${now} — all calm` : `已完成巡检（${now}），无打扰事项`);
                  }}
                />
              )}

              {section === 'spaces' && (
                <SpacesView
                  locale={locale}
                  spaces={spaces}
                  initialSpaceId={focusedSpaceId}
                  onToggleChecklist={handleToggleChecklist}
                  onAddChecklist={(spaceId, text) =>
                    setSpaces((prev) =>
                      prev.map((s) =>
                        s.id === spaceId
                          ? {
                              ...s,
                              checklist: [
                                ...s.checklist,
                                { id: `chk_${Date.now()}`, text, done: false },
                              ],
                            }
                          : s
                      )
                    )
                  }
                  onUpdateBrief={(spaceId, brief) => {
                    setSpaces((prev) =>
                      prev.map((s) => (s.id === spaceId ? { ...s, brief } : s))
                    );
                    notify(locale === 'en' ? 'Space brief updated' : '空间简报已更新');
                  }}
                  onCreateSpace={(payload) => {
                    const ns: SpaceRecord = {
                      id: `sp_${Date.now()}`,
                      owner: 'user',
                      title: payload.title,
                      subtitle: payload.subtitle,
                      brief: payload.brief,
                      checklist: [
                        {
                          id: `chk_${Date.now()}`,
                          text: locale === 'en' ? 'Define initial milestone' : '拆解第一个推进节点',
                          done: false,
                        },
                      ],
                      docs: [],
                    };
                    setSpaces((prev) => [ns, ...prev]);
                    setFocusedSpaceId(ns.id);
                    notify(locale === 'en' ? `Created ${ns.title}` : `已创建「${ns.title}」`);
                  }}
                />
              )}

              {section === 'approvals' && (
                <ApprovalsView
                  locale={locale}
                  approvals={approvals}
                  onDecide={handleDecideApproval}
                  onUndo={handleUndoApproval}
                />
              )}

              {section === 'evolution' && (
                <EvolutionView
                  locale={locale}
                  experiments={experiments}
                  onRunAblation={() => {
                    const ne: ExperimentRecord = {
                      id: `exp-${205 + experiments.length}`,
                      module: locale === 'en' ? 'slice06 live spot-check' : 'slice06 即时四维抽检',
                      status: 'recorded',
                      baselineHash: 'c8f10a3b94',
                      time: `${locale === 'en' ? 'Today' : '今天'} ${shortNow(locale)}`,
                      hypothesis:
                        locale === 'en'
                          ? 'Verify zero-resurrection and calibration baselines on the active working copy.'
                          : '抽检当前工作副本的防复生率与元认知诚实度基线。',
                      splits: [
                        {
                          split: 'personalization',
                          before: '79.1%',
                          after: '79.8%',
                          delta: '+0.7pp',
                          mrr: '0.80 -> 0.81',
                          resurrection: '0.0%',
                          tokens: '380 -> 379',
                        },
                      ],
                    };
                    setExperiments((prev) => [ne, ...prev]);
                    notify(locale === 'en' ? 'Ablation spot-check recorded' : '消融抽检已记入账本');
                  }}
                  onRunExperiment={() => {
                    const ne: ExperimentRecord = {
                      id: `exp-${206 + experiments.length}`,
                      module: 'src/agent/retrieval.ts',
                      status: 'live_trial',
                      baselineHash: 'd194e87b22',
                      time: `${locale === 'en' ? 'Today' : '今天'} ${shortNow(locale)}`,
                      hypothesis:
                        locale === 'en'
                          ? 'Tune recency half-life in an isolated copy to rank active threads higher.'
                          : '在隔离副本中微调时间衰减半衰期，提升近期活跃议题排序。',
                      trialHours: { current: 1, total: 48 },
                      splits: [
                        {
                          split: 'held_out',
                          before: '78.0%',
                          after: '80.2%',
                          delta: '+2.2pp',
                          mrr: '0.78 -> 0.81',
                          resurrection: '0.0%',
                          tokens: '425 -> 422',
                        },
                      ],
                      diffLines: [
                        '- const halfLifeDays = 21;',
                        '+ const halfLifeDays = 14;',
                      ],
                    };
                    setExperiments((prev) => [ne, ...prev]);
                    notify(locale === 'en' ? 'Isolated replay finished' : '隔离副本回放已完成');
                  }}
                  onOpenApprovals={() => setSection('approvals')}
                  onRollback={(id) => {
                    setExperiments((prev) =>
                      prev.map((e) => (e.id === id ? { ...e, status: 'recorded' } : e))
                    );
                    notify(locale === 'en' ? 'Rolled back to baseline' : '已回滚至基线');
                  }}
                />
              )}
            </div>
          </SidebarInset>
        </SidebarProvider>
      </div>

      {/* Native Glisse New Conversation Modal */}
      <Modal
        open={newThreadOpen}
        onOpenChange={setNewThreadOpen}
        size="sm"
        title={locale === 'en' ? 'New Conversation' : '新建对话'}
        footer={
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button variant="glass" onClick={() => setNewThreadOpen(false)}>
              {locale === 'en' ? 'Cancel' : '取消'}
            </Button>
            <Button variant="filled" onClick={handleCreateNewThread}>
              {locale === 'en' ? 'Start' : '开始'}
            </Button>
          </div>
        }
      >
        <Input
          aria-label={locale === 'en' ? 'Conversation topic' : '对话主题'}
          value={newThreadTitle}
          onValueChange={setNewThreadTitle}
          placeholder={locale === 'en' ? 'Optional topic title...' : '输入主题，留空也可以直接聊...'}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleCreateNewThread();
            }
          }}
        />
      </Modal>

      {/* Native Glisse Preferences Modal */}
      <Modal
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        size="sm"
        title={locale === 'en' ? 'Preferences' : '偏好设置'}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div className="g-setting-row">
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 560 }}>
                {locale === 'en' ? 'Atmosphere' : '光场氛围'}
              </div>
              <div style={{ fontSize: 12, color: 'var(--g-ink-3)' }}>
                {locale === 'en'
                  ? 'Refracted behind all Liquid Glass surfaces'
                  : '在所有液态玻璃背后柔和折射的环境底光'}
              </div>
            </div>
            <SegmentedControl
              aria-label={locale === 'en' ? 'Atmosphere' : '光场氛围'}
              items={[
                { value: 'limestone', label: locale === 'en' ? 'Stone' : '晨石' },
                { value: 'mist', label: locale === 'en' ? 'Mist' : '海雾' },
                { value: 'obsidian', label: locale === 'en' ? 'Night' : '静夜' },
              ]}
              value={atmosphere}
              onValueChange={(v) => setAtmosphere(v as AtmosphereId)}
            />
          </div>

          <div className="g-setting-row">
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 560 }}>
                {locale === 'en' ? 'Language' : '界面语言'}
              </div>
            </div>
            <SegmentedControl
              aria-label={locale === 'en' ? 'Language' : '界面语言'}
              items={[
                { value: 'zh', label: '中文' },
                { value: 'en', label: 'English' },
              ]}
              value={locale}
              onValueChange={(v) => setLocale(v as Locale)}
            />
          </div>

          <div className="g-setting-row">
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 560 }}>
                {locale === 'en' ? 'Quiet background watch' : '静默后台巡检'}
              </div>
              <div style={{ fontSize: 12, color: 'var(--g-ink-3)' }}>
                {locale === 'en'
                  ? 'Stay silent when routine checks find nothing urgent'
                  : '无重要变动时保持安静，不主动打断'}
              </div>
            </div>
            <Switch
              aria-label={locale === 'en' ? 'Quiet background watch' : '静默后台巡检'}
              checked={quietWatch}
              onCheckedChange={setQuietWatch}
            />
          </div>

          <div className="g-setting-row">
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 560 }}>
                {locale === 'en' ? '48-hour isolated trials' : '源码变更先经 48 小时隔离观察'}
              </div>
              <div style={{ fontSize: 12, color: 'var(--g-ink-3)' }}>
                {locale === 'en'
                  ? 'Replay all splits before surfacing in Approvals'
                  : '三组切分回放通过后才进入待确认'}
              </div>
            </div>
            <Switch
              aria-label={locale === 'en' ? '48-hour isolated trials' : '隔离观察'}
              checked={isolatedTrial}
              onCheckedChange={setIsolatedTrial}
            />
          </div>
        </div>
      </Modal>

      {toast && (
        <div className="g-toast-wrap" role="status" aria-live="polite">
          <Glass variant="regular" className="g-toast-pill">
            {toast}
          </Glass>
        </div>
      )}
    </>
  );
}

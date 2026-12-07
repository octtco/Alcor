import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { CommandPalette } from '@astryxdesign/core/CommandPalette';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Drawer, DrawerHeader } from '@astryxdesign/core/Drawer';
import { HStack } from '@astryxdesign/core/HStack';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { Popover } from '@astryxdesign/core/Popover';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Theme } from '@astryxdesign/core/theme';
import { useToast } from '@astryxdesign/core/Toast';
import { createStaticSource, type SearchableItem } from '@astryxdesign/core/Typeahead';
import { VStack } from '@astryxdesign/core/VStack';
import { neutralTheme } from '@astryxdesign/theme-neutral/built';
import {
  ChevronDown,
  CornerDownRight,
  Moon,
  PanelLeft,
  Plus,
  Search,
  Settings,
  Sun,
} from 'lucide-react';
import { FamilyModePill, type TempoMode } from './components/FamilyModePill';
import {
  NavChatIcon,
  NavInboxIcon,
  NavLabIcon,
  NavMomentsIcon,
  NavSpacesIcon,
} from './components/Icons';
import {
  ACCENT_OPTIONS,
  INITIAL_APPROVALS,
  INITIAL_BRANCHES,
  INITIAL_EXPERIMENTS,
  INITIAL_MOMENTS,
  INITIAL_SPACES,
  INITIAL_THREADS,
  type AccentId,
  type ColorMode,
  type MockApproval,
  type MockBranch,
  type MockExperiment,
  type MockMessage,
  type MockMoment,
  type MockSpace,
  type MockThread,
} from './data';
import {
  ACCENT_LABELS,
  EN_INITIAL_APPROVALS,
  EN_INITIAL_BRANCHES,
  EN_INITIAL_EXPERIMENTS,
  EN_INITIAL_MOMENTS,
  EN_INITIAL_SPACES,
  EN_INITIAL_THREADS,
  localizedDemoReply,
  TEMPO_COPY,
  UI_STRINGS,
  type Locale,
} from './i18n';
import { ChatView } from './views/ChatView';
import { InboxView } from './views/InboxView';
import { LabView } from './views/LabView';
import { MomentsView } from './views/MomentsView';
import { SpacesView } from './views/SpacesView';

type ViewId = 'chat' | 'moments' | 'spaces' | 'inbox' | 'lab';
type ShellId = 'a' | 'b';
type CommandAux = { group: string; run: () => void; hint?: string };

function nowShort(locale: Locale): string {
  return new Date().toLocaleTimeString(locale === 'en' ? 'en-US' : 'zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function initialDataFor(locale: Locale) {
  if (locale === 'en') {
    return {
      threads: EN_INITIAL_THREADS,
      branches: EN_INITIAL_BRANCHES,
      moments: EN_INITIAL_MOMENTS,
      spaces: EN_INITIAL_SPACES,
      approvals: EN_INITIAL_APPROVALS,
      experiments: EN_INITIAL_EXPERIMENTS,
      lastCheckNote: UI_STRINGS.en.moments.initialLastCheck,
    };
  }
  return {
    threads: INITIAL_THREADS,
    branches: INITIAL_BRANCHES,
    moments: INITIAL_MOMENTS,
    spaces: INITIAL_SPACES,
    approvals: INITIAL_APPROVALS,
    experiments: INITIAL_EXPERIMENTS,
    lastCheckNote: UI_STRINGS.zh.moments.initialLastCheck,
  };
}

function InnerSoftApp({
  shell,
  locale,
  accent,
  colorMode,
  onShellChange,
  onLocaleChange,
  onAccentChange,
  onColorModeChange,
}: {
  shell: ShellId;
  locale: Locale;
  accent: AccentId;
  colorMode: ColorMode;
  onShellChange: (s: ShellId) => void;
  onLocaleChange: (loc: Locale) => void;
  onAccentChange: (id: AccentId) => void;
  onColorModeChange: (m: ColorMode) => void;
}) {
  const t = UI_STRINGS[locale];
  const showToast = useToast();
  const notify = (msg: string) => showToast({ body: msg, type: 'info' });

  const [view, setView] = useState<ViewId>('chat');
  const [threadMenuOpen, setThreadMenuOpen] = useState(false);
  const [navCollapsed, setNavCollapsed] = useState(false);
  const autoCollapsedForSideRef = useRef(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [hasUnreadMoment, setHasUnreadMoment] = useState(true);
  const [commandOpen, setCommandOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [newThreadOpen, setNewThreadOpen] = useState(false);
  const [newThreadTitle, setNewThreadTitle] = useState('');

  // Collaboration rhythm & preferences
  const [tempoMode, setTempoMode] = useState<TempoMode>('balanced');
  const [quietBg, setQuietBg] = useState(true);
  const [allowTrial, setAllowTrial] = useState(true);

  const initPack = useMemo(() => initialDataFor(locale), []);
  const [threads, setThreads] = useState<MockThread[]>(initPack.threads);
  const [activeThreadId, setActiveThreadId] = useState<string>('main');
  const [branches, setBranches] = useState<MockBranch[]>(initPack.branches);
  const [activeBranchId, setActiveBranchId] = useState<string | null>(null);
  const [moments, setMoments] = useState<MockMoment[]>(initPack.moments);
  const [lastCheckNote, setLastCheckNote] = useState(initPack.lastCheckNote);
  const [spaces, setSpaces] = useState<MockSpace[]>(initPack.spaces);
  const [approvals, setApprovals] = useState<MockApproval[]>(initPack.approvals);
  const [experiments, setExperiments] = useState<MockExperiment[]>(initPack.experiments);

  const prevLocaleRef = useRef<Locale>(locale);
  useEffect(() => {
    if (prevLocaleRef.current === locale) return;
    prevLocaleRef.current = locale;
    const nextPack = initialDataFor(locale);
    setThreads(nextPack.threads);
    setBranches(nextPack.branches);
    setMoments(nextPack.moments);
    setSpaces(nextPack.spaces);
    setApprovals(nextPack.approvals);
    setExperiments(nextPack.experiments);
    setLastCheckNote(nextPack.lastCheckNote);
    if (!nextPack.threads.some((th) => th.id === activeThreadId)) {
      setActiveThreadId('main');
    }
    if (activeBranchId && !nextPack.branches.some((b) => b.id === activeBranchId)) {
      setActiveBranchId(null);
    }
  }, [locale]);

  // Keep Arc rail + Twin Floating Boards visible side by side on wide desktops (>= 1260px);
  // gracefully auto-fold rail on narrower viewports so neither board ever feels cramped.
  const openSideBranch = (branchId: string, parentThreadId?: string) => {
    if (parentThreadId) setActiveThreadId(parentThreadId);
    setActiveBranchId(branchId);
    setView('chat');
    if (shell === 'b' && !navCollapsed && typeof window !== 'undefined' && window.innerWidth < 1260) {
      autoCollapsedForSideRef.current = true;
      setNavCollapsed(true);
    }
  };

  const closeSideBranch = () => {
    setActiveBranchId(null);
    if (autoCollapsedForSideRef.current) {
      autoCollapsedForSideRef.current = false;
      setNavCollapsed(false);
    }
  };

  // Streaming simulation
  const [streaming, setStreaming] = useState(false);
  const [branchStreaming, setBranchStreaming] = useState(false);
  const streamTimerRef = useRef<number | null>(null);
  const branchTimerRef = useRef<number | null>(null);

  // Cosmos vertical gliding highlight measurement (Shell B)
  const navTrackRef = useRef<HTMLDivElement | null>(null);
  const navBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [navThumb, setNavThumb] = useState<{ y: number; h: number; ready: boolean }>({
    y: 0,
    h: 30,
    ready: false,
  });

  useLayoutEffect(() => {
    if (shell !== 'b') return;
    const updateThumb = () => {
      const btn = navBtnRefs.current[view];
      if (!btn) return;
      setNavThumb({ y: btn.offsetTop, h: btn.offsetHeight, ready: true });
    };
    updateThumb();
    const ro = new ResizeObserver(updateThumb);
    if (navTrackRef.current) ro.observe(navTrackRef.current);
    return () => ro.disconnect();
  }, [shell, view, navCollapsed, locale]);

  // Cosmos horizontal floating-island thumb measurement (Shell A)
  const islandRef = useRef<HTMLElement | null>(null);
  const islandBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [islandThumb, setIslandThumb] = useState<{ x: number; w: number; ready: boolean }>({
    x: 4,
    w: 58,
    ready: false,
  });

  useLayoutEffect(() => {
    if (shell !== 'a') return;
    const updateIsland = () => {
      const btn = islandBtnRefs.current[view];
      if (!btn) return;
      setIslandThumb({ x: btn.offsetLeft, w: btn.offsetWidth, ready: true });
    };
    updateIsland();
    const ro = new ResizeObserver(updateIsland);
    if (islandRef.current) ro.observe(islandRef.current);
    return () => ro.disconnect();
  }, [shell, view, locale, approvals, hasUnreadMoment]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((v) => !v);
      } else if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
        e.preventDefault();
        autoCollapsedForSideRef.current = false;
        setNavCollapsed((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const activeThread = threads.find((th) => th.id === activeThreadId) || threads[0];
  const threadBranches = useMemo(
    () => branches.filter((b) => b.parentThreadId === activeThread.id),
    [branches, activeThread.id]
  );
  const activeBranch = activeBranchId
    ? branches.find((b) => b.id === activeBranchId) || null
    : null;
  const pendingCount = approvals.filter((a) => a.status === 'pending').length;

  const navigateTo = (target: ViewId) => {
    if (target === 'moments') setHasUnreadMoment(false);
    setView(target);
  };

  const stopMainStream = () => {
    if (streamTimerRef.current) {
      window.clearInterval(streamTimerRef.current);
      streamTimerRef.current = null;
    }
    setStreaming(false);
    setThreads((prev) =>
      prev.map((th) =>
        th.id === activeThreadId
          ? {
              ...th,
              messages: th.messages.map((m) =>
                m.streaming ? { ...m, streaming: false } : m
              ),
            }
          : th
      )
    );
  };

  const handleSendMain = (content: string) => {
    const userMsg: MockMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      content,
      createdAt: nowShort(locale),
    };
    const replyId = `a_${Date.now() + 1}`;
    const fullReply = localizedDemoReply(content, locale);

    setThreads((prev) =>
      prev.map((th) =>
        th.id === activeThreadId
          ? {
              ...th,
              title:
                th.messages.length === 0 &&
                (th.title === '新对话' || th.title === 'New Thread')
                  ? content.slice(0, locale === 'en' ? 24 : 14)
                  : th.title,
              updatedAt: locale === 'en' ? 'Just now' : '刚刚',
              messages: [
                ...th.messages,
                userMsg,
                {
                  id: replyId,
                  role: 'assistant',
                  content: '',
                  createdAt: nowShort(locale),
                  streaming: true,
                },
              ],
            }
          : th
      )
    );

    setStreaming(true);
    let cursor = 0;
    streamTimerRef.current = window.setInterval(() => {
      cursor += 6;
      const slice = fullReply.slice(0, cursor);
      const done = cursor >= fullReply.length;
      setThreads((prev) =>
        prev.map((th) =>
          th.id === activeThreadId
            ? {
                ...th,
                messages: th.messages.map((m) =>
                  m.id === replyId ? { ...m, content: slice, streaming: !done } : m
                ),
              }
            : th
        )
      );
      if (done) {
        if (streamTimerRef.current) window.clearInterval(streamTimerRef.current);
        streamTimerRef.current = null;
        setStreaming(false);
      }
    }, 28);
  };

  const handleCreateBranch = (topic: string, anchorMsg?: MockMessage) => {
    const nb: MockBranch = {
      id: `br_${Date.now()}`,
      parentThreadId: activeThreadId,
      anchorMessageId: anchorMsg?.id,
      anchorExcerpt: anchorMsg
        ? anchorMsg.content.replace(/[*`#\n]/g, ' ').trim().slice(0, 110)
        : undefined,
      topic,
      status: 'active',
      messages: [
        {
          id: `bm_${Date.now()}`,
          role: 'assistant',
          createdAt: nowShort(locale),
          content: t.chat.sideWelcome(topic),
        },
      ],
    };
    setBranches((prev) => [nb, ...prev]);
    openSideBranch(nb.id, activeThreadId);
  };

  const handleSendBranch = (content: string) => {
    if (!activeBranchId) return;
    const targetBranchId = activeBranchId;
    const userMsg: MockMessage = {
      id: `bu_${Date.now()}`,
      role: 'user',
      content,
      createdAt: nowShort(locale),
    };
    const replyId = `ba_${Date.now() + 1}`;
    const fullReply = t.chat.sideReply(content);

    setBranches((prev) =>
      prev.map((b) =>
        b.id === targetBranchId
          ? {
              ...b,
              messages: [
                ...b.messages,
                userMsg,
                {
                  id: replyId,
                  role: 'assistant',
                  content: '',
                  createdAt: nowShort(locale),
                  streaming: true,
                },
              ],
            }
          : b
      )
    );

    setBranchStreaming(true);
    let cursor = 0;
    branchTimerRef.current = window.setInterval(() => {
      cursor += 6;
      const slice = fullReply.slice(0, cursor);
      const done = cursor >= fullReply.length;
      setBranches((prev) =>
        prev.map((b) =>
          b.id === targetBranchId
            ? {
                ...b,
                messages: b.messages.map((m) =>
                  m.id === replyId ? { ...m, content: slice, streaming: !done } : m
                ),
              }
            : b
        )
      );
      if (done) {
        if (branchTimerRef.current) window.clearInterval(branchTimerRef.current);
        branchTimerRef.current = null;
        setBranchStreaming(false);
      }
    }, 28);
  };

  const handleDistillBranch = (payload: {
    summary: string;
    toMemory: boolean;
    spaceId: string | null;
  }) => {
    if (!activeBranch) return;
    const targetSpace = payload.spaceId
      ? spaces.find((s) => s.id === payload.spaceId)
      : undefined;

    const distillMsg: MockMessage = {
      id: `sd_${Date.now()}`,
      role: 'system_distill',
      createdAt: nowShort(locale),
      content: payload.summary,
      distillMeta: {
        branchId: activeBranch.id,
        topic: activeBranch.topic,
        spaceTitle: targetSpace?.title,
        toMemory: payload.toMemory,
      },
    };

    setThreads((prev) =>
      prev.map((th) =>
        th.id === activeBranch.parentThreadId
          ? { ...th, messages: [...th.messages, distillMsg] }
          : th
      )
    );

    setBranches((prev) =>
      prev.map((b) =>
        b.id === activeBranch.id
          ? { ...b, status: 'distilled', spaceId: payload.spaceId || undefined }
          : b
      )
    );

    if (targetSpace) {
      setSpaces((prev) =>
        prev.map((s) =>
          s.id === targetSpace.id
            ? {
                ...s,
                artifacts: [
                  {
                    id: `art_${Date.now()}`,
                    kind: 'space',
                    title: activeBranch.topic,
                    version: 1,
                    summary:
                      locale === 'en'
                        ? 'Takeaway distilled from parallel side chat'
                        : '从平行旁聊沉淀的讨论结论',
                    content: payload.summary,
                  },
                  ...s.artifacts,
                ],
              }
            : s
        )
      );
    }

    notify(
      targetSpace
        ? t.toasts.distilledWithSpace(targetSpace.title)
        : t.toasts.distilledMain
    );
  };

  const createNewThread = () => {
    const nt: MockThread = {
      id: `t_${Date.now()}`,
      title: newThreadTitle.trim() || t.dialogs.defaultNewThread,
      updatedAt: locale === 'en' ? 'Just now' : '刚刚',
      messages: [],
    };
    setThreads((prev) => [nt, ...prev]);
    setActiveThreadId(nt.id);
    closeSideBranch();
    navigateTo('chat');
    setNewThreadTitle('');
    setNewThreadOpen(false);
  };

  const commandItems = useMemo<SearchableItem<CommandAux>[]>(() => {
    const navItems: SearchableItem<CommandAux>[] = [
      {
        id: 'go-chat',
        label: t.commands.goChat,
        auxiliaryData: { group: 'nav', hint: t.commands.goChatHint, run: () => navigateTo('chat') },
      },
      {
        id: 'go-moments',
        label: t.commands.goMoments,
        auxiliaryData: {
          group: 'nav',
          hint: t.commands.goMomentsHint,
          run: () => navigateTo('moments'),
        },
      },
      {
        id: 'go-spaces',
        label: t.commands.goSpaces,
        auxiliaryData: { group: 'nav', hint: t.commands.goSpacesHint, run: () => navigateTo('spaces') },
      },
      {
        id: 'go-inbox',
        label: t.commands.goInbox,
        auxiliaryData: {
          group: 'nav',
          hint: t.commands.goInboxHint(pendingCount),
          run: () => navigateTo('inbox'),
        },
      },
      {
        id: 'go-lab',
        label: t.commands.goLab,
        auxiliaryData: { group: 'nav', hint: t.commands.goLabHint, run: () => navigateTo('lab') },
      },
      {
        id: 'act-new',
        label: t.commands.newChat,
        auxiliaryData: {
          group: 'act',
          hint: t.commands.newChatHint,
          run: () => {
            setActiveThreadId('t-new');
            closeSideBranch();
            navigateTo('chat');
          },
        },
      },
      {
        id: 'act-lang',
        label: t.commands.switchLang,
        auxiliaryData: {
          group: 'act',
          hint: locale === 'en' ? '中文' : 'EN',
          run: () => onLocaleChange(locale === 'en' ? 'zh' : 'en'),
        },
      },
      {
        id: 'act-dark',
        label: colorMode === 'dark' ? t.commands.toLight : t.commands.toDark,
        auxiliaryData: {
          group: 'act',
          hint: t.commands.appearanceHint,
          run: () => onColorModeChange(colorMode === 'dark' ? 'light' : 'dark'),
        },
      },
    ];

    const threadCmds: SearchableItem<CommandAux>[] = threads.map((th) => ({
      id: `th-${th.id}`,
      label: `${t.commands.threadPrefix}${th.title}`,
      auxiliaryData: {
        group: 'threads',
        hint: th.updatedAt,
        run: () => {
          setActiveThreadId(th.id);
          closeSideBranch();
          navigateTo('chat');
        },
      },
    }));

    return [...navItems, ...threadCmds];
  }, [threads, pendingCount, colorMode, locale, shell]);

  const commandSource = useMemo(() => createStaticSource(commandItems), [commandItems]);

  // Unified single-accent linework icons (zero rainbow chaos)
  const navList: Array<{
    id: ViewId;
    label: string;
    icon: (active: boolean) => React.ReactNode;
    pip?: boolean;
    badge?: number;
  }> = [
    { id: 'chat', label: t.nav.chat, icon: (a) => <NavChatIcon active={a} size={15} /> },
    {
      id: 'moments',
      label: t.nav.moments,
      icon: (a) => <NavMomentsIcon active={a} size={15} />,
      pip: hasUnreadMoment,
    },
    { id: 'spaces', label: t.nav.spaces, icon: (a) => <NavSpacesIcon active={a} size={15} /> },
    {
      id: 'inbox',
      label: t.nav.inbox,
      icon: (a) => <NavInboxIcon active={a} size={15} />,
      badge: pendingCount,
    },
    { id: 'lab', label: t.nav.lab, icon: (a) => <NavLabIcon active={a} size={15} /> },
  ];

  const isDark =
    colorMode === 'dark' ||
    (colorMode === 'system' &&
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches);

  const tempoInfo = TEMPO_COPY[locale][tempoMode];

  const shellOptions: Array<{ id: ShellId; label: string }> =
    locale === 'en'
      ? [
          { id: 'a', label: 'A · Island' },
          { id: 'b', label: 'B · Boards' },
        ]
      : [
          { id: 'a', label: 'A · 悬浮岛' },
          { id: 'b', label: 'B · 双浮板' },
        ];

  const renderShellSwitcher = (inRail = false) => (
    <div
      className={inRail ? 's-shell-switcher in-rail' : 's-shell-switcher'}
      data-side-open={!inRail && Boolean(activeBranch) && view === 'chat' ? 'true' : 'false'}
      role="group"
      aria-label={locale === 'en' ? 'Layout architecture' : '布局方案切换'}
    >
      {shellOptions.map((opt) => (
        <button
          key={opt.id}
          type="button"
          className="s-shell-opt"
          data-active={shell === opt.id ? 'true' : 'false'}
          onClick={() => onShellChange(opt.id)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );

  // Shared top-left weightless Thread & Side-Chat Switcher Popover (Shell A & C)
  const renderThreadCluster = () => (
    <div className="s-chrome-cluster">
      <Popover
        isOpen={threadMenuOpen}
        onOpenChange={setThreadMenuOpen}
        placement="below"
        alignment="start"
        padding={0}
        content={
          <div className="s-thread-popover">
            <div className="s-thread-pop-head">
              <span>{t.rail.recent}</span>
              <span className="s-num">{threads.length}</span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
              {threads.map((th) => {
                const isActiveThread = activeThreadId === th.id;
                const childBranches = branches.filter((b) => b.parentThreadId === th.id);
                return (
                  <React.Fragment key={th.id}>
                    <button
                      type="button"
                      className="s-thread-pop-row"
                      data-active={isActiveThread && !activeBranchId ? 'true' : 'false'}
                      onClick={() => {
                        setActiveThreadId(th.id);
                        closeSideBranch();
                        navigateTo('chat');
                        setThreadMenuOpen(false);
                      }}
                    >
                      <span className="s-ellipsis">{th.title}</span>
                      <span
                        className="s-num"
                        style={{ fontSize: 11, color: 'var(--color-text-disabled)', flexShrink: 0 }}
                      >
                        {th.updatedAt}
                      </span>
                    </button>
                    {childBranches.map((br) => (
                      <button
                        key={br.id}
                        type="button"
                        className="s-thread-pop-row is-branch"
                        data-active={activeBranchId === br.id ? 'true' : 'false'}
                        onClick={() => {
                          openSideBranch(br.id, th.id);
                          setThreadMenuOpen(false);
                        }}
                      >
                        <CornerDownRight
                          size={11}
                          strokeWidth={1.6}
                          style={{ flexShrink: 0, opacity: 0.55 }}
                        />
                        <span className="s-ellipsis">{br.topic}</span>
                      </button>
                    ))}
                  </React.Fragment>
                );
              })}
            </div>
          </div>
        }
      >
        <button type="button" className="s-thread-trigger">
          <span
            className="s-dot-live"
            data-alive={streaming || branchStreaming ? 'true' : 'false'}
          />
          <span className="s-ellipsis">{activeThread.title}</span>
          <ChevronDown size={13} strokeWidth={1.7} style={{ opacity: 0.55, flexShrink: 0 }} />
        </button>
      </Popover>

      <button
        type="button"
        className="s-icon-btn"
        title={t.rail.newChat}
        aria-label={t.rail.newChat}
        onClick={() => setNewThreadOpen(true)}
      >
        <Plus size={14.5} strokeWidth={1.7} />
      </button>
    </div>
  );

  // Shared top-right quiet utility cluster (Shell A & C)
  const renderUtilityCluster = () => (
    <div className="s-chrome-cluster">
      <FamilyModePill
        value={tempoMode}
        locale={locale}
        onChange={(next) => {
          setTempoMode(next);
          notify(t.toasts.tempoSwitched(TEMPO_COPY[locale][next].title));
        }}
      />
      <button
        type="button"
        className="s-icon-btn"
        title={t.chat.searchTip}
        aria-label={t.chat.searchTip}
        onClick={() => setCommandOpen(true)}
      >
        <Search size={14} strokeWidth={1.6} />
      </button>
      <button
        type="button"
        className="s-icon-btn"
        style={{ fontSize: 11, fontWeight: 560, letterSpacing: '0.01em' }}
        title={t.rail.switchLang}
        aria-label={t.rail.switchLang}
        onClick={() => onLocaleChange(locale === 'en' ? 'zh' : 'en')}
      >
        {locale === 'en' ? '中' : 'EN'}
      </button>
      <button
        type="button"
        className="s-icon-btn"
        title={isDark ? t.rail.toLight : t.rail.toDark}
        aria-label={isDark ? t.rail.toLight : t.rail.toDark}
        onClick={() => onColorModeChange(isDark ? 'light' : 'dark')}
      >
        {isDark ? <Sun size={14} strokeWidth={1.6} /> : <Moon size={14} strokeWidth={1.6} />}
      </button>
      <button
        type="button"
        className="s-icon-btn"
        title={t.rail.settings}
        aria-label={t.rail.settings}
        onClick={() => setSettingsOpen(true)}
      >
        <Settings size={14} strokeWidth={1.6} />
      </button>
    </div>
  );

  // Shared view renderers across all 3 structural shells
  const renderChatView = (mode: ShellId) => (
    <ChatView
      shellMode={mode}
      locale={locale}
      navCollapsed={navCollapsed}
      onExpandNav={() => {
        autoCollapsedForSideRef.current = false;
        setNavCollapsed(false);
      }}
      threadTitle={activeThread.title}
      messages={activeThread.messages}
      streaming={streaming}
      tempoMode={tempoMode}
      onTempoChange={(next) => {
        setTempoMode(next);
        notify(t.toasts.tempoSwitched(TEMPO_COPY[locale][next].title));
      }}
      onSend={handleSendMain}
      onStop={stopMainStream}
      onOpenCommand={() => setCommandOpen(true)}
      onOpenSettings={() => setSettingsOpen(true)}
      modelSummary="gpt-5.4"
      threadBranches={threadBranches}
      activeBranch={activeBranch}
      branchStreaming={branchStreaming}
      spaces={spaces}
      onCreateBranch={handleCreateBranch}
      onSelectBranchById={(branchId) => {
        const hit = branches.find((b) => b.id === branchId);
        if (hit) openSideBranch(hit.id, hit.parentThreadId);
      }}
      onCloseBranch={closeSideBranch}
      onSendBranchMessage={handleSendBranch}
      onDistillBranch={handleDistillBranch}
    />
  );

  const renderMomentsView = (chrome: 'board' | 'canvas' | 'sheet') => (
    <MomentsView
      chrome={chrome}
      locale={locale}
      navCollapsed={navCollapsed}
      onExpandNav={() => setNavCollapsed(false)}
      moments={moments}
      lastCheckNote={lastCheckNote}
      onReact={(id, reaction) => {
        setMoments((prev) =>
          prev.map((m) =>
            m.id === id
              ? { ...m, reaction: m.reaction === reaction ? undefined : reaction }
              : m
          )
        );
      }}
      onBranchFromMoment={(m) => {
        handleCreateBranch(m.title.slice(0, locale === 'en' ? 28 : 16));
        notify(t.toasts.branchFromMoment);
      }}
      onSaveToSpace={(m) => {
        const target = spaces.find((s) => s.owner === 'user');
        if (!target) return;
        setSpaces((prev) =>
          prev.map((s) =>
            s.id === target.id
              ? {
                  ...s,
                  artifacts: [
                    {
                      id: `art_${Date.now()}`,
                      kind: m.docKind || 'memory',
                      title: m.title,
                      version: 1,
                      summary:
                        locale === 'en'
                          ? `Saved from Moments · ${m.dayLabel}`
                          : `从动态收进 · ${m.dayLabel}`,
                      content: m.content,
                    },
                    ...s.artifacts,
                  ],
                }
              : s
          )
        );
        notify(t.toasts.savedToSpace(target.title));
      }}
      onTriggerCheck={() => {
        setLastCheckNote(t.moments.checkedNote(nowShort(locale)));
        notify(t.moments.checkedToast);
      }}
    />
  );

  const renderSpacesView = (chrome: 'board' | 'canvas' | 'sheet') => (
    <SpacesView
      chrome={chrome}
      locale={locale}
      navCollapsed={navCollapsed}
      onExpandNav={() => setNavCollapsed(false)}
      spaces={spaces}
      onToggleChecklist={(spaceId, itemId) => {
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
      onAddChecklist={(spaceId, text) => {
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
        );
      }}
      onUpdateBrief={(spaceId, brief) => {
        setSpaces((prev) =>
          prev.map((s) => (s.id === spaceId ? { ...s, brief } : s))
        );
        notify(t.toasts.briefUpdated);
      }}
      onCreateSpace={(payload) => {
        const ns: MockSpace = {
          id: `sp_${Date.now()}`,
          owner: 'user',
          title: payload.title,
          subtitle: payload.subtitle,
          brief: payload.brief,
          checklist: [{ id: `chk_${Date.now()}`, text: t.spaces.firstTask, done: false }],
          artifacts: [],
        };
        setSpaces((prev) => [ns, ...prev]);
        notify(t.toasts.spaceCreated(ns.title));
      }}
    />
  );

  const renderInboxView = (chrome: 'board' | 'canvas' | 'sheet') => (
    <InboxView
      chrome={chrome}
      locale={locale}
      navCollapsed={navCollapsed}
      onExpandNav={() => setNavCollapsed(false)}
      approvals={approvals}
      onDecide={(id, decision) => {
        setApprovals((prev) =>
          prev.map((a) => (a.id === id ? { ...a, status: decision } : a))
        );
        if (id === 'apr-2' && decision === 'approved') {
          setExperiments((prev) =>
            prev.map((e) => (e.id === 'exp-204' ? { ...e, decision: 'promoted' } : e))
          );
        }
        notify(decision === 'approved' ? t.toasts.approved : t.toasts.deferred);
      }}
      onUndo={(id) => {
        setApprovals((prev) =>
          prev.map((a) => (a.id === id ? { ...a, status: 'pending' } : a))
        );
        if (id === 'apr-2') {
          setExperiments((prev) =>
            prev.map((e) => (e.id === 'exp-204' ? { ...e, decision: 'live_trial' } : e))
          );
        }
        notify(t.toasts.undone);
      }}
    />
  );

  const renderLabView = (chrome: 'board' | 'canvas' | 'sheet') => (
    <LabView
      chrome={chrome}
      locale={locale}
      navCollapsed={navCollapsed}
      onExpandNav={() => setNavCollapsed(false)}
      experiments={experiments}
      onRunAblation={() => {
        const ne: MockExperiment = {
          id: `exp-${205 + experiments.length}`,
          module:
            locale === 'en'
              ? 'slice06 · live 4-dim ablation'
              : 'slice06 · 即时四维消融抽检',
          hypothesis:
            locale === 'en'
              ? 'Spot-check zero-resurrection and metacognitive calibration on the current copy.'
              : '抽检当前工作副本的防复生率与元认知诚实度基线。',
          decision: 'recorded',
          createdAt: `${locale === 'en' ? 'Today' : '今天'} ${nowShort(locale)}`,
          baselineHash: 'c8f10a3b94',
          splits: [
            {
              split: 'personalization',
              recallBefore: '79.1%',
              recallAfter: '79.8%',
              delta: '+0.7pp',
              mrr: '0.80 → 0.81',
              resurrection: '0.0%',
              tokens: '380 → 379',
            },
          ],
        };
        setExperiments((prev) => [ne, ...prev]);
        notify(t.toasts.ablationDone);
      }}
      onRunExperiment={() => {
        const ne: MockExperiment = {
          id: `exp-${206 + experiments.length}`,
          module: 'src/agent/retrieval.ts',
          hypothesis:
            locale === 'en'
              ? 'Tune recency decay half-life in an isolated copy to surface recent threads earlier.'
              : '在隔离副本中尝试时间衰减半衰期微调，提升近期讨论排序靠前率。',
          decision: 'live_trial',
          createdAt: `${locale === 'en' ? 'Today' : '今天'} ${nowShort(locale)}`,
          baselineHash: 'd194e87b22',
          splits: [
            {
              split: 'held_out',
              recallBefore: '78.0%',
              recallAfter: '80.2%',
              delta: '+2.2pp',
              mrr: '0.78 → 0.81',
              resurrection: '0.0%',
              tokens: '425 → 422',
            },
          ],
          diff: `- const halfLifeDays = 21;\n+ const halfLifeDays = 14;`,
        };
        setExperiments((prev) => [ne, ...prev]);
        notify(t.toasts.experimentDone);
      }}
      onOpenInbox={() => navigateTo('inbox')}
      onRollback={(id) => {
        setExperiments((prev) =>
          prev.map((e) => (e.id === id ? { ...e, decision: 'recorded' } : e))
        );
        notify(t.toasts.rolledBack);
      }}
    />
  );

  return (
    <div className="s-shell-root" data-shell={shell}>
      {/* ====================================================================
       * DIRECTION A · COSMOS × DIA FULL-CANVAS FLOATING ISLAND
       * ==================================================================== */}
      {shell === 'a' && (
        <div className="s-cosmos-app">
          <header className="s-cosmos-chrome">
            {renderThreadCluster()}

            <nav ref={islandRef} className="s-island-nav" aria-label="Navigation">
              {islandThumb.ready && (
                <span
                  className="s-island-thumb"
                  aria-hidden="true"
                  style={{
                    width: islandThumb.w,
                    transform: `translateX(${islandThumb.x}px)`,
                  }}
                />
              )}
              {navList.map((item) => {
                const active = view === item.id;
                return (
                  <button
                    key={item.id}
                    ref={(el) => {
                      islandBtnRefs.current[item.id] = el;
                    }}
                    type="button"
                    className="s-island-tab"
                    data-active={active ? 'true' : 'false'}
                    onClick={() => navigateTo(item.id)}
                  >
                    <span>{item.label}</span>
                    {item.pip && !active && <span className="s-island-pip" />}
                    {typeof item.badge === 'number' && item.badge > 0 && (
                      <span className="s-island-count">{item.badge}</span>
                    )}
                  </button>
                );
              })}
            </nav>

            {renderUtilityCluster()}
          </header>

          <main key={view} className="s-cosmos-stage">
            {view === 'chat' && renderChatView('a')}
            {view === 'moments' && renderMomentsView('canvas')}
            {view === 'spaces' && renderSpacesView('canvas')}
            {view === 'inbox' && renderInboxView('canvas')}
            {view === 'lab' && renderLabView('canvas')}
          </main>

          {renderShellSwitcher(false)}
        </div>
      )}

      {/* ====================================================================
       * DIRECTION B · TAUT ALABASTER STAGE & TWIN FLOATING BOARDS
       * ==================================================================== */}
      {shell === 'b' && (
        <div className="s-app" data-rail-collapsed={navCollapsed ? 'true' : 'false'}>
          <aside
            className="s-rail-wrap"
            data-collapsed={navCollapsed ? 'true' : 'false'}
            aria-label={t.brand}
          >
            <div className="s-rail">
              <div className="s-rail-top">
                <div className="s-brand">
                  <span
                    className="s-dot-live"
                    data-alive={streaming || branchStreaming ? 'true' : 'false'}
                  />
                  <span>{t.brand}</span>
                </div>

                <HStack gap={0.5} align="center">
                  <button
                    type="button"
                    className="s-icon-btn"
                    title={t.rail.newChat}
                    aria-label={t.rail.newChat}
                    onClick={() => setNewThreadOpen(true)}
                  >
                    <Plus size={14} strokeWidth={1.7} />
                  </button>
                  <button
                    type="button"
                    className="s-icon-btn"
                    title={t.rail.collapse}
                    aria-label={t.rail.collapse}
                    onClick={() => {
                      autoCollapsedForSideRef.current = false;
                      setNavCollapsed(true);
                    }}
                  >
                    <PanelLeft size={14} strokeWidth={1.6} />
                  </button>
                </HStack>
              </div>

              <div className="s-nav-section">
                <nav ref={navTrackRef} className="s-nav-track" aria-label="Navigation">
                  {navThumb.ready && (
                    <span
                      className="s-nav-thumb"
                      aria-hidden="true"
                      style={{
                        height: navThumb.h,
                        transform: `translateY(${navThumb.y}px)`,
                      }}
                    />
                  )}
                  {navList.map((item) => {
                    const active = view === item.id;
                    return (
                      <button
                        key={item.id}
                        ref={(el) => {
                          navBtnRefs.current[item.id] = el;
                        }}
                        type="button"
                        className="s-nav-item"
                        data-active={active ? 'true' : 'false'}
                        onClick={() => navigateTo(item.id)}
                      >
                        <span className="s-nav-ico">{item.icon(active)}</span>
                        <span>{item.label}</span>
                        {item.pip && !active && <span className="s-nav-pip" />}
                        {typeof item.badge === 'number' && item.badge > 0 && (
                          <span className="s-nav-count">{item.badge}</span>
                        )}
                      </button>
                    );
                  })}
                </nav>
              </div>

              <div className="s-rail-scroll">
                <div className="s-rail-kicker">
                  <span>{t.rail.recent}</span>
                  <span className="s-num">{threads.length}</span>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                  {threads.map((th) => {
                    const isActiveThread = view === 'chat' && activeThreadId === th.id;
                    const childBranches = branches.filter((b) => b.parentThreadId === th.id);
                    return (
                      <React.Fragment key={th.id}>
                        <button
                          type="button"
                          className="s-thread-item"
                          data-active={isActiveThread && !activeBranchId ? 'true' : 'false'}
                          onClick={() => {
                            setActiveThreadId(th.id);
                            closeSideBranch();
                            setView('chat');
                          }}
                        >
                          <span className="s-ellipsis">{th.title}</span>
                          <span
                            className="s-num"
                            style={{ fontSize: 11, color: 'var(--color-text-disabled)', flexShrink: 0 }}
                          >
                            {th.updatedAt}
                          </span>
                        </button>

                        {childBranches.map((br) => (
                          <button
                            key={br.id}
                            type="button"
                            className="s-thread-item is-branch"
                            data-active={view === 'chat' && activeBranchId === br.id ? 'true' : 'false'}
                            data-distilled={br.status === 'distilled' ? 'true' : 'false'}
                            title={
                              br.status === 'distilled'
                                ? `${br.topic} (${t.chat.distilledBadge})`
                                : br.topic
                            }
                            onClick={() => openSideBranch(br.id, th.id)}
                          >
                            <CornerDownRight
                              size={11}
                              strokeWidth={1.6}
                              style={{ flexShrink: 0, opacity: 0.55 }}
                            />
                            <span className="s-ellipsis">{br.topic}</span>
                          </button>
                        ))}
                      </React.Fragment>
                    );
                  })}
                </div>
              </div>

              {renderShellSwitcher(true)}

              <div className="s-rail-foot">
                <button
                  type="button"
                  className="s-rail-btn"
                  onClick={() => setSettingsOpen(true)}
                >
                  <Settings size={13.5} strokeWidth={1.6} />
                  <span>{t.rail.settings}</span>
                </button>

                <HStack gap={0.5} align="center">
                  <button
                    type="button"
                    className="s-icon-btn"
                    style={{ fontSize: 11, fontWeight: 560, letterSpacing: '0.01em' }}
                    title={t.rail.switchLang}
                    aria-label={t.rail.switchLang}
                    onClick={() => onLocaleChange(locale === 'en' ? 'zh' : 'en')}
                  >
                    {locale === 'en' ? '中' : 'EN'}
                  </button>

                  <button
                    type="button"
                    className="s-icon-btn"
                    title={isDark ? t.rail.toLight : t.rail.toDark}
                    aria-label={isDark ? t.rail.toLight : t.rail.toDark}
                    onClick={() => onColorModeChange(isDark ? 'light' : 'dark')}
                  >
                    {isDark ? <Sun size={13.5} strokeWidth={1.6} /> : <Moon size={13.5} strokeWidth={1.6} />}
                  </button>

                  <Popover
                    isOpen={paletteOpen}
                    onOpenChange={setPaletteOpen}
                    placement="above"
                    alignment="end"
                    padding={0}
                    content={
                      <div className="s-pop-palette">
                        <div
                          style={{
                            fontSize: 11.5,
                            fontWeight: 540,
                            color: 'var(--color-text-disabled)',
                            padding: '2px 6px 8px',
                          }}
                        >
                          {t.rail.accentLabel}
                        </div>
                        <div className="s-pop-grid">
                          {ACCENT_OPTIONS.map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              className="s-pop-swatch"
                              data-active={accent === opt.id ? 'true' : 'false'}
                              onClick={() => {
                                onAccentChange(opt.id);
                                setPaletteOpen(false);
                              }}
                            >
                              <span className="s-pop-dot" style={{ background: opt.swatch }} />
                              <span>{ACCENT_LABELS[locale][opt.id]}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    }
                  >
                    <button
                      type="button"
                      className="s-icon-btn"
                      title={t.rail.accentTitle}
                      aria-label={t.rail.accentTitle}
                    >
                      <span className="s-swatch-ring">
                        <i />
                      </span>
                    </button>
                  </Popover>
                </HStack>
              </div>
            </div>
          </aside>

          <main className="s-stage-deck">
            <div key={view} className="s-view-stage">
              {view === 'chat' && renderChatView('b')}
              {view === 'moments' && renderMomentsView('board')}
              {view === 'spaces' && renderSpacesView('board')}
              {view === 'inbox' && renderInboxView('board')}
              {view === 'lab' && renderLabView('board')}
            </div>
          </main>
        </div>
      )}

      <CommandPalette
        isOpen={commandOpen}
        onOpenChange={setCommandOpen}
        searchSource={commandSource}
        label={t.dialogs.commandLabel}
        emptySearchText={t.dialogs.commandEmpty}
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
              <span
                className="s-num"
                style={{ fontSize: 12, color: 'var(--color-text-disabled)' }}
              >
                {item.auxiliaryData.hint}
              </span>
            )}
          </HStack>
        )}
      />

      <Dialog isOpen={newThreadOpen} onOpenChange={setNewThreadOpen} width={400}>
        <Layout
          header={<DialogHeader title={t.dialogs.newThreadTitle} onOpenChange={setNewThreadOpen} />}
          content={
            <LayoutContent>
              <TextInput
                label={t.dialogs.topicLabel}
                value={newThreadTitle}
                onChange={setNewThreadTitle}
                placeholder={t.dialogs.topicPlaceholder}
                onKeyDown={(e: React.KeyboardEvent) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    createNewThread();
                  }
                }}
              />
            </LayoutContent>
          }
          footer={
            <LayoutFooter>
              <HStack gap={2} justify="end" width="100%">
                <Button
                  label={t.chat.cancel}
                  variant="ghost"
                  size="sm"
                  onClick={() => setNewThreadOpen(false)}
                />
                <Button label={t.chat.start} variant="primary" size="sm" onClick={createNewThread} />
              </HStack>
            </LayoutFooter>
          }
        />
      </Dialog>

      <Drawer
        isOpen={settingsOpen}
        onOpenChange={setSettingsOpen}
        side="end"
        width={400}
        label={t.settings.title}
      >
        <Layout
          header={<DrawerHeader title={t.settings.title} onOpenChange={setSettingsOpen} />}
          content={
            <LayoutContent>
              <VStack gap={5} style={{ paddingTop: 8 }}>
                <div className="s-family-box">
                  <HStack justify="between" align="center" gap={2}>
                    <div>
                      <div
                        style={{
                          fontSize: 11.5,
                          color: 'var(--color-text-disabled)',
                          marginBottom: 2,
                        }}
                      >
                        {t.settings.tempoKicker}
                      </div>
                      <div
                        style={{
                          fontFamily: 'var(--font-family-heading)',
                          fontSize: 14.5,
                          fontWeight: 600,
                        }}
                      >
                        {tempoInfo.title}
                      </div>
                    </div>
                    <FamilyModePill value={tempoMode} locale={locale} onChange={setTempoMode} />
                  </HStack>
                  <div
                    style={{
                      marginTop: 12,
                      fontSize: 12.5,
                      lineHeight: 1.65,
                      color: 'var(--color-text-secondary)',
                    }}
                  >
                    {tempoInfo.desc}
                  </div>
                </div>

                <VStack gap={2}>
                  <Text size="xsm" weight="medium" color="secondary">
                    {t.settings.language}
                  </Text>
                  <SegmentedControl
                    label={t.settings.language}
                    layout="fill"
                    size="sm"
                    value={locale}
                    onChange={(v) => onLocaleChange(v as Locale)}
                  >
                    <SegmentedControlItem value="zh" label="中文" />
                    <SegmentedControlItem value="en" label="English" />
                  </SegmentedControl>
                </VStack>

                <VStack gap={2}>
                  <Text size="xsm" weight="medium" color="secondary">
                    {t.settings.accent}
                  </Text>
                  <div className="s-pop-grid">
                    {ACCENT_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className="s-pop-swatch"
                        data-active={accent === opt.id ? 'true' : 'false'}
                        onClick={() => onAccentChange(opt.id)}
                      >
                        <span className="s-pop-dot" style={{ background: opt.swatch }} />
                        <span>{ACCENT_LABELS[locale][opt.id]}</span>
                      </button>
                    ))}
                  </div>
                </VStack>

                <VStack gap={2}>
                  <Text size="xsm" weight="medium" color="secondary">
                    {t.settings.appearance}
                  </Text>
                  <SegmentedControl
                    label={t.settings.appearance}
                    layout="fill"
                    size="sm"
                    value={colorMode}
                    onChange={(v) => onColorModeChange(v as ColorMode)}
                  >
                    <SegmentedControlItem value="light" label={t.settings.light} />
                    <SegmentedControlItem value="dark" label={t.settings.dark} />
                    <SegmentedControlItem value="system" label={t.settings.system} />
                  </SegmentedControl>
                </VStack>

                <VStack gap={3}>
                  <Text size="xsm" weight="medium" color="secondary">
                    {t.settings.preferences}
                  </Text>
                  <HStack justify="between" align="center" width="100%" gap={3}>
                    <VStack gap={0.5}>
                      <Text size="sm" weight="medium">
                        {t.settings.quietBgTitle}
                      </Text>
                      <Text size="xsm" color="secondary">
                        {t.settings.quietBgDesc}
                      </Text>
                    </VStack>
                    <Switch
                      label={t.settings.quietBgTitle}
                      isLabelHidden
                      value={quietBg}
                      onChange={setQuietBg}
                    />
                  </HStack>
                  <HStack justify="between" align="center" width="100%" gap={3}>
                    <VStack gap={0.5}>
                      <Text size="sm" weight="medium">
                        {t.settings.trialTitle}
                      </Text>
                      <Text size="xsm" color="secondary">
                        {t.settings.trialDesc}
                      </Text>
                    </VStack>
                    <Switch
                      label={t.settings.trialTitle}
                      isLabelHidden
                      value={allowTrial}
                      onChange={setAllowTrial}
                    />
                  </HStack>
                </VStack>
              </VStack>
            </LayoutContent>
          }
        />
      </Drawer>
    </div>
  );
}

export function App() {
  const [shell, setShell] = useState<ShellId>(() => {
    try {
      const qs = new URLSearchParams(window.location.search).get('shell');
      if (qs === 'a' || qs === 'b') return qs;
      const saved = localStorage.getItem('soft_shell');
      if (saved === 'a' || saved === 'b') return saved;
    } catch {
      // ignore
    }
    return 'a';
  });

  const [locale, setLocale] = useState<Locale>(() => {
    try {
      const qs = new URLSearchParams(window.location.search).get('lang');
      if (qs === 'en' || qs === 'zh') return qs;
      const saved = localStorage.getItem('soft_locale');
      if (saved === 'en' || saved === 'zh') return saved;
    } catch {
      // ignore
    }
    return 'zh';
  });

  const [accent, setAccent] = useState<AccentId>(() => {
    try {
      const saved = localStorage.getItem('soft_accent') as AccentId | null;
      return saved && ACCENT_OPTIONS.some((o) => o.id === saved) ? saved : 'slate';
    } catch {
      return 'slate';
    }
  });

  const [colorMode, setColorMode] = useState<ColorMode>(() => {
    try {
      const saved = localStorage.getItem('soft_mode') as ColorMode | null;
      return saved === 'light' || saved === 'dark' || saved === 'system' ? saved : 'light';
    } catch {
      return 'light';
    }
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-soft-shell', shell);
    try {
      localStorage.setItem('soft_shell', shell);
    } catch {
      // ignore
    }
  }, [shell]);

  useEffect(() => {
    document.documentElement.lang = locale === 'en' ? 'en' : 'zh-CN';
    document.title = locale === 'en' ? 'Soft · Home' : 'Soft · 工作台原型';
    try {
      localStorage.setItem('soft_locale', locale);
    } catch {
      // ignore
    }
  }, [locale]);

  useEffect(() => {
    document.documentElement.setAttribute('data-soft-accent', accent);
    try {
      localStorage.setItem('soft_accent', accent);
    } catch {
      // ignore
    }
  }, [accent]);

  useEffect(() => {
    try {
      localStorage.setItem('soft_mode', colorMode);
    } catch {
      // ignore
    }
  }, [colorMode]);

  return (
    <Theme theme={neutralTheme} mode={colorMode}>
      <InnerSoftApp
        shell={shell}
        locale={locale}
        accent={accent}
        colorMode={colorMode}
        onShellChange={setShell}
        onLocaleChange={setLocale}
        onAccentChange={setAccent}
        onColorModeChange={setColorMode}
      />
    </Theme>
  );
}

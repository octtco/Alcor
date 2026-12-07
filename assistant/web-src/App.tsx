/* eslint-disable @typescript-eslint/no-explicit-any */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppShell } from '@astryxdesign/core/AppShell';
import { Avatar, AvatarStatusDot } from '@astryxdesign/core/Avatar';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu';
import { HStack } from '@astryxdesign/core/HStack';
import { SideNav, SideNavHeading, SideNavItem, SideNavSection } from '@astryxdesign/core/SideNav';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Theme } from '@astryxdesign/core/theme';
import { useToast } from '@astryxdesign/core/Toast';
import { VStack } from '@astryxdesign/core/VStack';
import {
  MessageSquare,
  Sparkles,
  LayoutGrid,
  FlaskConical,
  Inbox,
  Plus,
  GitBranch,
  Zap,
  FileText,
  Settings,
  Palette,
  Sun,
  Moon,
  Monitor,
  RotateCcw,
} from 'lucide-react';
import { api, getActiveBotId, setActiveBotId, type TrialStatusResponse } from './api';
import {
  ASTRYX_THEMES,
  loadSavedColorMode,
  loadSavedThemeSlug,
  type AstryxThemeSlug,
  type ColorMode,
} from './themes';
import { PRESET_LABELS } from './utils';
import { ChatView } from './views/ChatView';
import { MomentsView } from './views/MomentsView';
import { SpacesView } from './views/SpacesView';
import { LabView } from './views/LabView';
import { InboxView } from './views/InboxView';
import { StudioDrawer, type StudioTab } from './components/StudioDrawer';

type PrimaryView = 'chat' | 'moments' | 'spaces' | 'lab' | 'inbox';

function InnerApp({
  themeSlug,
  colorMode,
  onThemeSlugChange,
  onColorModeChange,
}: {
  themeSlug: AstryxThemeSlug;
  colorMode: ColorMode;
  onThemeSlugChange: (s: AstryxThemeSlug) => void;
  onColorModeChange: (m: ColorMode) => void;
}) {
  const showToast = useToast();
  const notify = useCallback(
    (msg: string, isError = false) => {
      showToast({ body: msg, type: isError ? 'error' : 'info' });
    },
    [showToast]
  );

  // Navigation & Drawer
  const [activeView, setActiveView] = useState<PrimaryView>('chat');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<StudioTab>('models');
  const [wsOnline, setWsOnline] = useState(true);
  const [bots, setBots] = useState<any[]>([]);
  const [activeBotId, setActiveBotIdState] = useState<string>(() => getActiveBotId());

  // Core Status & Models
  const [status, setStatus] = useState<any>(null);
  const [modelSettings, setModelSettings] = useState<any>(null);
  const [autonomySettings, setAutonomySettings] = useState<any>({ preset: 'research' });
  const [trialStatus, setTrialStatus] = useState<TrialStatusResponse>({ activeTrial: null, canRollback: false });

  // Chat & Side Chats
  const [primarySessionId, setPrimarySessionId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<any[]>([]);
  const [sideChats, setSideChats] = useState<any[]>([]);
  const [userSpaces, setUserSpaces] = useState<any[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [activeSessionTitle, setActiveSessionTitle] = useState('日常对话');
  const [messages, setMessages] = useState<any[]>([]);
  const [streaming, setStreaming] = useState(false);

  const [activeSideChat, setActiveSideChat] = useState<any | null>(null);
  const [sideMessages, setSideMessages] = useState<any[]>([]);
  const [sideStreaming, setSideStreaming] = useState(false);

  // Moments
  const [hasNewMoment, setHasNewMoment] = useState(false);
  const [moments, setMoments] = useState<any[]>([]);
  const [latestWakeTrace, setLatestWakeTrace] = useState<any | null>(null);

  // Spaces & Work
  const [spaceOwnerTab, setSpaceOwnerTab] = useState<'user' | 'agent'>('user');
  const [spaces, setSpaces] = useState<any[]>([]);
  const [selectedSpaceId, setSelectedSpaceId] = useState<string | null>(null);
  const [selectedSpaceDetail, setSelectedSpaceDetail] = useState<any | null>(null);
  const [selectedSpaceSandbox, setSelectedSpaceSandbox] = useState<any | null>(null);
  const [workSessions, setWorkSessions] = useState<any[]>([]);
  const [selectedWorkId, setSelectedWorkId] = useState<string | null>(null);
  const [selectedWorkDetail, setSelectedWorkDetail] = useState<any | null>(null);

  // Lab
  const [day0Data, setDay0Data] = useState<any | null>(null);
  const [labOverview, setLabOverview] = useState<any | null>(null);
  const [tracesData, setTracesData] = useState<any | null>(null);
  const [wakeEvents, setWakeEvents] = useState<any[]>([]);
  const [patchCache, setPatchCache] = useState<Record<string, string>>({});

  // Inbox
  const [approvals, setApprovals] = useState<any[]>([]);
  const [sandboxDeliveries, setSandboxDeliveries] = useState<any[]>([]);
  const [approvalStatusById, setApprovalStatusById] = useState<Record<string, string>>({});
  const [pendingIdentityByApprovalId, setPendingIdentityByApprovalId] = useState<Record<string, any>>({});

  // Refs for race protection & WS handlers
  const activeSessionRef = useRef<string | null>(null);
  const activeSideChatRef = useRef<any | null>(null);
  const activeViewRef = useRef<PrimaryView>('chat');
  const primarySessionRef = useRef<string | null>(null);
  const sessionLoadSeqRef = useRef(0);
  const sideChatLoadSeqRef = useRef(0);
  const wsHasConnectedRef = useRef(false);

  activeSessionRef.current = activeSessionId;
  activeSideChatRef.current = activeSideChat;
  activeViewRef.current = activeView;
  primarySessionRef.current = primarySessionId;

  const refreshStatus = useCallback(async () => {
    const [ts, st, mod, auto] = await Promise.all([
      api.getTrialStatus(),
      api.getStatus().catch((err) => {
        notify(`状态接口异常：${err.message}`, true);
        return null;
      }),
      api.getModelSettings().catch(() => null),
      api.getAutonomySettings(),
    ]);
    setTrialStatus(ts);
    if (st) setStatus(st);
    if (mod?.settings) setModelSettings(mod.settings);
    if (auto?.settings) setAutonomySettings(auto.settings);
  }, [notify]);

  const refreshChatRail = useCallback(async () => {
    const [mainRes, sessRes, scRes, spRes] = await Promise.all([
      api.getMainChat(),
      api.listSessions('bot'),
      api.listSideChats(),
      api.listSpaces('user').catch(() => ({ spaces: [] })),
    ]);
    setPrimarySessionId(mainRes.session.id);
    primarySessionRef.current = mainRes.session.id;
    setSessions(sessRes.sessions || []);
    setSideChats(scRes.sideChats || []);
    setUserSpaces(spRes.spaces || []);
    return mainRes.session.id as string;
  }, []);

  const hydrateMessagesWithActiveTurn = useCallback((rawMessages: any[], activeTurn: any) => {
    const list = Array.isArray(rawMessages) ? [...rawMessages] : [];
    if (!activeTurn?.messageId) return list;
    const idx = list.findIndex((m) => m.id === activeTurn.messageId);
    const liveTools = Array.isArray(activeTurn.tools) ? activeTurn.tools : [];
    const liveApprovals = liveTools.map((t: any) => t.approval).filter(Boolean);
    const liveReasoning = typeof activeTurn.reasoningSummary === 'string' ? activeTurn.reasoningSummary : undefined;
    if (idx >= 0) {
      list[idx] = { ...list[idx], liveTools, liveApprovals, liveReasoning };
    } else {
      list.push({
        id: activeTurn.messageId,
        role: 'assistant',
        content: '',
        status: 'streaming',
        liveTools,
        liveApprovals,
        liveReasoning,
      });
    }
    return list;
  }, []);

  const selectSession = useCallback(
    async (sessionId: string, options: { keepCurrentView?: boolean } = {}) => {
      const seq = ++sessionLoadSeqRef.current;
      setActiveSessionId(sessionId);
      activeSessionRef.current = sessionId;
      if (!options.keepCurrentView) setActiveView('chat');
      const data = await api.getSessionMessages(sessionId);
      if (seq !== sessionLoadSeqRef.current || activeSessionRef.current !== sessionId) return;
      const isPrimary = sessionId === primarySessionRef.current;
      setActiveSessionTitle(isPrimary ? data.session?.title || '日常对话' : data.session?.title || '话题讨论');
      setMessages(hydrateMessagesWithActiveTurn(data.messages || [], data.activeTurn));
      setStreaming(Boolean(data.active || data.activeTurn));
      void refreshChatRail();
    },
    [refreshChatRail, hydrateMessagesWithActiveTurn]
  );

  const openSideChat = useCallback(
    async (sc: any, options: { keepCurrentView?: boolean } = {}) => {
      const seq = ++sideChatLoadSeqRef.current;
      setActiveSideChat(sc);
      activeSideChatRef.current = sc;
      if (!options.keepCurrentView) setActiveView('chat');
      const data = await api.getSessionMessages(sc.sessionId);
      if (seq !== sideChatLoadSeqRef.current || activeSideChatRef.current?.sessionId !== sc.sessionId) return;
      setSideMessages(hydrateMessagesWithActiveTurn(data.messages || [], data.activeTurn));
      setSideStreaming(Boolean(data.active || data.activeTurn));
      void refreshChatRail();
    },
    [refreshChatRail, hydrateMessagesWithActiveTurn]
  );

  const refreshMoments = useCallback(async () => {
    const [mRes, tRes] = await Promise.all([
      api.listMoments(),
      api.getTraces(20).catch(() => ({ wakeTraces: [] })),
    ]);
    setMoments(mRes.moments || []);
    setLatestWakeTrace((tRes.wakeTraces || [])[0] || null);
  }, []);

  const refreshSpacesAndWork = useCallback(
    async (ownerOverride?: 'user' | 'agent', spaceIdOverride?: string | null, workIdOverride?: string | null) => {
      const owner = ownerOverride ?? spaceOwnerTab;
      const [spRes, wkRes] = await Promise.all([api.listSpaces(owner), api.listWork()]);
      const spList = spRes.spaces || [];
      setSpaces(spList);
      setWorkSessions(wkRes.sessions || []);

      const targetWork = workIdOverride !== undefined ? workIdOverride : selectedWorkId;
      if (targetWork) {
        setSelectedWorkId(targetWork);
        const detail = await api.getWorkDetail(targetWork).catch(() => null);
        setSelectedWorkDetail(detail?.detail ?? detail ?? null);
        return;
      }

      const targetSpace = spaceIdOverride !== undefined ? spaceIdOverride : selectedSpaceId || spList[0]?.id || null;
      setSelectedSpaceId(targetSpace);
      if (targetSpace) {
        const [detail, sb] = await Promise.all([
          api.getSpaceDetail(targetSpace).catch(() => null),
          api.getSpaceSandbox(targetSpace).catch(() => null),
        ]);
        setSelectedSpaceDetail(detail?.detail ?? detail ?? null);
        setSelectedSpaceSandbox(sb);
      } else {
        setSelectedSpaceDetail(null);
        setSelectedSpaceSandbox(null);
      }
    },
    [spaceOwnerTab, selectedSpaceId, selectedWorkId]
  );

  const refreshLab = useCallback(async () => {
    const [ov, d0, tr, ts, wk] = await Promise.all([
      api.getLabOverview(),
      api.getDay0Snapshot(),
      api.getTraces(60).catch(() => null),
      api.getTrialStatus(),
      api.listWakeEvents(),
    ]);
    setLabOverview(ov);
    setDay0Data(d0);
    setTracesData(tr);
    setTrialStatus(ts);
    setWakeEvents(wk?.wakeEvents || wk?.events || []);
  }, []);

  const refreshInbox = useCallback(async () => {
    const [inb, allInb, delivs, soulDoc, agentsDoc] = await Promise.all([
      api.listInbox(),
      api.listAllApprovals(),
      api.listSandboxDeliveries({ status: 'pending' }),
      api.getIdentityDoc('SOUL.md').catch(() => ({ versions: [] })),
      api.getIdentityDoc('AGENTS.md').catch(() => ({ versions: [] })),
    ]);
    const pendingList = inb.approvals || [];
    setApprovals(pendingList);
    setApprovalStatusById((prev) => {
      const next = { ...prev };
      for (const a of allInb.approvals || []) {
        if (a?.id) next[a.id] = a.status || 'pending';
      }
      for (const a of pendingList) {
        if (a?.id) next[a.id] = a.status || 'pending';
      }
      return next;
    });
    setSandboxDeliveries(delivs?.deliveries || []);
    const map: Record<string, any> = {};
    for (const rev of [...(soulDoc.versions || []), ...(agentsDoc.versions || [])]) {
      if (rev.status === 'pending_approval' && rev.approvalId) {
        map[rev.approvalId] = rev;
      }
    }
    setPendingIdentityByApprovalId(map);
  }, []);

  const refreshBots = useCallback(async () => {
    const res = await api.listBots();
    if (Array.isArray(res?.bots)) setBots(res.bots);
  }, []);

  const switchBot = useCallback(
    async (nextBotId: string) => {
      if (!nextBotId || nextBotId === activeBotId) return;
      setActiveBotId(nextBotId);
      setActiveBotIdState(nextBotId);
      setActiveSideChat(null);
      activeSideChatRef.current = null;
      setSideMessages([]);
      setSelectedSpaceId(null);
      setSelectedSpaceDetail(null);
      setSelectedWorkId(null);
      setSelectedWorkDetail(null);
      wsHasConnectedRef.current = false;
      try {
        const [, mainId] = await Promise.all([refreshStatus(), refreshChatRail(), refreshInbox(), refreshBots()]);
        if (mainId) await selectSession(mainId);
        if (activeViewRef.current === 'moments') void refreshMoments();
        if (activeViewRef.current === 'spaces') void refreshSpacesAndWork();
        notify('已切换隔离角色空间');
      } catch (err: any) {
        notify(`切换角色失败：${err.message}`, true);
      }
    },
    [activeBotId, refreshStatus, refreshChatRail, refreshInbox, refreshBots, selectSession, refreshMoments, refreshSpacesAndWork, notify]
  );

  // Init & Deep-link handling (#36)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [, mainId] = await Promise.all([refreshStatus(), refreshChatRail(), refreshInbox(), refreshBots()]);
        if (cancelled) return;

        const params = new URLSearchParams(location.search);
        const authToken = params.get('auth_token');
        let deepSession = params.get('session');
        let targetView = params.get('view');

        if (authToken) {
          try {
            const verified = await api.verifyAuthToken(authToken);
            if (verified.valid) {
              if (verified.sessionId) deepSession = verified.sessionId;
              if (verified.scope === 'inbox') targetView = 'inbox';
            } else {
              notify(`快捷链接已失效：${verified.reason || 'token 无效'}`, true);
            }
          } catch (err: any) {
            notify(`验证链接失败：${err.message}`, true);
          }
          params.delete('auth_token');
          const clean = params.toString();
          history.replaceState(null, '', clean ? `${location.pathname}?${clean}` : location.pathname);
        }

        const initialSession = deepSession || mainId;
        if (initialSession) {
          try {
            await selectSession(initialSession);
          } catch {
            if (mainId && initialSession !== mainId) await selectSession(mainId);
          }
        }
        if (targetView && ['chat', 'moments', 'spaces', 'lab', 'inbox'].includes(targetView)) {
          setActiveView(targetView as PrimaryView);
        }
      } catch (err: any) {
        notify(`初始化异常：${err.message}`, true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Load view-specific data on view change
  useEffect(() => {
    if (activeView === 'moments') {
      setHasNewMoment(false);
      void refreshMoments();
    } else if (activeView === 'spaces') {
      void refreshSpacesAndWork();
    } else if (activeView === 'lab') {
      void refreshLab();
    } else if (activeView === 'inbox') {
      void refreshInbox();
    }
  }, [activeView]);

  const wsHandlersRef = useRef({
    refreshStatus,
    refreshChatRail,
    refreshInbox,
    refreshLab,
    refreshMoments,
    refreshSpacesAndWork,
    refreshBots,
    selectSession,
    openSideChat,
  });
  wsHandlersRef.current = {
    refreshStatus,
    refreshChatRail,
    refreshInbox,
    refreshLab,
    refreshMoments,
    refreshSpacesAndWork,
    refreshBots,
    selectSession,
    openSideChat,
  };

  // WebSocket live streaming & reconnect sync (#34) — scoped strictly to activeBotId so clicking Space/Work never tears down WS!
  useEffect(() => {
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${location.host}/ws?botId=${encodeURIComponent(activeBotId)}`);

      ws.addEventListener('open', () => {
        setWsOnline(true);
        const isReconnect = wsHasConnectedRef.current;
        wsHasConnectedRef.current = true;
        if (isReconnect) {
          void wsHandlersRef.current.refreshStatus();
          if (activeSessionRef.current) void wsHandlersRef.current.selectSession(activeSessionRef.current, { keepCurrentView: true });
          if (activeSideChatRef.current) void wsHandlersRef.current.openSideChat(activeSideChatRef.current, { keepCurrentView: true });
        }
      });

      ws.addEventListener('close', () => {
        setWsOnline(false);
        if (!disposed) reconnectTimer = setTimeout(connect, 2000);
      });

      ws.addEventListener('message', (event) => {
        let ev: any;
        try {
          ev = JSON.parse(event.data);
        } catch {
          return;
        }
        const h = wsHandlersRef.current;

        if (ev.type === 'bot.updated') {
          void h.refreshBots();
          return;
        }
        if (ev.type === 'fastpath.routed') {
          void h.refreshStatus();
          return;
        }
        if (ev.type === 'identity.updated' || ev.type === 'persona.updated' || ev.type === 'system.status') {
          void h.refreshStatus();
          return;
        }
        if (ev.type === 'inbox.updated') {
          void h.refreshStatus();
          void h.refreshInbox();
          return;
        }
        if (ev.type === 'work.updated' || ev.type === 'space.updated') {
          void h.refreshStatus();
          if (activeViewRef.current === 'spaces') void h.refreshSpacesAndWork();
          return;
        }
        if (ev.type === 'side_chat.updated') {
          void h.refreshChatRail();
          return;
        }
        if (ev.type === 'moment.updated' || ev.type === 'wake.completed') {
          if (activeViewRef.current === 'moments') void h.refreshMoments();
          else if (ev.type === 'moment.updated') setHasNewMoment(true);
          if (activeViewRef.current === 'lab') void h.refreshLab();
          return;
        }

        const applyStream = (
          setter: React.Dispatch<React.SetStateAction<any[]>>,
          setStreamState: React.Dispatch<React.SetStateAction<boolean>>
        ) => {
          if (ev.type === 'message.created' || ev.type === 'turn.steered') {
            setter((prev) => (prev.some((m) => m.id === ev.message.id) ? prev : [...prev, ev.message]));
            if (ev.message.role === 'assistant' && ev.message.status === 'streaming') setStreamState(true);
          } else if (ev.type === 'message.delta') {
            setter((prev) =>
              prev.map((m) => (m.id === ev.messageId ? { ...m, content: `${m.content || ''}${ev.delta}` } : m))
            );
          } else if (ev.type === 'message.reasoning_delta') {
            setter((prev) =>
              prev.map((m) => (m.id === ev.messageId ? { ...m, liveReasoning: `${m.liveReasoning || ''}${ev.delta}` } : m))
            );
          } else if (ev.type === 'tool.started') {
            setter((prev) =>
              prev.map((m) => {
                if (m.id !== ev.messageId) return m;
                const existing = Array.isArray(m.liveTools) ? m.liveTools : [];
                const nextTools = [
                  ...existing.filter((t: any) => t.callId !== ev.callId),
                  { callId: ev.callId, toolName: ev.toolName, summary: ev.summary, status: 'running' },
                ];
                return { ...m, liveTools: nextTools };
              })
            );
          } else if (ev.type === 'tool.completed') {
            if (ev.approval?.id) {
              setApprovalStatusById((prev) => ({ ...prev, [ev.approval.id]: ev.approval.status || 'pending' }));
            }
            setter((prev) =>
              prev.map((m) => {
                if (m.id !== ev.messageId) return m;
                const existing = Array.isArray(m.liveTools) ? m.liveTools : [];
                const updated = existing.some((t: any) => t.callId === ev.callId)
                  ? existing.map((t: any) =>
                      t.callId === ev.callId ? { ...t, status: ev.status, detail: ev.detail } : t
                    )
                  : [...existing, { callId: ev.callId, toolName: ev.toolName, summary: ev.toolName, status: ev.status, detail: ev.detail }];
                const existingApprovals = Array.isArray(m.liveApprovals) ? m.liveApprovals : [];
                const nextApprovals =
                  ev.approval && !existingApprovals.some((a: any) => a.id === ev.approval.id)
                    ? [...existingApprovals, ev.approval]
                    : existingApprovals;
                return { ...m, liveTools: updated, liveApprovals: nextApprovals };
              })
            );
          } else if (
            ev.type === 'message.completed' ||
            ev.type === 'message.interrupted' ||
            ev.type === 'message.error'
          ) {
            if (Array.isArray(ev.message?.metadata?.inlineApprovals)) {
              setApprovalStatusById((prev) => {
                const next = { ...prev };
                for (const apr of ev.message.metadata.inlineApprovals) {
                  if (apr?.id && !next[apr.id]) next[apr.id] = apr.status || 'pending';
                }
                return next;
              });
            }
            setter((prev) => {
              const exists = prev.some((m) => m.id === ev.message.id);
              return exists ? prev.map((m) => (m.id === ev.message.id ? ev.message : m)) : [...prev, ev.message];
            });
            setStreamState(false);
            void h.refreshStatus();
          }
        };

        if (activeSideChatRef.current && ev.sessionId === activeSideChatRef.current.sessionId) {
          applyStream(setSideMessages, setSideStreaming);
        } else if (ev.sessionId === activeSessionRef.current) {
          applyStream(setMessages, setStreaming);
        } else if (ev.type === 'message.created') {
          void h.refreshChatRail();
        }
      });
    };

    connect();
    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [activeBotId]);

  const activeBot = bots.find((b) => b.id === activeBotId);
  const assistantName = activeBot?.name || status?.activePersona?.name || '汐';
  const compSlot = modelSettings?.slots?.companion;
  const displayModel = compSlot?.model || status?.provider?.model || 'mock';
  const isMock = compSlot ? Boolean(compSlot.isMock) : Boolean(status?.provider?.isMock);
  const presetKey = autonomySettings?.preset || 'research';
  const autonomyLabel = PRESET_LABELS[presetKey] || presetKey;
  const pendingInboxCount = Number(status?.pendingInboxCount || 0) + Number(status?.pendingDeliveriesCount || 0);

  const sideIds = new Set(sideChats.map((sc) => sc.sessionId));
  const mainThreads = [...sessions]
    .filter((s) => !sideIds.has(s.id))
    .sort((a, b) => {
      if (a.id === primarySessionId) return -1;
      if (b.id === primarySessionId) return 1;
      return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
    });

  const openStudio = (tab: StudioTab) => {
    setDrawerTab(tab);
    setDrawerOpen(true);
  };

  const handleEmergencyRollback = async () => {
    if (!window.confirm('确认通过 Kernel 最外层直通入口立即回滚当前代码 Trial 吗？')) return;
    try {
      const res = await api.emergencyRollbackTrial();
      notify(res.rolledBack ? `已紧急回滚 Trial ${res.experimentId}` : '当前没有活跃代码 Trial');
      await Promise.all([refreshStatus(), refreshLab()]);
    } catch (err: any) {
      notify(`回滚失败：${err.message}`, true);
    }
  };

  const promptNewSideChat = async (anchorMsg?: any) => {
    const defaultTopic = anchorMsg?.content
      ? String(anchorMsg.content).replace(/\s+/g, ' ').trim().slice(0, 26)
      : '细节推演';
    const topic = window.prompt('输入支线深聊主题：', defaultTopic || '细节推演');
    if (!topic?.trim() || !activeSessionId) return;
    try {
      const { sideChat } = await api.createSideChat({
        parentSessionId: activeSessionId,
        anchorMessageId: anchorMsg?.id,
        topic: topic.trim(),
      });
      await openSideChat(sideChat);
    } catch (err: any) {
      notify(`创建支线失败：${err.message}`, true);
    }
  };

  const hasEmergency = Boolean(trialStatus.activeTrial || trialStatus.canRollback || trialStatus.unavailable);

  const topBanner =
    status?.restorePaused ? (
      <Banner
        status="warning"
        container="section"
        title="已从历史备份恢复，后台调度默认暂停"
        description={status.restorePausedReason || '请核实数据后解除恢复暂停。'}
        endContent={
          <Button
            label="解除暂停"
            variant="secondary"
            size="sm"
            clickAction={async () => {
              await api.clearRestorePause();
              notify('已解除恢复暂停');
              await refreshStatus();
            }}
          />
        }
      />
    ) : status?.pauseAllBackground ? (
      <Banner
        status="info"
        container="section"
        title="全局后台暂停已开启"
        description="已停止例行调度、热缓存顺风车与自主唤醒。"
        endContent={
          <Button
            label="恢复后台"
            variant="secondary"
            size="sm"
            clickAction={async () => {
              await api.setBackgroundPause(false);
              notify('已恢复后台调度');
              await refreshStatus();
            }}
          />
        }
      />
    ) : undefined;

  const sideNav = (
    <SideNav
      collapsible
      resizable={{ defaultWidth: 268, minWidth: 224, maxWidth: 340, autoSaveId: 'pa-astryx-nav' }}
      header={
        <SideNavHeading
          heading={assistantName}
          subheading={wsOnline ? (isMock ? '离线 Mock' : `在线 · ${displayModel}`) : '断线重连中…'}
          icon={
            <span className="pa-halo" data-alive={streaming || sideStreaming ? 'true' : 'false'}>
              <Avatar
                name={assistantName}
                size="sm"
                status={
                  <AvatarStatusDot
                    variant={!wsOnline ? 'error' : 'success'}
                    label={!wsOnline ? '离线' : streaming ? '思考中' : '在线'}
                  />
                }
              />
            </span>
          }
          headerEndContent={
            <DropdownMenu
              button={{
                label: '切换主题与外观',
                variant: 'ghost',
                size: 'sm',
                isIconOnly: true,
                icon: <Palette size={15} />,
              }}
              hasChevron={false}
              menuWidth={210}
              items={[
                ...(bots.length > 1
                  ? [
                      ...bots
                        .filter((b) => b.status !== 'archived')
                        .map((b) => ({
                          label: `角色：${b.name}${b.id === activeBotId ? ' ✓' : ''}`,
                          onClick: () => void switchBot(b.id),
                        })),
                      { type: 'divider' as const },
                    ]
                  : []),
                {
                  label: `Haze · 晴雾${themeSlug === 'haze' ? ' ✓' : ''}`,
                  onClick: () => onThemeSlugChange('haze'),
                },
                {
                  label: `Neutral · 中性灰${themeSlug === 'neutral' ? ' ✓' : ''}`,
                  onClick: () => onThemeSlugChange('neutral'),
                },
                {
                  label: `Matcha · 自然抹茶${themeSlug === 'matcha' ? ' ✓' : ''}`,
                  onClick: () => onThemeSlugChange('matcha'),
                },
                {
                  label: `Stone · 温润砂岩${themeSlug === 'stone' ? ' ✓' : ''}`,
                  onClick: () => onThemeSlugChange('stone'),
                },
                { type: 'divider' as const },
                {
                  label: `浅色模式${colorMode === 'light' ? ' ✓' : ''}`,
                  icon: <Sun size={14} />,
                  onClick: () => onColorModeChange('light'),
                },
                {
                  label: `深色模式${colorMode === 'dark' ? ' ✓' : ''}`,
                  icon: <Moon size={14} />,
                  onClick: () => onColorModeChange('dark'),
                },
                {
                  label: `跟随系统${colorMode === 'system' ? ' ✓' : ''}`,
                  icon: <Monitor size={14} />,
                  onClick: () => onColorModeChange('system'),
                },
              ]}
            />
          }
        />
      }
      footer={
        <VStack gap={1.5}>
          {hasEmergency && (
            <Button
              label={trialStatus.unavailable ? '状态异常 · 尝试回滚' : '紧急回滚代码 Trial'}
              variant="destructive"
              size="sm"
              width="100%"
              icon={<RotateCcw size={13} />}
              onClick={() => void handleEmergencyRollback()}
            />
          )}
          {isMock && (
            <Button
              label="配置真实模型 API Key"
              variant="secondary"
              size="sm"
              width="100%"
              onClick={() => openStudio('models')}
            />
          )}
          <SideNavItem label="自造技能" icon={<Zap size={15} />} onClick={() => openStudio('skills')} />
          <SideNavItem label="认知档案 (.md)" icon={<FileText size={15} />} onClick={() => openStudio('identity')} />
          <SideNavItem
            label="设置"
            icon={<Settings size={15} />}
            endContent={<Badge variant="neutral" label={autonomyLabel} />}
            onClick={() => openStudio('models')}
          />
        </VStack>
      }
    >
      <SideNavSection title="工作台" isHeaderHidden>
        <SideNavItem
          label="对话"
          icon={<MessageSquare size={16} />}
          isSelected={activeView === 'chat'}
          onClick={() => setActiveView('chat')}
        />
        <SideNavItem
          label="她的动态"
          icon={<Sparkles size={16} />}
          isSelected={activeView === 'moments'}
          endContent={hasNewMoment ? <StatusDot variant="accent" label="新动态" isPulsing /> : undefined}
          onClick={() => setActiveView('moments')}
        />
        <SideNavItem
          label="空间与书房"
          icon={<LayoutGrid size={16} />}
          isSelected={activeView === 'spaces'}
          onClick={() => setActiveView('spaces')}
        />
        <SideNavItem
          label="自进化实验室"
          icon={<FlaskConical size={16} />}
          isSelected={activeView === 'lab'}
          onClick={() => setActiveView('lab')}
        />
        <SideNavItem
          label="待拍板"
          icon={<Inbox size={16} />}
          isSelected={activeView === 'inbox'}
          endContent={pendingInboxCount > 0 ? <Badge variant="warning" label={pendingInboxCount} /> : undefined}
          onClick={() => setActiveView('inbox')}
        />
      </SideNavSection>

      <SideNavSection
        title="对话线程"
        endContent={
          <Button
            label="新建独立话题"
            isIconOnly
            variant="ghost"
            size="sm"
            icon={<Plus size={14} />}
            onClick={async () => {
              const title = window.prompt('新建独立话题标题：', '专项讨论');
              if (!title?.trim()) return;
              const { session } = await api.createSession({ kind: 'bot', title: title.trim() });
              await selectSession(session.id);
            }}
          />
        }
      >
        {mainThreads.slice(0, 12).map((s) => (
          <SideNavItem
            key={s.id}
            label={s.id === primarySessionId ? s.title || '日常对话' : s.title}
            isSelected={activeView === 'chat' && s.id === activeSessionId}
            endContent={s.id === primarySessionId ? <Badge variant="neutral" label="主线" /> : undefined}
            onClick={() => void selectSession(s.id)}
          />
        ))}
      </SideNavSection>

      <SideNavSection
        title="支线深聊"
        endContent={
          <Button
            label="新建支线"
            isIconOnly
            variant="ghost"
            size="sm"
            icon={<Plus size={14} />}
            onClick={() => void promptNewSideChat()}
          />
        }
      >
        {sideChats.slice(0, 10).map((sc) => (
          <SideNavItem
            key={sc.sessionId}
            label={sc.topic || '支线讨论'}
            icon={<GitBranch size={14} />}
            isSelected={activeView === 'chat' && activeSideChat?.sessionId === sc.sessionId}
            endContent={
              <Badge
                variant={sc.status === 'distilled' ? 'success' : 'neutral'}
                label={sc.status === 'distilled' ? '已沉淀' : '进行中'}
              />
            }
            onClick={() => void openSideChat(sc)}
          />
        ))}
      </SideNavSection>
    </SideNav>
  );

  return (
    <>
      <AppShell variant="elevated" height="fill" sideNav={sideNav} banner={topBanner}>
        {activeView === 'chat' && (
          <ChatView
            assistantName={assistantName}
            sessionTitle={activeSessionTitle}
            isPrimary={activeSessionId === primarySessionId}
            displayModel={displayModel}
            autonomyLabel={autonomyLabel}
            messages={messages}
            streaming={streaming}
            approvalStatusById={approvalStatusById}
            onSend={async (content) => {
              if (!activeSessionId) return;
              const compScope = compSlot?.channelDataScope || 'full_trust';
              setStreaming(true);
              try {
                await api.sendMessage(activeSessionId, {
                  content,
                  allowRestrictedModelEgress: compScope === 'full_trust',
                });
              } catch (err: any) {
                setStreaming(false);
                notify(err.message, true);
                await refreshStatus();
                throw err;
              }
            }}
            onAbort={async () => {
              if (!activeSessionId) return;
              await api.abortSession(activeSessionId);
              notify('已发送中断指令');
            }}
            onBranchFromMessage={(msg) => void promptNewSideChat(msg)}
            onPromptNewSideChat={() => void promptNewSideChat()}
            onOpenWork={(workId, spaceId) => {
              setSelectedSpaceId(spaceId ?? null);
              setSelectedWorkId(workId);
              setActiveView('spaces');
              void refreshSpacesAndWork(undefined, spaceId ?? null, workId);
            }}
            onOpenModelsDrawer={() => openStudio('models')}
            onApproveInline={async (approvalId, continueInChat) => {
              try {
                await api.approveInbox(approvalId, '对话提权卡片批准', continueInChat);
                setApprovalStatusById((prev) => ({ ...prev, [approvalId]: 'approved' }));
                notify(continueInChat ? '已批准提权，正在基于结果继续回答…' : '已批准并执行');
                await Promise.all([refreshInbox(), refreshStatus()]);
              } catch (err: any) {
                notify(`批准失败：${err.message}`, true);
                throw err;
              }
            }}
            onRejectInline={async (approvalId) => {
              try {
                await api.rejectInbox(approvalId, '用户在对话提权卡片中拒绝');
                setApprovalStatusById((prev) => ({ ...prev, [approvalId]: 'rejected' }));
                notify('已拒绝该提权请求');
                await Promise.all([refreshInbox(), refreshStatus()]);
              } catch (err: any) {
                notify(`拒绝失败：${err.message}`, true);
                throw err;
              }
            }}
            onImportUpload={async (filename, content) => {
              try {
                const res = await api.importUploadFile(filename, content);
                notify(`已附带文件：${res.basename}`);
                return res;
              } catch (err: any) {
                notify(`附带文件失败：${err.message}`, true);
                throw err;
              }
            }}
            onImportLocalPath={async (hostPath) => {
              try {
                const res = await api.importLocalPath(hostPath);
                notify(`已读取并附带：${res.basename}`);
                return res;
              } catch (err: any) {
                notify(`读取本地路径失败：${err.message}`, true);
                throw err;
              }
            }}
            activeSideChat={activeSideChat}
            sideMessages={sideMessages}
            sideStreaming={sideStreaming}
            userSpaces={userSpaces}
            onCloseSideChat={() => {
              setActiveSideChat(null);
              activeSideChatRef.current = null;
            }}
            onSendSideMessage={async (content) => {
              if (!activeSideChat) return;
              const compScope = compSlot?.channelDataScope || 'full_trust';
              setSideStreaming(true);
              try {
                await api.sendMessage(activeSideChat.sessionId, {
                  content,
                  allowRestrictedModelEgress: compScope === 'full_trust',
                });
              } catch (err: any) {
                setSideStreaming(false);
                notify(err.message, true);
                throw err;
              }
            }}
            onDistillSideChat={async (payload) => {
              if (!activeSideChat) return;
              await api.distillSideChat(activeSideChat.sessionId, payload);
              notify('已将支线结论沉淀回主线');
              setActiveSideChat(null);
              activeSideChatRef.current = null;
              if (activeSessionId) await selectSession(activeSessionId);
            }}
          />
        )}

        {activeView === 'moments' && (
          <MomentsView
            moments={moments}
            latestWakeTrace={latestWakeTrace}
            onTriggerWake={async (kind) => {
              const res = await api.triggerWake(kind);
              const trace = res.trace;
              notify(
                trace?.decision === 'silent'
                  ? `已完成唤醒检查：选择保持安静（${trace.reason}）`
                  : `唤醒完成：${trace?.decision || 'ok'}`
              );
              await Promise.all([refreshMoments(), refreshStatus()]);
            }}
            onReact={async (id, reaction) => {
              await api.reactMoment(id, reaction);
              notify('已记录情绪回响');
              await refreshMoments();
            }}
            onToSideChat={async (id) => {
              const { sideChat } = await api.momentToSideChat(id, primarySessionId || activeSessionId || '');
              await openSideChat(sideChat);
            }}
            onToSpace={async (id) => {
              const res = await api.momentToSpace(id);
              const space = res?.detail?.space ?? res?.space;
              notify(`已转入空间「${space?.title || '研究空间'}」`);
              setSelectedWorkId(null);
              setSelectedSpaceId(space?.id || null);
              setActiveView('spaces');
              await refreshSpacesAndWork(space?.owner === 'agent' ? 'agent' : 'user', space?.id || null, null);
            }}
          />
        )}

        {activeView === 'spaces' && (
          <SpacesView
            ownerTab={spaceOwnerTab}
            onOwnerTabChange={(owner) => {
              setSpaceOwnerTab(owner);
              setSelectedWorkId(null);
              setSelectedWorkDetail(null);
              void refreshSpacesAndWork(owner, null, null);
            }}
            spaces={spaces}
            selectedSpaceId={selectedSpaceId}
            selectedSpaceDetail={selectedSpaceDetail}
            selectedSpaceSandbox={selectedSpaceSandbox}
            workSessions={workSessions}
            selectedWorkId={selectedWorkId}
            selectedWorkDetail={selectedWorkDetail}
            onSelectSpace={(id) => {
              setSelectedWorkId(null);
              setSelectedWorkDetail(null);
              setSelectedSpaceId(id);
              void refreshSpacesAndWork(spaceOwnerTab, id, null);
            }}
            onSelectWork={(id) => {
              setSelectedWorkId(id);
              void refreshSpacesAndWork(spaceOwnerTab, selectedSpaceId, id);
            }}
            onCreateSpace={async (payload) => {
              const { space } = await api.createSpace(payload);
              notify(`已创建「${space.title}」`);
              setSelectedWorkId(null);
              setSelectedSpaceId(space.id);
              await Promise.all([refreshSpacesAndWork(spaceOwnerTab, space.id, null), refreshChatRail()]);
            }}
            onSaveBrief={async (spaceId, briefMarkdown) => {
              await api.updateSpace(spaceId, { briefMarkdown });
              notify('已保存空间简报');
              await refreshSpacesAndWork(spaceOwnerTab, spaceId, null);
            }}
            onUpdateChecklist={async (spaceId, checklist) => {
              await api.updateSpaceChecklist(spaceId, checklist);
              await refreshSpacesAndWork(spaceOwnerTab, spaceId, null);
            }}
            onUpdateSpaceSandboxMode={async (spaceId, nextMode) => {
              await api.updateSpace(spaceId, {
                sandboxMode: nextMode,
                accessMode: nextMode === 'read_only' ? 'read_only' : 'read_write',
              });
              notify('已切换空间沙箱写入边界');
              await refreshSpacesAndWork(spaceOwnerTab, spaceId, null);
            }}
            onRefreshSpaceSandbox={async (spaceId) => {
              const sb = await api.getSpaceSandbox(spaceId);
              setSelectedSpaceSandbox(sb);
            }}
            onProposeSpaceDiff={async (spaceId, summary) => {
              await api.proposeSpaceSandboxDiff(spaceId, summary);
              notify('已生成沙箱出境 Diff 交付单，可在下方或「待拍板」一键应用');
              await Promise.all([refreshSpacesAndWork(spaceOwnerTab, spaceId, null), refreshInbox(), refreshStatus()]);
            }}
            onResetSpaceSandbox={async (spaceId) => {
              await api.resetSpaceSandbox(spaceId);
              notify('已重置隔离副本沙箱');
              await refreshSpacesAndWork(spaceOwnerTab, spaceId, null);
            }}
            onApplySandboxDelivery={async (deliveryId) => {
              await api.applySandboxDelivery(deliveryId);
              notify('已将沙箱改动安全应用到宿主机仓库（已自动备份原文件）');
              await Promise.all([refreshSpacesAndWork(spaceOwnerTab, selectedSpaceId, null), refreshInbox(), refreshStatus()]);
            }}
            onDiscardSandboxDelivery={async (deliveryId, resetSandbox = false) => {
              await api.discardSandboxDelivery(deliveryId, resetSandbox);
              notify(resetSandbox ? '已丢弃交付单并重置沙箱副本' : '已丢弃该交付单');
              await Promise.all([refreshSpacesAndWork(spaceOwnerTab, selectedSpaceId, null), refreshInbox(), refreshStatus()]);
            }}
            onSpawnWork={async (payload) => {
              const res = await api.spawnWork({ ...payload, parentSessionId: activeSessionId });
              notify('已派发后台任务');
              const id = res.workSession?.id || res.detail?.session?.id;
              await refreshSpacesAndWork(spaceOwnerTab, selectedSpaceId, id || null);
            }}
            onControlWork={async (id, action, note) => {
              await api.controlWork(id, action, note);
              notify(`已执行任务指令：${action}`);
              await refreshSpacesAndWork(spaceOwnerTab, selectedSpaceId, id);
            }}
          />
        )}

        {activeView === 'lab' && (
          <LabView
            day0Data={day0Data}
            trialStatus={trialStatus}
            isMockCompanion={isMock}
            overview={labOverview}
            tracesData={tracesData}
            wakeEvents={wakeEvents}
            patchCache={patchCache}
            onSealDay0={async () => {
              try {
                await api.createDay0Snapshot(false);
                notify('已封存真实模型 Day 0 成长起点快照');
              } catch (err: any) {
                if (/Mock companion/i.test(err.message) && window.confirm('当前为 Mock 模型，确认仍要创建离线演示用 Day 0 快照吗？')) {
                  await api.createDay0Snapshot(true);
                  notify('已创建离线测试用 Day 0 快照');
                } else {
                  notify(err.message, true);
                }
              }
              await refreshLab();
            }}
            onRefresh={refreshLab}
            onRunSuite={async (suite) => {
              notify(`正在运行消融套件（${suite}）…`);
              await api.runLabSuite(suite);
              notify('消融套件执行完毕');
              await refreshLab();
            }}
            onRunMemoryRsi={async (newEvidence) => {
              notify('正在隔离副本运行 memory.ts 检索自进化实验…');
              const res = await api.runMemorySelfEvolution({ newEvidence });
              notify(`实验完成：${res.status}`);
              await Promise.all([refreshLab(), refreshStatus()]);
            }}
            onLoadPatch={async (expId) => {
              const res = await api.getExperimentPatch(expId);
              setPatchCache((prev) => ({ ...prev, [expId]: res.diffText || '' }));
            }}
            onFinishTrial={async (expId, action) => {
              try {
                await api.finishTrial(expId, action);
                notify(`Trial 操作完成：${action}`);
                await Promise.all([refreshLab(), refreshStatus()]);
              } catch (err: any) {
                notify(err.message, true);
              }
            }}
            onPromoteExperiment={async (expId) => {
              await api.promoteExperiment(expId, 'Web 实验室确认晋升');
              notify('已晋升代码补丁');
              await Promise.all([refreshLab(), refreshStatus()]);
            }}
            onRollbackExperiment={async (expId) => {
              await api.rollbackExperiment(expId);
              notify('已安全回滚至原基线源码');
              await Promise.all([refreshLab(), refreshStatus()]);
            }}
            onEmergencyRollback={handleEmergencyRollback}
            onCancelWakeEvent={async (id) => {
              const res = await api.cancelWakeEvent(id);
              notify(res.cancelled ? '已取消该延时唤醒闹钟' : '闹钟已被领取或已失效，未能取消', !res.cancelled);
              await refreshLab();
            }}
          />
        )}

        {activeView === 'inbox' && (
          <InboxView
            approvals={approvals}
            sandboxDeliveries={sandboxDeliveries}
            pendingIdentityByApprovalId={pendingIdentityByApprovalId}
            onApprove={async (id) => {
              await api.approveInbox(id, 'Web 控制台确认批准');
              notify('已批准并执行');
              await Promise.all([refreshInbox(), refreshStatus()]);
            }}
            onReject={async (id) => {
              await api.rejectInbox(id, '用户在 Web 控制台拒绝');
              notify('已拒绝该请求');
              await Promise.all([refreshInbox(), refreshStatus(), refreshLab()]);
            }}
            onResolveUnknown={async (id, outcome) => {
              await api.resolveUnknown(id, outcome, `用户核实：${outcome}`);
              notify('已更新未知外部状态');
              await Promise.all([refreshInbox(), refreshStatus()]);
            }}
            onResolveIdentityProposal={async (revId, decision) => {
              await api.resolveIdentityProposal(revId, decision);
              notify(decision === 'approve' ? '已批准提案并写入磁盘 .md' : '已拒绝该提案');
              await Promise.all([refreshInbox(), refreshStatus()]);
            }}
            onPromoteExperiment={async (expId) => {
              await api.promoteExperiment(expId, '待拍板中心确认晋升');
              notify('已晋升自进化代码补丁');
              await Promise.all([refreshInbox(), refreshStatus(), refreshLab()]);
            }}
            onApplyDelivery={async (id) => {
              await api.applySandboxDelivery(id);
              notify('已将沙箱改动安全应用到宿主机仓库（已自动备份原文件）');
              await Promise.all([refreshInbox(), refreshStatus(), refreshSpacesAndWork(spaceOwnerTab, selectedSpaceId, null)]);
            }}
            onDiscardDelivery={async (id, resetSandbox = false) => {
              await api.discardSandboxDelivery(id, resetSandbox);
              notify(resetSandbox ? '已丢弃交付单并重置沙箱副本' : '已丢弃该交付单');
              await Promise.all([refreshInbox(), refreshStatus(), refreshSpacesAndWork(spaceOwnerTab, selectedSpaceId, null)]);
            }}
            onRetryInbox={refreshInbox}
          />
        )}
      </AppShell>

      <StudioDrawer
        isOpen={drawerOpen}
        activeTab={drawerTab}
        onOpenChange={setDrawerOpen}
        onTabChange={setDrawerTab}
        pauseAllBackground={Boolean(status?.pauseAllBackground)}
        onToggleBackgroundPause={async (paused) => {
          await api.setBackgroundPause(paused);
          notify(paused ? '已暂停全部后台调度' : '已恢复后台调度');
          await refreshStatus();
        }}
        onRefreshGlobal={async () => {
          await Promise.all([refreshStatus(), refreshLab()]);
        }}
        notify={notify}
      />
    </>
  );
}

export function App() {
  const [themeSlug, setThemeSlug] = useState<AstryxThemeSlug>(loadSavedThemeSlug);
  const [colorMode, setColorMode] = useState<ColorMode>(loadSavedColorMode);

  const handleThemeChange = (slug: AstryxThemeSlug) => {
    setThemeSlug(slug);
    localStorage.setItem('pa_astryx_theme_v2', slug);
  };

  const handleModeChange = (mode: ColorMode) => {
    setColorMode(mode);
    localStorage.setItem('pa_color_mode', mode);
  };

  const skin = ASTRYX_THEMES[themeSlug].skin;
  useEffect(() => {
    const root = document.documentElement;
    if (skin) root.dataset.paSkin = skin;
    else delete root.dataset.paSkin;
  }, [skin]);

  return (
    <Theme theme={ASTRYX_THEMES[themeSlug].theme} mode={colorMode}>
      <div className="pa-atmosphere" aria-hidden="true">
        <i className="pa-orb-sky" />
        <i className="pa-orb-rose" />
        <i className="pa-orb-leaf" />
        <i className="pa-orb-sun" />
      </div>
      <InnerApp
        themeSlug={themeSlug}
        colorMode={colorMode}
        onThemeSlugChange={handleThemeChange}
        onColorModeChange={handleModeChange}
      />
    </Theme>
  );
}

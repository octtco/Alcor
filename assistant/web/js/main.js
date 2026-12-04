import { api } from "./api.js";
import { escapeHtml, renderMarkdownHtml } from "./markdown.js";
import {
  createMessageNode,
  renderChatRail,
  renderInboxList,
  renderMessages,
  renderMomentsFeed,
  renderSpaceCanvas,
  renderSpacesRail,
} from "./render_views.js";
import {
  renderDay0AndTrialStrip,
  renderEvolutionLedger,
  renderIdentityDrawer,
  renderLabTelemetry,
  renderProvenancePane,
  renderSkillsDrawer,
  renderStudioMemories,
  renderStudioSystem,
  renderStudioToolsAndMcp,
} from "./render_lab.js";

const state = {
  activeView: "chat",
  status: null,
  modelSettings: null,
  autonomySettings: {
    preset: "research",
    autoApproveCoreIdentity: true,
    autoTrialCodeEvolution: true,
    warmCachePiggybackEnabled: true,
    proactiveOutreachEnabled: false,
  },
  trialStatus: { activeTrial: null, canRollback: false },

  // Continuous Chat & Side Chats
  primarySessionId: null,
  sessions: [],
  activeSessionId: null,
  sessionLoadSeq: 0,
  messages: [],
  streaming: false,

  sideChats: [],
  activeSideChat: null,
  sideChatLoadSeq: 0,
  sideMessages: [],
  sideStreaming: false,
  wsHasConnectedOnce: false,

  // Moments
  moments: [],
  latestWakeTrace: null,

  // Spaces (User Projects vs Her Study Room owner='agent') & Unified Worker
  activeSpaceOwnerTab: "user",
  spaces: [],
  selectedSpaceId: null,
  selectedSpaceDetail: null,
  workSessions: [],
  selectedWorkId: null,
  selectedWorkDetail: null,

  // Skills, Lab & Provenance
  skills: [],
  day0Data: null,
  labOverview: null,
  tracesData: null,
  wakeEvents: [],
  activeProvenanceTab: "turns",
  patchCache: new Map(),

  // Studio Drawer
  identityDocs: [],
  activeDocKey: "SOUL.md",
  activeDocVersions: [],
  identityPreviewMode: false,
  memorySubjectFilter: "all",
  memoryQuery: "",
};

const $ = (id) => document.getElementById(id);

const els = {
  presenceAvatar: $("presence-avatar"),
  avatarGlyph: $("avatar-glyph"),
  assistantName: $("assistant-name"),
  identityPill: $("identity-pill"),
  autonomyModePill: $("autonomy-mode-pill"),
  statusPill: $("status-pill"),
  momentsDot: $("moments-dot"),
  inboxCountBadge: $("inbox-count-badge"),
  emergencyTrialRollbackBtn: $("emergency-trial-rollback-btn"),
  quickSetupKeyBtn: $("quick-setup-key-btn"),
  openSkillsBtn: $("open-skills-btn"),
  openIdentityBtn: $("open-identity-btn"),
  openDrawerBtn: $("open-drawer-btn"),
  themeToggleBtn: $("theme-toggle-btn"),
  sidebarBackdrop: $("sidebar-backdrop"),

  restoreBanner: $("restore-banner"),
  restoreBannerText: $("restore-banner-text"),
  clearRestorePauseBtn: $("clear-restore-pause-btn"),
  bgPauseBanner: $("bg-pause-banner"),
  resumeBgBtn: $("resume-bg-btn"),
  globalBgPauseToggle: $("global-bg-pause-toggle"),
  globalBgPauseText: $("global-bg-pause-text"),

  // View 1: Chat + Side Chat
  sessionSidebar: $("session-sidebar"),
  sessionList: $("session-list"),
  sideChatList: $("side-chat-list"),
  newSessionBtn: $("new-session-btn"),
  quickSideChatBtn: $("quick-side-chat-btn"),
  toggleSessionsBtn: $("toggle-sessions-btn"),
  activeSessionTitle: $("active-session-title"),
  activeSlotBadge: $("active-slot-badge"),
  headerBranchBtn: $("header-branch-btn"),
  composerBranchShortcut: $("composer-branch-shortcut"),
  composerModelShortcut: $("composer-model-shortcut"),
  messageList: $("message-list"),
  chatForm: $("chat-form"),
  chatInput: $("chat-input"),
  sendBtn: $("send-btn"),
  abortBtn: $("abort-btn"),

  sideChatPane: $("side-chat-pane"),
  sideChatTitle: $("side-chat-title"),
  closeSideChatBtn: $("close-side-chat-btn"),
  sideMessageList: $("side-message-list"),
  sideChatForm: $("side-chat-form"),
  sideChatInput: $("side-chat-input"),
  sideSendBtn: $("side-send-btn"),
  distillDetails: $("distill-details"),
  distillForm: $("distill-form"),
  distillSummaryInput: $("distill-summary-input"),
  distillToMemory: $("distill-to-memory"),
  distillSpaceSelect: $("distill-space-select"),

  // View 2: Moments
  triggerFreeWakeBtn: $("trigger-free-wake-btn"),
  triggerEventWakeBtn: $("trigger-event-wake-btn"),
  momentsWakeBanner: $("moments-wake-banner"),
  momentsList: $("moments-list"),

  // View 3: Spaces & Her Study Room
  spaceOwnerSwitcher: $("space-owner-switcher"),
  createSpaceForm: $("create-space-form"),
  spaceIconInput: $("space-icon-input"),
  spaceTitleInput: $("space-title-input"),
  spaceSubtitleInput: $("space-subtitle-input"),
  spaceRepoFields: $("space-repo-fields"),
  spaceRepoInput: $("space-repo-input"),
  spaceAccessSelect: $("space-access-select"),
  spaceNetChk: $("space-net-chk"),
  createSpaceSubmitBtn: $("create-space-submit-btn"),
  spacesRailHeading: $("spaces-rail-heading"),
  spacesRailList: $("spaces-rail-list"),
  quickStandaloneWorkBtn: $("quick-standalone-work-btn"),
  standaloneWorkList: $("standalone-work-list"),
  spaceCanvasPane: $("space-canvas-pane"),

  // View 4: Lab
  sealDay0Btn: $("seal-day0-btn"),
  refreshLabBtn: $("refresh-lab-btn"),
  activeTrialBanner: $("active-trial-banner"),
  day0StatusStrip: $("day0-status-strip"),
  labTelemetryStrip: $("lab-telemetry-strip"),
  runMemoryRsiBtn: $("run-memory-rsi-btn"),
  rsiNewEvidenceChk: $("rsi-new-evidence-chk"),
  evolutionLedgerList: $("evolution-ledger-list"),
  provenanceList: $("provenance-list"),

  // View 5: Inbox
  inboxList: $("inbox-list"),

  // Studio Drawer
  drawerBackdrop: $("drawer-backdrop"),
  drawer: $("profile-drawer"),
  closeDrawerBtn: $("close-drawer-btn"),

  // Autonomy & Models Pane
  autonomyPresetBadge: $("autonomy-preset-badge"),
  autonomyPresetCards: $("autonomy-preset-cards"),
  autoCoreIdentityChk: $("auto-core-identity-chk"),
  autoTrialCodeChk: $("auto-trial-code-chk"),
  warmPiggybackChk: $("warm-piggyback-chk"),
  cfgProactiveEnabled: $("cfg-proactive-enabled"),
  saveAutonomyBtn: $("save-autonomy-btn"),

  connStatusSummary: $("conn-status-summary"),
  secretVaultForm: $("secret-vault-form"),
  secretKeySelect: $("secret-key-select"),
  deleteSecretBtn: $("delete-secret-btn"),
  secretValueInput: $("secret-value-input"),
  modelSlotsForm: $("model-slots-form"),
  slotCompanionProtocol: $("slot-companion-protocol"),
  slotCompanionVendor: $("slot-companion-vendor"),
  slotCompanionModel: $("slot-companion-model"),
  slotCompanionSecret: $("slot-companion-secret"),
  slotCompanionBaseUrl: $("slot-companion-baseurl"),
  slotCompanionScope: $("slot-companion-scope"),
  slotWorkerProtocol: $("slot-worker-protocol"),
  slotWorkerVendor: $("slot-worker-vendor"),
  slotWorkerModel: $("slot-worker-model"),
  slotWorkerSecret: $("slot-worker-secret"),
  slotWorkerBaseUrl: $("slot-worker-baseurl"),
  slotWorkerScope: $("slot-worker-scope"),
  slotUtilityProtocol: $("slot-utility-protocol"),
  slotUtilityVendor: $("slot-utility-vendor"),
  slotUtilityModel: $("slot-utility-model"),
  slotUtilitySecret: $("slot-utility-secret"),
  slotUtilityBaseUrl: $("slot-utility-baseurl"),
  slotUtilityScope: $("slot-utility-scope"),
  cfgResearchBudget: $("cfg-research-budget"),
  cfgProactiveCap: $("cfg-proactive-cap"),
  cfgWebDistillEnabled: $("cfg-web-distill-enabled"),

  // Skills Pane
  skillUpsertForm: $("skill-upsert-form"),
  skillSlugInput: $("skill-slug-input"),
  skillKindSelect: $("skill-kind-select"),
  skillTitleInput: $("skill-title-input"),
  skillDescInput: $("skill-desc-input"),
  skillMdInput: $("skill-md-input"),
  skillScriptName: $("skill-script-name"),
  skillScriptContent: $("skill-script-content"),
  skillsList: $("skills-list"),

  // Identity Pane
  identityDocPills: $("identity-doc-pills"),
  identityGovHint: $("identity-gov-hint"),
  identityEditorForm: $("identity-editor-form"),
  toggleMdPreviewBtn: $("toggle-md-preview-btn"),
  identityContentInput: $("identity-content-input"),
  identityPreviewBox: $("identity-preview-box"),
  identityRationaleInput: $("identity-rationale-input"),
  identityVersionsList: $("identity-versions-list"),

  // Memory, Tools & System Panes
  addLoopForm: $("add-loop-form"),
  loopTitleInput: $("loop-title-input"),
  openLoopsList: $("open-loops-list"),
  searchMemoryForm: $("search-memory-form"),
  memorySearchInput: $("memory-search-input"),
  memoriesList: $("memories-list"),

  addMcpForm: $("add-mcp-form"),
  mcpNameInput: $("mcp-name-input"),
  mcpCmdInput: $("mcp-cmd-input"),
  mcpArgsInput: $("mcp-args-input"),
  mcpList: $("mcp-list"),
  toolsPolicyList: $("tools-policy-list"),

  launchdCard: $("launchd-card"),
  routinesList: $("routines-list"),
  createBackupBtn: $("create-backup-btn"),
  backupList: $("backup-list"),

  toast: $("toast"),
};

const PRESET_LABELS = {
  guarded: "审慎档",
  balanced: "均衡档",
  research: "自由研究档",
};

let toastTimer = null;
function showToast(text) {
  els.toast.textContent = text;
  els.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add("hidden"), 3200);
}

function updatePresenceRing(modeOverride) {
  if (!els.presenceAvatar) return;
  if (modeOverride === "offline") {
    els.presenceAvatar.className = "presence-avatar offline";
    return;
  }
  if (state.streaming || state.sideStreaming) {
    els.presenceAvatar.className = "presence-avatar thinking";
    return;
  }
  const activeWork = (state.workSessions || []).some((w) => w.status === "active");
  if (activeWork || (state.status?.pendingInboxCount ?? 0) > 0 || state.trialStatus?.activeTrial) {
    els.presenceAvatar.className = "presence-avatar working";
    return;
  }
  els.presenceAvatar.className = "presence-avatar idle";
}

function updateTopStatus() {
  // Always update Kernel emergency rollback visibility even if /api/status failed!
  const trialUnavailable = Boolean(state.trialStatus?.unavailable);
  const hasTrial = Boolean(state.trialStatus?.activeTrial || state.trialStatus?.canRollback);
  els.emergencyTrialRollbackBtn.classList.toggle("hidden", !hasTrial && !trialUnavailable);
  els.emergencyTrialRollbackBtn.textContent = trialUnavailable
    ? "⚠ 状态不可达 · 尝试紧急回滚"
    : "↺ 紧急回滚代码 Trial";

  const preset = state.autonomySettings?.preset || "research";
  els.autonomyModePill.textContent = PRESET_LABELS[preset] || preset;
  els.autonomyModePill.className = `micro-chip interactive${preset === "research" ? " research" : ""}`;

  if (!state.status) return;
  const { provider, restorePaused, restorePausedReason, pauseAllBackground, pendingInboxCount, activePersona } =
    state.status;

  if (activePersona?.name) {
    els.assistantName.textContent = activePersona.name;
    els.avatarGlyph.textContent = activePersona.name.slice(0, 1);
  }

  const soulDoc = state.identityDocs.find((d) => d.docKey === "SOUL.md");
  if (soulDoc?.active) {
    els.identityPill.textContent = `SOUL v${soulDoc.active.version}`;
  }

  const compSlot = state.modelSettings?.slots?.companion;
  const displayModel = compSlot?.model || provider.model;
  const isMock = compSlot ? compSlot.isMock : provider.isMock;
  els.statusPill.textContent = isMock ? "离线 Mock" : "在线";
  els.activeSlotBadge.textContent = displayModel;
  els.quickSetupKeyBtn.classList.toggle("hidden", !isMock);

  els.restoreBannerText.textContent =
    restorePausedReason || "已从历史备份恢复，后台事务与外部调度默认暂停，核实后再解除。";
  els.restoreBanner.classList.toggle("hidden", !restorePaused);
  els.bgPauseBanner.classList.toggle("hidden", !pauseAllBackground);

  els.globalBgPauseToggle.checked = Boolean(pauseAllBackground);
  els.globalBgPauseText.textContent = pauseAllBackground ? "已暂停" : "运行中";

  els.inboxCountBadge.textContent = String(pendingInboxCount || 0);
  els.inboxCountBadge.classList.toggle("hidden", !pendingInboxCount);
  updatePresenceRing();
}

function closeMobileSidebar() {
  els.sessionSidebar?.classList.remove("open");
  els.sidebarBackdrop?.classList.add("hidden");
}

function toggleSidebar() {
  if (window.innerWidth <= 880) {
    const willOpen = !els.sessionSidebar.classList.contains("open");
    els.sessionSidebar.classList.toggle("open", willOpen);
    els.sidebarBackdrop?.classList.toggle("hidden", !willOpen);
  } else {
    document.querySelector(".app-shell")?.classList.toggle("sidebar-collapsed");
  }
}

function autoResizeTextarea(el) {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, 170)}px`;
}

function switchPrimaryView(viewName) {
  state.activeView = viewName;
  closeMobileSidebar();
  document.querySelectorAll(".nav-tab").forEach((t) => t.classList.toggle("active", t.dataset.view === viewName));
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${viewName}`));
  if (viewName === "moments") {
    els.momentsDot.classList.add("hidden");
    refreshMoments().catch(() => {});
  } else if (viewName === "spaces") {
    refreshSpacesAndWork().catch(() => {});
  } else if (viewName === "lab") {
    refreshLab().catch(() => {});
  } else if (viewName === "inbox") {
    refreshInbox().catch(() => {});
  }
}

function setStreamingUi(isStreaming) {
  state.streaming = isStreaming;
  els.abortBtn.classList.toggle("hidden", !isStreaming);
  els.sendBtn.disabled = isStreaming;
  updatePresenceRing();
}

const msgCallbacks = {
  allowBranch: true,
  onOpenWork: (workId, spaceId) => {
    switchPrimaryView("spaces");
    if (spaceId) state.selectedSpaceId = spaceId;
    state.selectedWorkId = workId;
    refreshSpacesAndWork().catch(() => {});
  },
  onBranchFromMessage: async (msg) => {
    const defaultTopic = (msg.content || "支线深聊").replace(/\s+/g, " ").trim().slice(0, 28) || "支线深聊";
    const topic = window.prompt("为这条支线讨论起个简短主题：", defaultTopic);
    if (!topic || !topic.trim()) return;
    try {
      const { sideChat } = await api.createSideChat({
        parentSessionId: state.activeSessionId,
        anchorMessageId: msg.id,
        topic: topic.trim(),
      });
      await refreshChatRailData();
      await openSideChatDrawer(sideChat);
    } catch (err) {
      showToast(`创建支线失败：${err.message}`);
    }
  },
};

/* ==================== STATUS, CHAT & SIDE CHATS ==================== */
async function refreshStatus() {
  const [trialStatus, status, modelRes, autoRes, idRes] = await Promise.all([
    api.getTrialStatus(),
    api.getStatus().catch((err) => {
      // Even if src/agent routes fail, surface emergency rollback if available!
      showToast(`状态接口异常：${err.message}`);
      return null;
    }),
    api.getModelSettings().catch(() => null),
    api.getAutonomySettings(),
    api.listIdentity().catch(() => ({ documents: [] })),
  ]);
  state.trialStatus = trialStatus || { activeTrial: null, canRollback: false };
  if (status) state.status = status;
  if (modelRes?.settings) state.modelSettings = modelRes.settings;
  if (autoRes?.settings) state.autonomySettings = autoRes.settings;
  if (idRes?.documents) state.identityDocs = idRes.documents;
  updateTopStatus();
}

async function refreshChatRailData() {
  const [{ session: mainSession }, { sessions }, { sideChats }, { spaces }] = await Promise.all([
    api.getMainChat(),
    api.listSessions("bot"),
    api.listSideChats(),
    api.listSpaces("user").catch(() => ({ spaces: [] })),
  ]);
  state.primarySessionId = mainSession.id;
  state.sessions = sessions;
  state.sideChats = sideChats || [];

  if (!state.activeSessionId) {
    state.activeSessionId = mainSession.id;
  }

  els.distillSpaceSelect.innerHTML = `<option value="">不关联特定 Space</option>`;
  for (const sp of spaces || []) {
    const opt = document.createElement("option");
    opt.value = sp.id;
    opt.textContent = `${sp.icon || "▣"} ${sp.title}`;
    els.distillSpaceSelect.append(opt);
  }

  renderChatRail(
    els.sessionList,
    els.sideChatList,
    state.sessions,
    state.sideChats,
    state.activeSessionId,
    state.activeSideChat?.sessionId || null,
    {
      primarySessionId: state.primarySessionId,
      onSelectSession: selectSession,
      onOpenSideChat: openSideChatDrawer,
    }
  );
}

async function selectSession(sessionId) {
  const seq = ++state.sessionLoadSeq;
  state.activeSessionId = sessionId;
  if (state.activeView !== "chat") switchPrimaryView("chat");
  else closeMobileSidebar();
  const data = await api.getSessionMessages(sessionId);
  if (seq !== state.sessionLoadSeq || state.activeSessionId !== sessionId) return;
  const isPrimary = sessionId === state.primarySessionId;
  els.activeSessionTitle.textContent = isPrimary ? (data.session.title || "日常对话") : data.session.title;
  state.messages = data.messages || [];
  renderMessages(els.messageList, state.messages, { ...msgCallbacks, showWelcomeHero: isPrimary });
  setStreamingUi(Boolean(data.active));
  await refreshChatRailData();
}

async function openSideChatDrawer(sideChat) {
  const seq = ++state.sideChatLoadSeq;
  state.activeSideChat = sideChat;
  if (state.activeView !== "chat") switchPrimaryView("chat");
  else closeMobileSidebar();
  els.sideChatTitle.textContent = sideChat.topic || "支线深聊";
  if (sideChat.spaceId) els.distillSpaceSelect.value = sideChat.spaceId;
  els.sideChatPane.classList.remove("hidden");
  const data = await api.getSessionMessages(sideChat.sessionId);
  if (seq !== state.sideChatLoadSeq || state.activeSideChat?.sessionId !== sideChat.sessionId) return;
  state.sideMessages = data.messages || [];
  state.sideStreaming = Boolean(data.active);
  els.sideSendBtn.disabled = state.sideStreaming;
  renderMessages(els.sideMessageList, state.sideMessages, { allowBranch: false });
  await refreshChatRailData();
  els.sideChatInput.focus();
}

/* ==================== MOMENTS ==================== */
async function refreshMoments() {
  const [{ moments }, traces] = await Promise.all([
    api.listMoments(),
    api.getTraces(20).catch(() => ({ wakeTraces: [] })),
  ]);
  state.moments = moments || [];
  state.latestWakeTrace = (traces.wakeTraces || [])[0] || null;

  renderMomentsFeed(els.momentsList, els.momentsWakeBanner, state.moments, state.latestWakeTrace, {
    onReact: async (id, reaction) => {
      await api.reactMoment(id, reaction);
      showToast(reaction === "resonated" ? "已记录共鸣" : "已标记无感");
      await refreshMoments();
    },
    onSideChat: async (moment) => {
      const { sideChat } = await api.momentToSideChat(moment.id, state.primarySessionId);
      switchPrimaryView("chat");
      await openSideChatDrawer(sideChat);
    },
    onToSpace: async (moment) => {
      const { detail } = await api.momentToSpace(moment.id);
      state.activeSpaceOwnerTab = detail.space.owner || "user";
      state.selectedSpaceId = detail.space.id;
      switchPrimaryView("spaces");
      showToast(`已将动态沉淀至空间「${detail.space.title}」`);
    },
  });
}

/* ==================== SPACES & HER STUDY ROOM ==================== */
function syncSpaceOwnerFormUi() {
  const isAgent = state.activeSpaceOwnerTab === "agent";
  document.querySelectorAll(".owner-tab").forEach((b) =>
    b.classList.toggle("active", b.dataset.spaceOwner === state.activeSpaceOwnerTab)
  );
  els.spaceIconInput.value = isAgent ? "✦" : "▣";
  els.spaceTitleInput.placeholder = isAgent
    ? "新增她的书房兴趣课题（如：漫画分镜与视觉叙事）…"
    : "新建工程或课题 Space 名称…";
  els.spaceRepoFields.classList.toggle("hidden", isAgent);
  els.createSpaceSubmitBtn.textContent = isAgent ? "+ 放入她的书房" : "+ 创建工程空间";
  els.spacesRailHeading.textContent = isAgent ? "她的书房课题（Active / Dormant 不限数）" : "我的长期工程空间";
}

async function refreshSpacesAndWork() {
  syncSpaceOwnerFormUi();
  const [{ spaces }, { sessions: workSessions }] = await Promise.all([
    api.listSpaces(state.activeSpaceOwnerTab),
    api.listWork(),
  ]);
  state.spaces = spaces || [];
  state.workSessions = workSessions || [];

  if (state.selectedSpaceId && !state.spaces.some((s) => s.id === state.selectedSpaceId)) {
    state.selectedSpaceId = state.spaces[0]?.id || null;
  } else if (!state.selectedSpaceId && !state.selectedWorkId && state.spaces.length > 0) {
    state.selectedSpaceId = state.spaces[0].id;
  }

  const [spaceDetailRes, workDetailRes] = await Promise.all([
    state.selectedSpaceId ? api.getSpaceDetail(state.selectedSpaceId).catch(() => null) : Promise.resolve(null),
    state.selectedWorkId ? api.getWorkDetail(state.selectedWorkId).catch(() => null) : Promise.resolve(null),
  ]);

  state.selectedSpaceDetail = spaceDetailRes?.detail || null;
  state.selectedWorkDetail = workDetailRes?.detail || null;

  renderSpacesRail(
    els.spacesRailList,
    els.standaloneWorkList,
    state.spaces,
    state.workSessions,
    state.selectedSpaceId,
    state.selectedWorkId,
    state.activeSpaceOwnerTab,
    {
      onSelectSpace: (spaceId) => {
        state.selectedSpaceId = spaceId;
        refreshSpacesAndWork().catch(() => {});
      },
      onSelectWork: (workId) => {
        state.selectedWorkId = workId;
        refreshSpacesAndWork().catch(() => {});
      },
    }
  );

  renderSpaceCanvas(els.spaceCanvasPane, state.selectedSpaceDetail, state.selectedWorkDetail, {
    onEditRepoPath: async (space) => {
      const next = window.prompt(
        "输入该 Space 绑定的本地代码仓库绝对路径（绑定即授权主对话只读查看，留空解绑）：",
        space.boundRepoPath || ""
      );
      if (next === null) return;
      try {
        await api.updateSpace(space.id, { boundRepoPath: next.trim() || null });
        showToast("已更新绑定仓库路径");
        await refreshSpacesAndWork();
      } catch (err) {
        showToast(`绑定失败：${err.message}`);
      }
    },
    onToggleRepoAccess: async (space) => {
      const nextMode = space.accessMode === "read_only" ? "read_write" : "read_only";
      await api.updateSpace(space.id, { accessMode: nextMode });
      showToast(`已切换仓库权限为 ${nextMode === "read_only" ? "仅只读参考" : "读写与测试"}`);
      await refreshSpacesAndWork();
    },
    onToggleRepoNetwork: async (space) => {
      await api.updateSpace(space.id, { allowTestNetwork: !space.allowTestNetwork });
      showToast(!space.allowTestNetwork ? "已允许该空间测试联网" : "已关闭该空间测试联网");
      await refreshSpacesAndWork();
    },
    onToggleSpaceStatus: async (space) => {
      const nextStatus = space.status === "active" ? "paused" : "active";
      await api.updateSpace(space.id, { status: nextStatus });
      await refreshSpacesAndWork();
    },
    onToggleDormant: async (space) => {
      const nextStatus = space.status === "dormant" ? "active" : "dormant";
      await api.updateSpace(space.id, { status: nextStatus });
      showToast(nextStatus === "dormant" ? "已将该兴趣课题暂存休眠（随时可重拾）" : "已唤醒该书房课题继续深挖");
      await refreshSpacesAndWork();
    },
    onBranchStudyTopic: async (space) => {
      const { sideChat } = await api.createSideChat({
        parentSessionId: state.primarySessionId,
        spaceId: space.id,
        topic: `聊聊书房课题：${space.title}`,
      });
      switchPrimaryView("chat");
      await openSideChatDrawer(sideChat);
    },
    onPromoteStudyToUser: async (space) => {
      await api.updateSpace(space.id, { owner: "user", icon: "▣" });
      state.activeSpaceOwnerTab = "user";
      state.selectedSpaceId = space.id;
      showToast(`已将「${space.title}」升级为双方共创工程空间`);
      await refreshSpacesAndWork();
    },
    onAddStatusField: async (space) => {
      const key = window.prompt("状态字段名称（如：阶段 / 待验证假设）：");
      if (!key || !key.trim()) return;
      const val = window.prompt(`「${key.trim()}」的值：`, "探索中");
      if (val === null) return;
      const nextFields = { ...(space.statusFields || {}), [key.trim()]: val.trim() };
      await api.updateSpace(space.id, { statusFields: nextFields });
      await refreshSpacesAndWork();
    },
    onDeleteStatusField: async (space, key) => {
      const nextFields = { ...(space.statusFields || {}) };
      delete nextFields[key];
      await api.updateSpace(space.id, { statusFields: nextFields });
      await refreshSpacesAndWork();
    },
    onSaveChecklist: async (spaceId, checklist) => {
      await api.updateSpaceChecklist(spaceId, checklist);
      await refreshSpacesAndWork();
    },
    onSaveBrief: async (spaceId, briefMarkdown) => {
      await api.updateSpace(spaceId, { briefMarkdown });
      showToast("已保存空间简报/笔记");
      await refreshSpacesAndWork();
    },
    onSpawnInSpace: async (spaceId, { profile, title, goal }) => {
      try {
        const res = await api.spawnWork({
          parentSessionId: state.primarySessionId,
          spaceId,
          profile,
          title,
          goal,
        });
        state.selectedWorkId = res.workSession.id;
        showToast(`已派发 ${profile === "coding" ? "Coding 研发会话" : "后台事务"}「${title}」`);
        await refreshSpacesAndWork();
      } catch (err) {
        showToast(`派发失败：${err.message}`);
      }
    },
    onSelectWork: (workId) => {
      state.selectedWorkId = workId;
      refreshSpacesAndWork().catch(() => {});
    },
    onOpenSideChatById: async (sessionId, topic, spaceId) => {
      switchPrimaryView("chat");
      await openSideChatDrawer({ sessionId, topic, spaceId });
    },
    onControlWork: async (id, action, note) => {
      const { result } = await api.controlWork(id, action, note);
      showToast(result.effectTiming || "操作已生效");
      await refreshSpacesAndWork();
    },
  });
  updatePresenceRing();
}

/* ==================== SLICE 06, DAY 0 & SINGLE-SLOT TRIAL LAB ==================== */
async function triggerEmergencyTrialRollback() {
  if (!window.confirm("确认通过 Kernel 直通通道立即回滚当前 Trial 实验代码并恢复备份原文件？")) return;
  try {
    const res = await api.emergencyRollbackTrial();
    showToast(res.rolledBack ? `✓ 已通过 Kernel 直通口安全回滚 (${res.experimentId})` : "当前没有待回滚的活跃 Trial");
    await Promise.all([refreshStatus(), refreshLab()]);
  } catch (err) {
    showToast(`紧急回滚失败：${err.message}`);
  }
}

async function refreshLab() {
  const [trialStatus, day0Data, overview, traces, wakeRes, skillsRes] = await Promise.all([
    api.getTrialStatus(),
    api.getDay0Snapshot(),
    api.getLabOverview(),
    api.getTraces(60).catch(() => null),
    api.listWakeEvents(),
    api.listSkills(),
  ]);
  state.trialStatus = trialStatus || { activeTrial: null, canRollback: false };
  state.day0Data = day0Data;
  state.labOverview = overview;
  state.tracesData = traces;
  state.wakeEvents = wakeRes?.wakeEvents || wakeRes?.events || [];
  state.skills = skillsRes?.skills || [];
  updateTopStatus();

  const compSlot = state.modelSettings?.slots?.companion;
  const isMock = compSlot ? Boolean(compSlot.isMock) : Boolean(state.status?.provider?.isMock);

  const handleFinishTrial = async (expId, action) => {
    try {
      await api.finishTrial(expId, action);
      showToast(
        action === "promote"
          ? "✓ 已将该 Trial 确认为 Stable 稳定版本"
          : action === "revert_inconclusive"
          ? "已标记为证据不足 (inconclusive) 并安全退回原基线"
          : "已回滚该实验补丁"
      );
      await Promise.all([refreshStatus(), refreshLab()]);
    } catch (err) {
      showToast(`操作失败：${err.message}`);
    }
  };

  renderDay0AndTrialStrip(
    els.day0StatusStrip,
    els.activeTrialBanner,
    state.day0Data,
    state.trialStatus,
    isMock,
    {
      onFinishTrial: handleFinishTrial,
      onEmergencyRollback: triggerEmergencyTrialRollback,
    }
  );

  renderLabTelemetry(
    els.labTelemetryStrip,
    state.status,
    state.modelSettings,
    state.labOverview,
    state.tracesData,
    state.skills.length
  );

  renderEvolutionLedger(els.evolutionLedgerList, overview?.records || [], state.patchCache, {
    onLoadPatch: async (expId) => {
      const res = await api.getExperimentPatch(expId);
      state.patchCache.set(expId, res.diffText || "（补丁文件为空或不可读）");
      await refreshLab();
    },
    onFinishTrial: handleFinishTrial,
    onPromote: async (expId) => {
      if (!window.confirm("确认核验基线 SHA-256 与补丁哈希一致后，将此改进晋升写入源码（自动保留原文件备份）？")) {
        return;
      }
      try {
        await api.promoteExperiment(expId, "用户在自进化实验室批准晋升");
        showToast("✓ 已完成哈希复核并成功晋升补丁！");
        await Promise.all([refreshLab(), refreshStatus(), refreshInbox()]);
      } catch (err) {
        showToast(`晋升失败：${err.message}`);
      }
    },
    onRollback: async (expId) => {
      if (!window.confirm("确定一键回滚该补丁并恢复备份基线源码？")) return;
      try {
        await api.rollbackExperiment(expId);
        showToast("已安全回滚至原基线源码");
        await Promise.all([refreshLab(), refreshStatus()]);
      } catch (err) {
        showToast(`回滚失败：${err.message}`);
      }
    },
  });

  renderProvenancePane(els.provenanceList, state.activeProvenanceTab, state.tracesData, state.wakeEvents, {
    onCancelWakeEvent: async (id) => {
      try {
        const res = await api.cancelWakeEvent(id);
        showToast(res?.cancelled ? "已取消该延时唤醒闹钟" : "该闹钟已被领取或已失效，未能取消");
      } catch (err) {
        showToast(`取消闹钟失败：${err.message}`);
      }
      await refreshLab();
    },
  });
}

/* ==================== OUT-OF-BAND INBOX ==================== */
async function refreshInbox() {
  const [{ approvals }, soulDoc, agentsDoc] = await Promise.all([
    api.listInbox(),
    api.getIdentityDoc("SOUL.md").catch(() => ({ versions: [] })),
    api.getIdentityDoc("AGENTS.md").catch(() => ({ versions: [] })),
  ]);

  const pendingIdentityByApprovalId = new Map();
  for (const rev of [...(soulDoc.versions || []), ...(agentsDoc.versions || [])]) {
    if (rev.status === "pending_approval" && rev.approvalId) {
      pendingIdentityByApprovalId.set(rev.approvalId, rev);
    }
  }

  renderInboxList(els.inboxList, approvals || [], pendingIdentityByApprovalId, {
    onApprove: async (id) => {
      await api.approveInbox(id, "Web 控制台确认批准");
      showToast("已批准并执行");
      await Promise.all([refreshInbox(), refreshStatus()]);
    },
    onReject: async (id) => {
      await api.rejectInbox(id, "用户在 Web 控制台拒绝");
      showToast("已拒绝该请求");
      await Promise.all([refreshInbox(), refreshStatus(), refreshLab()]);
    },
    onResolveUnknown: async (id, outcome) => {
      await api.resolveUnknown(id, outcome, `用户核实：${outcome}`);
      showToast("已更新未知外部结果状态");
      await Promise.all([refreshInbox(), refreshStatus()]);
    },
    onResolveIdentityProposal: async (revId, decision) => {
      await api.resolveIdentityProposal(revId, decision);
      showToast(decision === "approve" ? "已批准提案并写入磁盘 .md 文件" : "已拒绝该提案");
      await Promise.all([refreshInbox(), refreshStatus(), refreshIdentityDrawer()]);
    },
    onPromoteExperiment: async (expId) => {
      await api.promoteExperiment(expId, "用户在待拍板中心批准代码晋升");
      showToast("已批准并晋升自进化代码补丁");
      await Promise.all([refreshInbox(), refreshStatus(), refreshLab()]);
    },
    onRetryInbox: () => {
      refreshInbox().catch((err) => showToast(`重新加载待拍板中心失败：${err.message}`));
    },
  });
}

/* ==================== SECONDARY STUDIO DRAWER ==================== */
function syncAutonomyUi() {
  const a = state.autonomySettings || {};
  const preset = a.preset || "research";
  els.autonomyPresetBadge.textContent = preset;
  document.querySelectorAll("#autonomy-preset-cards .preset-card").forEach((c) =>
    c.classList.toggle("active", c.dataset.preset === preset)
  );
  els.autoCoreIdentityChk.checked = Boolean(a.autoApproveCoreIdentity);
  els.autoTrialCodeChk.checked = Boolean(a.autoTrialCodeEvolution);
  els.warmPiggybackChk.checked = a.warmCachePiggybackEnabled !== false;
  els.cfgProactiveEnabled.checked = Boolean(a.proactiveOutreachEnabled);
}

async function refreshModelsDrawer() {
  const [autoRes, { settings }, { connections }] = await Promise.all([
    api.getAutonomySettings(),
    api.getModelSettings(),
    api.getConnections(),
  ]);
  if (autoRes?.settings) state.autonomySettings = autoRes.settings;
  state.modelSettings = settings;
  syncAutonomyUi();

  const slots = settings.slots || {};
  const storeLabel = connections.storeKind === "keychain" ? "macOS 钥匙串 (Keychain)" : "本机受限文件 (0600)";
  els.connStatusSummary.innerHTML = `
    <div class="version-item-sub">
      <strong>密钥后端：</strong>${escapeHtml(storeLabel)} ·
      <strong>Companion：</strong><code>${escapeHtml(slots.companion?.protocol || "mock")} / ${escapeHtml(slots.companion?.model || "—")}</code> ·
      <strong>Worker：</strong><code>${escapeHtml(slots.worker?.inherited ? "跟随 Companion" : slots.worker?.model || "跟随 Companion")}</code> ·
      <strong>Utility：</strong><code>${escapeHtml(slots.utility?.inherited ? "跟随 Companion" : slots.utility?.model || "跟随 Companion")}</code>
    </div>
  `;

  if (slots.companion) {
    els.slotCompanionProtocol.value =
      slots.companion.protocol || (slots.companion.isMock ? "mock" : "openai_responses");
    if (slots.companion.vendor) els.slotCompanionVendor.value = slots.companion.vendor;
    if (document.activeElement !== els.slotCompanionModel) {
      els.slotCompanionModel.value = slots.companion.model || "";
    }
    if (slots.companion.secretName) els.slotCompanionSecret.value = slots.companion.secretName;
    if (document.activeElement !== els.slotCompanionBaseUrl) {
      els.slotCompanionBaseUrl.value = slots.companion.baseUrl || "";
    }
    els.slotCompanionScope.value = slots.companion.channelDataScope || "full_trust";
  }

  els.slotWorkerProtocol.value = slots.worker?.protocol || "";
  if (slots.worker?.vendor) els.slotWorkerVendor.value = slots.worker.vendor;
  if (document.activeElement !== els.slotWorkerModel) {
    els.slotWorkerModel.value = slots.worker?.protocol ? slots.worker.model || "" : "";
  }
  if (slots.worker?.secretName) els.slotWorkerSecret.value = slots.worker.secretName;
  if (document.activeElement !== els.slotWorkerBaseUrl) {
    els.slotWorkerBaseUrl.value = slots.worker?.baseUrl || "";
  }
  els.slotWorkerScope.value = slots.worker?.channelDataScope || "work_only";

  els.slotUtilityProtocol.value = slots.utility?.protocol || "";
  if (slots.utility?.vendor) els.slotUtilityVendor.value = slots.utility.vendor;
  if (document.activeElement !== els.slotUtilityModel) {
    els.slotUtilityModel.value = slots.utility?.protocol ? slots.utility.model || "" : "";
  }
  if (slots.utility?.secretName) els.slotUtilitySecret.value = slots.utility.secretName;
  if (document.activeElement !== els.slotUtilityBaseUrl) {
    els.slotUtilityBaseUrl.value = slots.utility?.baseUrl || "";
  }
  els.slotUtilityScope.value = slots.utility?.channelDataScope || "public_only";

  els.cfgResearchBudget.value = Number(settings.researchDailyBudgetUsd ?? 0.2).toFixed(2);
  els.cfgProactiveCap.value = String(settings.proactiveDailyCap ?? 2);
  els.cfgWebDistillEnabled.checked = Boolean(settings.webUtilityDistillationEnabled);
}

async function refreshSkillsDrawer() {
  const { skills } = await api.listSkills();
  state.skills = skills || [];
  renderSkillsDrawer(els.skillsList, state.skills, {
    onEditSkill: async (slug) => {
      const detail = await api.getSkill(slug);
      els.skillSlugInput.value = detail.skill.slug;
      els.skillKindSelect.value = detail.skill.kind || "method";
      els.skillTitleInput.value = detail.skill.title || "";
      els.skillDescInput.value = detail.skill.description || "";
      els.skillMdInput.value = detail.markdown || "";
      els.skillScriptName.value = detail.skill.entryScript || "";
      els.skillScriptContent.value = detail.scriptContent || "";
      els.skillUpsertForm.closest("details").open = true;
      showToast(`已载入技能 ${slug} 到上方编辑框（保存将整篇重写并留快照）`);
    },
    onToggleSkillStatus: async (slug, status) => {
      await api.patchSkill(slug, { status });
      showToast(`已将技能 ${slug} 置为 ${status}`);
      await refreshSkillsDrawer();
    },
  });
}

async function refreshIdentityDrawer() {
  const [{ documents }, docDetail] = await Promise.all([
    api.listIdentity(),
    api.getIdentityDoc(state.activeDocKey),
  ]);
  state.identityDocs = documents || [];
  state.activeDocVersions = docDetail.versions || [];

  renderIdentityDrawer(
    els.identityDocPills,
    els.identityGovHint,
    els.identityContentInput,
    els.identityPreviewBox,
    els.identityVersionsList,
    state.identityDocs,
    state.activeDocKey,
    state.activeDocVersions,
    state.identityPreviewMode,
    {
      onSelectDoc: (docKey) => {
        state.activeDocKey = docKey;
        refreshIdentityDrawer().catch(() => {});
      },
      onRollback: async (docKey, version) => {
        await api.rollbackIdentityDoc(docKey, version);
        showToast(`已将 ${docKey} 回滚至 v${version}`);
        await Promise.all([refreshIdentityDrawer(), refreshStatus()]);
      },
      onResolveProposal: async (revId, decision) => {
        await api.resolveIdentityProposal(revId, decision);
        showToast(decision === "approve" ? "提案已批准生效" : "提案已拒绝");
        await Promise.all([refreshIdentityDrawer(), refreshInbox(), refreshStatus()]);
      },
    }
  );
}

async function refreshMemoryDrawer() {
  const [memData, loopsData] = await Promise.all([
    api.listMemories(state.memoryQuery),
    api.listOpenLoops(),
  ]);
  renderStudioMemories(
    els.openLoopsList,
    els.memoriesList,
    loopsData.loops || [],
    memData.memories || [],
    state.memorySubjectFilter,
    {
      onUpdateLoop: async (id, status) => {
        await api.updateOpenLoop(id, status);
        await refreshMemoryDrawer();
      },
      onCorrect: async (mem) => {
        const replacement = window.prompt(
          `纠正这条记忆（写入纠偏表防止复生；留空表示仅否定）：\n原内容：${mem.content}`,
          ""
        );
        if (replacement === null) return;
        await api.correctMemory(mem.id, replacement.trim() || undefined);
        showToast("已写入防复生纠偏证据");
        await refreshMemoryDrawer();
      },
      onPurge: async (id) => {
        if (!window.confirm("确定执行「隐私彻底抹除」？将物理删除记录与索引，不留纠偏副本。")) return;
        await api.privacyPurgeMemory(id);
        showToast("已彻底抹除该条记忆");
        await refreshMemoryDrawer();
      },
    }
  );
}

async function refreshToolsDrawer() {
  const [mcpData, toolsData] = await Promise.all([api.listMcp(), api.listTools()]);
  renderStudioToolsAndMcp(els.mcpList, els.toolsPolicyList, mcpData.servers, toolsData.tools, {
    onEnableMcp: async (id) => {
      const res = await api.enableMcp(id);
      showToast(`已启用 MCP，发现 ${res.registeredTools.length} 个工具`);
      await refreshToolsDrawer();
    },
    onDisableMcp: async (id) => {
      await api.disableMcp(id);
      showToast("已禁用 MCP Server");
      await refreshToolsDrawer();
    },
    onUpdatePolicy: async (name, mode, enabled) => {
      if (name === "host_command" && enabled) {
        if (!window.confirm("host_command 为宿主机非沙箱执行，每次调用均需单次绑定完整参数审批。确定开启？")) return;
      }
      await api.updateToolPolicy(name, mode, enabled);
      showToast(`已更新 ${name} 策略`);
      await refreshToolsDrawer();
    },
  });
}

async function refreshSystemDrawer() {
  const [launchdData, routinesData, backupsData] = await Promise.all([
    api.getLaunchd().catch(() => null),
    api.listRoutines(),
    api.listBackups(),
  ]);
  renderStudioSystem(
    els.launchdCard,
    els.routinesList,
    els.backupList,
    launchdData,
    routinesData.routines,
    backupsData.backups,
    {
      onInstallLaunchd: async () => {
        await api.installLaunchd();
        showToast("已生成并安装 macOS LaunchAgent 常驻服务");
        await refreshSystemDrawer();
      },
      onUninstallLaunchd: async () => {
        await api.uninstallLaunchd();
        showToast("已卸载 macOS LaunchAgent");
        await refreshSystemDrawer();
      },
      onToggleRoutine: async (id, enabled) => {
        await api.toggleRoutine(id, enabled);
        await refreshSystemDrawer();
      },
      onRunRoutine: async (id) => {
        const res = await api.runRoutineNow(id);
        showToast(res.run.summary || `例行任务已执行 (${res.run.status})`);
        await refreshSystemDrawer();
      },
      onVerifyBackup: async (filename) => {
        const res = await api.verifyBackup(filename);
        showToast(res.verification.ok ? `校验通过：${filename}` : `校验失败：${res.verification.error}`);
      },
      onRestoreBackup: async (filename) => {
        if (!window.confirm(`确定恢复到备份「${filename}」？恢复后将自动暂停后台调度等待你核实。`)) return;
        await api.restoreBackup(filename);
        showToast("已安全恢复并进入核实暂停状态");
        await Promise.all([refreshStatus(), refreshSystemDrawer(), selectSession(state.primarySessionId)]);
      },
    }
  );
}

function openStudioDrawer(tab = "models") {
  els.drawer.classList.remove("hidden");
  els.drawerBackdrop.classList.remove("hidden");
  switchStudioTab(tab);
}

function closeStudioDrawer() {
  els.drawer.classList.add("hidden");
  els.drawerBackdrop.classList.add("hidden");
}

function switchStudioTab(tab) {
  document.querySelectorAll(".drawer-tab").forEach((t) => t.classList.toggle("active", t.dataset.drawerTab === tab));
  document.querySelectorAll(".drawer-pane").forEach((p) => p.classList.toggle("active", p.id === `pane-${tab}`));
  if (tab === "models") refreshModelsDrawer().catch(() => {});
  if (tab === "skills") refreshSkillsDrawer().catch(() => {});
  if (tab === "identity") refreshIdentityDrawer().catch(() => {});
  if (tab === "memory") refreshMemoryDrawer().catch(() => {});
  if (tab === "tools") refreshToolsDrawer().catch(() => {});
  if (tab === "system") refreshSystemDrawer().catch(() => {});
}

/* ==================== WEBSOCKET LIVE STREAMING ==================== */
function connectWebSocket() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(`${proto}//${location.host}/ws`);

  ws.addEventListener("open", () => {
    const isReconnect = state.wsHasConnectedOnce;
    state.wsHasConnectedOnce = true;
    updatePresenceRing();
    if (isReconnect) {
      refreshStatus().catch(() => {});
      if (state.activeSessionId) {
        selectSession(state.activeSessionId).catch(() => {});
      }
      if (state.activeSideChat) {
        openSideChatDrawer(state.activeSideChat).catch(() => {});
      }
    }
  });
  ws.addEventListener("close", () => {
    updatePresenceRing("offline");
    els.statusPill.textContent = "连接断开 · 重连中…";
    setTimeout(connectWebSocket, 2000);
  });

  ws.addEventListener("message", (event) => {
    let ev;
    try {
      ev = JSON.parse(event.data);
    } catch {
      return;
    }

    if (ev.type === "identity.updated" || ev.type === "persona.updated") {
      refreshStatus().catch(() => {});
      if (!els.drawer.classList.contains("hidden")) refreshIdentityDrawer().catch(() => {});
      return;
    }
    if (ev.type === "inbox.updated") {
      refreshStatus().catch(() => {});
      if (state.activeView === "inbox") refreshInbox().catch(() => {});
      return;
    }
    if (ev.type === "work.updated" || ev.type === "space.updated") {
      if (state.activeView === "spaces") refreshSpacesAndWork().catch(() => {});
      refreshStatus().catch(() => {});
      return;
    }
    if (ev.type === "side_chat.updated") {
      refreshChatRailData().catch(() => {});
      return;
    }
    if (ev.type === "moment.updated" || ev.type === "wake.completed") {
      if (state.activeView === "moments") {
        refreshMoments().catch(() => {});
      } else if (ev.type === "moment.updated") {
        els.momentsDot.classList.remove("hidden");
      }
      if (state.activeView === "lab") refreshLab().catch(() => {});
      return;
    }
    if (ev.type === "system.status") {
      refreshStatus().catch(() => {});
      return;
    }

    if (state.activeSideChat && ev.sessionId === state.activeSideChat.sessionId) {
      handleStreamEventForContainer(
        ev,
        state.sideMessages,
        els.sideMessageList,
        { allowBranch: false },
        (v) => {
          state.sideStreaming = v;
          els.sideSendBtn.disabled = v;
          updatePresenceRing();
        }
      );
      return;
    }

    if (ev.sessionId === state.activeSessionId) {
      handleStreamEventForContainer(ev, state.messages, els.messageList, msgCallbacks, setStreamingUi);
    } else if (ev.type === "message.created") {
      refreshChatRailData().catch(() => {});
    }
  });
}

function handleStreamEventForContainer(ev, msgArray, listEl, callbacks, setStreamFn) {
  if (ev.type === "message.created") {
    if (!msgArray.some((m) => m.id === ev.message.id)) {
      if (msgArray.length === 0) listEl.innerHTML = "";
      msgArray.push(ev.message);
      listEl.append(createMessageNode(ev.message, callbacks));
      listEl.scrollTop = listEl.scrollHeight;
    }
    if (ev.message.role === "assistant" && ev.message.status === "streaming") setStreamFn(true);
  } else if (ev.type === "message.delta") {
    const target = msgArray.find((m) => m.id === ev.messageId);
    if (target) {
      target.content += ev.delta;
      const bubble = listEl.querySelector(`[data-message-id="${ev.messageId}"] .msg-bubble`);
      if (bubble) {
        bubble.innerHTML = renderMarkdownHtml(target.content);
        listEl.scrollTop = listEl.scrollHeight;
      }
    }
  } else if (ev.type === "message.completed" || ev.type === "message.interrupted" || ev.type === "message.error") {
    const idx = msgArray.findIndex((m) => m.id === ev.message.id);
    if (idx >= 0) {
      msgArray[idx] = ev.message;
      const oldNode = listEl.querySelector(`[data-message-id="${ev.message.id}"]`);
      if (oldNode) oldNode.replaceWith(createMessageNode(ev.message, callbacks));
    } else {
      msgArray.push(ev.message);
      listEl.append(createMessageNode(ev.message, callbacks));
    }
    listEl.scrollTop = listEl.scrollHeight;
    setStreamFn(false);
    refreshStatus().catch(() => {});
  }
}

/* ==================== EVENT BINDINGS ==================== */
function bindEvents() {
  document.querySelectorAll(".nav-tab").forEach((tab) => {
    tab.addEventListener("click", () => switchPrimaryView(tab.dataset.view));
  });

  els.presenceAvatar.addEventListener("click", () => openStudioDrawer("identity"));
  els.autonomyModePill.addEventListener("click", () => openStudioDrawer("models"));
  els.openSkillsBtn.addEventListener("click", () => openStudioDrawer("skills"));
  els.openIdentityBtn.addEventListener("click", () => openStudioDrawer("identity"));
  els.openDrawerBtn.addEventListener("click", () => openStudioDrawer("models"));
  els.quickSetupKeyBtn.addEventListener("click", () => openStudioDrawer("models"));
  els.emergencyTrialRollbackBtn.addEventListener("click", triggerEmergencyTrialRollback);
  els.closeDrawerBtn.addEventListener("click", closeStudioDrawer);
  els.drawerBackdrop.addEventListener("click", closeStudioDrawer);

  document.querySelectorAll(".drawer-tab").forEach((tab) => {
    tab.addEventListener("click", () => switchStudioTab(tab.dataset.drawerTab));
  });

  els.toggleSessionsBtn?.addEventListener("click", toggleSidebar);
  document.querySelectorAll(".js-open-sidebar").forEach((btn) => {
    btn.addEventListener("click", toggleSidebar);
  });
  els.sidebarBackdrop?.addEventListener("click", closeMobileSidebar);

  els.themeToggleBtn?.addEventListener("click", () => {
    const current = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    const next = current === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("pa_theme", next);
  });

  els.chatInput.addEventListener("input", () => autoResizeTextarea(els.chatInput));
  els.sideChatInput.addEventListener("input", () => autoResizeTextarea(els.sideChatInput));

  els.newSessionBtn.addEventListener("click", async () => {
    const title = window.prompt("新建独立话题标题：", "专项讨论");
    if (!title || !title.trim()) return;
    const { session } = await api.createSession({ kind: "bot", title: title.trim() });
    await selectSession(session.id);
    els.chatInput.focus();
  });

  const promptNewSideChat = async () => {
    const topic = window.prompt("新建支线深聊主题（Side Chat）：", "细节推演");
    if (!topic || !topic.trim()) return;
    const { sideChat } = await api.createSideChat({
      parentSessionId: state.activeSessionId,
      topic: topic.trim(),
    });
    await openSideChatDrawer(sideChat);
  };
  els.quickSideChatBtn.addEventListener("click", promptNewSideChat);
  els.headerBranchBtn.addEventListener("click", promptNewSideChat);
  els.composerBranchShortcut?.addEventListener("click", promptNewSideChat);
  els.composerModelShortcut?.addEventListener("click", () => openStudioDrawer("models"));

  // Subtle living eye gaze tracking for the companion mascot
  let gazeFrame = 0;
  window.addEventListener("mousemove", (e) => {
    if (gazeFrame) return;
    gazeFrame = requestAnimationFrame(() => {
      gazeFrame = 0;
      document.querySelectorAll(".mascot-face").forEach((face) => {
        const rect = face.ownerSVGElement?.getBoundingClientRect();
        if (!rect || rect.width === 0) return;
        const dx = (e.clientX - (rect.left + rect.width / 2)) / 240;
        const dy = (e.clientY - (rect.top + rect.height / 2)) / 240;
        const clamp = (v, m) => Math.max(-m, Math.min(m, v));
        face.style.transform = `translate(${clamp(dx, 2.4).toFixed(2)}px, ${clamp(dy, 1.8).toFixed(2)}px)`;
      });
    });
  }, { passive: true });
  els.closeSideChatBtn.addEventListener("click", () => {
    state.activeSideChat = null;
    els.sideChatPane.classList.add("hidden");
    refreshChatRailData().catch(() => {});
  });

  // Main Chat Submit: Zero-Popup Direct Egress to Trusted Companion Model (blocks raw secrets only)
  els.chatInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      els.chatForm.requestSubmit();
    }
  });
  els.chatForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const content = els.chatInput.value.trim();
    if (!content || !state.activeSessionId || state.streaming) return;
    const compScope = state.modelSettings?.slots?.companion?.channelDataScope || "full_trust";
    setStreamingUi(true);
    try {
      await api.sendMessage(state.activeSessionId, {
        content,
        allowRestrictedModelEgress: compScope === "full_trust",
      });
      els.chatInput.value = "";
      autoResizeTextarea(els.chatInput);
    } catch (err) {
      setStreamingUi(false);
      showToast(err.message);
      await refreshStatus();
    }
  });

  els.abortBtn.addEventListener("click", async () => {
    if (!state.activeSessionId) return;
    await api.abortSession(state.activeSessionId);
    showToast("已发送中断指令");
  });

  // Side Chat Submit & Distill
  els.sideChatInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      els.sideChatForm.requestSubmit();
    }
  });
  els.sideChatForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const content = els.sideChatInput.value.trim();
    if (!content || !state.activeSideChat || state.sideStreaming) return;
    state.sideStreaming = true;
    els.sideSendBtn.disabled = true;
    updatePresenceRing();
    try {
      await api.sendMessage(state.activeSideChat.sessionId, {
        content,
        allowRestrictedModelEgress: true,
      });
      els.sideChatInput.value = "";
    } catch (err) {
      state.sideStreaming = false;
      els.sideSendBtn.disabled = false;
      updatePresenceRing();
      showToast(`支线发送失败：${err.message}`);
    }
  });

  els.distillForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.activeSideChat) return;
    let summary = els.distillSummaryInput.value.trim();
    if (!summary) {
      const lastAssistant = [...state.sideMessages].reverse().find((m) => m.role === "assistant" && m.content);
      summary = lastAssistant
        ? lastAssistant.content.slice(0, 240)
        : `完成关于「${state.activeSideChat.topic}」的支线讨论`;
    }
    await api.distillSideChat(state.activeSideChat.sessionId, {
      summary,
      toMemory: els.distillToMemory.checked,
      spaceId: els.distillSpaceSelect.value || null,
    });
    els.distillSummaryInput.value = "";
    els.distillDetails.open = false;
    showToast("✦ 已将支线结论沉淀回流！");
    await Promise.all([refreshChatRailData(), selectSession(state.activeSessionId)]);
  });

  // Moments Exploration Triggers
  els.triggerFreeWakeBtn.addEventListener("click", async () => {
    els.triggerFreeWakeBtn.disabled = true;
    els.triggerFreeWakeBtn.textContent = "自主探索中…";
    try {
      const { trace } = await api.triggerWake("free");
      showToast(`探索回合完成：决策 = ${trace.decision}`);
      await refreshMoments();
    } catch (err) {
      showToast(`唤醒失败：${err.message}`);
    } finally {
      els.triggerFreeWakeBtn.disabled = false;
      els.triggerFreeWakeBtn.textContent = "✦ 触发一次自主探索 (Exploration Run)";
    }
  });

  els.triggerEventWakeBtn.addEventListener("click", async () => {
    const { trace } = await api.triggerWake("event");
    showToast(`事件队列处理：${trace.decision} (${trace.reason})`);
    await refreshMoments();
  });

  // Spaces Owner Switcher (User Spaces vs Her Study Room)
  document.querySelectorAll("#space-owner-switcher .owner-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeSpaceOwnerTab = btn.dataset.spaceOwner;
      state.selectedSpaceId = null;
      refreshSpacesAndWork().catch(() => {});
    });
  });

  els.createSpaceForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const isAgent = state.activeSpaceOwnerTab === "agent";
      const { space } = await api.createSpace({
        owner: state.activeSpaceOwnerTab,
        icon: els.spaceIconInput.value.trim() || (isAgent ? "✦" : "▣"),
        title: els.spaceTitleInput.value.trim(),
        subtitle: els.spaceSubtitleInput.value.trim(),
        boundRepoPath: isAgent ? null : els.spaceRepoInput.value.trim() || null,
        accessMode: isAgent ? "read_only" : els.spaceAccessSelect.value,
        allowTestNetwork: isAgent ? false : els.spaceNetChk.checked,
      });
      els.spaceTitleInput.value = "";
      els.spaceSubtitleInput.value = "";
      els.spaceRepoInput.value = "";
      state.selectedSpaceId = space.id;
      showToast(isAgent ? `已将「${space.title}」放入她的书房` : `已创建工程空间「${space.title}」`);
      await refreshSpacesAndWork();
    } catch (err) {
      showToast(`创建失败：${err.message}`);
    }
  });

  els.quickStandaloneWorkBtn.addEventListener("click", async () => {
    const title = window.prompt("新建独立后台任务标题：");
    if (!title?.trim()) return;
    const goal = window.prompt("具体目标与期望产出：", title.trim());
    if (!goal?.trim()) return;
    const res = await api.spawnWork({
      parentSessionId: state.primarySessionId,
      title: title.trim(),
      goal: goal.trim(),
      profile: "general",
    });
    state.selectedWorkId = res.workSession.id;
    await refreshSpacesAndWork();
  });

  // RSI Lab Controls & Day 0 Baseline Snapshot
  els.refreshLabBtn.addEventListener("click", () => refreshLab().catch(() => {}));

  els.sealDay0Btn.addEventListener("click", async () => {
    const compSlot = state.modelSettings?.slots?.companion;
    const isMock = compSlot ? Boolean(compSlot.isMock) : Boolean(state.status?.provider?.isMock);
    let allowMock = false;
    if (isMock) {
      if (
        !window.confirm(
          "当前 Companion 仍处于离线 Mock 模式！正式研究强烈建议先配置真实模型 API Key 再封存 Day 0 起点。\n仍要强制创建测试用 Mock 快照吗？"
        )
      ) {
        openStudioDrawer("models");
        return;
      }
      allowMock = true;
    }
    try {
      await api.createDay0Snapshot(allowMock);
      showToast("⚑ 已成功封存 Day 0 成长起点快照！");
      await refreshLab();
    } catch (err) {
      showToast(`封存 Day 0 快照失败：${err.message}`);
    }
  });

  document.querySelectorAll(".lab-suite-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const suite = btn.dataset.suite;
      const orig = btn.textContent;
      btn.disabled = true;
      btn.textContent = "评测运行中…";
      try {
        await api.runLabSuite(suite);
        showToast(`已完成 Slice 06 消融评测 (${suite})`);
        await refreshLab();
      } catch (err) {
        showToast(`消融评测失败：${err.message}`);
      } finally {
        btn.disabled = false;
        btn.textContent = orig;
      }
    });
  });

  els.runMemoryRsiBtn.addEventListener("click", async () => {
    const orig = els.runMemoryRsiBtn.textContent;
    els.runMemoryRsiBtn.disabled = true;
    els.runMemoryRsiBtn.textContent = "正在干净副本沙箱跑三层评测…";
    try {
      const res = await api.runMemorySelfEvolution({
        newEvidence: els.rsiNewEvidenceChk.checked,
      });
      showToast(`实验完成：状态 = ${res.status}（已记入演化账本）`);
      await Promise.all([refreshLab(), refreshStatus()]);
    } catch (err) {
      showToast(`实验触发失败：${err.message}`);
    } finally {
      els.runMemoryRsiBtn.disabled = false;
      els.runMemoryRsiBtn.textContent = orig;
    }
  });

  document.querySelectorAll("#provenance-tabs .sub-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      state.activeProvenanceTab = tab.dataset.provTab;
      document.querySelectorAll("#provenance-tabs .sub-tab").forEach((t) => t.classList.toggle("active", t === tab));
      renderProvenancePane(els.provenanceList, state.activeProvenanceTab, state.tracesData, state.wakeEvents, {
        onCancelWakeEvent: async (id) => {
          await api.cancelWakeEvent(id);
          await refreshLab();
        },
      });
    });
  });

  // Global Pause & Restore Banners
  els.clearRestorePauseBtn.addEventListener("click", async () => {
    await api.clearRestorePause();
    await refreshStatus();
    showToast("已解除恢复核实暂停状态");
  });
  els.resumeBgBtn.addEventListener("click", async () => {
    await api.setBackgroundPause(false);
    await refreshStatus();
    showToast("已恢复后台活动");
  });
  els.globalBgPauseToggle.addEventListener("change", async () => {
    await api.setBackgroundPause(els.globalBgPauseToggle.checked);
    await refreshStatus();
  });

  // Studio Drawer: Autonomy Presets & Sub-toggles
  document.querySelectorAll("#autonomy-preset-cards .preset-card").forEach((card) => {
    card.addEventListener("click", async () => {
      const preset = card.dataset.preset;
      try {
        const res = await api.updateAutonomySettings({ preset });
        if (res?.settings) state.autonomySettings = res.settings;
        syncAutonomyUi();
        updateTopStatus();
        showToast(`已切换至「${PRESET_LABELS[preset] || preset}」预设`);
      } catch (err) {
        showToast(`切换预设失败：${err.message}`);
      }
    });
  });

  els.saveAutonomyBtn.addEventListener("click", async () => {
    try {
      const res = await api.updateAutonomySettings({
        autoApproveCoreIdentity: els.autoCoreIdentityChk.checked,
        autoTrialCodeEvolution: els.autoTrialCodeChk.checked,
        warmCachePiggybackEnabled: els.warmPiggybackChk.checked,
        proactiveOutreachEnabled: els.cfgProactiveEnabled.checked,
      });
      if (res?.settings) state.autonomySettings = res.settings;
      syncAutonomyUi();
      updateTopStatus();
      showToast("✓ 自由度细项与热缓存顺风车策略已保存");
    } catch (err) {
      showToast(`保存失败：${err.message}`);
    }
  });

  // Studio Drawer: Skills Upsert
  els.skillUpsertForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const payload = {
        slug: els.skillSlugInput.value.trim(),
        kind: els.skillKindSelect.value,
        title: els.skillTitleInput.value.trim(),
        description: els.skillDescInput.value.trim(),
        markdown: els.skillMdInput.value,
        entryScript: els.skillScriptName.value.trim() || undefined,
        scriptContent: els.skillScriptContent.value || undefined,
      };
      const { skill } = await api.upsertSkill(payload);
      showToast(`✓ 已整篇写入技能 ${skill.slug} (v${skill.version})`);
      els.skillUpsertForm.reset();
      await refreshSkillsDrawer();
    } catch (err) {
      showToast(`保存技能失败：${err.message}`);
    }
  });

  // Studio Drawer: Identity Editor
  els.toggleMdPreviewBtn.addEventListener("click", () => {
    state.identityPreviewMode = !state.identityPreviewMode;
    refreshIdentityDrawer().catch(() => {});
  });

  els.identityEditorForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const { revision } = await api.updateIdentityDoc(
        state.activeDocKey,
        els.identityContentInput.value,
        els.identityRationaleInput.value.trim() || undefined
      );
      els.identityRationaleInput.value = "";
      showToast(`已写入磁盘 ${state.activeDocKey} 并生成快照 v${revision.version}`);
      await Promise.all([refreshIdentityDrawer(), refreshStatus()]);
    } catch (err) {
      showToast(`保存失败：${err.message}`);
    }
  });

  // Studio Drawer: Keychain Secrets & 3-Slot Model Router
  els.secretVaultForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const key = els.secretKeySelect.value;
    const val = els.secretValueInput.value.trim().replace(/^["']|["']$/g, "");
    if (!val) return;
    try {
      await api.setSecret(key, val);
      els.secretValueInput.value = "";
      showToast(`已将 ${key} 安全存入钥匙串`);
      await Promise.all([refreshModelsDrawer(), refreshStatus()]);
    } catch (err) {
      showToast(`写入密钥失败：${err.message}`);
    }
  });

  els.deleteSecretBtn.addEventListener("click", async () => {
    const key = els.secretKeySelect.value;
    if (!window.confirm(`确定从钥匙串移除 ${key}？`)) return;
    await api.deleteSecret(key);
    showToast(`已移除 ${key}`);
    await Promise.all([refreshModelsDrawer(), refreshStatus()]);
  });

  els.modelSlotsForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const buildSlot = (proto, model, baseUrl, vendor, secretName, channelDataScope) => {
        if (!proto) return null;
        if (proto === "mock") {
          return { protocol: "mock", model: model || "mock-companion-v1", channelDataScope };
        }
        return {
          protocol: proto,
          model: model.trim(),
          baseUrl: baseUrl.trim() || undefined,
          vendor: vendor || undefined,
          secretName: secretName || undefined,
          channelDataScope,
        };
      };

      const payload = {
        companion: buildSlot(
          els.slotCompanionProtocol.value || "mock",
          els.slotCompanionModel.value,
          els.slotCompanionBaseUrl.value,
          els.slotCompanionVendor.value,
          els.slotCompanionSecret.value,
          els.slotCompanionScope.value
        ),
        worker: els.slotWorkerProtocol.value
          ? buildSlot(
              els.slotWorkerProtocol.value,
              els.slotWorkerModel.value,
              els.slotWorkerBaseUrl.value,
              els.slotWorkerVendor.value,
              els.slotWorkerSecret.value,
              els.slotWorkerScope.value
            )
          : null,
        utility: els.slotUtilityProtocol.value
          ? buildSlot(
              els.slotUtilityProtocol.value,
              els.slotUtilityModel.value,
              els.slotUtilityBaseUrl.value,
              els.slotUtilityVendor.value,
              els.slotUtilitySecret.value,
              els.slotUtilityScope.value
            )
          : null,
        slotScopes: {
          companion: els.slotCompanionScope.value || "full_trust",
          worker: els.slotWorkerScope.value || "work_only",
          utility: els.slotUtilityScope.value || "public_only",
        },
        researchDailyBudgetUsd: Number(els.cfgResearchBudget.value || 0.2),
        proactiveDailyCap: Number(els.cfgProactiveCap.value || 2),
        proactiveOutreachEnabled: els.cfgProactiveEnabled.checked,
        webUtilityDistillationEnabled: els.cfgWebDistillEnabled.checked,
      };

      await api.updateModelSettings(payload);
      showToast("✓ 三槽位模型路由与渠道数据范围已热生效");
      await Promise.all([refreshModelsDrawer(), refreshStatus()]);
    } catch (err) {
      showToast(`保存槽位失败：${err.message}`);
    }
  });

  // Studio Drawer: Memory & Open Loops
  els.addLoopForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = els.loopTitleInput.value.trim();
    if (!title) return;
    await api.addOpenLoop(title);
    els.loopTitleInput.value = "";
    await refreshMemoryDrawer();
  });

  document.querySelectorAll("#memory-subject-tabs .sub-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      state.memorySubjectFilter = tab.dataset.memSubj;
      document.querySelectorAll("#memory-subject-tabs .sub-tab").forEach((t) => t.classList.toggle("active", t === tab));
      refreshMemoryDrawer().catch(() => {});
    });
  });

  els.searchMemoryForm.addEventListener("submit", (e) => {
    e.preventDefault();
    state.memoryQuery = els.memorySearchInput.value.trim();
    refreshMemoryDrawer().catch(() => {});
  });

  // Studio Drawer: MCP & Backup
  els.addMcpForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const args = els.mcpArgsInput.value.trim() ? els.mcpArgsInput.value.trim().split(/\s+/) : [];
    await api.registerMcp({
      name: els.mcpNameInput.value.trim(),
      command: els.mcpCmdInput.value.trim(),
      args,
    });
    els.mcpNameInput.value = "";
    els.mcpCmdInput.value = "";
    els.mcpArgsInput.value = "";
    showToast("已登记 MCP Server（默认禁用）");
    await refreshToolsDrawer();
  });

  els.createBackupBtn.addEventListener("click", async () => {
    const res = await api.createBackup("manual");
    showToast(`已创建并校验备份：${res.backup.filename}`);
    await refreshSystemDrawer();
  });
}

async function init() {
  bindEvents();
  await Promise.all([refreshStatus(), refreshChatRailData()]);
  const params = new URLSearchParams(location.search);
  const authToken = params.get("auth_token");
  let deepSessionId = params.get("session");
  let targetView = params.get("view");

  if (authToken) {
    try {
      const verified = await api.verifyAuthToken(authToken);
      if (verified?.valid) {
        if (verified.sessionId) deepSessionId = verified.sessionId;
        if (verified.scope === "inbox") targetView = "inbox";
      } else {
        showToast(`快捷链接已失效：${verified?.reason || "token 无效"}`);
      }
    } catch (err) {
      showToast(`验证快捷链接失败：${err.message}`);
    }
    params.delete("auth_token");
    const cleanQuery = params.toString();
    history.replaceState(null, "", cleanQuery ? `${location.pathname}?${cleanQuery}` : location.pathname);
  }

  const initialSessionId = deepSessionId || state.activeSessionId;
  if (initialSessionId) {
    try {
      await selectSession(initialSessionId);
    } catch {
      if (state.primarySessionId && initialSessionId !== state.primarySessionId) {
        await selectSession(state.primarySessionId);
      }
    }
  }

  if (targetView && ["chat", "moments", "spaces", "lab", "inbox"].includes(targetView)) {
    switchPrimaryView(targetView);
  }

  connectWebSocket();
}

init().catch((err) => showToast(`初始化异常：${err.message}`));

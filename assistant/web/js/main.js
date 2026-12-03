import { api } from "./api.js";
import { renderMarkdownHtml } from "./markdown.js";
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
  renderEvolutionLedger,
  renderIdentityDrawer,
  renderLabTelemetry,
  renderProvenancePane,
  renderStudioMemories,
  renderStudioSystem,
  renderStudioToolsAndMcp,
} from "./render_lab.js";

const state = {
  activeView: "chat",
  status: null,
  modelSettings: null,

  // Continuous Chat & Side Chats
  primarySessionId: null,
  sessions: [],
  activeSessionId: null,
  messages: [],
  streaming: false,

  sideChats: [],
  activeSideChat: null, // { sessionId, topic, spaceId, parentSessionId }
  sideMessages: [],
  sideStreaming: false,

  // Moments
  moments: [],
  latestWakeTrace: null,

  // Spaces & Unified Work/Coding Sessions
  spaces: [],
  selectedSpaceId: null,
  selectedSpaceDetail: null,
  workSessions: [],
  selectedWorkId: null,
  selectedWorkDetail: null,

  // Lab & Provenance
  labOverview: null,
  tracesData: null,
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
  statusPill: $("status-pill"),
  momentsDot: $("moments-dot"),
  inboxCountBadge: $("inbox-count-badge"),
  quickSetupKeyBtn: $("quick-setup-key-btn"),
  openIdentityBtn: $("open-identity-btn"),
  openDrawerBtn: $("open-drawer-btn"),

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
  messageList: $("message-list"),
  chatForm: $("chat-form"),
  chatInput: $("chat-input"),
  sendBtn: $("send-btn"),
  abortBtn: $("abort-btn"),
  privacyConfirmBar: $("privacy-confirm-bar"),
  privacyConfirmText: $("privacy-confirm-text"),
  privacyConfirmSendBtn: $("privacy-confirm-send-btn"),
  privacyConfirmCancelBtn: $("privacy-confirm-cancel-btn"),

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

  // View 3: Spaces & Unified Worker
  createSpaceForm: $("create-space-form"),
  spaceIconInput: $("space-icon-input"),
  spaceTitleInput: $("space-title-input"),
  spaceSubtitleInput: $("space-subtitle-input"),
  spaceRepoInput: $("space-repo-input"),
  spacesRailList: $("spaces-rail-list"),
  quickStandaloneWorkBtn: $("quick-standalone-work-btn"),
  standaloneWorkList: $("standalone-work-list"),
  spaceCanvasPane: $("space-canvas-pane"),

  // View 4: Lab
  refreshLabBtn: $("refresh-lab-btn"),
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

  identityDocPills: $("identity-doc-pills"),
  identityGovHint: $("identity-gov-hint"),
  identityEditorForm: $("identity-editor-form"),
  toggleMdPreviewBtn: $("toggle-md-preview-btn"),
  identityContentInput: $("identity-content-input"),
  identityPreviewBox: $("identity-preview-box"),
  identityRationaleInput: $("identity-rationale-input"),
  identityVersionsList: $("identity-versions-list"),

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
  slotWorkerProtocol: $("slot-worker-protocol"),
  slotWorkerVendor: $("slot-worker-vendor"),
  slotWorkerModel: $("slot-worker-model"),
  slotWorkerSecret: $("slot-worker-secret"),
  slotWorkerBaseUrl: $("slot-worker-baseurl"),
  slotUtilityProtocol: $("slot-utility-protocol"),
  slotUtilityModel: $("slot-utility-model"),
  slotUtilityBaseUrl: $("slot-utility-baseurl"),
  cfgResearchBudget: $("cfg-research-budget"),
  cfgProactiveCap: $("cfg-proactive-cap"),
  cfgProactiveEnabled: $("cfg-proactive-enabled"),
  cfgWebDistillEnabled: $("cfg-web-distill-enabled"),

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

let toastTimer = null;
function showToast(text) {
  els.toast.textContent = text;
  els.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add("hidden"), 3000);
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
  if (activeWork || (state.status?.pendingInboxCount ?? 0) > 0) {
    els.presenceAvatar.className = "presence-avatar working";
    return;
  }
  els.presenceAvatar.className = "presence-avatar idle";
}

function updateTopStatus() {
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
  els.statusPill.textContent = isMock ? `在线 · Mock (${displayModel})` : `在线 · ${displayModel}`;
  els.activeSlotBadge.textContent = `companion · ${displayModel}`;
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

function switchPrimaryView(viewName) {
  state.activeView = viewName;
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

/* ==================== CHAT & SIDE CHATS ==================== */
async function refreshStatus() {
  const [status, modelRes, idRes] = await Promise.all([
    api.getStatus(),
    api.getModelSettings().catch(() => null),
    api.listIdentity().catch(() => ({ documents: [] })),
  ]);
  state.status = status;
  if (modelRes?.settings) state.modelSettings = modelRes.settings;
  if (idRes?.documents) state.identityDocs = idRes.documents;
  updateTopStatus();
}

async function refreshChatRailData() {
  const [{ session: mainSession }, { sessions }, { sideChats }, { spaces }] = await Promise.all([
    api.getMainChat(),
    api.listSessions("bot"),
    api.listSideChats(),
    api.listSpaces().catch(() => ({ spaces: [] })),
  ]);
  state.primarySessionId = mainSession.id;
  state.sessions = sessions;
  state.sideChats = sideChats || [];
  state.spaces = spaces || [];

  if (!state.activeSessionId) {
    state.activeSessionId = mainSession.id;
  }

  // Populate Space selector inside Side Chat distill drawer
  els.distillSpaceSelect.innerHTML = `<option value="">不关联特定 Space</option>`;
  for (const sp of state.spaces) {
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
  state.activeSessionId = sessionId;
  els.sessionSidebar.classList.remove("open");
  const data = await api.getSessionMessages(sessionId);
  const isPrimary = sessionId === state.primarySessionId;
  els.activeSessionTitle.textContent = isPrimary ? `✦ ${data.session.title || "主对话（连续流）"}` : data.session.title;
  state.messages = data.messages || [];
  renderMessages(els.messageList, state.messages, msgCallbacks);
  setStreamingUi(Boolean(data.active));
  await refreshChatRailData();
}

async function openSideChatDrawer(sideChat) {
  state.activeSideChat = sideChat;
  els.sideChatTitle.textContent = sideChat.topic || "支线深聊";
  if (sideChat.spaceId) els.distillSpaceSelect.value = sideChat.spaceId;
  els.sideChatPane.classList.remove("hidden");
  const data = await api.getSessionMessages(sideChat.sessionId);
  state.sideMessages = data.messages || [];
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
      showToast(reaction === "resonated" ? "已记录共鸣（提升该类话题权重）" : "已标记无感（降低打扰权重）");
      await refreshMoments();
    },
    onSideChat: async (moment) => {
      const { sideChat } = await api.momentToSideChat(moment.id, state.primarySessionId);
      switchPrimaryView("chat");
      await openSideChatDrawer(sideChat);
    },
    onToSpace: async (moment) => {
      const { detail } = await api.momentToSpace(moment.id);
      state.selectedSpaceId = detail.space.id;
      switchPrimaryView("spaces");
      showToast(`已将动态沉淀至 Space「${detail.space.title}」`);
    },
  });
}

/* ==================== SPACES & UNIFIED WORKER ==================== */
async function refreshSpacesAndWork() {
  const [{ spaces }, { sessions: workSessions }] = await Promise.all([api.listSpaces(), api.listWork()]);
  state.spaces = spaces || [];
  state.workSessions = workSessions || [];

  if (!state.selectedSpaceId && !state.selectedWorkId && state.spaces.length > 0) {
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
        "输入该 Space 绑定的独立代码仓库绝对路径（留空表示解绑；严禁指向运行数据目录）：",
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
    onToggleSpaceStatus: async (space) => {
      const nextStatus = space.status === "active" ? "paused" : "active";
      await api.updateSpace(space.id, { status: nextStatus });
      await refreshSpacesAndWork();
    },
    onAddStatusField: async (space) => {
      const key = window.prompt("状态字段名称（如：当前分支 / 目标指标 / 阶段）：");
      if (!key || !key.trim()) return;
      const val = window.prompt(`「${key.trim()}」的当前值：`, "进行中");
      if (val === null) return;
      try {
        const nextFields = { ...(space.statusFields || {}), [key.trim()]: val.trim() };
        await api.updateSpace(space.id, { statusFields: nextFields });
        await refreshSpacesAndWork();
      } catch (err) {
        showToast(`添加字段失败：${err.message}`);
      }
    },
    onDeleteStatusField: async (space, key) => {
      const nextFields = { ...(space.statusFields || {}) };
      delete nextFields[key];
      await api.updateSpace(space.id, { statusFields: nextFields });
      await refreshSpacesAndWork();
    },
    onSaveChecklist: async (spaceId, checklist) => {
      try {
        await api.updateSpaceChecklist(spaceId, checklist);
        await refreshSpacesAndWork();
      } catch (err) {
        showToast(`保存清单失败：${err.message}`);
      }
    },
    onSaveBrief: async (spaceId, briefMarkdown) => {
      await api.updateSpace(spaceId, { briefMarkdown });
      showToast("已保存空间简报");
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
      try {
        const { result } = await api.controlWork(id, action, note);
        showToast(result.effectTiming || "操作已生效");
        await refreshSpacesAndWork();
      } catch (err) {
        showToast(`控制失败：${err.message}`);
      }
    },
  });
  updatePresenceRing();
}

/* ==================== SLICE 06 & L3 RSI LAB ==================== */
async function refreshLab() {
  const [overview, traces] = await Promise.all([
    api.getLabOverview(),
    api.getTraces(60).catch(() => null),
  ]);
  state.labOverview = overview;
  state.tracesData = traces;

  renderLabTelemetry(els.labTelemetryStrip, state.status, state.modelSettings, state.labOverview, state.tracesData);
  renderEvolutionLedger(els.evolutionLedgerList, overview?.records || [], state.patchCache, {
    onLoadPatch: async (expId) => {
      const res = await api.getExperimentPatch(expId);
      state.patchCache.set(expId, res.diffText || "（补丁文件为空或不可读）");
      await refreshLab();
    },
    onPromote: async (expId) => {
      if (!window.confirm("确认核验基线 SHA-256 与补丁哈希一致后，将此改进晋升写入 src/agent/memory.ts（自动保留原文件备份）？")) {
        return;
      }
      try {
        await api.promoteExperiment(expId, "用户在自进化实验室审阅并批准晋升");
        showToast("✓ 已完成哈希复核并成功晋升候选补丁！");
        await Promise.all([refreshLab(), refreshStatus(), refreshInbox()]);
      } catch (err) {
        showToast(`晋升失败：${err.message}`);
      }
    },
    onRollback: async (expId) => {
      if (!window.confirm("确定一键回滚该自进化补丁并恢复备份基线文件？")) return;
      try {
        await api.rollbackExperiment(expId);
        showToast("已安全回滚至原基线源码");
        await refreshLab();
      } catch (err) {
        showToast(`回滚失败：${err.message}`);
      }
    },
  });
  renderProvenancePane(els.provenanceList, state.activeProvenanceTab, state.tracesData);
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
      try {
        await api.approveInbox(id, "Web 控制台确认批准");
        showToast("已批准并执行");
        await Promise.all([refreshInbox(), refreshStatus()]);
      } catch (err) {
        showToast(`批准失败：${err.message}`);
      }
    },
    onReject: async (id) => {
      try {
        await api.rejectInbox(id, "用户在 Web 控制台拒绝");
        showToast("已拒绝该请求");
        await Promise.all([refreshInbox(), refreshStatus(), refreshLab()]);
      } catch (err) {
        showToast(`拒绝失败：${err.message}`);
      }
    },
    onResolveUnknown: async (id, outcome) => {
      try {
        await api.resolveUnknown(id, outcome, `用户核实：${outcome}`);
        showToast("已更新未知外部结果状态");
        await Promise.all([refreshInbox(), refreshStatus()]);
      } catch (err) {
        showToast(`操作失败：${err.message}`);
      }
    },
    onResolveIdentityProposal: async (revId, decision) => {
      try {
        await api.resolveIdentityProposal(revId, decision);
        showToast(decision === "approve" ? "已批准提案并写入磁盘 .md 文件" : "已拒绝该认知修改提案");
        await Promise.all([refreshInbox(), refreshStatus(), refreshIdentityDrawer()]);
      } catch (err) {
        showToast(`处理提案失败：${err.message}`);
      }
    },
    onPromoteExperiment: async (expId) => {
      try {
        await api.promoteExperiment(expId, "用户在待拍板中心批准代码晋升");
        showToast("已批准并晋升自进化代码补丁");
        await Promise.all([refreshInbox(), refreshStatus(), refreshLab()]);
      } catch (err) {
        showToast(`晋升失败：${err.message}`);
      }
    },
  });
}

/* ==================== SECONDARY STUDIO DRAWER ==================== */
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
        try {
          await api.rollbackIdentityDoc(docKey, version);
          showToast(`已将 ${docKey} 回滚至 v${version}`);
          await Promise.all([refreshIdentityDrawer(), refreshStatus()]);
        } catch (err) {
          showToast(`回滚失败：${err.message}`);
        }
      },
      onResolveProposal: async (revId, decision) => {
        try {
          await api.resolveIdentityProposal(revId, decision);
          showToast(decision === "approve" ? "提案已批准生效" : "提案已拒绝");
          await Promise.all([refreshIdentityDrawer(), refreshInbox(), refreshStatus()]);
        } catch (err) {
          showToast(`操作失败：${err.message}`);
        }
      },
    }
  );
}

async function refreshModelsDrawer() {
  const [{ settings }, { connections }] = await Promise.all([
    api.getModelSettings(),
    api.getConnections(),
  ]);
  state.modelSettings = settings;
  const slots = settings.slots || {};

  const storeLabel = connections.storeKind === "keychain" ? "macOS 钥匙串 (Keychain)" : "本机受限文件 (0600)";
  els.connStatusSummary.innerHTML = `
    <div class="version-item-sub">
      <strong>密钥后端：</strong>${storeLabel} ·
      <strong>Companion：</strong><code>${slots.companion?.protocol || "mock"} / ${slots.companion?.model || "—"}</code> ·
      <strong>Worker：</strong><code>${slots.worker?.model || "跟随 Companion"}</code> ·
      <strong>Utility：</strong><code>${slots.utility?.model || "跟随 Companion"}</code>
    </div>
  `;

  if (slots.companion) {
    els.slotCompanionProtocol.value = slots.companion.protocol || (slots.companion.isMock ? "mock" : "openai_responses");
    if (slots.companion.vendor) els.slotCompanionVendor.value = slots.companion.vendor;
    if (document.activeElement !== els.slotCompanionModel) {
      els.slotCompanionModel.value = slots.companion.model || "";
    }
    if (slots.companion.secretName) els.slotCompanionSecret.value = slots.companion.secretName;
    if (document.activeElement !== els.slotCompanionBaseUrl) {
      els.slotCompanionBaseUrl.value = slots.companion.baseUrl || "";
    }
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

  els.slotUtilityProtocol.value = slots.utility?.protocol || "";
  if (document.activeElement !== els.slotUtilityModel) {
    els.slotUtilityModel.value = slots.utility?.protocol ? slots.utility.model || "" : "";
  }
  if (document.activeElement !== els.slotUtilityBaseUrl) {
    els.slotUtilityBaseUrl.value = slots.utility?.baseUrl || "";
  }

  els.cfgResearchBudget.value = Number(settings.researchDailyBudgetUsd ?? 0.2).toFixed(2);
  els.cfgProactiveCap.value = String(settings.proactiveDailyCap ?? 2);
  els.cfgProactiveEnabled.checked = Boolean(settings.proactiveOutreachEnabled);
  els.cfgWebDistillEnabled.checked = Boolean(settings.webUtilityDistillationEnabled);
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
          `纠正这条记忆（写入纠偏表防止 USER.md 或蒸馏重新复生；留空表示仅否定）：\n原内容：${mem.content}`,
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
      try {
        const res = await api.enableMcp(id);
        showToast(`已启用 MCP，发现 ${res.registeredTools.length} 个工具`);
        await refreshToolsDrawer();
      } catch (err) {
        showToast(`启用失败：${err.message}`);
      }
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
        try {
          await api.installLaunchd();
          showToast("已生成并安装 macOS LaunchAgent 常驻服务");
          await refreshSystemDrawer();
        } catch (err) {
          showToast(`安装失败：${err.message}`);
        }
      },
      onUninstallLaunchd: async () => {
        try {
          await api.uninstallLaunchd();
          showToast("已卸载 macOS LaunchAgent");
          await refreshSystemDrawer();
        } catch (err) {
          showToast(`卸载失败：${err.message}`);
        }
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

function openStudioDrawer(tab = "identity") {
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
  if (tab === "identity") refreshIdentityDrawer().catch(() => {});
  if (tab === "models") refreshModelsDrawer().catch(() => {});
  if (tab === "memory") refreshMemoryDrawer().catch(() => {});
  if (tab === "tools") refreshToolsDrawer().catch(() => {});
  if (tab === "system") refreshSystemDrawer().catch(() => {});
}

/* ==================== WEBSOCKET LIVE STREAMING ==================== */
function connectWebSocket() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(`${proto}//${location.host}/ws`);

  ws.addEventListener("open", () => updatePresenceRing());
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

    // Stream updates for Side Chat drawer if matching sessionId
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

    // Stream updates for Main / Active Chat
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
  els.openIdentityBtn.addEventListener("click", () => openStudioDrawer("identity"));
  els.openDrawerBtn.addEventListener("click", () => openStudioDrawer("models"));
  els.quickSetupKeyBtn.addEventListener("click", () => openStudioDrawer("models"));
  els.closeDrawerBtn.addEventListener("click", closeStudioDrawer);
  els.drawerBackdrop.addEventListener("click", closeStudioDrawer);

  document.querySelectorAll(".drawer-tab").forEach((tab) => {
    tab.addEventListener("click", () => switchStudioTab(tab.dataset.drawerTab));
  });

  els.toggleSessionsBtn.addEventListener("click", () => els.sessionSidebar.classList.toggle("open"));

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
  els.closeSideChatBtn.addEventListener("click", () => {
    state.activeSideChat = null;
    els.sideChatPane.classList.add("hidden");
    refreshChatRailData().catch(() => {});
  });

  // Main Chat Submit + Local Sensitivity Confirmation
  let pendingRestrictedContent = null;
  const hidePrivacyConfirm = () => {
    pendingRestrictedContent = null;
    els.privacyConfirmBar.classList.add("hidden");
  };

  async function submitChatText(content, allowRestrictedModelEgress = false) {
    if (!content || !state.activeSessionId || state.streaming) return;
    setStreamingUi(true);
    try {
      const res = await api.sendMessage(state.activeSessionId, {
        content,
        autoClassify: true,
        allowRestrictedModelEgress,
      });
      if (res.needsRestrictedConfirm) {
        setStreamingUi(false);
        pendingRestrictedContent = content;
        els.privacyConfirmText.textContent =
          res.summary || "检测到疑似私密内容，默认不外发至云端模型。是否仅本次授权发送？";
        els.privacyConfirmBar.classList.remove("hidden");
        return;
      }
      hidePrivacyConfirm();
      els.chatInput.value = "";
    } catch (err) {
      setStreamingUi(false);
      showToast(err.message);
    }
  }

  els.privacyConfirmSendBtn.addEventListener("click", () => {
    if (!pendingRestrictedContent) return;
    const text = pendingRestrictedContent;
    hidePrivacyConfirm();
    submitChatText(text, true);
  });
  els.privacyConfirmCancelBtn.addEventListener("click", hidePrivacyConfirm);

  els.chatInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      els.chatForm.requestSubmit();
    }
  });
  els.chatForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const content = els.chatInput.value.trim();
    if (!content) return;
    await submitChatText(content, false);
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
      await api.sendMessage(state.activeSideChat.sessionId, { content });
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
    try {
      await api.distillSideChat(state.activeSideChat.sessionId, {
        summary,
        toMemory: els.distillToMemory.checked,
        spaceId: els.distillSpaceSelect.value || null,
      });
      els.distillSummaryInput.value = "";
      els.distillDetails.open = false;
      showToast("✦ 已将支线结论沉淀回流！");
      await Promise.all([refreshChatRailData(), selectSession(state.activeSessionId)]);
    } catch (err) {
      showToast(`沉淀失败：${err.message}`);
    }
  });

  // Moments Wake Triggers
  els.triggerFreeWakeBtn.addEventListener("click", async () => {
    els.triggerFreeWakeBtn.disabled = true;
    els.triggerFreeWakeBtn.textContent = "思考中…";
    try {
      const { trace } = await api.triggerWake("free");
      showToast(`自由唤醒完成：决策 = ${trace.decision}`);
      await refreshMoments();
    } catch (err) {
      showToast(`唤醒失败：${err.message}`);
    } finally {
      els.triggerFreeWakeBtn.disabled = false;
      els.triggerFreeWakeBtn.textContent = "✦ 自由唤醒思考";
    }
  });

  els.triggerEventWakeBtn.addEventListener("click", async () => {
    try {
      const { trace } = await api.triggerWake("event");
      showToast(`事件增量检查：${trace.decision} (${trace.reason})`);
      await refreshMoments();
    } catch (err) {
      showToast(`检查失败：${err.message}`);
    }
  });

  // Spaces & Standalone Work
  els.createSpaceForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const { space } = await api.createSpace({
        icon: els.spaceIconInput.value.trim() || "▣",
        title: els.spaceTitleInput.value.trim(),
        subtitle: els.spaceSubtitleInput.value.trim(),
        boundRepoPath: els.spaceRepoInput.value.trim() || null,
      });
      els.spaceTitleInput.value = "";
      els.spaceSubtitleInput.value = "";
      els.spaceRepoInput.value = "";
      state.selectedSpaceId = space.id;
      showToast(`已创建空间「${space.title}」`);
      await refreshSpacesAndWork();
    } catch (err) {
      showToast(`创建空间失败：${err.message}`);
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

  // RSI Lab Controls
  els.refreshLabBtn.addEventListener("click", () => refreshLab().catch(() => {}));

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
      showToast(`实验结束：状态 = ${res.status}（已归档至演化账本）`);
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
      renderProvenancePane(els.provenanceList, state.activeProvenanceTab, state.tracesData);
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
      const buildSlot = (proto, model, baseUrl, vendor, secretName) => {
        if (!proto) return null;
        if (proto === "mock") return { protocol: "mock", model: model || "mock-companion-v1" };
        return {
          protocol: proto,
          model: model.trim(),
          baseUrl: baseUrl.trim() || undefined,
          vendor: vendor || undefined,
          secretName: secretName || undefined,
        };
      };

      const payload = {
        companion: buildSlot(
          els.slotCompanionProtocol.value || "mock",
          els.slotCompanionModel.value,
          els.slotCompanionBaseUrl.value,
          els.slotCompanionVendor.value,
          els.slotCompanionSecret.value
        ),
        worker: els.slotWorkerProtocol.value
          ? buildSlot(
              els.slotWorkerProtocol.value,
              els.slotWorkerModel.value,
              els.slotWorkerBaseUrl.value,
              els.slotWorkerVendor.value,
              els.slotWorkerSecret.value
            )
          : null,
        utility: els.slotUtilityProtocol.value
          ? buildSlot(
              els.slotUtilityProtocol.value,
              els.slotUtilityModel.value,
              els.slotUtilityBaseUrl.value
            )
          : null,
        researchDailyBudgetUsd: Number(els.cfgResearchBudget.value || 0.2),
        proactiveDailyCap: Number(els.cfgProactiveCap.value || 2),
        proactiveOutreachEnabled: els.cfgProactiveEnabled.checked,
        webUtilityDistillationEnabled: els.cfgWebDistillEnabled.checked,
      };

      await api.updateModelSettings(payload);
      showToast("✓ 三槽位模型路由与研究预算策略已热生效");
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
    try {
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
    } catch (err) {
      showToast(`登记失败：${err.message}`);
    }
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
  if (state.activeSessionId) {
    await selectSession(state.activeSessionId);
  }

  const params = new URLSearchParams(location.search);
  const targetView = params.get("view");
  if (targetView && ["chat", "moments", "spaces", "lab", "inbox"].includes(targetView)) {
    switchPrimaryView(targetView);
  }

  connectWebSocket();
}

init().catch((err) => showToast(`初始化异常：${err.message}`));

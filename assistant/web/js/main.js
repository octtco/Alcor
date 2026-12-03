import { api } from "./api.js";
import {
  createMessageNode,
  renderAuditAndGaps,
  renderBackups,
  renderBudget,
  renderInboxList,
  renderMcpServers,
  renderMemories,
  renderMessages,
  renderOpenLoops,
  renderPersonaVersions,
  renderRoutines,
  renderSessions,
  renderTasksList,
  renderToolsPolicy,
  renderWorkWorkbench,
} from "./render.js";

const state = {
  status: null,
  sessions: [],
  workSessions: [],
  activeSessionId: null,
  selectedWorkId: null,
  messages: [],
  streaming: false,
  persona: null,
};

const els = {
  statusDot: document.getElementById("status-dot"),
  statusPill: document.getElementById("status-pill"),
  assistantName: document.getElementById("assistant-name"),
  personaBadge: document.getElementById("persona-badge"),
  inboxCountBadge: document.getElementById("inbox-count-badge"),
  restoreBanner: document.getElementById("restore-banner"),
  restoreBannerText: document.getElementById("restore-banner-text"),
  clearRestorePauseBtn: document.getElementById("clear-restore-pause-btn"),
  bgPauseBanner: document.getElementById("bg-pause-banner"),
  resumeBgBtn: document.getElementById("resume-bg-btn"),
  globalBgPauseToggle: document.getElementById("global-bg-pause-toggle"),
  globalBgPauseText: document.getElementById("global-bg-pause-text"),
  sessionSidebar: document.getElementById("session-sidebar"),
  sessionList: document.getElementById("session-list"),
  newSessionBtn: document.getElementById("new-session-btn"),
  toggleSessionsBtn: document.getElementById("toggle-sessions-btn"),
  activeSessionTitle: document.getElementById("active-session-title"),
  messageList: document.getElementById("message-list"),
  chatForm: document.getElementById("chat-form"),
  chatInput: document.getElementById("chat-input"),
  sendBtn: document.getElementById("send-btn"),
  abortBtn: document.getElementById("abort-btn"),
  privacyConfirmBar: document.getElementById("privacy-confirm-bar"),
  privacyConfirmText: document.getElementById("privacy-confirm-text"),
  privacyConfirmSendBtn: document.getElementById("privacy-confirm-send-btn"),
  privacyConfirmCancelBtn: document.getElementById("privacy-confirm-cancel-btn"),
  spawnWorkForm: document.getElementById("spawn-work-form"),
  workTitleInput: document.getElementById("work-title-input"),
  workGoalInput: document.getElementById("work-goal-input"),
  tasksList: document.getElementById("tasks-list"),
  workDetailPane: document.getElementById("work-detail-pane"),
  inboxList: document.getElementById("inbox-list"),
  drawer: document.getElementById("profile-drawer"),
  drawerBackdrop: document.getElementById("drawer-backdrop"),
  quickSetupKeyBtn: document.getElementById("quick-setup-key-btn"),
  openDrawerBtn: document.getElementById("open-drawer-btn"),
  closeDrawerBtn: document.getElementById("close-drawer-btn"),
  connStatusSummary: document.getElementById("conn-status-summary"),
  connectionsForm: document.getElementById("connections-form"),
  connOpenaiKey: document.getElementById("conn-openai-key"),
  connOpenaiModel: document.getElementById("conn-openai-model"),
  connOpenaiBaseUrl: document.getElementById("conn-openai-baseurl"),
  connTgToken: document.getElementById("conn-tg-token"),
  connTgUsers: document.getElementById("conn-tg-users"),
  clearOpenaiKeyBtn: document.getElementById("clear-openai-key-btn"),
  clearTgTokenBtn: document.getElementById("clear-tg-token-btn"),
  personaForm: document.getElementById("persona-form"),
  personaName: document.getElementById("persona-name"),
  personaTagline: document.getElementById("persona-tagline"),
  personaTraits: document.getElementById("persona-traits"),
  personaStyle: document.getElementById("persona-style"),
  personaBoundaries: document.getElementById("persona-boundaries"),
  personaVersions: document.getElementById("persona-versions"),
  addLoopForm: document.getElementById("add-loop-form"),
  loopTitleInput: document.getElementById("loop-title-input"),
  openLoopsList: document.getElementById("open-loops-list"),
  memoriesList: document.getElementById("memories-list"),
  addMcpForm: document.getElementById("add-mcp-form"),
  mcpNameInput: document.getElementById("mcp-name-input"),
  mcpCmdInput: document.getElementById("mcp-cmd-input"),
  mcpArgsInput: document.getElementById("mcp-args-input"),
  mcpList: document.getElementById("mcp-list"),
  toolsPolicyList: document.getElementById("tools-policy-list"),
  routinesList: document.getElementById("routines-list"),
  budgetCard: document.getElementById("budget-card"),
  backupList: document.getElementById("backup-list"),
  createBackupBtn: document.getElementById("create-backup-btn"),
  gapsList: document.getElementById("gaps-list"),
  auditList: document.getElementById("audit-list"),
  refreshAuditBtn: document.getElementById("refresh-audit-btn"),
  toast: document.getElementById("toast"),
};

let toastTimer = null;
function showToast(text) {
  els.toast.textContent = text;
  els.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add("hidden"), 2800);
}

function switchPrimaryView(viewName) {
  document.querySelectorAll(".nav-tab").forEach((t) => t.classList.toggle("active", t.dataset.view === viewName));
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${viewName}`));
  if (viewName === "tasks") refreshTasks().catch(() => {});
  if (viewName === "inbox") refreshInbox().catch(() => {});
}

function setStreamingUi(isStreaming) {
  state.streaming = isStreaming;
  els.abortBtn.classList.toggle("hidden", !isStreaming);
  els.sendBtn.disabled = isStreaming;
}

function updateTopStatus() {
  if (!state.status) return;
  const { provider, restorePaused, restorePausedReason, pauseAllBackground, pendingInboxCount } = state.status;
  els.statusDot.className = "status-dot online";
  els.statusPill.textContent = provider.isMock
    ? `在线 · Mock 模式 (${provider.model})`
    : `在线 · ${provider.model}`;
  els.quickSetupKeyBtn.classList.toggle("hidden", !provider.isMock);

  els.restoreBannerText.textContent =
    restorePausedReason || "已从历史备份恢复，后台事务与外部调度默认暂停，核实后再解除。";
  els.restoreBanner.classList.toggle("hidden", !restorePaused);
  els.bgPauseBanner.classList.toggle("hidden", !pauseAllBackground);

  els.globalBgPauseToggle.checked = Boolean(pauseAllBackground);
  els.globalBgPauseText.textContent = pauseAllBackground ? "已暂停" : "运行中";

  els.inboxCountBadge.textContent = String(pendingInboxCount || 0);
  els.inboxCountBadge.classList.toggle("hidden", !pendingInboxCount);
}

function syncPersonaHeader(persona) {
  if (!persona) return;
  els.assistantName.textContent = persona.name;
  els.personaBadge.textContent = `人格 v${persona.version} · ${persona.name}`;
  els.personaName.value = persona.name;
  els.personaTagline.value = persona.tagline || "";
  els.personaTraits.value = (persona.traits || []).join("、");
  els.personaStyle.value = persona.stylePrompt || "";
  els.personaBoundaries.value = persona.boundariesNote || "";
}

const msgCallbacks = {
  onOpenWork: (workId) => {
    switchPrimaryView("tasks");
    selectWorkSession(workId).catch(() => {});
  },
};

async function refreshStatus() {
  state.status = await api.getStatus();
  updateTopStatus();
}

async function refreshSessions(selectFirstIfNone = false) {
  const { sessions } = await api.listSessions("bot");
  state.sessions = sessions;
  if (!state.activeSessionId && selectFirstIfNone && sessions.length > 0) {
    state.activeSessionId = sessions[0].id;
  }
  renderSessions(els.sessionList, state.sessions, state.activeSessionId, selectSession);
}

async function selectSession(sessionId) {
  state.activeSessionId = sessionId;
  els.sessionSidebar.classList.remove("open");
  renderSessions(els.sessionList, state.sessions, state.activeSessionId, selectSession);
  const data = await api.getSessionMessages(sessionId);
  els.activeSessionTitle.textContent = data.session.title;
  state.messages = data.messages;
  renderMessages(els.messageList, state.messages, msgCallbacks);
  setStreamingUi(Boolean(data.active));
}

async function refreshTasks() {
  const { sessions } = await api.listWork();
  state.workSessions = sessions;
  renderTasksList(els.tasksList, state.workSessions, state.selectedWorkId, selectWorkSession);
  if (state.selectedWorkId) {
    await selectWorkSession(state.selectedWorkId);
  }
}

async function selectWorkSession(workId) {
  state.selectedWorkId = workId;
  renderTasksList(els.tasksList, state.workSessions, state.selectedWorkId, selectWorkSession);
  const { detail } = await api.getWorkDetail(workId);
  renderWorkWorkbench(els.workDetailPane, detail, async (id, action, note) => {
    try {
      const { result } = await api.controlWork(id, action, note);
      showToast(result.effectTiming || "操作已执行");
      await refreshTasks();
    } catch (err) {
      showToast(`控制失败：${err.message}`);
    }
  });
}

async function refreshInbox() {
  const { approvals } = await api.listInbox();
  renderInboxList(
    els.inboxList,
    approvals,
    async (id) => {
      try {
        await api.approveInbox(id, "Web 控制台确认批准");
        showToast("已批准并执行");
        await Promise.all([refreshInbox(), refreshStatus()]);
      } catch (err) {
        showToast(`批准失败：${err.message}`);
      }
    },
    async (id) => {
      try {
        await api.rejectInbox(id, "用户在 Web 控制台拒绝");
        showToast("已拒绝该请求");
        await Promise.all([refreshInbox(), refreshStatus()]);
      } catch (err) {
        showToast(`操作失败：${err.message}`);
      }
    },
    async (id, outcome) => {
      try {
        await api.resolveUnknown(id, outcome, `用户确认：${outcome}`);
        showToast("已标记核实结果");
        await Promise.all([refreshInbox(), refreshStatus()]);
      } catch (err) {
        showToast(`操作失败：${err.message}`);
      }
    }
  );
}

async function refreshConnectionsTab() {
  const { connections } = await api.getConnections();
  const storeLabel = connections.storeKind === "keychain" ? "macOS 钥匙串 (Keychain)" : "本机受限文件 (0600)";
  const oa = connections.openai;
  const tg = connections.telegram;
  els.connStatusSummary.innerHTML = `
    <div class="version-item-sub">
      <strong>密钥存储后端：</strong>${storeLabel}<br />
      <strong>当前通道：</strong>${connections.provider.isMock ? "Mock 模式（未接入真实模型）" : `OpenAI Responses API (${connections.provider.model})`}<br />
      <strong>OpenAI Key：</strong>${oa.present ? `已配置（${oa.maskedPreview} · 来源 ${oa.source}）` : "未配置"}<br />
      <strong>Telegram：</strong>${tg.present ? `已配置（${tg.maskedPreview} · 来源 ${tg.source}）` : "未配置"}
    </div>
  `;
  // Never wipe in-progress user typing or password fields during async refresh!
  if (document.activeElement !== els.connOpenaiModel) {
    els.connOpenaiModel.value = oa.model || "gpt-4.1";
  }
  if (document.activeElement !== els.connOpenaiBaseUrl) {
    els.connOpenaiBaseUrl.value = oa.baseUrl || "https://api.openai.com/v1";
  }
  if (document.activeElement !== els.connTgUsers) {
    els.connTgUsers.value = (tg.allowedUserIds || []).join(", ");
  }
}

async function refreshPersonaTab() {
  const data = await api.getPersona();
  state.persona = data.active;
  syncPersonaHeader(state.persona);
  renderPersonaVersions(els.personaVersions, data.versions, async (version) => {
    try {
      const rolled = await api.rollbackPersona(version);
      syncPersonaHeader(rolled.active);
      renderPersonaVersions(els.personaVersions, rolled.versions, () => {});
      await refreshPersonaTab();
      showToast(`已回滚至人格 v${version}`);
    } catch (err) {
      showToast(`回滚失败：${err.message}`);
    }
  });
}

async function refreshMemoryTab() {
  const [memData, loopsData] = await Promise.all([api.listMemories(), api.listOpenLoops()]);
  renderOpenLoops(els.openLoopsList, loopsData.loops, async (id, status) => {
    await api.updateOpenLoop(id, status);
    await refreshMemoryTab();
  });
  renderMemories(
    els.memoriesList,
    memData.memories,
    async (mem) => {
      const replacement = window.prompt(`纠正这条记忆（留空表示仅否定不替代）：\n原内容：${mem.content}`, "");
      if (replacement === null) return;
      await api.correctMemory(mem.id, replacement.trim() || undefined);
      showToast("已写入纠偏证据，后续重建不会再复生此错误");
      await refreshMemoryTab();
    },
    async (id) => {
      if (!window.confirm("确定执行「隐私彻底清除」？将抹除该记录及索引且不留存纠偏副本。")) return;
      await api.privacyPurgeMemory(id);
      showToast("已彻底清除该隐私记忆");
      await refreshMemoryTab();
    }
  );
}

async function refreshToolsTab() {
  const [mcpData, toolsData] = await Promise.all([api.listMcp(), api.listTools()]);
  renderMcpServers(
    els.mcpList,
    mcpData.servers,
    async (id) => {
      try {
        const res = await api.enableMcp(id);
        showToast(`已启用 MCP，发现 ${res.registeredTools.length} 个工具`);
        await refreshToolsTab();
      } catch (err) {
        showToast(`启用失败：${err.message}`);
      }
    },
    async (id) => {
      await api.disableMcp(id);
      showToast("已禁用 MCP Server");
      await refreshToolsTab();
    }
  );
  renderToolsPolicy(els.toolsPolicyList, toolsData.tools, async (name, mode, enabled) => {
    if (name === "host_command" && enabled) {
      if (!window.confirm("警告：host_command 属于宿主机非沙箱执行，启用后每次命令均须在 Inbox 逐次绑定完整参数审批。确定启用吗？")) {
        return;
      }
    }
    try {
      await api.updateToolPolicy(name, mode, enabled);
      showToast(`已更新 ${name} 权限`);
      await refreshToolsTab();
    } catch (err) {
      showToast(`更新失败：${err.message}`);
    }
  });
}

async function refreshDataTab() {
  const [statusData, backupsData, routinesData] = await Promise.all([
    api.getStatus(),
    api.listBackups(),
    api.listRoutines(),
  ]);
  state.status = statusData;
  updateTopStatus();
  renderRoutines(
    els.routinesList,
    routinesData.routines,
    async (id, enabled) => {
      await api.toggleRoutine(id, enabled);
      showToast(enabled ? "已开启例行任务" : "已关闭例行任务");
      await refreshDataTab();
    },
    async (id) => {
      const res = await api.runRoutineNow(id);
      showToast(res.run.summary || `执行完成 (${res.run.status})`);
      if (state.activeSessionId) await selectSession(state.activeSessionId);
      await refreshDataTab();
    }
  );
  renderBudget(els.budgetCard, statusData.budget, statusData.provider, statusData.telegramEnabled);
  renderBackups(
    els.backupList,
    backupsData.backups,
    async (filename) => {
      const res = await api.verifyBackup(filename);
      showToast(res.verification.ok ? `校验通过：${filename}` : `校验异常：${res.verification.error}`);
    },
    async (filename) => {
      if (!window.confirm(`确定安全恢复到「${filename}」？恢复后将暂停后台任务调度以防重复触发历史操作。`)) return;
      await api.restoreBackup(filename);
      showToast("已安全恢复并进入暂停模式");
      await Promise.all([refreshStatus(), refreshPersonaTab(), refreshSessions(true), refreshDataTab()]);
    }
  );
}

async function refreshAuditTab() {
  const data = await api.listAudit(50);
  renderAuditAndGaps(els.gapsList, els.auditList, data.capabilityGaps || [], data.events || []);
}

function connectWebSocket() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(`${proto}//${location.host}/ws`);
  ws.addEventListener("open", () => {
    els.statusDot.className = "status-dot online";
  });
  ws.addEventListener("close", () => {
    els.statusDot.className = "status-dot offline";
    els.statusPill.textContent = "已断开 · 重连中…";
    setTimeout(connectWebSocket, 2000);
  });
  ws.addEventListener("message", (event) => {
    let ev;
    try {
      ev = JSON.parse(event.data);
    } catch {
      return;
    }
    if (ev.type === "persona.updated") {
      syncPersonaHeader(ev.persona);
      return;
    }
    if (ev.type === "inbox.updated") {
      refreshStatus().catch(() => {});
      refreshInbox().catch(() => {});
      return;
    }
    if (ev.type === "work.updated") {
      refreshTasks().catch(() => {});
      return;
    }
    if (ev.type === "system.status") {
      refreshStatus().catch(() => {});
      return;
    }
    if (ev.sessionId !== state.activeSessionId) {
      if (ev.type === "message.created") refreshSessions().catch(() => {});
      return;
    }

    if (ev.type === "message.created") {
      if (!state.messages.some((m) => m.id === ev.message.id)) {
        if (state.messages.length === 0) els.messageList.innerHTML = "";
        state.messages.push(ev.message);
        els.messageList.append(createMessageNode(ev.message, msgCallbacks));
        els.messageList.scrollTop = els.messageList.scrollHeight;
      }
      if (ev.message.role === "assistant" && ev.message.status === "streaming") setStreamingUi(true);
      refreshSessions().catch(() => {});
    } else if (ev.type === "message.delta") {
      const target = state.messages.find((m) => m.id === ev.messageId);
      if (target) {
        target.content += ev.delta;
        const node = els.messageList.querySelector(`[data-message-id="${ev.messageId}"] .msg-bubble`);
        if (node) {
          node.textContent = target.content;
          els.messageList.scrollTop = els.messageList.scrollHeight;
        }
      }
    } else if (ev.type === "message.completed" || ev.type === "message.interrupted" || ev.type === "message.error") {
      const idx = state.messages.findIndex((m) => m.id === ev.message.id);
      if (idx >= 0) {
        state.messages[idx] = ev.message;
        const oldNode = els.messageList.querySelector(`[data-message-id="${ev.message.id}"]`);
        if (oldNode) oldNode.replaceWith(createMessageNode(ev.message, msgCallbacks));
      } else {
        state.messages.push(ev.message);
        els.messageList.append(createMessageNode(ev.message, msgCallbacks));
      }
      els.messageList.scrollTop = els.messageList.scrollHeight;
      setStreamingUi(false);
      refreshStatus().catch(() => {});
    }
  });
}

function bindEvents() {
  document.querySelectorAll(".nav-tab").forEach((tab) => {
    tab.addEventListener("click", () => switchPrimaryView(tab.dataset.view));
  });
  els.toggleSessionsBtn.addEventListener("click", () => els.sessionSidebar.classList.toggle("open"));

  els.newSessionBtn.addEventListener("click", async () => {
    const { session } = await api.createSession({ kind: "bot", title: "新对话" });
    await refreshSessions();
    await selectSession(session.id);
    els.chatInput.focus();
  });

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

  els.privacyConfirmCancelBtn.addEventListener("click", () => {
    hidePrivacyConfirm();
    showToast("已取消发送");
  });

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
    await submitChatText(content, false);
  });

  els.abortBtn.addEventListener("click", async () => {
    if (!state.activeSessionId) return;
    await api.abortSession(state.activeSessionId);
    showToast("已发送中断指令");
  });

  els.spawnWorkForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await api.spawnWork({
        parentSessionId: state.activeSessionId,
        title: els.workTitleInput.value.trim(),
        goal: els.workGoalInput.value.trim(),
      });
      els.workTitleInput.value = "";
      els.workGoalInput.value = "";
      showToast(`已启动独立事务「${res.workSession.title}」`);
      await refreshTasks();
      await selectWorkSession(res.workSession.id);
    } catch (err) {
      showToast(`发起失败：${err.message}`);
    }
  });

  els.clearRestorePauseBtn.addEventListener("click", async () => {
    await api.clearRestorePause();
    await refreshStatus();
    showToast("已解除恢复暂停状态");
  });

  els.resumeBgBtn.addEventListener("click", async () => {
    await api.setBackgroundPause(false);
    await refreshStatus();
    showToast("已恢复后台活动");
  });

  els.globalBgPauseToggle.addEventListener("change", async () => {
    const paused = els.globalBgPauseToggle.checked;
    await api.setBackgroundPause(paused);
    await refreshStatus();
    showToast(paused ? "已暂停全部后台活动" : "已恢复后台活动");
  });

  const openDrawer = (initialTab = "connections") => {
    els.drawer.classList.remove("hidden");
    els.drawerBackdrop.classList.remove("hidden");
    document.querySelectorAll(".drawer-tab").forEach((t) => t.classList.toggle("active", t.dataset.drawerTab === initialTab));
    document.querySelectorAll(".drawer-pane").forEach((p) => p.classList.toggle("active", p.id === `pane-${initialTab}`));
    if (initialTab === "connections") refreshConnectionsTab().catch(() => {});
    if (initialTab === "persona") refreshPersonaTab().catch(() => {});
  };
  const closeDrawer = () => {
    els.drawer.classList.add("hidden");
    els.drawerBackdrop.classList.add("hidden");
  };
  els.quickSetupKeyBtn.addEventListener("click", () => openDrawer("connections"));
  els.openDrawerBtn.addEventListener("click", () => openDrawer("connections"));
  els.closeDrawerBtn.addEventListener("click", closeDrawer);
  els.drawerBackdrop.addEventListener("click", closeDrawer);

  document.querySelectorAll(".drawer-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      const target = tab.dataset.drawerTab;
      document.querySelectorAll(".drawer-tab").forEach((t) => t.classList.toggle("active", t === tab));
      document.querySelectorAll(".drawer-pane").forEach((p) => p.classList.toggle("active", p.id === `pane-${target}`));
      if (target === "connections") refreshConnectionsTab().catch(() => {});
      if (target === "persona") refreshPersonaTab().catch(() => {});
      if (target === "memory") refreshMemoryTab().catch(() => {});
      if (target === "tools") refreshToolsTab().catch(() => {});
      if (target === "data") refreshDataTab().catch(() => {});
      if (target === "audit") refreshAuditTab().catch(() => {});
    });
  });

  els.connectionsForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const submitBtn = els.connectionsForm.querySelector('button[type="submit"]');
    const origText = submitBtn ? submitBtn.textContent : "";
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "正在写入钥匙串…";
    }
    try {
      const allowedUserIds = els.connTgUsers.value
        .split(/[,，;\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const rawKey = els.connOpenaiKey.value.trim().replace(/^["']|["']$/g, "");
      const rawTg = els.connTgToken.value.trim().replace(/^["']|["']$/g, "");
      const payload = {
        openaiModel: els.connOpenaiModel.value.trim(),
        openaiBaseUrl: els.connOpenaiBaseUrl.value.trim(),
        telegramAllowedUserIds: allowedUserIds,
      };
      if (rawKey) payload.openaiApiKey = rawKey;
      if (rawTg) payload.telegramBotToken = rawTg;

      const { connections } = await api.updateConnections(payload);
      // Only clear password inputs AFTER server confirms persistence
      if (rawKey && connections.openai.present) els.connOpenaiKey.value = "";
      if (rawTg && connections.telegram.present) els.connTgToken.value = "";

      await Promise.all([refreshConnectionsTab(), refreshStatus()]);
      if (connections.provider.isMock) {
        showToast("已保存基础项，但未检测到有效 OpenAI API Key，当前仍为 Mock 模式");
      } else {
        showToast(`已安全保存到钥匙串并热切换至 ${connections.provider.model}`);
      }
    } catch (err) {
      showToast(`保存失败：${err.message}`);
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = origText;
      }
    }
  });

  els.clearOpenaiKeyBtn.addEventListener("click", async () => {
    if (!window.confirm("确定从钥匙串清除 OpenAI API Key？清除后将回退到 Mock 模式。")) return;
    await api.clearConnectionSecret("OPENAI_API_KEY");
    await Promise.all([refreshConnectionsTab(), refreshStatus()]);
    showToast("已清除 OpenAI API Key");
  });

  els.clearTgTokenBtn.addEventListener("click", async () => {
    if (!window.confirm("确定从钥匙串清除 Telegram Bot Token？")) return;
    await api.clearConnectionSecret("TELEGRAM_BOT_TOKEN");
    await Promise.all([refreshConnectionsTab(), refreshStatus()]);
    showToast("已清除 Telegram Bot Token");
  });

  els.personaForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const traits = els.personaTraits.value.split(/[,，、\n]/).map((t) => t.trim()).filter(Boolean);
    const data = await api.updatePersona({
      name: els.personaName.value,
      tagline: els.personaTagline.value,
      traits,
      stylePrompt: els.personaStyle.value,
      boundariesNote: els.personaBoundaries.value,
    });
    syncPersonaHeader(data.active);
    await refreshPersonaTab();
    showToast(`已保存人格 v${data.active.version} 并立即生效`);
  });

  els.addLoopForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = els.loopTitleInput.value.trim();
    if (!title) return;
    await api.addOpenLoop(title);
    els.loopTitleInput.value = "";
    await refreshMemoryTab();
  });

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
      await refreshToolsTab();
    } catch (err) {
      showToast(`登记失败：${err.message}`);
    }
  });

  els.createBackupBtn.addEventListener("click", async () => {
    const res = await api.createBackup("manual");
    showToast(`已创建并校验备份：${res.backup.filename}`);
    await refreshDataTab();
  });

  els.refreshAuditBtn.addEventListener("click", () => refreshAuditTab().catch(() => {}));
}

async function init() {
  bindEvents();
  await Promise.all([refreshStatus(), refreshPersonaTab(), refreshSessions(true)]);
  if (state.activeSessionId) await selectSession(state.activeSessionId);

  // Handle Telegram signed deep-link parameters (?view=inbox or ?session=...)
  const params = new URLSearchParams(location.search);
  if (params.get("view") === "inbox") {
    switchPrimaryView("inbox");
  }
  connectWebSocket();
}

init().catch((err) => showToast(`初始化失败：${err.message}`));

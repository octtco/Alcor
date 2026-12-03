function formatTime(iso) {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch {
    return "";
  }
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function renderSessions(container, sessions, activeSessionId, onSelect) {
  container.innerHTML = "";
  for (const s of sessions) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.className = `session-item${s.id === activeSessionId ? " active" : ""}`;
    btn.type = "button";
    btn.addEventListener("click", () => onSelect(s.id));

    const title = document.createElement("span");
    title.className = "session-item-title";
    title.textContent = s.title;

    const meta = document.createElement("span");
    meta.className = "session-item-meta";
    meta.textContent = `${formatTime(s.updatedAt)} · ${s.dataClass}`;

    btn.append(title, meta);
    li.append(btn);
    container.append(li);
  }
}

export function buildFactCardNode(card) {
  const box = document.createElement("div");
  box.className = `fact-card status-${card.status}`;
  box.innerHTML = `
    <div class="fact-card-head">
      <strong>系统事实记录 · ${escapeHtml(card.title)}</strong>
      <span class="badge">${escapeHtml(card.status)}</span>
    </div>
    <div class="fact-card-counts">
      <span>成功: ${card.succeededCount}</span>
      <span>失败: ${card.failedCount}</span>
      <span>待审批/进行中: ${card.pendingCount}</span>
      <span>未知待核实: ${card.unknownCount}</span>
    </div>
  `;

  if (Array.isArray(card.items) && card.items.length > 0) {
    const ul = document.createElement("ul");
    ul.className = "fact-card-items";
    for (const item of card.items) {
      const li = document.createElement("li");
      li.textContent = `${item.label} [${item.status}]${item.detail ? ` — ${item.detail}` : ""}`;
      ul.append(li);
    }
    box.append(ul);
  }

  if (Array.isArray(card.artifacts) && card.artifacts.length > 0) {
    const artRow = document.createElement("div");
    artRow.className = "fact-card-counts";
    artRow.textContent = `产物：${card.artifacts.map((a) => a.title).join("、")}`;
    box.append(artRow);
  }

  return box;
}

export function createMessageNode(msg, callbacks = {}) {
  const wrapper = document.createElement("article");
  wrapper.className = `msg ${msg.role}${msg.status === "error" ? " error" : ""}`;
  wrapper.dataset.messageId = msg.id;

  // Deterministic system-rendered fact card ALWAYS sits above Persona text bubble
  if (msg.role === "assistant" && msg.metadata?.factCard) {
    wrapper.append(buildFactCardNode(msg.metadata.factCard));
  }

  // Inline Work Session live card with quick workbench open button
  if (msg.role === "assistant" && msg.metadata?.workSessionCard) {
    const wc = msg.metadata.workSessionCard;
    const inline = document.createElement("div");
    inline.className = "work-inline-card";
    inline.innerHTML = `<div><strong>事务卡片 · ${escapeHtml(wc.title)}</strong> <span class="badge">${escapeHtml(wc.status)}</span></div>`;
    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "small-btn";
    openBtn.textContent = "展开工作台";
    openBtn.addEventListener("click", () => callbacks.onOpenWork?.(wc.workSessionId));
    inline.append(openBtn);
    wrapper.append(inline);
  }

  const bubble = document.createElement("div");
  bubble.className = "msg-bubble";
  bubble.textContent = msg.content || (msg.status === "streaming" ? "…" : "");

  const meta = document.createElement("div");
  meta.className = "msg-meta";
  const time = document.createElement("span");
  time.textContent = formatTime(msg.createdAt);
  meta.append(time);

  if (msg.dataClass && msg.dataClass !== "personal") {
    const dcBadge = document.createElement("span");
    dcBadge.className = "badge";
    dcBadge.textContent = msg.dataClass;
    meta.append(dcBadge);
  }
  if (msg.status === "streaming") {
    const st = document.createElement("span");
    st.className = "badge";
    st.textContent = "生成中…";
    meta.append(st);
  } else if (msg.status === "interrupted") {
    const st = document.createElement("span");
    st.className = "badge interrupted";
    st.textContent = "已中断";
    meta.append(st);
  } else if (msg.status === "error") {
    const st = document.createElement("span");
    st.className = "badge error";
    st.textContent = "错误";
    meta.append(st);
  }
  if (msg.role === "assistant" && msg.metadata?.isMock) {
    const mockTag = document.createElement("span");
    mockTag.className = "badge";
    mockTag.textContent = "Mock";
    meta.append(mockTag);
  }

  wrapper.append(bubble, meta);
  return wrapper;
}

export function renderMessages(container, messages, callbacks) {
  container.innerHTML = "";
  if (messages.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-card";
    empty.innerHTML =
      "<strong>开始一段新对话</strong><p>你可以直接聊天、让我记待办/写工作区文件、发起后台复杂事务，或在右上角调整人格与权限。</p>";
    container.append(empty);
    return;
  }
  for (const msg of messages) {
    container.append(createMessageNode(msg, callbacks));
  }
  container.scrollTop = container.scrollHeight;
}

export function renderTasksList(container, workSessions, selectedId, onSelect) {
  container.innerHTML = "";
  if (!workSessions.length) {
    container.innerHTML = `<div class="empty-card"><strong>暂无后台事务</strong><p>可在上方发起一项独立事务，或在对话中让助理为你拆解调研与产出任务。</p></div>`;
    return;
  }
  for (const ws of workSessions) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = `version-item session-item${ws.id === selectedId ? " active" : ""}`;
    card.addEventListener("click", () => onSelect(ws.id));
    card.innerHTML = `
      <div class="version-item-head" style="width:100%;">
        <strong>${escapeHtml(ws.title)}</strong>
        <span class="badge">${escapeHtml(ws.status)}</span>
      </div>
      <div class="version-item-sub">rev ${ws.revision} · ${escapeHtml(ws.dataClass)} · ${formatTime(ws.updatedAt)}</div>
    `;
    container.append(card);
  }
}

export function renderWorkWorkbench(container, detail, onControl) {
  container.innerHTML = "";
  const { session, spec, artifacts, factCard } = detail;

  const header = document.createElement("div");
  header.className = "version-item";
  header.innerHTML = `
    <div class="version-item-head">
      <strong>${escapeHtml(session.title)}</strong>
      <span class="badge">${escapeHtml(session.status)}</span>
    </div>
    <div class="version-item-sub">目标：${escapeHtml(spec.goal || "—")}</div>
  `;

  const ctrlRow = document.createElement("div");
  ctrlRow.className = "version-actions";
  if (session.status === "active") {
    const pauseBtn = makeBtn("暂停", "small-btn", () => onControl(session.id, "pause"));
    const cancelBtn = makeBtn("取消", "danger-btn", () => onControl(session.id, "cancel"));
    ctrlRow.append(pauseBtn, cancelBtn);
  } else if (session.status === "paused") {
    const resumeBtn = makeBtn("恢复执行", "primary-btn", () => onControl(session.id, "resume"));
    const cancelBtn = makeBtn("取消", "danger-btn", () => onControl(session.id, "cancel"));
    ctrlRow.append(resumeBtn, cancelBtn);
  }
  header.append(ctrlRow);

  // Deterministic update-requirement input (takes effect at next safe boundary)
  if (session.status === "active" || session.status === "paused") {
    const updForm = document.createElement("form");
    updForm.className = "inline-add-row";
    updForm.style.marginTop = "8px";
    const input = document.createElement("input");
    input.placeholder = "补充要求（在下一安全边界生效）…";
    const btn = document.createElement("button");
    btn.type = "submit";
    btn.className = "small-btn";
    btn.textContent = "补充要求";
    updForm.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!input.value.trim()) return;
      onControl(session.id, "update", input.value.trim());
      input.value = "";
    });
    updForm.append(input, btn);
    header.append(updForm);
  }

  container.append(header);
  if (factCard) container.append(buildFactCardNode(factCard));

  const artSection = document.createElement("div");
  artSection.innerHTML = `<h4 style="margin:6px 0;">版本化产物 (${artifacts.length})</h4>`;
  if (!artifacts.length) {
    artSection.innerHTML += `<div class="empty-card"><p>尚无归档产物。</p></div>`;
  } else {
    for (const art of artifacts) {
      const card = document.createElement("div");
      card.className = "version-item";
      card.style.marginBottom = "8px";
      card.innerHTML = `
        <div class="version-item-head">
          <strong>${escapeHtml(art.title)} (v${art.version})</strong>
          <span class="badge">${escapeHtml(art.kind)}</span>
        </div>
        <pre class="artifact-pre">${escapeHtml(art.content)}</pre>
      `;
      artSection.append(card);
    }
  }
  container.append(artSection);
}

export function renderInboxList(container, approvals, onApprove, onReject, onResolveUnknown) {
  container.innerHTML = "";
  if (!approvals.length) {
    container.innerHTML = `
      <div class="empty-card">
        <strong>当前没有待拍板事项</strong>
        <p>常规操作已通过隔离、可逆化与范围授权免审批完成；仅高危单次审批或无法自动核实的外部结果会出现在这里。</p>
      </div>
    `;
    return;
  }

  for (const apr of approvals) {
    const card = document.createElement("div");
    card.className = "version-item";
    card.innerHTML = `
      <div class="version-item-head">
        <strong>${escapeHtml(apr.title)}</strong>
        <span class="badge">${apr.kind === "unknown_side_effect" ? "未知结果待核实" : "单次审批"}</span>
      </div>
      <div class="version-item-sub">${escapeHtml(apr.summary)}</div>
    `;

    if (apr.details?.nonSandboxWarning) {
      const warn = document.createElement("div");
      warn.className = "warning-box";
      warn.textContent = String(apr.details.nonSandboxWarning);
      card.append(warn);
    }

    const argsPre = document.createElement("pre");
    argsPre.className = "artifact-pre";
    argsPre.textContent = JSON.stringify(apr.details?.args ?? apr.details, null, 2);
    card.append(argsPre);

    const actions = document.createElement("div");
    actions.className = "version-actions";
    if (apr.kind === "unknown_side_effect") {
      actions.append(
        makeBtn("确认外部已生效", "primary-btn", () => onResolveUnknown(apr.id, "completed")),
        makeBtn("确认未生效", "danger-btn", () => onResolveUnknown(apr.id, "failed"))
      );
    } else {
      actions.append(
        makeBtn("批准执行（严格绑定此参数）", "primary-btn", () => onApprove(apr.id)),
        makeBtn("拒绝", "danger-btn", () => onReject(apr.id))
      );
    }
    card.append(actions);
    container.append(card);
  }
}

export function renderPersonaVersions(container, versions, onRollback) {
  container.innerHTML = "";
  for (const v of versions) {
    const item = document.createElement("div");
    item.className = "version-item";
    item.innerHTML = `
      <div class="version-item-head">
        <strong>v${v.version} · ${escapeHtml(v.name)}</strong>
        ${v.isActive ? '<span class="badge">当前生效</span>' : ""}
      </div>
      <div class="version-item-sub">${escapeHtml(v.tagline || v.stylePrompt.slice(0, 70))}</div>
    `;
    if (!v.isActive) {
      const actions = document.createElement("div");
      actions.className = "version-actions";
      actions.append(makeBtn(`回滚到 v${v.version}`, "small-btn", () => onRollback(v.version)));
      item.append(actions);
    }
    container.append(item);
  }
}

export function renderOpenLoops(container, loops, onUpdate) {
  container.innerHTML = "";
  const open = loops.filter((l) => l.status === "open");
  if (!open.length) {
    container.innerHTML = `<div class="version-item-sub">当前没有未闭环事项。</div>`;
    return;
  }
  for (const loop of open) {
    const item = document.createElement("div");
    item.className = "version-item";
    item.innerHTML = `
      <div class="version-item-head">
        <strong>${escapeHtml(loop.title)}</strong>
        <span class="badge">${escapeHtml(loop.confirmation)}</span>
      </div>
    `;
    const actions = document.createElement("div");
    actions.className = "version-actions";
    actions.append(
      makeBtn("完成", "small-btn", () => onUpdate(loop.id, "done")),
      makeBtn("忽略", "small-btn", () => onUpdate(loop.id, "dismissed"))
    );
    item.append(actions);
    container.append(item);
  }
}

export function renderMemories(container, memories, onCorrect, onPurge) {
  container.innerHTML = "";
  if (!memories.length) {
    container.innerHTML = `<div class="version-item-sub">尚无长期记忆或执行经验（task_lesson）。</div>`;
    return;
  }
  for (const m of memories) {
    const item = document.createElement("div");
    item.className = "version-item";
    item.innerHTML = `
      <div class="version-item-head">
        <strong>${escapeHtml(m.kind)}</strong>
        <span class="badge">${escapeHtml(m.confirmation)} · ${escapeHtml(m.dataClass)}</span>
      </div>
      <div class="version-item-sub">${escapeHtml(m.content)}</div>
    `;
    const actions = document.createElement("div");
    actions.className = "version-actions";
    actions.append(
      makeBtn("纠错（防复生）", "small-btn", () => onCorrect(m)),
      makeBtn("隐私彻底清除", "danger-btn", () => onPurge(m.id))
    );
    item.append(actions);
    container.append(item);
  }
}

export function renderMcpServers(container, servers, onEnable, onDisable) {
  container.innerHTML = "";
  if (!servers.length) {
    container.innerHTML = `<div class="version-item-sub">暂未登记本地 MCP Server。</div>`;
    return;
  }
  for (const s of servers) {
    const item = document.createElement("div");
    item.className = "version-item";
    item.innerHTML = `
      <div class="version-item-head">
        <strong>${escapeHtml(s.name)}</strong>
        <span class="badge">${s.enabled ? (s.connected ? "已连接" : "已启用") : "已禁用"}</span>
      </div>
      <div class="version-item-sub">${escapeHtml(s.command)} ${escapeHtml(s.args.join(" "))}<br/>${escapeHtml(s.hostPermissionsNote)}</div>
    `;
    const actions = document.createElement("div");
    actions.className = "version-actions";
    if (s.enabled) {
      actions.append(makeBtn("禁用", "small-btn", () => onDisable(s.id)));
    } else {
      actions.append(makeBtn("确认风险并启用", "small-btn", () => onEnable(s.id)));
    }
    item.append(actions);
    container.append(item);
  }
}

export function renderToolsPolicy(container, tools, onUpdatePolicy) {
  container.innerHTML = "";
  for (const t of tools) {
    const item = document.createElement("div");
    item.className = "version-item";
    item.innerHTML = `
      <div class="version-item-head">
        <strong>${escapeHtml(t.name)}</strong>
        <span class="badge">${t.enabled ? escapeHtml(t.effectiveMode) : "已关闭"}</span>
      </div>
      <div class="version-item-sub">${escapeHtml(t.description)}</div>
    `;
    const actions = document.createElement("div");
    actions.className = "version-actions";
    if (t.enabled) {
      actions.append(makeBtn("禁用", "small-btn", () => onUpdatePolicy(t.name, "deny", false)));
    } else {
      const safeMode = t.forbidAutoAllow ? "single_approval" : t.defaultPermission;
      actions.append(makeBtn(`启用 (${safeMode})`, "small-btn", () => onUpdatePolicy(t.name, safeMode, true)));
    }
    item.append(actions);
    container.append(item);
  }
}

export function renderRoutines(container, routines, onToggle, onRunNow) {
  container.innerHTML = "";
  for (const r of routines) {
    const item = document.createElement("div");
    item.className = "version-item";
    item.innerHTML = `
      <div class="version-item-head">
        <strong>${escapeHtml(r.name)}</strong>
        <span class="badge">${r.enabled ? "开启" : "关闭"}</span>
      </div>
      <div class="version-item-sub">类别: ${escapeHtml(r.category)} · 周期: ${escapeHtml(r.scheduleValue)}</div>
    `;
    const actions = document.createElement("div");
    actions.className = "version-actions";
    actions.append(
      makeBtn(r.enabled ? "关闭" : "开启", "small-btn", () => onToggle(r.id, !r.enabled)),
      makeBtn("立即运行一次", "small-btn", () => onRunNow(r.id))
    );
    item.append(actions);
    container.append(item);
  }
}

export function renderBudget(container, budget, provider, telegramEnabled) {
  const spent = (budget.settledUsd + budget.reservedUsd).toFixed(4);
  container.innerHTML = `
    <div class="version-item-head">
      <strong>今日额度 (${escapeHtml(budget.dayUtc)})</strong>
      <span>$${spent} / $${budget.dailyLimitUsd.toFixed(2)}</span>
    </div>
    <div class="version-item-sub" style="margin-top:6px;">
      剩余：$${budget.remainingUsd.toFixed(4)}（单轮上限 $${budget.turnLimitUsd.toFixed(2)}）<br />
      Token 累计：输入 ${budget.totalInputTokens}（缓存 ${budget.totalCachedTokens}） · 输出 ${budget.totalOutputTokens}<br />
      模型：${escapeHtml(provider.name)} / ${escapeHtml(provider.model)}${provider.isMock ? "（Mock 模式）" : ""}<br />
      Telegram 随身入口：${telegramEnabled ? "已连接（Mac 在线期间可用）" : "未配置 TELEGRAM_BOT_TOKEN"}
    </div>
  `;
}

export function renderBackups(container, backups, onVerify, onRestore) {
  container.innerHTML = "";
  if (!backups.length) {
    container.innerHTML = `<div class="version-item-sub">尚无本地备份，点击「立即备份」生成首个一致性快照。</div>`;
    return;
  }
  for (const b of backups) {
    const item = document.createElement("div");
    item.className = "version-item";
    item.innerHTML = `
      <div class="version-item-head">
        <strong>${escapeHtml(b.filename)}</strong>
        <span class="badge">${escapeHtml(b.reason)}</span>
      </div>
      <div class="version-item-sub">${formatBytes(b.sizeBytes)} · ${new Date(b.createdAt).toLocaleString("zh-CN")}</div>
    `;
    const actions = document.createElement("div");
    actions.className = "version-actions";
    actions.append(
      makeBtn("完整性校验", "small-btn", () => onVerify(b.filename)),
      makeBtn("安全恢复", "small-btn", () => onRestore(b.filename))
    );
    item.append(actions);
    container.append(item);
  }
}

export function renderAuditAndGaps(gapsContainer, auditContainer, gaps, events) {
  gapsContainer.innerHTML = "";
  if (gaps.length > 0) {
    for (const g of gaps) {
      const div = document.createElement("div");
      div.className = "version-item";
      div.innerHTML = `<strong>能力缺口：${escapeHtml(g.summary)}</strong><div class="version-item-sub">${escapeHtml(g.rootCause || "")}</div>`;
      gapsContainer.append(div);
    }
  }
  auditContainer.innerHTML = "";
  for (const ev of events) {
    const div = document.createElement("div");
    div.className = "audit-item";
    div.innerHTML = `
      <strong>${escapeHtml(ev.eventType)}</strong>
      <span class="badge" style="margin-left:6px;">${escapeHtml(ev.actor)}</span>
      <span style="float:right;color:var(--text-muted);">${formatTime(ev.createdAt)}</span>
      <code>${escapeHtml(JSON.stringify(ev.payload))}</code>
    `;
    auditContainer.append(div);
  }
}

function makeBtn(label, className, onClick) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = className;
  btn.textContent = label;
  btn.addEventListener("click", onClick);
  return btn;
}

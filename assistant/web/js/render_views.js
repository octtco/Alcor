import { escapeHtml, renderDiffHtml, renderMarkdownHtml } from "./markdown.js";

export function formatTime(iso) {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    return d.toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export function formatShortTime(iso) {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return "";
  }
}

export function makeBtn(label, className, onClick, title = "") {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = className;
  btn.textContent = label;
  if (title) btn.title = title;
  btn.addEventListener("click", onClick);
  return btn;
}

export function buildFactCardNode(card) {
  const details = document.createElement("details");
  details.className = `fact-chip status-${escapeHtml(card.status || "info")}`;

  const itemCount = Array.isArray(card.items) ? card.items.length : 0;
  const failed = Number(card.failedCount ?? 0);
  const metaText = failed > 0
    ? `${failed} 项异常`
    : itemCount > 0
      ? `${itemCount} 项状态`
      : card.status === "completed" ? "已完成" : String(card.status || "已记录");

  const summary = document.createElement("summary");
  summary.className = "fact-chip-summary";
  summary.innerHTML = `
    <span class="fact-status-dot"></span>
    <span class="fact-chip-title">${escapeHtml(card.title || "执行摘要")}</span>
    <span class="fact-chip-meta">${escapeHtml(metaText)}</span>
    <span class="fact-chip-chevron">▾</span>
  `;

  const body = document.createElement("div");
  body.className = "fact-chip-body";
  body.innerHTML = `
    <div class="fact-card-counts">
      <span>成功 ${Number(card.succeededCount ?? 0)}</span>
      <span>失败 ${failed}</span>
      <span>待批 ${Number(card.pendingCount ?? 0)}</span>
      ${Number(card.unknownCount ?? 0) > 0 ? `<span>待核 ${Number(card.unknownCount)}</span>` : ""}
    </div>
  `;

  if (itemCount > 0) {
    const ul = document.createElement("ul");
    ul.className = "fact-card-items";
    for (const item of card.items) {
      const li = document.createElement("li");
      li.textContent = `${item.label} [${item.status}]${item.detail ? ` — ${item.detail}` : ""}`;
      ul.append(li);
    }
    body.append(ul);
  }

  if (Array.isArray(card.artifacts) && card.artifacts.length > 0) {
    const artRow = document.createElement("div");
    artRow.className = "fact-card-counts";
    artRow.textContent = `归档产物：${card.artifacts.map((a) => a.title).join("、")}`;
    body.append(artRow);
  }

  details.append(summary, body);
  return details;
}

/**
 * Renders Continuous Main Chat threads + Side Chats list in the left Chat rail.
 */
export function renderChatRail(
  sessionsContainer,
  sideChatsContainer,
  sessions,
  sideChats,
  activeSessionId,
  activeSideChatSessionId,
  callbacks
) {
  sessionsContainer.innerHTML = "";
  const primaryId = callbacks.primarySessionId;
  const sorted = [...sessions].sort((a, b) => {
    if (a.id === primaryId) return -1;
    if (b.id === primaryId) return 1;
    return String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
  });

  const sideSessionIds = new Set((sideChats || []).map((sc) => sc.sessionId));
  const mainThreads = sorted.filter((s) => !sideSessionIds.has(s.id));

  for (const s of mainThreads) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    const isPrimary = s.id === primaryId;
    btn.className = `session-item${s.id === activeSessionId ? " active" : ""}${isPrimary ? " primary-stream" : ""}`;
    btn.addEventListener("click", () => callbacks.onSelectSession(s.id));

    const titleRow = document.createElement("div");
    titleRow.className = "session-item-head";
    const title = document.createElement("span");
    title.className = "session-item-title";
    title.textContent = isPrimary ? (s.title || "日常对话") : s.title;
    titleRow.append(title);
    if (s.dataClass === "restricted") {
      const lock = document.createElement("span");
      lock.className = "badge amber";
      lock.textContent = "受限";
      titleRow.append(lock);
    }

    const meta = document.createElement("span");
    meta.className = "session-item-meta";
    meta.textContent = isPrimary ? "连续主线" : formatTime(s.updatedAt);

    btn.append(titleRow, meta);
    li.append(btn);
    sessionsContainer.append(li);
  }

  sideChatsContainer.innerHTML = "";
  if (!sideChats || sideChats.length === 0) {
    sideChatsContainer.innerHTML = `<li class="rail-empty">可在任意消息下点「拉支线」展开局部深聊</li>`;
    return;
  }

  for (const sc of sideChats) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `session-item side-chat-item${sc.sessionId === activeSideChatSessionId ? " active" : ""}`;
    btn.addEventListener("click", () => callbacks.onOpenSideChat(sc));

    const head = document.createElement("div");
    head.className = "session-item-head";
    const title = document.createElement("span");
    title.className = "session-item-title";
    title.textContent = `⑂ ${sc.topic}`;
    const badge = document.createElement("span");
    badge.className = `badge ${sc.status === "distilled" ? "sage" : "subtle"}`;
    badge.textContent = sc.status === "distilled" ? "已沉淀" : "进行中";
    head.append(title, badge);

    const meta = document.createElement("span");
    meta.className = "session-item-meta";
    meta.textContent = sc.distilledSummary
      ? `结论：${sc.distilledSummary.slice(0, 36)}`
      : formatTime(sc.updatedAt);

    btn.append(head, meta);
    li.append(btn);
    sideChatsContainer.append(li);
  }
}

export function createMessageNode(msg, callbacks = {}) {
  const wrapper = document.createElement("article");
  const isProactive = Boolean(msg.metadata?.proactive);
  const isDistilled = Boolean(
    msg.metadata?.sideChatDistillation || msg.metadata?.sideChatId || msg.metadata?.distilledFromSideChat
  );
  wrapper.className = `msg ${msg.role}${msg.status === "error" ? " error" : ""}${isProactive ? " proactive" : ""}${isDistilled ? " distilled-note" : ""}`;
  wrapper.dataset.messageId = msg.id;

  if (msg.role === "assistant" && msg.metadata?.factCard) {
    wrapper.append(buildFactCardNode(msg.metadata.factCard));
  }

  if (msg.role === "assistant" && msg.metadata?.workSessionCard) {
    const wc = msg.metadata.workSessionCard;
    const inline = document.createElement("div");
    inline.className = "work-inline-card";
    const isCoding = wc.profile === "coding";
    inline.innerHTML = `
      <div class="work-inline-info">
        <strong>${isCoding ? "⌘ Coding 会话" : "▣ 后台事务"} · ${escapeHtml(wc.title)}</strong>
        <span class="badge">${escapeHtml(wc.status)}</span>
      </div>
    `;
    inline.append(
      makeBtn("打开工作台", "small-btn", () => callbacks.onOpenWork?.(wc.workSessionId, wc.spaceId))
    );
    wrapper.append(inline);
  }

  const bubble = document.createElement("div");
  bubble.className = "msg-bubble md-body";
  const rawText = msg.content || (msg.status === "streaming" ? "正在思考…" : "");
  if (msg.role === "assistant") {
    bubble.innerHTML = renderMarkdownHtml(rawText) || escapeHtml(rawText);
  } else {
    bubble.innerHTML = renderMarkdownHtml(rawText) || `<p class="md-p">${escapeHtml(rawText)}</p>`;
  }

  const meta = document.createElement("div");
  meta.className = "msg-meta";

  const time = document.createElement("span");
  time.textContent = formatShortTime(msg.createdAt);
  meta.append(time);

  if (isProactive) {
    const tag = document.createElement("span");
    tag.className = "badge sage";
    tag.textContent = "主动关怀/进展";
    meta.append(tag);
  }

  if (isDistilled) {
    const scTag = document.createElement("span");
    scTag.className = "badge terracotta";
    scTag.textContent = "⑂ 支线沉淀";
    meta.append(scTag);
  }

  if (msg.dataClass && msg.dataClass !== "personal") {
    const dcBadge = document.createElement("span");
    dcBadge.className = `badge ${msg.dataClass === "restricted" ? "amber" : "subtle"}`;
    dcBadge.textContent = msg.dataClass;
    meta.append(dcBadge);
  }

  if (msg.status === "streaming") {
    const st = document.createElement("span");
    st.className = "badge terracotta";
    st.textContent = "生成中…";
    meta.append(st);
  } else if (msg.status === "interrupted") {
    const st = document.createElement("span");
    st.className = "badge amber";
    st.textContent = "已中断";
    meta.append(st);
  } else if (msg.status === "error") {
    const st = document.createElement("span");
    st.className = "badge crimson";
    st.textContent = "异常";
    meta.append(st);
  }

  if (msg.role === "assistant" && msg.metadata?.isMock) {
    const mockTag = document.createElement("span");
    mockTag.className = "badge subtle";
    mockTag.textContent = "Mock";
    meta.append(mockTag);
  }

  if (callbacks.allowBranch && msg.status === "committed") {
    const branchBtn = makeBtn(
      "拉支线",
      "msg-action-link",
      () => callbacks.onBranchFromMessage?.(msg),
      "围绕这条消息开启独立 Side Chat 深聊"
    );
    meta.append(branchBtn);
  }

  wrapper.append(bubble, meta);
  return wrapper;
}

function timeGreeting() {
  const h = new Date().getHours();
  if (h < 6) return "夜深了，有什么在想的吗？";
  if (h < 12) return "早上好，今天想聊点什么？";
  if (h < 18) return "下午好，随时可以继续。";
  return "晚上好，今天过得怎么样？";
}

function buildWelcomeHeroNode() {
  const hero = document.createElement("div");
  hero.className = "chat-welcome-hero";
  hero.innerHTML = `
    <div class="hero-orb-wrap">
      <span class="avatar-aura"></span>
      <svg class="mascot-svg" viewBox="0 0 64 64" aria-hidden="true">
        <defs>
          <radialGradient id="xiHeroOrb" cx="32%" cy="24%" r="74%">
            <stop offset="0%" stop-color="#e0e7ff"/>
            <stop offset="32%" stop-color="#818cf8"/>
            <stop offset="72%" stop-color="#4338ca"/>
            <stop offset="100%" stop-color="#1e1b4b"/>
          </radialGradient>
          <radialGradient id="xiHeroSpec" cx="35%" cy="22%" r="38%">
            <stop offset="0%" stop-color="rgba(255,255,255,0.85)"/>
            <stop offset="100%" stop-color="rgba(255,255,255,0)"/>
          </radialGradient>
        </defs>
        <circle cx="32" cy="32" r="27" fill="url(#xiHeroOrb)"/>
        <ellipse cx="26" cy="19" rx="14" ry="9" fill="url(#xiHeroSpec)" transform="rotate(-18 26 19)"/>
        <g class="mascot-face">
          <ellipse class="mascot-eye" cx="23.5" cy="33" rx="3.1" ry="4.2" fill="#ffffff"/>
          <ellipse class="mascot-eye" cx="40.5" cy="33" rx="3.1" ry="4.2" fill="#ffffff"/>
          <circle cx="24.6" cy="31.3" r="1.1" fill="#c7d2fe"/>
          <circle cx="41.6" cy="31.3" r="1.1" fill="#c7d2fe"/>
        </g>
      </svg>
    </div>
    <div class="hero-copy">
      <h3>${escapeHtml(timeGreeting())}</h3>
      <p>聊想法、看代码，或者丢给我一个长期课题，随时都可以从任意一句拉出支线。</p>
    </div>
  `;
  return hero;
}

export function renderMessages(container, messages, callbacks = {}) {
  container.innerHTML = "";
  if (callbacks.showWelcomeHero) {
    container.append(buildWelcomeHeroNode());
  }
  if (!messages || messages.length === 0) {
    if (!callbacks.showWelcomeHero) {
      const empty = document.createElement("div");
      empty.className = "empty-card editorial-empty";
      empty.innerHTML = `
        <div class="empty-kicker">SIDE CHAT</div>
        <strong>这里还没有消息</strong>
        <p>直接在下方发一句，展开这段独立讨论。</p>
      `;
      container.append(empty);
    }
    return;
  }
  for (const msg of messages) {
    container.append(createMessageNode(msg, callbacks));
  }
  container.scrollTop = container.scrollHeight;
}

/**
 * Renders the Moments Feed ("她的动态") with genuine origin provenance & wake trace status.
 */
const CATEGORY_LABELS = {
  thought: "随想",
  reading: "阅读札记",
  care: "轻关怀",
  follow_up: "事项跟进",
  observation: "观察",
};

export function renderMomentsFeed(container, wakeBannerEl, moments, latestWakeTrace, callbacks) {
  if (wakeBannerEl) {
    if (latestWakeTrace) {
      wakeBannerEl.className = "wake-trace-strip";
      wakeBannerEl.innerHTML = `
        <span><strong>最近一次唤醒留痕：</strong><code>${escapeHtml(latestWakeTrace.wakeKind)}</code> → <span class="badge ${latestWakeTrace.decision === "silent" ? "subtle" : "sage"}">${escapeHtml(latestWakeTrace.decision)}</span></span>
        <span class="muted-inline">原因：${escapeHtml(latestWakeTrace.reason || "—")} · 退避阶数 ${Number(latestWakeTrace.backoffLevel ?? 0)} · 成本 $${Number(latestWakeTrace.costUsd ?? 0).toFixed(5)} · ${formatTime(latestWakeTrace.createdAt)}</span>
      `;
    } else {
      wakeBannerEl.className = "wake-trace-strip";
      wakeBannerEl.innerHTML = `<span class="muted-inline">尚未触发后台唤醒（支持「静默也是诚实留痕」：无真实灵感或无状态增量时绝不硬凑动态）。</span>`;
    }
  }

  container.innerHTML = "";
  if (!moments || moments.length === 0) {
    container.innerHTML = `
      <div class="empty-card editorial-empty">
        <div class="empty-kicker">HER MOMENTS · 她的动态</div>
        <strong>此刻安安静静，还没有新的随想落笔</strong>
        <p>动态严守两条纪律：① 必须带真实经验溯源引用（<code>originRefs</code>），② 严禁伪造看雨、喝咖啡等人类肉身感官体验。你可以点击上方「✦ 自由唤醒思考」或「↻ 检查事件增量」观察她的自主决策与留痕。</p>
      </div>
    `;
    return;
  }

  for (const m of moments) {
    const card = document.createElement("article");
    card.className = "moment-card";
    const catLabel = CATEGORY_LABELS[m.category] || m.category;
    const refsHtml = (m.originRefs || [])
      .map((r) => `<code class="origin-pill" title="真实溯源 ID">${escapeHtml(r)}</code>`)
      .join("");

    card.innerHTML = `
      <div class="moment-head">
        <div class="moment-tags">
          <span class="badge terracotta">${escapeHtml(catLabel)}</span>
          ${m.linkedSpaceId ? `<span class="badge sage">已关联 Space</span>` : ""}
          ${m.linkedSideChatId ? `<span class="badge subtle">已开支线</span>` : ""}
        </div>
        <time class="moment-time">${formatTime(m.createdAt)}</time>
      </div>
      <h3 class="moment-title">${escapeHtml(m.title)}</h3>
      <div class="moment-body md-body">${renderMarkdownHtml(m.content)}</div>
      <div class="moment-provenance">
        <span class="muted-inline">经验溯源：</span>${refsHtml || '<span class="muted-inline">无</span>'}
      </div>
    `;

    const actions = document.createElement("div");
    actions.className = "moment-actions";

    const resonateBtn = makeBtn(
      m.reaction === "resonated" ? "♥ 已共鸣" : "♡ 有共鸣",
      `small-btn${m.reaction === "resonated" ? " active-reaction" : ""}`,
      () => callbacks.onReact(m.id, "resonated")
    );
    const indiffBtn = makeBtn(
      m.reaction === "indifferent" ? "◌ 已标无感" : "◌ 无感",
      `ghost-btn small${m.reaction === "indifferent" ? " active-muted" : ""}`,
      () => callbacks.onReact(m.id, "indifferent")
    );
    const sideBtn = makeBtn("⑂ 拉支线聊聊", "small-btn", () => callbacks.onSideChat(m));
    const spaceBtn = makeBtn("▣ 转入 Space", "small-btn", () => callbacks.onToSpace(m));

    actions.append(resonateBtn, indiffBtn, sideBtn, spaceBtn);
    card.append(actions);
    container.append(card);
  }
}

/**
 * Renders Spaces list & standalone Work Sessions list on the left column of Spaces view.
 */
export function renderSpacesRail(
  spacesContainer,
  standaloneWorkContainer,
  spaces,
  allWorkSessions,
  selectedSpaceId,
  selectedWorkId,
  activeOwnerTab,
  callbacks
) {
  spacesContainer.innerHTML = "";
  const isAgentStudy = activeOwnerTab === "agent";
  if (!spaces || spaces.length === 0) {
    spacesContainer.innerHTML = isAgentStudy
      ? `<div class="rail-empty">她的书房暂时还没有立项课题。触发一次「✦ 自主探索」或在右上角新建一个兴趣课题，观察她跨多次唤醒持续深挖的轨迹（不限兴趣总数，支持 Active / Dormant 自然切换）。</div>`
      : `<div class="rail-empty">尚无长期工程空间。在上方创建研究课题或绑定本地代码仓库（主对话可直接只读查看与 Grep）。</div>`;
  } else {
    for (const sp of spaces) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `space-rail-card${sp.id === selectedSpaceId ? " active" : ""}`;
      btn.addEventListener("click", () => callbacks.onSelectSpace(sp.id));
      const doneCount = (sp.checklist || []).filter((c) => c.done).length;
      const totalCount = (sp.checklist || []).length;
      const statusCls = sp.status === "active" ? "sage" : sp.status === "dormant" ? "amber" : "subtle";
      btn.innerHTML = `
        <div class="version-item-head">
          <strong>${escapeHtml(sp.icon || (isAgentStudy ? "✦" : "▣"))} ${escapeHtml(sp.title)}</strong>
          <span class="badge ${statusCls}">${escapeHtml(sp.status)}</span>
        </div>
        ${sp.subtitle ? `<div class="version-item-sub">${escapeHtml(sp.subtitle)}</div>` : ""}
        <div class="space-rail-meta">
          <span>rev ${sp.revision}</span>
          ${totalCount ? `<span>线索 ${doneCount}/${totalCount}</span>` : ""}
          ${sp.boundRepoPath ? `<span title="${escapeHtml(sp.boundRepoPath)}">⌘ ${sp.accessMode === "read_only" ? "只读仓库" : "读写仓库"}${sp.allowTestNetwork ? "·联网" : ""}</span>` : ""}
        </div>
      `;
      spacesContainer.append(btn);
    }
  }

  standaloneWorkContainer.innerHTML = "";
  if (!allWorkSessions || allWorkSessions.length === 0) {
    standaloneWorkContainer.innerHTML = `<div class="rail-empty">暂无后台 Work / Coding 会话。</div>`;
    return;
  }

  for (const ws of allWorkSessions) {
    let profile = "general";
    try {
      profile = JSON.parse(ws.taskSpecJson || "{}").profile || "general";
    } catch {
      profile = "general";
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `space-rail-card compact${ws.id === selectedWorkId ? " active" : ""}`;
    btn.addEventListener("click", () => callbacks.onSelectWork(ws.id));
    btn.innerHTML = `
      <div class="version-item-head">
        <strong>${profile === "coding" ? "⌘" : "▣"} ${escapeHtml(ws.title)}</strong>
        <span class="badge">${escapeHtml(ws.status)}</span>
      </div>
      <div class="space-rail-meta">
        <span>${profile === "coding" ? "Coding Worker" : "General Work"}</span>
        <span>${formatTime(ws.updatedAt)}</span>
      </div>
    `;
    standaloneWorkContainer.append(btn);
  }
}

/**
 * Renders the Rich Space Structured Canvas + aggregated Work/Coding sessions, Artifacts & Side Chats.
 */
export function renderSpaceCanvas(container, detail, selectedWorkDetail, callbacks) {
  container.innerHTML = "";
  if (!detail && !selectedWorkDetail) {
    container.innerHTML = `
      <div class="empty-card editorial-empty">
        <div class="empty-kicker">SPACES & UNIFIED WORKER · 空间与工程画布</div>
        <strong>选择左侧 Space 画布，或点开任意 Work / Coding 会话</strong>
        <p>每个 Space 都是一个高信噪比结构化画布：支持绑定独立代码仓库（<code>boundRepoPath</code>）、维护状态指标与核对清单、编辑 Markdown 简报，并一键派发通用调研或带沙箱单测工具链的 <code>Coding Worker</code>。</p>
      </div>
    `;
    return;
  }

  if (detail && detail.space) {
    const { space, workSessions = [], codingSessions = [], artifacts = [], sideChats = [] } = detail;
    const codingIds = new Set(codingSessions.map((c) => c.id));
    const isAgentStudy = space.owner === "agent";

    const header = document.createElement("div");
    header.className = "space-canvas-header";
    header.innerHTML = `
      <div>
        <div class="space-title-row">
          <h2>${escapeHtml(space.icon || (isAgentStudy ? "✦" : "▣"))} ${escapeHtml(space.title)}</h2>
          <span class="badge ${space.status === "active" ? "sage" : space.status === "dormant" ? "amber" : "subtle"}">${escapeHtml(space.status)} · rev ${space.revision}</span>
          ${isAgentStudy ? '<span class="badge terracotta">她的书房 · 非功利探索</span>' : ""}
        </div>
        <p class="space-subtitle">${escapeHtml(space.subtitle || (isAgentStudy ? "跨多次唤醒持续深挖的自主研究与兴趣笔记" : "长期主题与工程协作空间"))}</p>
        ${
          isAgentStudy
            ? ""
            : `<div class="space-repo-bar">
                <span class="muted-inline">绑定仓库：</span>
                <code>${escapeHtml(space.boundRepoPath || "未绑定（仅使用默认工作区）")}</code>
                ${
                  space.boundRepoPath
                    ? ` · <span class="badge subtle">${space.accessMode === "read_only" ? "仅只读参考" : "读写与测试"}</span>
                       · <span class="badge ${space.allowTestNetwork ? "sage" : "subtle"}">${space.allowTestNetwork ? "测试允许联网" : "测试默认断网"}</span>`
                    : ""
                }
              </div>`
        }
      </div>
    `;

    const hdrActions = document.createElement("div");
    hdrActions.className = "version-actions";
    if (isAgentStudy) {
      hdrActions.append(
        makeBtn("⑂ 拉支线聊聊这个兴趣", "primary-btn", () => callbacks.onBranchStudyTopic?.(space)),
        makeBtn(
          space.status === "dormant" ? "唤醒继续深挖 (Active)" : "暂存休眠 (Dormant)",
          "small-btn",
          () => callbacks.onToggleDormant?.(space)
        ),
        makeBtn("转为共创工程空间", "ghost-btn small", () => callbacks.onPromoteStudyToUser?.(space))
      );
    } else {
      hdrActions.append(
        makeBtn("绑定/修改仓库", "small-btn", () => callbacks.onEditRepoPath(space)),
        makeBtn(
          space.accessMode === "read_only" ? "切为读写测试" : "切为仅只读",
          "small-btn",
          () => callbacks.onToggleRepoAccess?.(space)
        ),
        makeBtn(
          space.allowTestNetwork ? "关闭测试联网" : "允许测试联网",
          "small-btn",
          () => callbacks.onToggleRepoNetwork?.(space)
        ),
        makeBtn(
          space.status === "active" ? "暂停归档" : "恢复活跃",
          "ghost-btn small",
          () => callbacks.onToggleSpaceStatus(space)
        )
      );
    }
    header.append(hdrActions);
    container.append(header);

    // Grid: Status Fields + Checklist | Markdown Brief
    const grid = document.createElement("div");
    grid.className = "space-canvas-grid";

    // Left card: Status Fields + Checklist
    const stateCard = document.createElement("div");
    stateCard.className = "canvas-panel";

    const statusEntries = Object.entries(space.statusFields || {});
    const pillsHtml = statusEntries.length
      ? statusEntries
          .map(
            ([k, v]) =>
              `<span class="kv-pill"><strong>${escapeHtml(k)}:</strong> ${escapeHtml(String(v))} <button type="button" class="kv-del" data-kv-key="${escapeHtml(k)}" title="移除字段">×</button></span>`
          )
          .join("")
      : `<span class="muted-inline">暂无状态指标（如阶段、分支、目标指标）</span>`;

    stateCard.innerHTML = `
      <div class="subsection-head">
        <h4>状态面板 (statusFields)</h4>
        <button type="button" class="small-btn" data-action="add-kv">+ 字段</button>
      </div>
      <div class="kv-pills-wrap">${pillsHtml}</div>
      <hr class="hairline" />
      <div class="subsection-head">
        <h4>推进清单 (Checklist)</h4>
      </div>
      <div class="checklist-box"></div>
      <form class="inline-add-row checklist-add-form" style="margin-top:8px;">
        <input type="text" placeholder="新增检查项…" required maxlength="280" />
        <button type="submit" class="small-btn">添加</button>
      </form>
    `;

    stateCard.querySelector('[data-action="add-kv"]').addEventListener("click", () => {
      callbacks.onAddStatusField(space);
    });
    stateCard.querySelectorAll(".kv-del").forEach((btn) => {
      btn.addEventListener("click", () => callbacks.onDeleteStatusField(space, btn.dataset.kvKey));
    });

    const clBox = stateCard.querySelector(".checklist-box");
    const items = Array.isArray(space.checklist) ? space.checklist : [];
    if (items.length === 0) {
      clBox.innerHTML = `<div class="muted-inline">暂无清单项。</div>`;
    } else {
      for (const item of items) {
        const row = document.createElement("label");
        row.className = `checklist-row${item.done ? " done" : ""}`;
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = Boolean(item.done);
        cb.addEventListener("change", () => {
          const next = items.map((x) => (x.id === item.id ? { id: x.id, label: x.label, done: cb.checked } : x));
          callbacks.onSaveChecklist(space.id, next);
        });
        const span = document.createElement("span");
        span.textContent = item.label;
        const del = makeBtn("删除", "ghost-btn tiny", (e) => {
          e.preventDefault();
          const next = items.filter((x) => x.id !== item.id);
          callbacks.onSaveChecklist(space.id, next);
        });
        row.append(cb, span, del);
        clBox.append(row);
      }
    }

    const clForm = stateCard.querySelector(".checklist-add-form");
    clForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const input = clForm.querySelector("input");
      const label = input.value.trim();
      if (!label) return;
      const next = [
        ...items,
        { id: `chk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`, label, done: false },
      ];
      input.value = "";
      callbacks.onSaveChecklist(space.id, next);
    });

    // Right card: Brief Markdown viewer + inline editor
    const briefCard = document.createElement("div");
    briefCard.className = "canvas-panel";
    briefCard.innerHTML = `
      <div class="subsection-head">
        <h4>空间简报与架构备忘 (Markdown)</h4>
        <button type="button" class="small-btn" data-action="toggle-brief-edit">编辑简报</button>
      </div>
      <div class="brief-view md-body">${
        space.briefMarkdown?.trim()
          ? renderMarkdownHtml(space.briefMarkdown)
          : '<p class="muted-inline">尚未撰写空间简报，点击右上角「编辑简报」记录核心目标与约束。</p>'
      }</div>
      <form class="brief-edit-form hidden form-stack">
        <textarea rows="7" maxlength="30000">${escapeHtml(space.briefMarkdown || "")}</textarea>
        <div class="version-actions">
          <button type="submit" class="primary-btn">保存简报</button>
          <button type="button" class="ghost-btn" data-action="cancel-brief">取消</button>
        </div>
      </form>
    `;

    const briefView = briefCard.querySelector(".brief-view");
    const briefForm = briefCard.querySelector(".brief-edit-form");
    briefCard.querySelector('[data-action="toggle-brief-edit"]').addEventListener("click", () => {
      briefView.classList.toggle("hidden");
      briefForm.classList.toggle("hidden");
    });
    briefCard.querySelector('[data-action="cancel-brief"]').addEventListener("click", () => {
      briefForm.classList.add("hidden");
      briefView.classList.remove("hidden");
    });
    briefForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const val = briefForm.querySelector("textarea").value;
      callbacks.onSaveBrief(space.id, val);
    });

    grid.append(stateCard, briefCard);
    container.append(grid);

    // Inline Unified Worker Spawner (General Work vs Coding Session)
    const spawner = document.createElement("form");
    spawner.className = "canvas-panel spawner-bar";
    spawner.innerHTML = `
      <div class="subsection-head">
        <h4>在此空间派发后台执行器（Work / Coding Worker）</h4>
        <span class="muted-inline">Coding 模式自动挂载仓库 Grep、统一补丁与 Seatbelt 单测沙箱</span>
      </div>
      <div class="spawner-inputs">
        <select name="profile" class="slot-select" style="max-width:170px;">
          <option value="general">▣ 通用调研/事务</option>
          <option value="coding" ${space.boundRepoPath ? "selected" : ""}>⌘ Coding 研发会话</option>
        </select>
        <input type="text" name="title" placeholder="任务标题（如：排查检索分词边界并跑单测）" required />
        <input type="text" name="goal" placeholder="具体目标与验收标准…" required />
        <button type="submit" class="primary-btn">派发执行</button>
      </div>
    `;
    spawner.addEventListener("submit", (e) => {
      e.preventDefault();
      const fd = new FormData(spawner);
      callbacks.onSpawnInSpace(space.id, {
        profile: String(fd.get("profile") || "general"),
        title: String(fd.get("title") || "").trim(),
        goal: String(fd.get("goal") || "").trim(),
      });
      spawner.reset();
    });
    container.append(spawner);

    // Aggregated Work/Coding Sessions, Side Chats & Artifacts
    const aggGrid = document.createElement("div");
    aggGrid.className = "space-canvas-grid";

    const sessionsPanel = document.createElement("div");
    sessionsPanel.className = "canvas-panel";
    sessionsPanel.innerHTML = `<h4>空间关联会话 (${workSessions.length}) & 支线 (${sideChats.length})</h4>`;
    if (!workSessions.length && !sideChats.length) {
      sessionsPanel.innerHTML += `<div class="muted-inline">暂未派发后台任务或关联支线。</div>`;
    } else {
      for (const ws of workSessions) {
        const row = document.createElement("div");
        row.className = "mini-row-card";
        const isCoding = codingIds.has(ws.id);
        row.innerHTML = `
          <div>
            <strong>${isCoding ? "⌘" : "▣"} ${escapeHtml(ws.title)}</strong>
            <span class="badge">${escapeHtml(ws.status)}</span>
          </div>
        `;
        row.append(makeBtn("查看工作台", "small-btn", () => callbacks.onSelectWork(ws.id)));
        sessionsPanel.append(row);
      }
      for (const sc of sideChats) {
        const row = document.createElement("div");
        row.className = "mini-row-card";
        row.innerHTML = `
          <div>
            <strong>⑂ ${escapeHtml(sc.topic)}</strong>
            <span class="badge subtle">${escapeHtml(sc.status)}</span>
          </div>
        `;
        row.append(
          makeBtn("打开支线", "small-btn", () =>
            callbacks.onOpenSideChatById(sc.session_id || sc.sessionId, sc.topic, space.id)
          )
        );
        sessionsPanel.append(row);
      }
    }

    const artPanel = document.createElement("div");
    artPanel.className = "canvas-panel";
    artPanel.innerHTML = `<h4>空间沉淀产物 (${artifacts.length})</h4>`;
    if (!artifacts.length) {
      artPanel.innerHTML += `<div class="muted-inline">后台执行归档的报告、方案与补丁说明会自动汇聚于此。</div>`;
    } else {
      for (const art of artifacts) {
        const card = document.createElement("details");
        card.className = "artifact-details";
        card.innerHTML = `
          <summary><strong>${escapeHtml(art.title)}</strong> <span class="badge subtle">${escapeHtml(art.kind)}</span></summary>
          <div class="artifact-body md-body">${renderMarkdownHtml(art.content)}</div>
        `;
        artPanel.append(card);
      }
    }

    aggGrid.append(sessionsPanel, artPanel);
    container.append(aggGrid);
  }

  // Render active Work / Coding Session Workbench below (or standalone if no Space selected)
  if (selectedWorkDetail && selectedWorkDetail.session) {
    const wb = document.createElement("div");
    wb.className = "canvas-panel workbench-panel";
    renderWorkWorkbench(wb, selectedWorkDetail, callbacks.onControlWork);
    container.append(wb);
  }
}

export function renderWorkWorkbench(container, detail, onControl) {
  container.innerHTML = "";
  const { session, spec = {}, artifacts = [], factCard } = detail;
  const isCoding = spec.profile === "coding";

  const header = document.createElement("div");
  header.className = "workbench-head";
  header.innerHTML = `
    <div>
      <div class="version-item-head">
        <h3>${isCoding ? "⌘ Coding 研发工作台" : "▣ 独立后台事务工作台"} · ${escapeHtml(session.title)}</h3>
        <span class="badge ${session.status === "active" ? "terracotta" : "sage"}">${escapeHtml(session.status)}</span>
      </div>
      <div class="version-item-sub">目标：${escapeHtml(spec.goal || "—")} ${
    spec.repoPath ? ` · 仓库：<code>${escapeHtml(spec.repoPath)}</code>` : ""
  }</div>
    </div>
  `;

  const ctrlRow = document.createElement("div");
  ctrlRow.className = "version-actions";
  if (session.status === "active") {
    ctrlRow.append(
      makeBtn("暂停", "small-btn", () => onControl(session.id, "pause")),
      makeBtn("取消", "danger-btn", () => onControl(session.id, "cancel"))
    );
  } else if (session.status === "paused") {
    ctrlRow.append(
      makeBtn("恢复执行", "primary-btn", () => onControl(session.id, "resume")),
      makeBtn("取消", "danger-btn", () => onControl(session.id, "cancel"))
    );
  }
  header.append(ctrlRow);
  container.append(header);

  if (session.status === "active" || session.status === "paused") {
    const updForm = document.createElement("form");
    updForm.className = "inline-add-row";
    updForm.style.margin = "10px 0";
    const input = document.createElement("input");
    input.placeholder = "追加补充要求或收敛边界（在下一安全检查点生效）…";
    const btn = document.createElement("button");
    btn.type = "submit";
    btn.className = "small-btn";
    btn.textContent = "下发要求";
    updForm.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!input.value.trim()) return;
      onControl(session.id, "update", input.value.trim());
      input.value = "";
    });
    updForm.append(input, btn);
    container.append(updForm);
  }

  if (factCard) container.append(buildFactCardNode(factCard));

  if (artifacts.length > 0) {
    const artWrap = document.createElement("div");
    artWrap.style.marginTop = "12px";
    artWrap.innerHTML = `<h4>本会话版本化产物 (${artifacts.length})</h4>`;
    for (const art of artifacts) {
      const item = document.createElement("details");
      item.className = "artifact-details";
      item.open = true;
      item.innerHTML = `
        <summary><strong>${escapeHtml(art.title)} (v${art.version})</strong> <span class="badge subtle">${escapeHtml(art.kind)}</span></summary>
        <div class="artifact-body md-body">${renderMarkdownHtml(art.content)}</div>
      `;
      artWrap.append(item);
    }
    container.append(artWrap);
  }
}

/**
 * Renders Out-of-Band Inbox:
 * - Identity Markdown Proposals (`SOUL.md` / `AGENTS.md`) with Diff & SHA-256 hashes
 * - L3 Code Self-Evolution Promotion Proposals with Diff & Patch Hash
 * - Sentinel Single-Approval Tools & Unknown External Side Effects
 */
export function renderInboxList(container, approvals, pendingIdentityByApprovalId, callbacks) {
  container.innerHTML = "";
  if (!approvals || approvals.length === 0) {
    container.innerHTML = `
      <div class="empty-card editorial-empty">
        <div class="empty-kicker">OUT-OF-BAND SENTINEL · 待拍板中心</div>
        <strong>当前没有需要你拍板的事项</strong>
        <p>常规操作通过沙箱隔离、可逆快照与范围授权自动完成。只有 <code>SOUL.md / AGENTS.md</code> 核心身份提案、L3 自进化代码补丁晋升、宿主机高危命令及未知外部副作用才会进入此处。</p>
      </div>
    `;
    return;
  }

  for (const apr of approvals) {
    const card = document.createElement("div");
    card.className = "inbox-card";

    const docKey = apr.details?.docKey;
    const expId = apr.details?.experimentId;
    const identityRev = pendingIdentityByApprovalId?.get(apr.id);

    let badgeLabel = "单次工具审批";
    let badgeCls = "amber";
    if (apr.kind === "unknown_side_effect") {
      badgeLabel = "未知外部副作用待核实";
      badgeCls = "crimson";
    } else if (docKey) {
      badgeLabel = `认知档案提案 · ${docKey}`;
      badgeCls = "terracotta";
    } else if (expId || apr.details?.candidatePatchHash) {
      badgeLabel = "L3 代码自进化晋升提案";
      badgeCls = "sage";
    }

    card.innerHTML = `
      <div class="version-item-head">
        <strong>${escapeHtml(apr.title)}</strong>
        <span class="badge ${badgeCls}">${escapeHtml(badgeLabel)}</span>
      </div>
      <p class="inbox-summary">${escapeHtml(apr.summary)}</p>
      <div class="muted-inline" style="margin-bottom:8px;">
        绑定摘要 SHA-256: <code>${escapeHtml(String(apr.bindingHash || "").slice(0, 16))}…</code> · 创建于 ${formatTime(apr.createdAt)}
      </div>
    `;

    if (apr.details?.nonSandboxWarning) {
      const warn = document.createElement("div");
      warn.className = "warning-box";
      warn.textContent = String(apr.details.nonSandboxWarning);
      card.append(warn);
    }

    if (apr.details?.diff || apr.details?.diffText) {
      const diffBox = document.createElement("div");
      diffBox.innerHTML = renderDiffHtml(apr.details.diff || apr.details.diffText);
      card.append(diffBox);
    } else {
      const argsPre = document.createElement("pre");
      argsPre.className = "artifact-pre";
      argsPre.textContent = JSON.stringify(apr.details?.args ?? apr.details, null, 2);
      card.append(argsPre);
    }

    const actions = document.createElement("div");
    actions.className = "version-actions";

    if (apr.kind === "unknown_side_effect") {
      actions.append(
        makeBtn("确认外部已生效", "primary-btn", () => callbacks.onResolveUnknown(apr.id, "completed")),
        makeBtn("确认未生效", "danger-btn", () => callbacks.onResolveUnknown(apr.id, "failed"))
      );
    } else if (docKey && identityRev) {
      actions.append(
        makeBtn(`批准写入 ${docKey} (v${identityRev.version})`, "primary-btn", () =>
          callbacks.onResolveIdentityProposal(identityRev.id, "approve")
        ),
        makeBtn("拒绝提案", "danger-btn", () => callbacks.onResolveIdentityProposal(identityRev.id, "reject"))
      );
    } else if (docKey || apr.toolName === "identity_proposal") {
      const warn = document.createElement("span");
      warn.className = "muted-inline";
      warn.textContent = "身份提案详情未就绪，已禁用通用审批以防落盘脱节。";
      actions.append(warn);
      if (callbacks.onRetryInbox) {
        actions.append(makeBtn("重试加载提案", "small-btn", () => callbacks.onRetryInbox()));
      }
    } else if (expId) {
      actions.append(
        makeBtn("批准晋升并应用补丁", "primary-btn", () => callbacks.onPromoteExperiment(expId, apr.id)),
        makeBtn("归档拒绝", "danger-btn", () => callbacks.onReject(apr.id))
      );
    } else {
      actions.append(
        makeBtn("批准执行（严格绑定参数哈希）", "primary-btn", () => callbacks.onApprove(apr.id)),
        makeBtn("拒绝", "danger-btn", () => callbacks.onReject(apr.id))
      );
    }

    card.append(actions);
    container.append(card);
  }
}

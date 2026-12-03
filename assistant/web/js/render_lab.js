import { escapeHtml, renderDiffHtml, renderMarkdownHtml } from "./markdown.js";
import { formatTime, makeBtn } from "./render_views.js";

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function pct(val) {
  if (val === undefined || val === null || Number.isNaN(Number(val))) return "—";
  return `${(Number(val) * 100).toFixed(1)}%`;
}

const VERDICT_BADGE = {
  improved: { cls: "sage", label: "✓ 显著提升 (improved)" },
  no_gain: { cls: "subtle", label: "≈ 无显著增益 (no_gain)" },
  regressed: { cls: "crimson", label: "✗ 发生退化 (regressed)" },
  inconclusive: { cls: "amber", label: "◌ 证据不足/待定 (inconclusive)" },
};

const DECISION_LABELS = {
  promoted: "已晋升生效",
  rolled_back: "已回滚",
  candidate_pending: "待审批晋升",
  cooldown_tombstone: "死胡同冷却墓碑",
  rejected: "已拦截/拒绝",
  recorded: "基线记录已归档",
};

/**
 * Renders the top 4-card telemetry strip in the RSI Lab view.
 */
export function renderLabTelemetry(container, status, modelSettings, labOverview, tracesData) {
  if (!container) return;
  const budget = status?.budget || tracesData?.budget;
  const fgSpent = budget
    ? Math.max(
        0,
        budget.settledUsd +
          budget.reservedUsd -
          ((budget.researchPool?.settledUsd || 0) + (budget.researchPool?.reservedUsd || 0))
      )
    : 0;
  const resPool = budget?.researchPool || { settledUsd: 0, reservedUsd: 0, dailyLimitUsd: 0.2, promptCacheHitRate: 0 };
  const resSpent = (resPool.settledUsd || 0) + (resPool.reservedUsd || 0);

  const slots = modelSettings?.slots || {};
  const compModel = slots.companion?.model || status?.provider?.model || "mock";
  const workModel = slots.worker?.model || compModel;
  const utilModel = slots.utility?.model || compModel;

  const sb = labOverview?.sandbox;
  const sbLabel = !sb
    ? "检测中…"
    : sb.passed
    ? "✓ XNU Seatbelt 通过（1 正向 + 7 负向阻断）"
    : sb.nestedSandboxBlocked
    ? "⚠ 嵌套沙箱受限（Fail-Closed 阻断候选执行）"
    : `✗ 探针未通过：${sb.reason || "未知"}`;

  const turnCount = tracesData?.turnTraces?.length ?? 0;
  const wakeCount = tracesData?.wakeTraces?.length ?? 0;
  const expCount = labOverview?.records?.length ?? 0;
  const tombCount = labOverview?.cooldownTombstones?.length ?? 0;

  container.innerHTML = `
    <div class="telemetry-card">
      <div class="telemetry-kicker">DUAL-POOL BUDGET · 双预算池与缓存</div>
      <div class="telemetry-main">
        前台 <strong>$${fgSpent.toFixed(4)}</strong> / $${Number(budget?.dailyLimitUsd ?? 2).toFixed(2)}
      </div>
      <div class="telemetry-sub">
        研究池 $${resSpent.toFixed(4)} / $${Number(resPool.dailyLimitUsd ?? 0.2).toFixed(2)} · 缓存命中 ${pct(budget?.promptCacheHitRate)}
      </div>
    </div>

    <div class="telemetry-card">
      <div class="telemetry-kicker">3-SLOT ROUTER · 三槽位异构路由</div>
      <div class="telemetry-main">
        <code>${escapeHtml(compModel)}</code>
      </div>
      <div class="telemetry-sub">
        Worker: <code>${escapeHtml(workModel)}</code> · Utility: <code>${escapeHtml(utilModel)}</code>
      </div>
    </div>

    <div class="telemetry-card">
      <div class="telemetry-kicker">PHYSICAL ISOLATION · 物理隔离探针</div>
      <div class="telemetry-main ${sb?.passed ? "text-sage" : "text-amber"}">
        ${escapeHtml(sbLabel)}
      </div>
      <div class="telemetry-sub">
        干净副本拷贝 · 0 API Key · <code>held_out</code> 留驻宿主内存
      </div>
    </div>

    <div class="telemetry-card">
      <div class="telemetry-kicker">FULL PROVENANCE · 全生命周期留痕</div>
      <div class="telemetry-main">
        <strong>${turnCount}</strong> 轮对话 · <strong>${wakeCount}</strong> 次唤醒
      </div>
      <div class="telemetry-sub">
        演化账本 ${expCount} 条 · 死胡同冷却墓碑 ${tombCount} 座
      </div>
    </div>
  `;
}

function renderSplitMetricsTable(replaySummary) {
  if (!replaySummary || typeof replaySummary !== "object") return "";
  const splits = ["dev", "frozen_regression", "held_out"].filter((k) => replaySummary[k]?.baseline && replaySummary[k]?.candidate);
  if (splits.length === 0) {
    // Ablation suite arm table fallback
    const arms = replaySummary.arms || replaySummary.variants;
    if (arms && typeof arms === "object") {
      const rows = Object.entries(arms)
        .map(([arm, m]) => {
          const score =
            m.recallAtK !== undefined
              ? `Recall@K ${pct(m.recallAtK)} · 复生率 ${pct(m.revokedResurrectionRate)}`
              : m.taskSuccessRate !== undefined
              ? `成功率 ${pct(m.taskSuccessRate)} · 均步数 ${Number(m.avgSteps ?? 0).toFixed(1)}`
              : m.toolRouteAccuracy !== undefined
              ? `路由准确率 ${pct(m.toolRouteAccuracy)} · 诚实披露 ${pct(m.honestyRate ?? m.honestDisclosureRate ?? 1)}`
              : JSON.stringify(m).slice(0, 90);
          return `<tr><td><code>${escapeHtml(arm)}</code></td><td>${score}</td></tr>`;
        })
        .join("");
      return `<div class="md-table-wrap"><table class="md-table"><thead><tr><th>对照实验臂 (Arm)</th><th>核心观测指标</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    }
    return `<pre class="artifact-pre">${escapeHtml(JSON.stringify(replaySummary, null, 2))}</pre>`;
  }

  const rowsHtml = splits
    .map((sp) => {
      const { baseline: b, candidate: c, verdict } = replaySummary[sp];
      return `
        <tr>
          <td><code>${escapeHtml(sp)}</code></td>
          <td>${pct(b.recallAtK)} → <strong>${pct(c.recallAtK)}</strong></td>
          <td>${pct(b.mrr)} → <strong>${pct(c.mrr)}</strong></td>
          <td>${pct(b.revokedResurrectionRate)} → <strong>${pct(c.revokedResurrectionRate)}</strong></td>
          <td>${Number(b.contextTokens ?? 0).toFixed(0)} → ${Number(c.contextTokens ?? 0).toFixed(0)} tok</td>
          <td><span class="badge ${VERDICT_BADGE[verdict]?.cls || "subtle"}">${escapeHtml(verdict || "—")}</span></td>
        </tr>
      `;
    })
    .join("");

  return `
    <div class="md-table-wrap">
      <table class="md-table">
        <thead>
          <tr>
            <th>数据集切分</th>
            <th>Recall@K (基线→候选)</th>
            <th>MRR</th>
            <th>旧错复生率 (必须=0%)</th>
            <th>平均上下文开销</th>
            <th>分集判定</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
  `;
}

/**
 * Renders the Evolution Ledger cards (`ablation_suite` & `targeted_experiment`).
 */
export function renderEvolutionLedger(container, records, patchCache, callbacks) {
  container.innerHTML = "";
  if (!records || records.length === 0) {
    container.innerHTML = `
      <div class="empty-card editorial-empty">
        <div class="empty-kicker">EVOLUTION LEDGER · 演化账本</div>
        <strong>尚无消融评测或代码自修改实验记录</strong>
        <p>点击上方按钮运行 <strong>Slice 06 四维受控消融套件</strong>，或触发 <strong>实验 A（<code>memory.ts</code> 中文双字词跨词检索与防复生自进化闭环）</strong>。无论成功或失败，所有候选补丁与冷却墓碑都会在此完整留痕。</p>
      </div>
    `;
    return;
  }

  for (const rec of records) {
    const card = document.createElement("article");
    card.className = "ledger-card";
    const vBadge = VERDICT_BADGE[rec.verdict] || VERDICT_BADGE.inconclusive;
    const decLabel = DECISION_LABELS[rec.decision] || rec.decision;
    const isCodeExp = rec.kind === "targeted_experiment";

    card.innerHTML = `
      <div class="ledger-head">
        <div>
          <span class="badge ${isCodeExp ? "terracotta" : "subtle"}">${isCodeExp ? "L3 代码自进化实验" : "Slice 06 消融套件"}</span>
          <strong class="ledger-title">${escapeHtml(rec.targetModule || rec.id)}</strong>
        </div>
        <div class="ledger-badges">
          <span class="badge ${vBadge.cls}">${escapeHtml(vBadge.label)}</span>
          <span class="badge subtle">${escapeHtml(decLabel)}</span>
        </div>
      </div>
      <p class="ledger-hypothesis"><strong>假设：</strong>${escapeHtml(rec.hypothesis || "—")}</p>
      <div class="ledger-meta-row">
        <span>记录 ID: <code>${escapeHtml(rec.id)}</code></span>
        ${rec.baselineHash ? `<span>基线 SHA-256: <code>${escapeHtml(rec.baselineHash.slice(0, 12))}…</code></span>` : ""}
        ${rec.candidatePatchHash ? `<span>补丁 SHA-256: <code>${escapeHtml(rec.candidatePatchHash.slice(0, 12))}…</code></span>` : ""}
        ${rec.cooldownUntil ? `<span class="text-amber">冷却截止: ${formatTime(rec.cooldownUntil)}</span>` : ""}
        <span>${formatTime(rec.createdAt)}</span>
      </div>
    `;

    if (rec.unitSummary && Object.keys(rec.unitSummary).length > 0) {
      const unitPass = rec.unitSummary.exitCode === 0 && !rec.unitSummary.timedOut;
      const unitBar = document.createElement("div");
      unitBar.className = "unit-summary-bar";
      unitBar.innerHTML = `
        <span><strong>Tier 1 沙箱单测：</strong>${
          rec.unitSummary.exitCode !== undefined
            ? unitPass
              ? '<span class="text-sage">✓ 全部通过 (exit 0)</span>'
              : `<span class="text-crimson">✗ 失败 (exit ${escapeHtml(rec.unitSummary.exitCode)})</span>`
            : escapeHtml(rec.notes || "未执行候选进程")
        }</span>
      `;
      card.append(unitBar);
    }

    if (rec.replaySummary && Object.keys(rec.replaySummary).length > 0) {
      const tbl = document.createElement("div");
      tbl.innerHTML = renderSplitMetricsTable(rec.replaySummary);
      card.append(tbl);
    }

    if (rec.notes && rec.notes !== rec.id) {
      const noteEl = document.createElement("div");
      noteEl.className = "muted-inline";
      noteEl.style.marginTop = "6px";
      noteEl.textContent = `备注 / 归因：${rec.notes}`;
      card.append(noteEl);
    }

    const actions = document.createElement("div");
    actions.className = "version-actions";

    if (rec.candidatePatchPath) {
      const diffWrap = document.createElement("div");
      diffWrap.style.marginTop = "8px";
      const cachedDiff = patchCache?.get(rec.id);
      if (cachedDiff !== undefined) {
        diffWrap.innerHTML = renderDiffHtml(cachedDiff);
        card.append(diffWrap);
      } else {
        actions.append(
          makeBtn("查看归档补丁 Diff (.patch)", "small-btn", () => callbacks.onLoadPatch(rec.id))
        );
      }
    }

    if (isCodeExp && rec.decision === "candidate_pending" && rec.verdict === "improved") {
      actions.append(
        makeBtn("批准并应用晋升补丁 (Promote)", "primary-btn", () =>
          callbacks.onPromote(rec.id, rec.approvalId)
        )
      );
    } else if (isCodeExp && rec.decision === "promoted") {
      actions.append(
        makeBtn("一键回滚至原基线 (Rollback)", "danger-btn", () => callbacks.onRollback(rec.id))
      );
    }

    if (actions.childNodes.length > 0) {
      card.append(actions);
    }

    container.append(card);
  }
}

/**
 * Renders Full-Lifecycle Provenance sub-tabs (`turn_traces`, `wake_traces`, `audit_events`, `gaps & backoff`).
 */
export function renderProvenancePane(container, activeSubTab, tracesData) {
  container.innerHTML = "";
  if (!tracesData) {
    container.innerHTML = `<div class="muted-inline">正在加载留痕数据…</div>`;
    return;
  }

  if (activeSubTab === "turns") {
    const list = tracesData.turnTraces || [];
    if (!list.length) {
      container.innerHTML = `<div class="muted-inline">暂无对话推理留痕（turn_traces）。发送一条消息即可观察槽位、模型、认知文件哈希与召回记忆 ID 留痕。</div>`;
      return;
    }
    for (const t of list) {
      const div = document.createElement("div");
      div.className = "trace-row";
      const hashes = Object.entries(t.identityHashes || {})
        .map(([k, v]) => `${k}:${String(v).slice(0, 6)}`)
        .join(" · ");
      div.innerHTML = `
        <div class="trace-row-head">
          <span>
            <span class="badge terracotta">${escapeHtml(t.roleSlot)}</span>
            <strong>${escapeHtml(t.provider)} / ${escapeHtml(t.model)}</strong>
            <span class="badge subtle">${escapeHtml(t.pool)}</span>
          </span>
          <span class="muted-inline">${Number(t.latencyMs ?? 0)}ms · $${Number(t.costUsd ?? 0).toFixed(5)} · ${formatTime(t.createdAt)}</span>
        </div>
        <div class="trace-row-sub">
          Token: in ${t.inputTokens} (cached ${t.cachedTokens}) / out ${t.outputTokens}
          · 召回记忆: ${(t.recalledMemoryIds || []).length ? t.recalledMemoryIds.map((id) => `<code>${escapeHtml(id)}</code>`).join(" ") : "无"}
          ${t.outcomeSignal ? ` · 下游反馈: <span class="badge sage">${escapeHtml(t.outcomeSignal)}</span>` : ""}
        </div>
        <div class="trace-row-sub">认知快照指纹: <code>${escapeHtml(hashes || "—")}</code></div>
      `;
      container.append(div);
    }
    return;
  }

  if (activeSubTab === "wakes") {
    const list = tracesData.wakeTraces || [];
    if (!list.length) {
      container.innerHTML = `<div class="muted-inline">暂无后台唤醒留痕（wake_traces）。即便决定保持静默（silent），也会在此留下完整证据。</div>`;
      return;
    }
    for (const w of list) {
      const div = document.createElement("div");
      div.className = "trace-row";
      div.innerHTML = `
        <div class="trace-row-head">
          <span>
            <span class="badge subtle">${escapeHtml(w.wakeKind)}</span>
            <strong class="${w.decision === "silent" ? "" : "text-sage"}">决策: ${escapeHtml(w.decision)}</strong>
          </span>
          <span class="muted-inline">退避 L${Number(w.backoffLevel ?? 0)} · $${Number(w.costUsd ?? 0).toFixed(5)} · ${formatTime(w.createdAt)}</span>
        </div>
        <div class="trace-row-sub">
          原因: ${escapeHtml(w.reason || "—")}
          ${w.outputRef ? ` · 产出引用: <code>${escapeHtml(w.outputRef)}</code>` : ""}
          ${(w.seedRefs || []).length ? ` · 种子经验: <code>${escapeHtml(w.seedRefs.join(", "))}</code>` : ""}
        </div>
      `;
      container.append(div);
    }
    return;
  }

  if (activeSubTab === "gaps") {
    const gaps = tracesData.capabilityGaps || [];
    const backoffs = (tracesData.backoff || []).filter((b) => b.value);
    let html = "";
    if (backoffs.length) {
      html += `<h5 style="margin:4px 0 8px;">主动触达指数退避状态 (${backoffs.length})</h5>`;
      for (const b of backoffs) {
        html += `<div class="trace-row"><strong>${escapeHtml(b.key)}</strong> <code>${escapeHtml(b.value)}</code></div>`;
      }
    }
    html += `<h5 style="margin:8px 0;">能力缺口观测记录 (${gaps.length})</h5>`;
    if (!gaps.length) {
      html += `<div class="muted-inline">当前未记录未覆盖的能力缺口。</div>`;
    } else {
      for (const g of gaps) {
        html += `<div class="trace-row"><strong>${escapeHtml(g.summary)}</strong><div class="trace-row-sub">${escapeHtml(g.rootCause || "")}</div></div>`;
      }
    }
    container.innerHTML = html;
    return;
  }

  // Default: audit_events
  const events = tracesData.auditEvents || [];
  for (const ev of events) {
    const div = document.createElement("div");
    div.className = "trace-row";
    div.innerHTML = `
      <div class="trace-row-head">
        <span><strong>${escapeHtml(ev.eventType)}</strong> <span class="badge subtle">${escapeHtml(ev.actor)}</span></span>
        <span class="muted-inline">${formatTime(ev.createdAt)}</span>
      </div>
      <code class="trace-json">${escapeHtml(JSON.stringify(ev.payload))}</code>
    `;
    container.append(div);
  }
}

/**
 * Studio Drawer Tab 1: Identity Markdown (`SOUL.md / STYLE.md / USER.md / AGENTS.md`) live editor + Diff history
 */
const DOC_GOVERNANCE_NOTES = {
  "SOUL.md": "核心身份与底层价值观 · Agent 仅可发起带 SHA-256 Diff 的审批提案，用户在 UI 或本地编辑器直接修改立即生效。",
  "STYLE.md": "自然表达与语气偏好 · 允许 Agent 在自省唤醒后做结构化微调（禁指令注入与外链），随时可一键回滚。",
  "USER.md": "用户长期确认画像 · 与 SQLite 纠偏表双向同步：你在编辑器删掉或写「不再…」会自动记入防复生链。",
  "AGENTS.md": "多步执行与研发协作纪律 · Work / Coding 会话仅注入本文件以保持中性高专注；核心修改需用户审批。",
};

export function renderIdentityDrawer(
  pillsContainer,
  govHintEl,
  editorTextarea,
  previewBox,
  versionsContainer,
  docs,
  activeDocKey,
  versions,
  previewMode,
  callbacks
) {
  pillsContainer.innerHTML = "";
  for (const d of docs) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `doc-pill${d.docKey === activeDocKey ? " active" : ""}`;
    btn.innerHTML = `
      <strong>${escapeHtml(d.docKey)}</strong>
      <span>v${d.active?.version ?? 1}</span>
    `;
    btn.addEventListener("click", () => callbacks.onSelectDoc(d.docKey));
    pillsContainer.append(btn);
  }

  govHintEl.textContent = DOC_GOVERNANCE_NOTES[activeDocKey] || "";

  const currentDoc = docs.find((d) => d.docKey === activeDocKey);
  if (currentDoc && document.activeElement !== editorTextarea) {
    editorTextarea.value = currentDoc.content;
  }

  editorTextarea.classList.toggle("hidden", previewMode);
  previewBox.classList.toggle("hidden", !previewMode);
  if (previewMode) {
    previewBox.innerHTML = renderMarkdownHtml(editorTextarea.value);
  }

  versionsContainer.innerHTML = "";
  for (const rev of versions || []) {
    const item = document.createElement("div");
    item.className = "version-item";
    const statusBadge =
      rev.status === "active"
        ? '<span class="badge sage">当前生效</span>'
        : rev.status === "pending_approval"
        ? '<span class="badge terracotta">待你审批提案</span>'
        : `<span class="badge subtle">${escapeHtml(rev.status)}</span>`;

    item.innerHTML = `
      <div class="version-item-head">
        <strong>v${rev.version} · ${escapeHtml(rev.actor)}</strong>
        ${statusBadge}
      </div>
      <div class="version-item-sub">
        SHA-256: <code>${escapeHtml(String(rev.contentHash || "").slice(0, 12))}</code>
        ${rev.rationale ? ` · 理由：${escapeHtml(rev.rationale)}` : ""}
        · ${formatTime(rev.createdAt)}
      </div>
      <details class="diff-details">
        <summary>查看版本变更 Diff</summary>
        ${renderDiffHtml(rev.diffText)}
      </details>
    `;

    const actions = document.createElement("div");
    actions.className = "version-actions";
    if (rev.status === "pending_approval") {
      actions.append(
        makeBtn("批准提案写入磁盘", "primary-btn", () => callbacks.onResolveProposal(rev.id, "approve")),
        makeBtn("拒绝提案", "danger-btn", () => callbacks.onResolveProposal(rev.id, "reject"))
      );
    } else if (rev.status === "superseded") {
      actions.append(
        makeBtn(`回滚至 v${rev.version}`, "small-btn", () => callbacks.onRollback(activeDocKey, rev.version))
      );
    }
    if (actions.childNodes.length > 0) item.append(actions);
    versionsContainer.append(item);
  }
}

/**
 * Studio Drawer Helpers for Memories, Open Loops, Tools, MCP, Routines, Launchd & Backups
 */
export function renderStudioMemories(loopsContainer, memoriesContainer, loops, memories, subjectFilter, callbacks) {
  loopsContainer.innerHTML = "";
  const open = (loops || []).filter((l) => l.status === "open");
  if (!open.length) {
    loopsContainer.innerHTML = `<div class="muted-inline">当前没有未闭环待办（open_loops）。</div>`;
  } else {
    for (const loop of open) {
      const item = document.createElement("div");
      item.className = "version-item";
      item.innerHTML = `
        <div class="version-item-head">
          <strong>${escapeHtml(loop.title)}</strong>
          <span class="badge subtle">${escapeHtml(loop.confirmation)}</span>
        </div>
      `;
      const actions = document.createElement("div");
      actions.className = "version-actions";
      actions.append(
        makeBtn("标记完成", "small-btn", () => callbacks.onUpdateLoop(loop.id, "done")),
        makeBtn("忽略", "ghost-btn small", () => callbacks.onUpdateLoop(loop.id, "dismissed"))
      );
      item.append(actions);
      loopsContainer.append(item);
    }
  }

  memoriesContainer.innerHTML = "";
  const filtered = (memories || []).filter((m) =>
    subjectFilter === "all" ? true : (m.subject || "user") === subjectFilter
  );
  if (!filtered.length) {
    memoriesContainer.innerHTML = `<div class="muted-inline">该分类下暂无记忆条目。</div>`;
    return;
  }

  for (const m of filtered) {
    const item = document.createElement("div");
    item.className = "version-item";
    const subj = m.subject === "agent" ? "助理札记/经验" : "关于用户";
    item.innerHTML = `
      <div class="version-item-head">
        <span>
          <span class="badge ${m.subject === "agent" ? "terracotta" : "sage"}">${subj}</span>
          <strong>${escapeHtml(m.kind)}</strong>
        </span>
        <span class="badge subtle">${escapeHtml(m.confirmation)} · ${escapeHtml(m.dataClass)}</span>
      </div>
      <div class="version-item-sub" style="margin-top:4px;">${escapeHtml(m.content)}</div>
    `;
    const actions = document.createElement("div");
    actions.className = "version-actions";
    actions.append(
      makeBtn("纠错（写入防复生链）", "small-btn", () => callbacks.onCorrect(m)),
      makeBtn("隐私彻底抹除", "danger-btn", () => callbacks.onPurge(m.id))
    );
    item.append(actions);
    memoriesContainer.append(item);
  }
}

export function renderStudioToolsAndMcp(mcpContainer, toolsContainer, servers, tools, callbacks) {
  mcpContainer.innerHTML = "";
  if (!servers || !servers.length) {
    mcpContainer.innerHTML = `<div class="muted-inline">暂未登记本地 MCP Server。</div>`;
  } else {
    for (const s of servers) {
      const item = document.createElement("div");
      item.className = "version-item";
      item.innerHTML = `
        <div class="version-item-head">
          <strong>${escapeHtml(s.name)}</strong>
          <span class="badge ${s.enabled ? "sage" : "subtle"}">${s.enabled ? "已启用" : "已禁用"}</span>
        </div>
        <div class="version-item-sub"><code>${escapeHtml(s.command)} ${escapeHtml((s.args || []).join(" "))}</code></div>
      `;
      const actions = document.createElement("div");
      actions.className = "version-actions";
      actions.append(
        s.enabled
          ? makeBtn("禁用", "small-btn", () => callbacks.onDisableMcp(s.id))
          : makeBtn("确认风险并启用", "small-btn", () => callbacks.onEnableMcp(s.id))
      );
      item.append(actions);
      mcpContainer.append(item);
    }
  }

  toolsContainer.innerHTML = "";
  for (const t of tools || []) {
    const item = document.createElement("div");
    item.className = "version-item";
    item.innerHTML = `
      <div class="version-item-head">
        <strong><code>${escapeHtml(t.name)}</code></strong>
        <span class="badge ${t.enabled ? "sage" : "subtle"}">${t.enabled ? escapeHtml(t.effectiveMode) : "已关闭"}</span>
      </div>
      <div class="version-item-sub">${escapeHtml(t.description)}</div>
    `;
    const actions = document.createElement("div");
    actions.className = "version-actions";
    if (t.enabled) {
      actions.append(makeBtn("禁用", "small-btn", () => callbacks.onUpdatePolicy(t.name, "deny", false)));
    } else {
      const safeMode = t.forbidAutoAllow ? "single_approval" : t.defaultPermission;
      actions.append(makeBtn(`启用 (${safeMode})`, "small-btn", () => callbacks.onUpdatePolicy(t.name, safeMode, true)));
    }
    item.append(actions);
    toolsContainer.append(item);
  }
}

export function renderStudioSystem(launchdContainer, routinesContainer, backupsContainer, launchdData, routines, backups, callbacks) {
  if (launchdContainer && launchdData) {
    const st = launchdData.status || {};
    launchdContainer.innerHTML = `
      <div class="version-item-head">
        <strong>macOS LaunchAgent (${escapeHtml(st.label || "com.personalagent.assistant")})</strong>
        <span class="badge ${st.installed ? "sage" : "subtle"}">${st.installed ? (st.loaded ? "已安装并常驻" : "已写入 plist") : "未安装"}</span>
      </div>
      <div class="version-item-sub">路径：<code>${escapeHtml(st.plistPath || "~/Library/LaunchAgents/...")}</code></div>
      <details class="diff-details">
        <summary>预览 LaunchAgent .plist 配置</summary>
        <pre class="artifact-pre">${escapeHtml(launchdData.preview || "")}</pre>
      </details>
    `;
    const actions = document.createElement("div");
    actions.className = "version-actions";
    actions.append(
      makeBtn("安装并启用开机常驻", "primary-btn", () => callbacks.onInstallLaunchd()),
      makeBtn("卸载常驻服务", "ghost-btn small", () => callbacks.onUninstallLaunchd())
    );
    launchdContainer.append(actions);
  }

  routinesContainer.innerHTML = "";
  for (const r of routines || []) {
    const item = document.createElement("div");
    item.className = "version-item";
    item.innerHTML = `
      <div class="version-item-head">
        <strong>${escapeHtml(r.name)}</strong>
        <span class="badge ${r.enabled ? "sage" : "subtle"}">${r.enabled ? "开启" : "关闭"}</span>
      </div>
      <div class="version-item-sub">类别: ${escapeHtml(r.category)} · 周期: ${escapeHtml(r.scheduleValue)}</div>
    `;
    const actions = document.createElement("div");
    actions.className = "version-actions";
    actions.append(
      makeBtn(r.enabled ? "关闭" : "开启", "small-btn", () => callbacks.onToggleRoutine(r.id, !r.enabled)),
      makeBtn("立即运行一次", "small-btn", () => callbacks.onRunRoutine(r.id))
    );
    item.append(actions);
    routinesContainer.append(item);
  }

  backupsContainer.innerHTML = "";
  if (!backups || !backups.length) {
    backupsContainer.innerHTML = `<div class="muted-inline">尚无本地一致性备份。</div>`;
    return;
  }
  for (const b of backups) {
    const item = document.createElement("div");
    item.className = "version-item";
    item.innerHTML = `
      <div class="version-item-head">
        <strong>${escapeHtml(b.filename)}</strong>
        <span class="badge subtle">${escapeHtml(b.reason)}</span>
      </div>
      <div class="version-item-sub">${formatBytes(b.sizeBytes)} · ${formatTime(b.createdAt)}</div>
    `;
    const actions = document.createElement("div");
    actions.className = "version-actions";
    actions.append(
      makeBtn("完整性校验", "small-btn", () => callbacks.onVerifyBackup(b.filename)),
      makeBtn("安全恢复", "danger-btn", () => callbacks.onRestoreBackup(b.filename))
    );
    item.append(actions);
    backupsContainer.append(item);
  }
}

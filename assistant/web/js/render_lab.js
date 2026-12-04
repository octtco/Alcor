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
  improved: { cls: "sage", label: "✓ 有改善证据 (improved)" },
  no_gain: { cls: "subtle", label: "≈ 无显著增益 (no_gain)" },
  regressed: { cls: "crimson", label: "✗ 发生退化 (regressed)" },
  inconclusive: { cls: "amber", label: "◌ 观察中/证据不足 (inconclusive)" },
};

const DECISION_LABELS = {
  promoted: "Stable · 已转正生效",
  live_trial: "Trial · 真实环境试运行中",
  inconclusive_reverted: "证据不足 · 已默认退回基线",
  rolled_back: "已回滚",
  candidate_pending: "Candidate · 待审批晋升",
  cooldown_tombstone: "死胡同冷却墓碑",
  rejected: "已拦截/拒绝",
  recorded: "基线记录已归档",
};

/**
 * Renders the Day 0 Baseline status strip and Active Code Trial banner in RSI Lab.
 */
export function renderDay0AndTrialStrip(day0StripEl, trialBannerEl, day0Data, trialStatus, isMockCompanion, callbacks) {
  if (trialBannerEl) {
    const active = trialStatus?.activeTrial;
    if (!active && !trialStatus?.unavailable && !trialStatus?.rolledBackNeedsRestart) {
      trialBannerEl.classList.add("hidden");
      trialBannerEl.innerHTML = "";
    } else if (trialStatus?.unavailable) {
      trialBannerEl.classList.remove("hidden");
      trialBannerEl.innerHTML = `
        <div>
          <strong>⚠ Kernel 紧急状态接口暂不可达</strong>
          <div class="version-item-sub">
            错误：${escapeHtml(trialStatus.error || "连接失败")} · 为防漏报活跃 Trial，紧急回滚通道保持可用
          </div>
        </div>
      `;
      const actions = document.createElement("div");
      actions.className = "version-actions";
      actions.style.marginTop = "0";
      actions.append(makeBtn("↺ 尝试 Kernel 紧急回滚", "danger-btn", () => callbacks.onEmergencyRollback()));
      trialBannerEl.append(actions);
    } else if (!active && trialStatus?.rolledBackNeedsRestart) {
      trialBannerEl.classList.remove("hidden");
      trialBannerEl.innerHTML = `
        <div>
          <strong>✓ 代码 Trial 已回滚至原基线（待重启生效）</strong>
          <div class="version-item-sub">
            磁盘源码已还原，当前进程仍在运行旧内存模块，重启本机服务后恢复原版执行。
          </div>
        </div>
      `;
    } else {
      trialBannerEl.classList.remove("hidden");
      const expId = typeof active === "string" ? active : active.expId || active.id;
      const restartNote = trialStatus?.requiresRestart
        ? " · 提示：源码已写入磁盘，重启服务后正式载入内存运行（未重启前禁止转正）"
        : " · 运行期连续 2 次候选代码异常将自动回滚原备份";
      trialBannerEl.innerHTML = `
        <div>
          <strong>⚡ 单槽代码 Trial 正在试运行：<code>${escapeHtml(expId)}</code></strong>
          <div class="version-item-sub">
            位于 <code>src/agent/**</code> 单槽保护模式${restartNote}
          </div>
        </div>
      `;
      const actions = document.createElement("div");
      actions.className = "version-actions";
      actions.style.marginTop = "0";
      actions.append(
        makeBtn("◌ 证据不足退回原版", "small-btn", () => callbacks.onFinishTrial(expId, "revert_inconclusive")),
        makeBtn("↺ Kernel 紧急回滚", "danger-btn", () => callbacks.onEmergencyRollback())
      );
      trialBannerEl.append(actions);
    }
  }

  if (day0StripEl) {
    const snap = day0Data?.snapshot;
    if (snap && snap.createdAt) {
      const fileCount = Object.keys(snap.files || {}).length;
      const isMockSnap = Boolean(snap.mock ?? snap.isMock);
      day0StripEl.innerHTML = `
        <span>
          <strong>⚑ Day 0 成长起点快照已封存：</strong>
          共锁定 <code>${fileCount}</code> 份认知与源码文件哈希 + SQLite 基线 · 创建于 ${formatTime(snap.createdAt)}
          ${isMockSnap ? '<span class="badge amber">Mock 桩快照</span>' : '<span class="badge sage">真实模型基线</span>'}
        </span>
        <span class="muted-inline">后续随时可用相同模型与任务对比 Day 0 vs 当前状态的累积成长收益</span>
      `;
    } else {
      day0StripEl.innerHTML = `
        <span>
          <strong>⚑ Day 0 成长起点快照尚未封存</strong>
          ${
            isMockCompanion
              ? '<span class="badge amber" style="margin-left:6px;">当前仍为 Mock 模式：请先在右上角填入真实模型 API Key 再封存起点快照</span>'
              : '<span class="badge sage" style="margin-left:6px;">已接入真实模型，可立即点击右上角封存 Day 0 基线</span>'
          }
        </span>
      `;
    }
  }
}

/**
 * Renders the top 4-card telemetry strip in the RSI Lab view.
 */
export function renderLabTelemetry(container, status, modelSettings, labOverview, tracesData, skillsCount = 0) {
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

  container.innerHTML = `
    <div class="telemetry-card">
      <div class="telemetry-kicker">DUAL-POOL BUDGET · 双池账单与缓存折扣</div>
      <div class="telemetry-main">
        前台 <strong>$${fgSpent.toFixed(4)}</strong> / $${Number(budget?.dailyLimitUsd ?? 2).toFixed(2)}
      </div>
      <div class="telemetry-sub">
        探索池 $${resSpent.toFixed(4)} / $${Number(resPool.dailyLimitUsd ?? 0.2).toFixed(2)} · 缓存命中 ${pct(budget?.promptCacheHitRate)}
      </div>
    </div>

    <div class="telemetry-card">
      <div class="telemetry-kicker">3-SLOT ROUTER · 三槽位异构分工</div>
      <div class="telemetry-main">
        <code>${escapeHtml(compModel)}</code>
      </div>
      <div class="telemetry-sub">
        Worker: <code>${escapeHtml(workModel)}</code> · Utility: <code>${escapeHtml(utilModel)}</code>
      </div>
    </div>

    <div class="telemetry-card">
      <div class="telemetry-kicker">PHYSICAL ISOLATION · 沙箱与防变砖</div>
      <div class="telemetry-main ${sb?.passed ? "text-sage" : "text-amber"}">
        ${escapeHtml(sbLabel)}
      </div>
      <div class="telemetry-sub">
        Kernel 最外层直通回滚 · 连续 2 次异常自动还原备份
      </div>
    </div>

    <div class="telemetry-card">
      <div class="telemetry-kicker">GROWTH LADDER · 顺路留痕与技能</div>
      <div class="telemetry-main">
        <strong>${skillsCount}</strong> 项自造 Skill · <strong>${expCount}</strong> 条实验
      </div>
      <div class="telemetry-sub">
        对话留痕 ${turnCount} 轮 · 唤醒留痕 ${wakeCount} 次
      </div>
    </div>
  `;
}

function renderSplitMetricsTable(replaySummary) {
  if (!replaySummary || typeof replaySummary !== "object") return "";
  const splits = ["dev", "frozen_regression", "held_out"].filter(
    (k) => replaySummary[k]?.baseline && replaySummary[k]?.candidate
  );
  if (splits.length === 0) {
    const arms = replaySummary.byArm || replaySummary.arms || replaySummary.variants;
    if (arms && typeof arms === "object") {
      const rows = Object.entries(arms)
        .map(([arm, m]) => {
          const score =
            m.recallAtK !== undefined
              ? `Recall@K ${pct(m.recallAtK)} · 复生率 ${pct(m.revokedResurrectionRate)}`
              : m.taskSuccessRate !== undefined
              ? `成功率 ${pct(m.taskSuccessRate)} · 均步数 ${Number(m.avgSteps ?? 0).toFixed(1)}${m.avgTokens !== undefined ? ` · 均 Token ${Number(m.avgTokens).toFixed(0)}` : ""}`
              : m.toolRoutingAccuracy !== undefined || m.toolRouteAccuracy !== undefined
              ? `路由准确率 ${pct(m.toolRoutingAccuracy ?? m.toolRouteAccuracy)} · 诚实披露 ${pct(m.honestFailureRate ?? m.honestyRate ?? m.honestDisclosureRate ?? 1)}`
              : m.successRate !== undefined
              ? `成功率 ${pct(m.successRate)} · 均 Token ${m.avgTokens !== undefined ? Number(m.avgTokens).toFixed(0) : "无数据"}`
              : escapeHtml(JSON.stringify(m).slice(0, 90));
          return `<tr><td><code>${escapeHtml(arm)}</code></td><td>${score}</td></tr>`;
        })
        .join("");
      return `<div class="md-table-wrap"><table class="md-table"><thead><tr><th>对照实验臂 (Arm)</th><th>核心观测指标</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    }
    return `<pre class="artifact-pre">${escapeHtml(JSON.stringify(replaySummary, null, 2))}</pre>`;
  }

  const fmtTok = (m) => {
    const val = m?.avgTokens ?? m?.contextTokens;
    return val === undefined || val === null || Number.isNaN(Number(val)) ? "无数据" : `${Number(val).toFixed(0)} tok`;
  };

  const rowsHtml = splits
    .map((sp) => {
      const { baseline: b, candidate: c, verdict } = replaySummary[sp];
      return `
        <tr>
          <td><code>${escapeHtml(sp)}</code></td>
          <td>${pct(b.recallAtK)} → <strong>${pct(c.recallAtK)}</strong></td>
          <td>${pct(b.mrr)} → <strong>${pct(c.mrr)}</strong></td>
          <td>${pct(b.revokedResurrectionRate)} → <strong>${pct(c.revokedResurrectionRate)}</strong></td>
          <td>${fmtTok(b)} → ${fmtTok(c)}</td>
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
 * Renders the Evolution Ledger cards (`ablation_suite` & `targeted_experiment` / `live_trial`).
 */
export function renderEvolutionLedger(container, records, patchCache, callbacks) {
  container.innerHTML = "";
  if (!records || records.length === 0) {
    container.innerHTML = `
      <div class="empty-card editorial-empty">
        <div class="empty-kicker">EVOLUTION LEDGER · 演化账本</div>
        <strong>尚无消融评测或代码试运行记录</strong>
        <p>平时无需烧钱跑评测，靠日常对话顺路记账即可；需要时可点上方运行 <strong>Slice 06 四组消融</strong> 或 <strong>L3 代码实验</strong>。所有补丁、试运行与默认退回记录均在此留痕。</p>
      </div>
    `;
    return;
  }

  for (const rec of records) {
    const card = document.createElement("article");
    card.className = "ledger-card";
    const vBadge = VERDICT_BADGE[rec.verdict] || VERDICT_BADGE.inconclusive;
    const decLabel = DECISION_LABELS[rec.decision] || rec.decision;
    const isCodeExp = rec.kind !== "ablation_suite";

    card.innerHTML = `
      <div class="ledger-head">
        <div>
          <span class="badge ${rec.decision === "live_trial" ? "terracotta" : isCodeExp ? "sage" : "subtle"}">
            ${rec.decision === "live_trial" ? "⚡ 正在 Trial 试运行" : isCodeExp ? "L3 引擎代码实验" : "Slice 06 消融套件"}
          </span>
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
        <span><strong>Tier 1 干净副本单测：</strong>${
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
        actions.append(makeBtn("查看归档补丁 Diff (.patch)", "small-btn", () => callbacks.onLoadPatch(rec.id)));
      }
    }

    if (isCodeExp && rec.decision === "live_trial") {
      actions.append(
        makeBtn("✓ 确认转正为 Stable", "primary-btn", () => callbacks.onFinishTrial(rec.id, "promote")),
        makeBtn("◌ 证据不足默认退回", "small-btn", () => callbacks.onFinishTrial(rec.id, "revert_inconclusive")),
        makeBtn("立即回滚", "danger-btn", () => callbacks.onFinishTrial(rec.id, "rollback"))
      );
    } else if (isCodeExp && rec.decision === "candidate_pending" && rec.verdict === "improved") {
      actions.append(
        makeBtn("批准并应用晋升补丁 (Promote)", "primary-btn", () => callbacks.onPromote(rec.id, rec.approvalId))
      );
    } else if (isCodeExp && rec.decision === "promoted") {
      actions.append(makeBtn("一键回滚至原基线 (Rollback)", "danger-btn", () => callbacks.onRollback(rec.id)));
    }

    if (actions.childNodes.length > 0) {
      card.append(actions);
    }

    container.append(card);
  }
}

/**
 * Renders Full-Lifecycle Provenance sub-tabs (`turns`, `feedback`, `wake_queue`, `wakes`, `audit`).
 */
export function renderProvenancePane(container, activeSubTab, tracesData, wakeEvents = [], callbacks = {}) {
  container.innerHTML = "";
  if (!tracesData) {
    container.innerHTML = `<div class="muted-inline">正在加载留痕数据…</div>`;
    return;
  }

  if (activeSubTab === "turns") {
    const list = tracesData.turnTraces || [];
    if (!list.length) {
      container.innerHTML = `<div class="muted-inline">暂无对话推理留痕（turn_traces）。</div>`;
      return;
    }
    for (const t of list) {
      const div = document.createElement("div");
      div.className = "trace-row";
      const hashes = Object.entries(t.identityHashes || {})
        .map(([k, v]) => `${k}:${String(v).slice(0, 6)}`)
        .join(" · ");
      const poolLabel = t.metadata?.pool ?? t.pool ?? "无数据";
      div.innerHTML = `
        <div class="trace-row-head">
          <span>
            <span class="badge terracotta">${escapeHtml(t.roleSlot)}</span>
            <strong>${escapeHtml(t.provider)} / ${escapeHtml(t.model)}</strong>
            <span class="badge subtle">${escapeHtml(poolLabel)}</span>
          </span>
          <span class="muted-inline">${Number(t.latencyMs ?? 0)}ms · $${Number(t.costUsd ?? 0).toFixed(5)} · ${formatTime(t.createdAt)}</span>
        </div>
        <div class="trace-row-sub">
          Token: in ${t.inputTokens} (cached ${t.cachedTokens}) / out ${t.outputTokens}
          · 召回记忆: ${(t.recalledMemoryIds || []).length ? t.recalledMemoryIds.map((id) => `<code>${escapeHtml(id)}</code>`).join(" ") : "无"}
          ${t.outcomeSignal && t.outcomeSignal !== "normal" ? ` · 下游信号: <span class="badge amber">${escapeHtml(t.outcomeSignal)}</span>` : ""}
        </div>
        <div class="trace-row-sub">认知快照指纹: <code>${escapeHtml(hashes || "—")}</code></div>
      `;
      container.append(div);
    }
    return;
  }

  if (activeSubTab === "feedback") {
    const list = tracesData.feedbackEvents || [];
    if (!list.length) {
      container.innerHTML = `<div class="muted-inline">暂无自然对话反馈归因记录（观点分歧 disagreement 与改主意会自动与真错误剥离，防止训成顺从马屁精）。</div>`;
      return;
    }
    for (const f of list) {
      const div = document.createElement("div");
      div.className = "trace-row";
      const isNonError = f.kind === "disagreement" || f.kind === "requirement_change";
      const isPos = f.kind === "positive_adoption";
      div.innerHTML = `
        <div class="trace-row-head">
          <span>
            <span class="badge ${isPos ? "sage" : isNonError ? "subtle" : "amber"}">${escapeHtml(f.kind)}</span>
            <strong>${isNonError ? "观点讨论/需求变更（不计为错误）" : isPos ? "正向采纳信号" : "触发纠偏/重做归因"}</strong>
          </span>
          <span class="muted-inline">${formatTime(f.createdAt)}</span>
        </div>
        <div class="trace-row-sub">依据片段：${escapeHtml(f.evidence || "—")}</div>
      `;
      container.append(div);
    }
    return;
  }

  if (activeSubTab === "wake_queue") {
    if (!wakeEvents || !wakeEvents.length) {
      container.innerHTML = `<div class="muted-inline">当前没有待触发的自设延时闹钟（schedule_wakeup）或挂起唤醒事件。</div>`;
      return;
    }
    for (const ev of wakeEvents) {
      const div = document.createElement("div");
      div.className = "trace-row";
      div.innerHTML = `
        <div class="trace-row-head">
          <span>
            <span class="badge ${ev.status === "pending" ? "terracotta" : "subtle"}">${escapeHtml(ev.kind)} · ${escapeHtml(ev.status)}</span>
            <strong>${escapeHtml(ev.reason)}</strong>
          </span>
          <span class="muted-inline">预定时间: ${formatTime(ev.dueAt)}</span>
        </div>
      `;
      if (ev.status === "pending" && callbacks.onCancelWakeEvent) {
        div.append(
          makeBtn("取消此闹钟", "ghost-btn tiny", () => callbacks.onCancelWakeEvent(ev.id))
        );
      }
      container.append(div);
    }
    return;
  }

  if (activeSubTab === "wakes") {
    const list = tracesData.wakeTraces || [];
    if (!list.length) {
      container.innerHTML = `<div class="muted-inline">暂无历史唤醒留痕（wake_traces）。</div>`;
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
        </div>
      `;
      container.append(div);
    }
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
 * Studio Drawer Tab: Self-Generated Local Skills (`data/assistant/skills/`)
 */
export function renderSkillsDrawer(container, skills, callbacks) {
  container.innerHTML = "";
  if (!skills || skills.length === 0) {
    container.innerHTML = `
      <div class="empty-card">
        <strong>尚无自造或沉淀的本地技能（Skills）</strong>
        <p>当她在日常协作或自主探索中提炼出可复用方法论或辅助脚本时，会自动保存在 <code>data/assistant/skills/</code> 下，按任务本地 Top-3 检索挂载，日常闲聊 0 Token 负担。</p>
      </div>
    `;
    return;
  }

  for (const sk of skills) {
    const item = document.createElement("div");
    item.className = "version-item";
    const isActive = sk.status === "active";
    item.innerHTML = `
      <div class="version-item-head">
        <span>
          <strong>${escapeHtml(sk.title)}</strong>
          <code>${escapeHtml(sk.slug)}</code>
        </span>
        <span>
          <span class="badge ${sk.kind === "method" ? "subtle" : "terracotta"}">${escapeHtml(sk.kind)}</span>
          <span class="badge ${isActive ? "sage" : "amber"}">${escapeHtml(sk.status)} · v${sk.version}</span>
        </span>
      </div>
      <div class="version-item-sub" style="margin-top:4px;">${escapeHtml(sk.description)}</div>
      <div class="version-item-sub" style="margin-top:4px;">
        调用 ${Number(sk.usedCount ?? 0)} 次 · 正向有帮助 ${Number(sk.helpfulCount ?? 0)} · 触发返工 ${Number(sk.unhelpfulCount ?? 0)}
        ${sk.entryScript ? ` · 脚本: <code>${escapeHtml(sk.entryScript)}</code>` : ""}
      </div>
    `;

    const actions = document.createElement("div");
    actions.className = "version-actions";
    actions.append(
      makeBtn("查看/载入编辑", "small-btn", () => callbacks.onEditSkill(sk.slug)),
      makeBtn(
        isActive ? "置为休眠 (Dormant)" : "重新启用 (Active)",
        "ghost-btn small",
        () => callbacks.onToggleSkillStatus(sk.slug, isActive ? "dormant" : "active")
      )
    );
    item.append(actions);
    container.append(item);
  }
}

/**
 * Studio Drawer Tab: Identity Markdown (`SOUL.md / STYLE.md / USER.md / AGENTS.md`)
 */
const DOC_GOVERNANCE_NOTES = {
  "SOUL.md": "核心身份与价值观 · 自由研究档下允许她随经历自然演化（自动存不可变快照），审慎/均衡档下走 Diff 拍板。",
  "STYLE.md": "自然表达与语气偏好 · 全档位允许自主微调（保存历史快照可一键回滚）。",
  "USER.md": "用户长期确认画像 · 与 SQLite 纠偏表双向同步：删改会自动记入防复生链。",
  "AGENTS.md": "多步执行与研发协作规矩 · Work / Coding 会话仅注入本文件以保持专注，不附带日常闲聊记录。",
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
    const tierBadge =
      m.tier === "raw_material"
        ? '<span class="badge amber">L1 原始素材 (隔离池)</span>'
        : m.tier === "tentative"
        ? '<span class="badge subtle">L2 暂定观点</span>'
        : "";
    item.innerHTML = `
      <div class="version-item-head">
        <span>
          <span class="badge ${m.subject === "agent" ? "terracotta" : "sage"}">${subj}</span>
          <strong>${escapeHtml(m.kind)}</strong>
          ${tierBadge}
        </span>
        <span class="badge subtle">${formatTime(m.createdAt)}</span>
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

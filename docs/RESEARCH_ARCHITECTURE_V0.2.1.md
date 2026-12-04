# Personal Agent — 本地研究线 v0.2.1 演进架构规范（体验松绑 · 她的书房 · 自造 Skill · 单槽 Trial · 顺风车精算）

> **版本状态**：2026-12-04 经三方圆桌第 9–20 轮碰撞定稿，作为 `v0.2` 底座之上的研究态演进规范  
> **配套圆桌原始纪要**：`docs/ROUNDTABLE_MINUTES_V0.2.1.md`（承接 `docs/RESEARCH_ARCHITECTURE_V0.2.md`）  
> **顶层设计优先级**：**① 智能与真实成长能力 ＞ ② 长期相处体验与自主性 ＞ ③ 运行可靠性与必要数据边界 ＞ ④ 资源效率与 Token 成本**。绝不为了省小钱或防假想敌而牺牲日常对话连贯性与探索自由度。

---

## 一、核心架构修订与取舍理由（第 9–20 轮沉淀）

| 领域 | `v0.2` 原状痛点 | `v0.2.1` 最终架构决断 | 取舍依据与防翻车边界 |
| :--- | :--- | :--- | :--- |
| **1. 自主权限与渠道数据解耦** | 日常聊天触发医疗/财务词即弹确认黄条，且 `restricted` 标签污染后续 29 轮上下文；单开关捆绑认知自由与隐私外发 | **顶层三档预设（`guarded` / `balanced` / `research`，默认 `research`）+ 独立子拨杆**，与每槽位 **渠道数据范围（`full_trust` / `work_only` / `public_only`）** 完全解耦 | 砍掉主对话 `restricted` 30 轮粘滞传染与事前确认条（仅拦截明文私钥 `sk-...` / PEM）；砍掉二次计费且易漏判的“自动智能脱敏”，直接按职责隔离上下文（`worker` 默认 `work_only` 不带闲聊与 `USER.md`，`utility` 默认 `public_only`）。 |
| **2. 日常阅读与看代码零阻碍** | `web_fetch` 后同轮一刀切锁死全部认知写入导致无法记阅读笔记；查一行项目代码被迫起后台 `Work Session` | 外部网页同轮**允许写入 `tier='raw_material'` 阅读素材与工作区文件**（仅禁同轮改 `SOUL/AGENTS.md` 或调高危宿主命令）；主对话直接开放对已绑 `Space` 仓库的 `coding_list / coding_read / coding_grep` | 哪怕切回最保守的 `guarded` 审慎档，日常畅聊、读文章记札记、微调 `STYLE.md`、只读浏览已绑定项目代码一律 100% 免批。`Space` 绑定目录即天然授权（配 `read_write \| read_only` 与 `allowTestNetwork` 开关）。 |
| **3. 常驻唤醒、闹钟与「她的书房」** | `moments.ts` 单游标吞并发事件；`free_wake` 无工具关小黑屋填 JSON；缺任务中途自设闹钟；个人兴趣与用户工程混杂 | ① `wake_events (pending -> leased -> done)` 原子租约与同窗口多事件合并；② 新增 `schedule_wakeup / cancel_wakeup / reschedule_wakeup` 一次性持久化闹钟工具；③ `spaces` 增 `owner: 'user' \| 'agent'` 分出 **「她的书房」**（`active / dormant / completed` 不硬限兴趣总数）；④ 升级为最多 4 步工具调用的 **Exploration Run** | 吸收 Anthropic《Building always-on agents》精髓，但拒绝把前台流式聊天塞进异步队列。外部抓回资料默认标 `tier='raw_material'`（不污染主检索池），经后续思考提炼后升入 `tentative / long_term`。 |
| **4. 免重启自造 `skills/` 中间层** | 成长只有“改文字经验”与“改 `src/agent/` 源码”两极；若学 Hermes 全量注入技能目录会导致上万 Token 膨胀 | 新增磁盘真源 **`data/assistant/skills/<slug>/SKILL.md`（支持纯方法型 `method`、沙箱脚本 `script`、混合型 `hybrid`）** + SQLite `skills_index` | **日常 System Prompt 零技能列表注入**，仅靠本地 SQLite CJK+FTS 检索按需召回 `Top-3` 候选摘要，模型按需调 `skill_load` / `skill_run_script`；更新强制**整篇重写（禁局部追加造成前后矛盾）**并保存快照，记录使用与反馈统计，不设死板 30 天强删规则。 |
| **5. 开放 `src/agent/**` 单槽 `Trial` 与防变砖** | `lab_runner.ts` 硬编码只改 `memory.ts` 单函数；5 秒启动检查防不住收到第一条消息才抛异常的懒崩溃 | 放开 `src/agent/**` 候选补丁范围，支持单槽真实环境试运行 **`live_trial`**（区分运行状态 `Candidate/Trial/Stable` 与研究结论）；在 `src/kernel/` HTTP 最外层挂载直通回滚口 `POST /api/kernel/rollback-trial` + 运行时连续 2 次未捕获异常自动还原备份 | 严禁模型写小作文自己批自己转正 `Stable`（防同源确认偏误）；硬指标由宿主对比预设目标指标与护栏指标（防靠少干活刷低耗时/零报错），到期证据不足以 `inconclusive_reverted` 默认退回（不判失败）。 |
| **6. 反馈剥离分歧、顺风车精算与 `Day 0` 快照** | `turn_traces.outcome_signal` 未捕获对话内纠正，且易把正常观点交锋误判为犯错；冷启动定时唤醒浪费缓存费 | ① 非阻塞反馈归因器显式剥离 `disagreement`（观点分歧）与 `requirement_change`，防训成讨好马屁精；② **90s 空闲防抖热缓存顺风车 + 18h 无互动每日 1 次独立轻唤醒**；③ 封存 **`Day 0` 基线快照** | **严禁在任何 Prompt 或 `SOUL.md` 里写“请节省 Token / 少调工具”**（防诱发模型偷懒瞎猜）；省钱只靠底层静态前缀对齐保 Prompt Cache、零技能目录注入与关闭空转自动跑分。`Mock` 模式下封存 `Day 0` 快照会给出显式提醒。 |

---

## 二、增量数据库迁移（`assistant/migrations/007_v021_autonomy_skills_study.sql`）

1. **`spaces` 表扩展**：
   - `owner TEXT NOT NULL DEFAULT 'user'`（`'user' | 'agent'`）
   - `access_mode TEXT NOT NULL DEFAULT 'read_write'`（`'read_write' | 'read_only'`）
   - `allow_test_network INTEGER NOT NULL DEFAULT 0`（`0 | 1`）
   - 支持状态集：`'active' | 'dormant' | 'paused' | 'archived' | 'completed'`
2. **`memories` 表扩展**：
   - `tier TEXT NOT NULL DEFAULT 'long_term'`（`'raw_material' | 'tentative' | 'long_term'`；默认对话检索只查 `long_term` 与 `tentative`，显式传 `includeRawMaterial: true` 才查 `raw_material`）
   - `origin_source TEXT NOT NULL DEFAULT 'conversation'`（`'conversation' | 'external_web' | 'exploration' | 'side_chat' | 'user_ui'`）
3. **`wake_events` 表（持久化唤醒收件箱与自主延时闹钟）**：
   - `id TEXT PRIMARY KEY`, `kind TEXT NOT NULL`（`'state_delta' | 'followup_timer' | 'warm_piggyback' | 'quiet_day_wake'`）, `status TEXT NOT NULL DEFAULT 'pending'`（`'pending' | 'leased' | 'done' | 'cancelled' | 'failed'`）, `due_at TEXT NOT NULL`, `leased_at TEXT`, `target_session_id TEXT`, `space_id TEXT`, `dedupe_key TEXT`, `reason TEXT NOT NULL`, `payload_json TEXT NOT NULL DEFAULT '{}'`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`。
4. **`skills_index` 表（磁盘 `data/assistant/skills/<slug>/` 的索引与效用留痕）**：
   - `slug TEXT PRIMARY KEY`, `title TEXT NOT NULL`, `description TEXT NOT NULL`, `kind TEXT NOT NULL DEFAULT 'method'`（`'method' | 'script' | 'hybrid'`）, `status TEXT NOT NULL DEFAULT 'active'`（`'active' | 'dormant' | 'archived'`）, `entry_script TEXT`, `content_hash TEXT NOT NULL`, `version INTEGER NOT NULL DEFAULT 1`, `used_count INTEGER NOT NULL DEFAULT 0`, `helpful_count INTEGER NOT NULL DEFAULT 0`, `unhelpful_count INTEGER NOT NULL DEFAULT 0`, `last_used_at TEXT`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`。
5. **`feedback_events` 表（细粒度对话反馈归因留痕）**：
   - `id TEXT PRIMARY KEY`, `session_id TEXT NOT NULL`, `source_message_id TEXT NOT NULL`, `target_turn_trace_id TEXT`, `kind TEXT NOT NULL`（`'factual_correction' | 'context_mismatch' | 'preference_feedback' | 'disagreement' | 'requirement_change' | 'retry_request' | 'positive_adoption'`）, `evidence TEXT NOT NULL`, `created_at TEXT NOT NULL`。

---

## 三、模块职责与前后端接口契约

严格维持 **`src/kernel/`（零反向依赖 `agent/eval`）← `src/agent/` ← `src/eval/` ← `src/main.ts`** 单向架构：

### 1. Kernel 层新增确定性守护（`src/kernel/trial_guard.ts` + `egress.ts` + `gateway.ts`）
- **`TrialGuard`**：管理 `system_state['active_code_trial']`（单槽互斥）。
  - 提供最外层 HTTP 拦截器（在进入 `src/agent/server/routes.ts` 之前直接响应）：
    - `GET /api/kernel/trial-status` → `{ activeTrial, canRollback }`
    - `POST /api/kernel/rollback-trial` → 校验备份哈希后把 `<dataDir>/lab_archive/<expId>.backup.json` 原子写回 `src/agent/**`，清空 `active_code_trial`，将对应 `evolution_ledger.decision` 更新为 `'rolled_back'`，返回 `{ rolledBack: boolean, experimentId }`。
  - 提供 `recordRuntimeException(err)`：当存在活跃 `live_trial` 且对话或后台回合发生连续 `>= 2` 次未捕获异常时，自动触发回滚并记录审计事件 `trial.auto_rolled_back_on_crash`。
- **渠道范围裁剪（`ChannelDataScope`）**：
  - `ModelSlotSetting` 增加 `channelDataScope?: 'full_trust' | 'work_only' | 'public_only'`（默认：`companion -> 'full_trust'`, `worker -> 'work_only'`, `utility -> 'public_only'`）。
  - 在 `KernelGateway` / `AssistantRuntime` 构建请求时强制执行：`public_only` 拒绝携带任何 `personal/restricted` 会话历史或记忆；`work_only` 仅允许携带当前任务输入、项目文件与技术经验/Skill，剥离日常私人聊天流与 `USER.md`；`full_trust` 允许正常携带私人对话与记忆（仅硬拦明文密钥）。

### 2. Agent 层新增与升级模块
- **`src/agent/autonomy.ts`**（或内聚于设置管理）：
  - `GET /api/settings/autonomy` & `PUT /api/settings/autonomy`：读写 `{ preset: 'guarded' | 'balanced' | 'research', autoApproveCoreIdentity: boolean, autoTrialCodeEvolution: boolean, warmCachePiggybackEnabled: boolean, proactiveOutreachEnabled: boolean, piggybackDebounceSeconds: number, quietDayWakeHours: number }`（首次初始化默认采用 `'research'` 预设）。
  - 切换 `preset` 时一键联动默认子拨杆，同时支持单独微调任一子拨杆；Agent 自身工具对 `autonomy` 设置完全只读。
- **`src/agent/skills.ts`（免重启自造技能库）**：
  - 磁盘目录：`<dataDir>/skills/<slug>/SKILL.md`、可选 `<entryScript>`、以及 `<dataDir>/skills/<slug>/snapshots/`。
  - 检索与挂载：`searchRelevantSkills(query, limit = 3)` 使用 SQLite 词项匹配，仅在命中相关技能时将最多 3 条极薄摘要（`slug + title + description`，约几十 Token）置于静态指令前缀**之后**；日常无匹配闲聊注入 **0 条**。
  - 工具集：`skill_search`、`skill_load`、`skill_upsert`（强制整篇重写并校验文件大小与路径，禁符号链接）、`skill_run_script`（通过 `SandboxRunner` 以 `coding_workspace` 配置运行）。
  - REST 路由：`GET /api/skills`、`GET /api/skills/:slug`、`POST /api/skills`、`PATCH /api/skills/:slug`。
- **`src/agent/wake_scheduler.ts` & `moments.ts` & `spaces.ts`**：
  - `wake_events` 队列支持原子 `leaseDueEvents(now)`，同窗口多条 `state_delta` 合并为单次唤醒，彻底修复旧游标吞并发事件问题。
  - 工具集：`schedule_wakeup`、`cancel_wakeup`、`reschedule_wakeup`（校验最小唤醒间隔 `>= 60s` 与活跃待触发上限）。
  - `runExplorationWake()`：挂载只读搜索/网页抓取、书房 `space_manage(owner='agent')`、`skill_upsert`、`schedule_wakeup`、`moment_post`，最多 4 步工具调用（受 `background_research` 预算池硬控，且提示词中**严禁出现“省 Token/少调工具”等诱导偷懒指令**）。
  - 热缓存顺风车：主对话回合完成后启动 `piggybackDebounceSeconds`（默认 90s）防抖计时器；若期间用户继续发消息则重置计时器绝不抢占并发，静默期满且仍在 5 分钟缓存窗口内才入队 `warm_piggyback`；若距上次任意交互超过 `quietDayWakeHours`（默认 18h），每日最多入队 1 次 `quiet_day_wake`。
  - REST 路由：`GET /api/spaces?owner=user|agent|all`、`GET /api/wake-events`、`POST /api/wake-events`、`DELETE /api/wake-events/:id`。
- **`src/agent/feedback.ts`**：
  - 用户发送新消息时异步分析与上一轮助手回复的关系：将 `disagreement`（观点探讨/不同意见）与 `requirement_change` 显式区分开，**绝不将观点分歧标为 `user_corrected` 错误**；对明确的 `factual_correction` / `context_mismatch` / `retry_request` 回填上一轮 `turn_traces.outcome_signal` 并联动上一轮用过的 `skills_index.unhelpful_count`；对 `positive_adoption` 累加 `helpful_count`。
- **Prompt 静态前缀保鲜与记忆显式时间戳（`identity.ts` & `runtime.ts`）**：
  - 严格保证 `[INVARIABLE_PROTOCOL] + [SOUL.md] + [STYLE.md] + [USER.md]` 作为绝对静态前缀居首；动态召回的 `memories`（每条强制前缀 `[记录于 YYYY-MM-DD]`）与 `Top-3` 相关技能提示拼接在静态前缀末尾，最大化云端模型 Prefix Cache 命中率。

### 3. Eval & Lab 层升级（`src/eval/lab_runner.ts` + `routes_lab.ts`）
- **通用 `src/agent/**` 候选实验与单槽 `live_trial`**：
  - `POST /api/lab/experiments/code-trial`：接收 `{ hypothesis, problem, targetMetrics?, guardrailMetrics?, changes, enterTrial?: boolean }`；校验所有路径均在 `src/agent/**` 白名单内且无符号链接/硬链接，归档多文件统一补丁 `<expId>.patch` 与备份清单 `<expId>.backup.json`，在 Seatbelt 干净副本跑全量核心单测：
    - 在 `research` 档（或 `autoTrialCodeEvolution === true`）下，单测通过即可在无其他活跃 `Trial` 时写入备份并进入 `decision = 'live_trial'`（同时记录 `verdict = 'inconclusive'` 直至拿到对照或观察证据，绝不自封 `improved`）。
  - `POST /api/lab/experiments/:id/finish-trial`：支持 `{ action: 'promote' | 'revert_inconclusive' | 'rollback' }`；其中 `revert_inconclusive` 恢复原备份文件并将 `decision` 记为 `'inconclusive_reverted'`（诚实区分“证据不足退回”与“实验报错失败”）。
  - 确定性多指标防偷懒门禁：算分器同时核对 `targetMetrics` 改善且 `guardrailMetrics` 未退化（防止通过“什么都不干”刷低耗时与零错误率）。
- **`Day 0` 基线快照**：
  - `GET /api/lab/day0-snapshot` & `POST /api/lab/day0-snapshot`：将当前 `identity/*.md`、`src/agent/**` 文件哈希清单、模型槽位配置及 SQLite 一致性备份封存至 `<dataDir>/day0_baseline/`；若当前 `companion` 处于 `Mock` 模式，默认返回清晰警告（除非显式传 `allowMock: true`），防止拿桩数据污染真实研究起点。

# Personal Agent — 全仓工程复盘与防再犯规范（Engineering Retrospective）

> 复盘日期：2026-12-08  
> 审计范围：`assistant/src/`、`assistant/migrations/`、`assistant/web-src/`、`apps/`（WatchApp / CompanionApp / CompanionKit / MacApp / Shared）、`pipeline/`。  
> 本文档整理了本轮全仓深查暴露出的 **8 大类共性工程问题**（含已在第一阶段修复与待第二阶段统一根除的同类实例），并沉淀为后续开发的 **10 条强制工程铁律**，避免同类问题再次出现。

---

## 一、8 大类同类问题全仓盘点

### 1. 写后不读 / 错配字段 / 假接通（Write-Only & Contract Drift）

- **配置键名拼错导致功能静默关闭**：`pipeline/config/default.yaml:12` & `local.yaml:12` 写的是 `ingest.auto_git_backup: true`，而 `pipeline/ingest/server.py:320` 读的是 `auto_backup`；`r2_relay.*` 与 `privacy.*` 整段配置未被任何 CLI 加载。
- **运行时数据密级被静默丢弃**：`assistant/src/kernel/tool_gateway.ts:476-485` 忽略了 `ToolHandler.execute()` 返回的 `res.dataClass`，导致 `workspace_read/write` 读取 `private/*` 升级为 `restricted` 后数据库仍标为 `personal`。
- **前后端 DTO 键名/枚举漂移导致按钮 100% 报错或展示为空**：
  - Swift 审批身份提案：`identity.ts:201-204` 写 `details: { docKey, diff }`（无 `revisionId`），Swift `BackendModels.swift:940-947` 读 `proposalId/revisionId` 和 `diffText`，导致每次审批必走错路由返 HTTP 400。
  - Web Open Loop 完成状态：`StudioDrawer.tsx:1022` 发 `'resolved'`，后端 `routes_capabilities.ts:322` 只认 `'open' | 'done' | 'dismissed'`。
  - Web Moments 共鸣与分类：`MomentsView.tsx:116-128` 发 `'interesting'/'noted'` 且读 `m.userReaction`、映射旧分类 `reading/care/observation`；后端是 `'resonated'/'indifferent'`、`m.reaction`、`whim/discovery/lesson`。
  - Web Tool Policy：`StudioDrawer.tsx:1184` 发 `'ask_each_time'/'ask_on_risk'`，后端 SQLite CHECK 只认 `'scoped'/'single_approval'`。
  - Web LabView & Launchd & Backup：`LabView.tsx:157` 读不存在的 `overview.ledger` / `spentUsd` / `cacheHitRate`（实际是 `overview.records` / `settledUsd` / `promptCacheHitRate`）；`StudioDrawer.tsx:269` 未解包 `lRes.status`；`StudioDrawer.tsx:1578` 校验备份时忽略 `verification.ok` 无脑报“通过”；`App.tsx:932` 转入空间未解包 `res.detail.space`。
- **写后不读的状态字段**：`routines.ts` 写 `last_heartbeat_at` 却从未在启动时恢复 `lastTickMs`（导致重启后测不出 Mac 休眠断档）；`pipeline/audio/voiceprints.py:209` 死三目 `pcm_for_diar if raw_pcm is None else pcm_for_diar` 丢弃了干净人声；`macos_pim.ts:366` 校验 `targetList` 触发审批但执行时忽略该参数；`work_control_events`、`sandbox_deliveries.approval_id`、`evolution_ledger.resolved_at` 只写不读或未填。
- **已修复同类项**：`moment_topic_weight`（已接入 `runFreeWake`）、`side_chats.anchor_message_id`（已注入 `[SIDE CHAT ANCHOR]`）、`spaces.briefMarkdown/checklist/statusFields`（已注入 Worker `[SPACE CONTEXT]`）、`open_loops.due_at`（已接入到期巡检）、`web_search` 空 `snippet`（已解析 DuckDuckGo 摘要）。

### 2. Prompt Cache 隐形杀手（Silent Prefix Invalidation）

- **计算了分道 `cacheKey` 却没传给 Provider**：`gateway.ts:192` 算出 `:wake` / `:digest` / `:compaction` 隔离键，但 `gateway.ts:333` 仍把裸 `sessionId` 发给 OpenAI/兼容接口，导致后台唤醒/压缩/简报与主对话在云端撞同一个 `prompt_cache_key`。
- **滑动窗口篡改历史前缀**：`runtime.ts:146,530-542` 的 `RECENT_TOOL_TRACE_MESSAGES = 4` 每轮改写第 5 条旧工具输出为 `[tool output cleared]`；`runtime.ts:816-824` 的 `imageItems.slice(-3)` 在第 4 张图时改写旧消息内容，每轮打穿前半段 KV Cache。
- **跨轮 `callId` 与格式漂移**：实时轮次用原始 `callId` + 完整输出 + `\n[meter]`，下一轮回放时改写成 `hist_...` + 1500 字截断且去掉 `[meter]`，导致跨轮前缀天然失配。
- **循环中途变动 `tools` 列表**：`moments.ts:416` 最后一轮把 `tools` 变为 `undefined`；`tool_search` 动态增删工具列表改变模型前缀。

### 3. 后台 / 异步状态机竞态与重复执行（Async & Lifecycle Races）

- **Worker `update` 双重执行**：`work_sessions.ts:365-373` 在 `active` 且空闲时既把 `note` 压进 `pendingUpdates` 又直接调 `runWorkPass`，结束后 L503 又读出同一条 `pendingUpdates` 再跑一遍。
- **Swift WebSocket 3 秒死循环重连 + 永久离线死胡同**：`AssistantWebSocketClient.connect()` 调 `disconnect()` 后立刻把 `isStopped` 重置为 `false`，旧 `listenTask` 退出进 `catch` 误触发 `onDisconnect()`；而 `CompanionStore` 一旦进入 `.offline` 就不再安排重试，Mac 唤醒也无重连监听。
- **Web 切换 Space/Work 拆掉 WebSocket 并把用户踢回聊天页**：`App.tsx:494` 把依赖 `selectedSpaceId`/`selectedWorkId` 的 `refreshSpacesAndWork` 塞进 WS `useEffect` 依赖数组，每次点 Space/Work 都重连 WS 并触发 `setActiveView('chat')`。
- **Watch 端活文件被删/损坏竞态 + 按钮状态卡死**：`WatchAudioRecorder` 异步切主线程更新 `activeFilename`，`WatchConnectivityManager.flushPendingChunks` 抢跑把正在写的 `.m4a` 当成 0 字节删掉或传半成品；引擎异常停止后 `shouldKeepRecording` 仍为 `true`，导致“点击恢复”第一次按反而是“停止”。
- **iOS `SyncUploader` & `PhoneConnectivityManager` 竞态**：直传与后台队列共享同一 `Staged/<id>.upload` 文件名；HTTP 500 被归入 `isPerItemError` 造成无退避死循环；`didReceive file` 先返回让手表删源文件再异步入队；`BGTask` 取消时可能二次调用 `setTaskCompleted`。
- **其他后端异步缺口**：`recovery.ts` 恢复出的 `unknown` 执行未自动调用 `verifyUnknownExecution()` 也没有对应审批单导致永远无法消掉；`main.ts:433` `hotReloadProvider` 刚切 Provider 就被 `modelSettings.reload()` 覆盖；`moments.ts` 并发跑多个 `followup_timer` 且全局 `clearTurn(primary.id)` 串扰主对话；`mcp_client.ts` 子进程退出不清理连接；`anthropic.ts`/`chat_completions.ts` 未包裹 SSE `JSON.parse`。

### 4. 硬编码模板与前端截胡 AI 能力

- **后端模板（第一阶段已主干清除）**：Companion 汇报 Worker 结果、事件唤醒、每日简报已改由 Companion 模型自然表达。
- **残留项**：`runtime.ts:1174` 空文本兜底仍写“详细结果见上方结构化事实卡片”；`work_sessions.ts:270` 澄清提示硬编码；**Swift `SideChatSheetView.swift:49-53` 和 Web `ChatView.tsx:741-745` 仍在客户端预填占位文案，截胡了后端新增的 AI 自动总结沉淀**。

### 5. 多 Bot 隔离泄漏与重启失忆

- **`pinWorkerSession` 重启/切槽即砖**：`gateway.ts` 的 `lockedProviders` 仅存内存且切槽时被清空，但 SQLite 仍留着 `locked_provider/locked_model`，导致重启或改 Worker 模型后旧 Worker 永远报 `lockedMismatch` 不可恢复。
- **每日简报跨 Bot 串台**：`routines.ts:521,544` 查所有 Bot 的 Worker，并把 `primary` 的简报塞进最近聊过天的任意 Bot 会话里。
- **Fast Path 与 Web 完全缺失多 Bot 隔离**：`fast_path_rules` / `thread_subscriptions` / `trigger_events` 无 `bot_id` 且 `dedupe_key` 全局唯一；`web-src` 全部请求不带 `X-Bot-Id`；Swift 图片上传/缓存不带 `botId`；`main.ts` 的 `lastInteraction` / `piggybackTimer` 全局共用。

### 6. 先 `LIMIT` / 截断再过滤导致的静默失明

- **`memory.ts:289-328`**：SQL 先 `LIMIT 2*N`，再在 JS 里过滤 `kind`/`dataClass`，导致 `work_only` 搜 `task_lesson` 时高分日常记忆占满配额、最终返回 0 条经验。
- **`wake_scheduler.ts:17,112`**：先 `LIMIT 50` 再过滤 `pending/leased`，50 条 `state_delta` 完成后所有长期闹钟从列表里消失。
- **`moments.ts:253,261`**：租出全部 `state_delta` 却只喂给模型前 10 条，然后把全部（含第 11+ 条）标为 `done` 永久吞掉。
- **`memory.ts:196,264,493,602`**：去重、防复活、记忆整理复用带 `LIMIT 200` 的列表方法，超过 200 条记忆后完整性约束失效。
- **UI 盲区**：`tool_search` 空查询只看前 12 个工具；Swift `InlineApprovalCard` / `CompanionHubView` 审批 Diff 硬截断 24/28 行无滚动无展开按钮。

### 7. 未接通的安全/通知半成品与后端元数据被前端无视

- **Telegram 闭环未接**：`formatSafeTaskNotification` 0 处调用；`verifyWebAuthToken` 不校验也不写入 `used_at` 且未挂路由鉴权；`allowedSet` 为空时默认 fail-open 放行任何人。
- **前端丢弃大量真实元数据**：`workClarification`、`workerDigest`、`workSessionCard`（Swift）、`proactive`、`routineBrief` 未渲染；Swift `traceSteps` 在 `factCard` 存在时提前返回导致 `tool_search` 提交后神秘消失且不翻译工具友好名；Web 忽略 `activeTurn`、`reasoning_delta`、`turn.steered`、`images`。

### 8. 每日高频体感瓶颈

- Swift 输入框锁死单行 `TextField`；流式输出时强抢滚动条让人没法向上翻看；流式每 Token 触发整列表 Markdown 全量重解析；`HealthKitManager` 忽略查询报错仍推进游标、`.strictStartDate` 截断跨夜睡眠、血氧 `0.98` 未乘 100 直接标 `%`。

---

## 二、以后绝不再犯的 10 条工程铁律（Engineering Guardrails）

1. **【写读成对律】** 凡新增配置键、数据库列、`system_state` 键、消息 `metadata` 字段或 WS 事件，必须在同一个 PR/提交中补齐**读取/消费方 + 端到端测试**；严禁留下“先存着以后再读”的断头路。
2. **【先过滤后分页律】** SQL 查询必须在 `WHERE` 子句完成 `bot_id / status / kind / data_class` 过滤后再 `LIMIT`；内部一致性逻辑（去重、防复活、批处理消费）**严禁复用带截断 `LIMIT` 的展示查询**，所有截断必须显式返回 `truncated / remainingCount`。
3. **【前缀不可变律（Prompt Cache）】** 任何进入模型历史前缀的 `instructions`、`tools`、`callId`、历史工具输出和历史图片，一经发出即视为不可变；动态上下文只追加到当前轮末尾；清理旧输出只走**单调水位线（冷缓存顺手清 / 达大门槛批量清）**；后台任务（唤醒、汇报、压缩、蒸馏）必须带独立 `promptCacheKey` 隔离车道，绝不污染主线缓存。
4. **【效果优先、拒绝机械模板律】** 凡面向用户的自然语言输出（汇报、提醒、简报、旁聊沉淀、主动搭话），主路径必须走 Companion 模型按 `SOUL.md / STYLE.md` 表达；系统只负责提供结构化 `StructuredFactCard` 事实锚点和硬护栏（静默时段/频控/审批），绝不用硬编码模板替伴侣说话；客户端不得预填假总结截胡后端 AI 能力。
5. **【先落盘再确认律（跨端可靠传输）】** 手表/手机/Mac 跨端同步时，接收端必须**同步落盘到持久化目录后再返回 ACK**；正在写入的文件必须放在独立临时目录或 `.tmp` 后缀，关闭句柄后再原子 `rename` 进待传队列；同一任务 ID 的并发传输必须互斥且使用唯一暂存文件名。
6. **【后台异步收尾律】** 凡有外部生命周期回调的后台任务（iOS `backgroundCompletionHandler`、`BGTask.setTaskCompleted`、Worker 队列、MCP 子进程、WebSocket `listenTask`），必须用**单调代数（generation ID）或计数器**严格保证：① 只完成一次；② 所有子异步入队完成后才释放系统挂起锁；③ 取消/重连后旧回调静默失效不触发重入。
7. **【前后端契约单一真相律】** 任何枚举值（`PermissionMode`、`MomentReaction`、`OpenLoopStatus`、`WakeDecision`）、API 响应包络（`detail.space`、`records`、`status`）和工具名改动，必须同步全仓 `grep` 核对 `apps/` 与 `assistant/web-src/`，并用编译 + 联调测试验证。
8. **【全链路 `bot_id` 显式穿透律】** 多 Bot 架构下，任何表、目录、缓存键、WebSocket 连接、后台定时器与 HTTP 路由，必须默认显式传递 `botId`，严禁调用无参 `listSessions()` / `getOrCreatePrimaryBotSession()` 隐式回落到全局或 `primary`。
9. **【安全单调升级、默认闭锁律】** 敏感度 `dataClass` 只允许单调升级（`public → personal → restricted → secret`）并同步回写持久化记录；鉴权白名单（如 Telegram `allowedUserIds`）和一次性 Token（`used_at`）默认 fail-closed 且原子核销。
10. **【绝不静默吞错律】** 禁止无日志的 `catch {}` / `try?` 吞掉核心写入、上传、权限校验或网络错误；瞬时错误必须带上限与指数退避重试，不可恢复错误必须记入审计日志或向用户清晰暴露。

---

## 三、Step 4 全仓系统性完善落地状态（按「效果 > 消耗 > 安全」）

本轮全仓盘点出的核心问题已按 4 个波次落地并全部通过自动化测试与真机目标编译验证：

- **Wave 1（后端效果 + Prompt Cache 消耗 + 安全闭环）**：
  - 新增迁移 `013_cache_watermark_and_fast_path_v2.sql`：会话单调工具清理水位线（`tool_clear_cutoff_message_id` / `last_model_call_at`）、Fast Path 规则 `cooldown_mode`（`thread` / `content`）、`(source, dedupe_key)` 作用域唯一索引。
  - **Prompt Cache 大幅提效**：`gateway.ts` 分道 `promptCacheKey`（`:wake` / `:compaction` / `:web_distill`）真正透传至 OpenAI/Chat Completions/Anthropic；`runtime.ts` 用单调水位线替代破坏缓存的 4 轮滑动窗口（5 分钟热缓存期冻结前缀，冷窗或累计 ≥ 40k 字符时批量清理，保留 `memory_search / skill_load / knowledge_read / life_log_query`）；新增统一工具超大输出无损落盘（`>10k` 字符写入 `<dataDir>/tool_spills/`）与长 Worker 轮内软压缩（`rolling_context.ts`）。
  - **7×24 手表/健康日志正式接通大脑**：新增只读桥接工具 `life_log_query` 与 `[TODAY LIFE & HEALTH SNAPSHOT]` 轻量上下文快照（自动剥离 `#private` 段与内联密钥），Companion 对话可直接查阅当日语音要点、手腕打点与睡眠/生理数据；`skills.ts` 新增 `buildSkillCatalog()`（≤30 个技能暴露全量精简目录并按有效度排序，避免 2-gram 漏召回）。
  - **状态机、多 Bot 与安全根治**：修复 `controlWorkSession("update")` 双重执行、`rebindWorkerSessionIfChanged` 防暂停 Worker 升级模型变砖、`memory.ts` 先 SQL 过滤后 `LIMIT` 与无截断内部去重、`wake_scheduler.ts` 先按状态过滤再分页、`moments.ts` `state_delta` 溢出回队 + 串行 `followup_timer` + 稳定 `tools` 列表、`identity.ts` 持久化 `revisionId`、`tool_gateway.ts` 持久化运行时单调升级 `dataClass`、`mcp_client.ts` 崩溃子进程自动清理、`telegram.ts` 默认 fail-closed 白名单 + 一次性 `used_at` 防重放 + 接通 `work.updated` 安全通知、`main.ts` 按 Bot 隔离互动计时/顺风车 + 启动自动核实 `unknown` 执行、`server.ts` 支持可选 `ASSISTANT_API_TOKEN` 鉴权与 `/api/health`。
- **Wave 2（Python `pipeline/` 采集与转写管线）**：
  - 修复 `pipeline/ingest/server.py` `auto_git_backup` 配置键读取、增加 `AsyncAudioWorker` 指数退避重试（最多 3 次）与异常 meta 警告日志；修复 `pipeline/audio/voiceprints.py:209` 死三目以使用未降噪 `raw_pcm` 提声纹；补齐 `pipeline/ingest/r2_relay.py` `pa-r2-pull` CLI 入口。
- **Wave 3（Swift Mac / iOS / Watch 三端可靠同步与交互体验）**：
  - **Watch & iPhone 同步闭环**：`WatchAudioRecorder` 先录至 `ActiveRecording/` 完结再原子移入 `PendingChunks/` 并修复异常停录按钮状态；`WatchConnectivityManager` 持久化待传打点并在恢复连通时强制补传；`PhoneConnectivityManager` 同步落盘至 `Application Support/PersonalAgentOutbox/Incoming/` 并开机自动恢复；`SyncUploader` 拆分 `directInFlightIDs` 与独立暂存文件名、修正 5xx 退避与 `.main` 回调队列、`PersonalAgentCompanionApp` 保护 `BGTask` 单次完成与退后台 `beginBackgroundTask` 交接；`HealthKitManager` 修正血氧 ×100、跨夜睡眠重叠查询与报错不推进游标。
  - **CompanionKit & MacApp 交互**：修复 `AssistantWebSocketClient` 单调 `connectionId` 消除 3 秒重连死循环、`CompanionStore` 离线指数退避重连 + `botScopeGeneration` 竞态保护 + Worker 不污染旁聊字典 + 保留自定义主 Bot 名称；升级主对话/旁聊为多行自适应输入框 + 智能贴底滚动（上翻不抢滚）+ 取消旁聊假总结预填以启用 AI 自动沉淀 + 全量可滚动 Diff 审阅 + 展示澄清/主动提醒/汇报徽标与完整工具友好名 + `PersonalAgentMacApp` 切回前台自动重连。
- **Wave 4（Web 控制台修复与多 Bot 适配）**：
  - 修复 `App.tsx` 点击 Space/Work 撕裂 WS 并把用户踢回聊天的严重 Bug；接入全局 `X-Bot-Id` 与多 Bot 切换、实时 `reasoning_delta` / `images` / `workClarification` / `activeTurn` 恢复；修复 `MomentsView`、`LabView`、`StudioDrawer`（Open Loop `done`、Tool Policy `scoped/single_approval`、Launchd `status`、Routine 周期、Backup `verification.ok`）全部前后端 DTO 漂移；`ChatView` 旁聊留空交由后端 AI 自动沉淀，并重新打包 `assistant/web/`。

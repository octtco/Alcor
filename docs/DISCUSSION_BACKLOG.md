# Personal Agent — 架构改造与待讨论总清单

> 本文件作为跨会话的统一总清单：后续凡是已敲定的改造项、或暂存待讨论的想法，均持续汇总到本文件。  
> 全仓同类问题深度复盘与 10 条防再犯工程铁律已沉淀至 [ENGINEERING_RETROSPECTIVE.md](./ENGINEERING_RETROSPECTIVE.md)。

---

## 一、已定方向（已完成第一阶段实施 ✅）

### 1. ✅ Companion / Worker 提示词与职责拆分（折中版）

- **目标**：解放 Companion 层的情绪表达与扮演连贯性，让 Worker 层专注中性执行，且 Worker 跑完必须把**完整结果**交回 Companion 消化后再对用户开口，彻底干掉写死的系统模板汇报。
- **具体改动点**：
  1. **分离两套 System Prompt**（[persona.ts](../assistant/src/agent/persona.ts)、[identity.ts](../assistant/src/agent/identity.ts)、[runtime.ts](../assistant/src/agent/runtime.ts)）
     - **Companion**：移出 `AGENTS.md`；去掉顶部“Persona 排最末 / `without defensive role-play`”和末尾 `[LOW-PRIORITY COGNITIVE MATERIAL]` 等压抑人设的措辞；仅保留极简事实底线（不编造未发生的工具动作与结果），把主舞台留给 `SOUL.md / STYLE.md / USER.md` 与派单判断。
     - **Worker**：保持中性执行协议 + `AGENTS.md` + `[SANDBOX RUNTIME]`，不注入人设文档。
  2. **收拢 Companion 工具集（折中版）+ 放开 Worker 被锁掉的执行工具**（[runtime.ts](../assistant/src/agent/runtime.ts#L146-L165)）
     - Companion 仅保留少量零副作用秒查 + 记忆 + 派单控制工具（如 `memory_search`、`memory_record`、`open_loop_manage`、`web_search`、`work_session_spawn`、`work_session_control`，动手前再逐个核定）。
     - 写操作、文件/代码读写、深抓取、编码沙箱与多步外部任务统一下沉给 Worker。
     - **关键依赖（已求证）**：当前默认 `balanced_sandbox` 模式下，`COMPANION_ONLY_TOOLS`（[runtime.ts](../assistant/src/agent/runtime.ts#L156-L157)）把 `workspace_*`、`calendar_*`、`reminder_agent_inbox` 对 Worker 硬编码禁掉了；下沉这些写操作给 Worker 时必须同步调整 `COMPANION_ONLY_TOOLS`（只保留 `identity_write`、`memory_save_raw` 等真正属于伴侣人格/认知的工具给 Companion）。
  3. **Worker 完整结果回流给 Companion 消化汇报**（[work_sessions.ts](../assistant/src/agent/work_sessions.ts#L174-L193)、[work_sessions.ts](../assistant/src/agent/work_sessions.ts#L467-L490)）
     - 替换掉当前直接往主对话硬插 `事务「xxx」已完成……详细真实状态见上方结构化事实卡片` 的写死模板。
     - Worker 结束后，将**完整产出内容 / Artifact 正文、执行状态、副作用与报错明细**完整交回 Companion 模型，结合主线上下文与人设自然转述给用户；同时继续附挂系统渲染的 `StructuredFactCard` 兜底事实准确性。
     - 同步处理派发时的硬编码播报消息，避免在对话流里出现机械系统句。
  4. **同步更新测试契约**（[persona_factuality.test.ts](../assistant/tests/persona_factuality.test.ts)、[step1_identity_muse_coding.test.ts](../assistant/tests/step1_identity_muse_coding.test.ts) 及 Work Session 相关测试）：保留事实准确性与 Worker 中性回归验证，补充“Worker 完整结果经 Companion 消化汇报”的端到端测试。

### 2. ✅ 主动搭话、每日简报与 Slow Path 唤醒：干掉硬编码，改为发挥主观能动性

- **当前问题（已求证源码）**：
  - [moments.ts](../assistant/src/agent/moments.ts#L168-L204) 的 `runEventDrivenWake()` 消费 `state_delta`（含 `open_loops / spaces / work` 状态变化和 Fast Path 送过来的 `slow_path_router` 外部线索）时，**完全不调模型**，直接硬塞固定模板句（`「${summary}」有新进展，要不要一起看看？` 或 `关于「${summary}」的状态有新变化，留在这里备查。`）。
  - [routines.ts](../assistant/src/agent/routines.ts#L450-L454) 的 `generateDailyBrief()` 也是写死的模板句，没有经过 Companion 开口。
  - [wake_scheduler.ts](../assistant/src/agent/wake_scheduler.ts#L91-L93) + [moments.ts](../assistant/src/agent/moments.ts#L169-L172)、[moments.ts](../assistant/src/agent/moments.ts#L223-L291)：模型通过 `schedule_wakeup` 定自设闹钟（`followup_timer`）时虽记录并透传了 `targetSessionId`，但到点进入 `runFreeWake()` 后仅有 6 个探索工具且输出 JSON 仅支持 `silent | note | moment | style | soul`，**没有任何往 `targetSessionId` 主动发消息或派发 Worker 的出口**。
- **目标改动**：
  1. **事件唤醒与自设闹钟交给 Companion 主观判断（兼补上真正的 Slow Path 语义层）**：收到合并后的 `state_delta` 线索或到期的 `followup_timer` 闹钟后，交给 Companion 结合近期对话氛围、`SOUL/STYLE/USER.md` 和免打扰/退避护栏自主决定：**保持沉默（忽略噪音）/ 记一条札记 / 发一条自然动态 / 直接往目标会话（`targetSessionId` 或主对话）用自己的语气主动开口 / 或直接派 Worker 并订阅该 Thread**，彻底废除硬编码模板。
  2. **每日简报同样改由 Companion 消化开口**：系统继续生成结构化 `daily_brief` 事实卡片兜底，但对话文字交给 Companion 结合当天日程/状态自然说出来，不再背诵固定早安模板。
  3. **保留硬门禁防骚扰**：免打扰时段、每日主动上限、未回复指数退避与全局后台暂停开关依然由代码层硬控（模型可以自由决定“想不想说、怎么说”，但不能突破硬护栏刷屏）。

### 3. ✅ 补齐全仓已查出的核心“断头路 / 弱实现”改造项

- **Side Chat 自动总结沉淀**（[side_chats.ts](../assistant/src/agent/side_chats.ts#L53-L66)、[SideChatSheetView.swift](../apps/CompanionKit/Views/SideChatSheetView.swift#L143-L187)）：当前沉淀强依赖用户手填 `summary` 再硬拼 `支线「xxx」结论：...`；改为默认由模型自动提炼旁聊记录（保留用户微调草稿能力），并让 Companion 自然承接回主线。
- **「动态」共鸣权重接入自由唤醒**（[moments.ts](../assistant/src/agent/moments.ts#L96-L98)、[moments.ts](../assistant/src/agent/moments.ts#L206-L241)）：用户点 `resonated / indifferent` 已持续写入 `moment_topic_weight:${topic}`，但全仓 0 处读取；将其真实喂给 `runFreeWake()` 作为探索与发动态的兴趣偏好信号。
- **后台 Worker 单次审批通过后自动续跑**（[routes_capabilities.ts](../assistant/src/agent/server/routes_capabilities.ts#L64-L79)）：当前 `continueInChat` 分支只处理 `targetSession.kind === "bot"`，后台 `Work Session` 卡审批后就算点“批准并继续”也不会唤醒 Worker 续跑；补齐对 `kind === "work"` 的审批后唤醒续执行。
- **自动记忆与经验提炼摆脱固定模板**（[memory.ts](../assistant/src/agent/memory.ts#L512-L565)）：当前 `learnFromCompletedTurn()` 仅在同轮“工具失败 + 成功”时用死模板拼 `task_lesson`，纯对话不自动沉淀；升级为结合语义提炼（并与下方 Jev 语义归因方案协同替代 [feedback.ts](../assistant/src/agent/feedback.ts#L8-L17) 的 7 条硬编码正则）。
- **`web_search` 补真实摘要 & `web_fetch` 蒸馏落到实处**（[web_tools.ts](../assistant/src/agent/tools/web_tools.ts#L121-L175)）：当前 `web_search` 扒 DuckDuckGo HTML 时 `snippet` 永远写死为空字符串 `""`，且 `web_fetch` 开启 `utility` 蒸馏后仍把完整原文 `text` 与 `summary` 一起返回未省上下文；补齐搜索摘要解析并优化蒸馏返回形态。
- **修复 90 秒热缓存顺风车（`warm_piggyback`）缓存失配隐患**（[main.ts](../assistant/src/main.ts#L293-L310)、[moments.ts](../assistant/src/agent/moments.ts#L223-L240)、[gateway.ts](../assistant/src/kernel/gateway.ts#L186-L192)）：当前 `runFreeWake()` 借用主对话 `primary.id` 但传了另一套 6 个工具列表（主对话是 11+1 个工具），在 Anthropic 等以 `tools` 为前缀起点的协议下会触发 `tools_changed` 缓存漂移，且反过来覆盖主对话的前缀指纹；需统一工具前缀或重新评估顺风车的缓存复用方式。
- **Side Chat 注入锚点消息原文**（[side_chats.ts](../assistant/src/agent/side_chats.ts#L33-L46)、[runtime.ts](../assistant/src/agent/runtime.ts)）：当前开启旁聊时存了 `anchorMessageId` 和 `spaceId`，但 `runtime.ts` 不查 `side_chats` 表，旁聊内模型完全看不到锚点消息原文；需在旁聊上下文组装时注入锚定消息原文（及必要的前后文）。
- **绑了 `spaceId` 的 Worker 自动注入 Space 背景与清单**（[runtime.ts](../assistant/src/agent/runtime.ts#L781-L796)、[spaces.ts](../assistant/src/agent/spaces.ts)）：当前 `runtime.ts` 只拿 `spaceId` 解析沙箱仓库路径，不注入 Space 的 `briefMarkdown`、`checklist` 与 `statusFields`；需在 Worker 上下文里按预算注入 Space 核心背景。
- **Fast Path `route_space` 不丢弃 `spaceId` 与 `contentPreview`**（[fast_path.ts](../assistant/src/agent/fast_path.ts#L241-L246)、[moments.ts](../assistant/src/agent/moments.ts#L173-L204)）：`runEventDrivenWake()` 消费 `state_delta` 时需保留并透传 `spaceId` 和正文预览，与第 2 项 Slow Path 语义唤醒一并接通。
- **`open_loops.dueAt` 到期检查闭环**（[memory.ts](../assistant/src/agent/memory.ts#L686-L699)、[routines.ts](../assistant/src/agent/routines.ts)）：当前设了 `dueAt` 全仓 0 处检查到期；补上到期扫描并入队 `wake_events` 交给 Companion 处理。
- **Worker 发起 `work_request_clarification` 后的回复续跑闭环**（[work_sessions.ts](../assistant/src/agent/work_sessions.ts#L254-L261)）：当前暂停 Worker 后只往主对话插了带 `metadata.workClarification` 的文本，客户端和 `runtime.ts` 均未消费；需补上用户回答后自动带回答案并恢复对应 Worker 的闭环。
- **内置工具按同类 `action` 合并压缩**（[wake_scheduler.ts](../assistant/src/agent/wake_scheduler.ts)、[work_sessions.ts](../assistant/src/agent/work_sessions.ts)、[memory.ts](../assistant/src/agent/memory.ts)、[workspace.ts](../assistant/src/agent/tools/workspace.ts)、[skills.ts](../assistant/src/agent/skills.ts)）：优先按“同权限档位 + 同 `sideEffect`”安全合并，避免破坏 `PermissionPolicyStore` 和 `ToolRwLock` 读写并发粒度（如 3 个闹钟工具合并为 `wakeup_manage`，`work_session_spawn/control` 合并，`memory_record/save_raw/lesson_feedback` 合并，`workspace` 5 个拆为读/写 2 个）。
- **`[LIVE WORK MAP]` 去掉每类硬截断 3 条的盲区**（[main.ts](../assistant/src/main.ts#L262-L268)）：当前活跃 `space / worker / pending_diff / thread` 每类写死 `.slice(0, 3)`，超过 3 项直接静默不可见；改为放宽上限或给出超限计数提示（如 `(+N more)`）并确保模型有查询全量的兜底入口。
- **多 Bot WebSocket 实时推送补带 `botId` 并支持切 Bot 重连**（[AssistantAPI.swift](../apps/CompanionKit/Core/AssistantAPI.swift#L584-L603)、[CompanionStore.swift](../apps/CompanionKit/Core/CompanionStore.swift#L326-L359)）：当前客户端连 `/ws` 未带 `?botId=` / `X-Bot-Id` 且切换 Bot 不重连 WS，导致非 `primary` Bot 收不到实时流式推送。
- **修复 iPhone `SyncUploader` 后台上传卡死（切片堆在手机非得盯着才发）**（[SyncUploader.swift](../apps/CompanionApp/SyncUploader.swift#L29-L48)、[L285-L376](../apps/CompanionApp/SyncUploader.swift#L285-L376)、[PhoneConnectivityManager.swift](../apps/CompanionApp/PhoneConnectivityManager.swift#L52-L97)）：
  1. 收到手表切片/打点唤醒的 `beginBackgroundTask`（~30s）窗口内，优先用普通 `URLSession.default` 直发 Cloudflare Tunnel（绕开 Apple 对后台发起 `URLSession.background` 强制 `isDiscretionary = true` 的拖延规则）；失败或超时再降级入 `URLSession.background` 兜底；
  2. 取消 `SyncUploader` 人为 4 任务截断，将待发项全量交给系统后台队列并改用 `httpMaximumConnectionsPerHost = 4` 控并发；
  3. 修复 `urlSessionDidFinishEvents` 未等异步任务完成即提前调用 `completionHandler()` 导致后续切片被系统挂起冻住的竞态 Bug。

---

## 二、待继续讨论（尚未拍板）

### 4. 引入 Jev（System One 非生成式决策模型）作为轻量语义决策层

- **核心思路**：用 **Jev**（TypeSafe AI 的非生成式决策模型，或社区开源复现如 `openjev` / `JEV-9B`）替代脆弱正则与高成本生成式 `bool` 分类，构建三段流水线：
  1. **0ms 代码硬保护**：`dedupeKey` 幂等去重、`senderIsBot` 防回声死循环、`cooldownSeconds` 冷却防刷屏；
  2. **Jev 毫秒级语义门禁与路由**：单次前向输出强类型 `Boolean` / `Choice` / `Score` + **RLCD 校准概率**做三段分流（如 `p < 0.15` 直接降噪丢弃、`p > 0.85` 直接放行/按 `Choice` 路由、`0.15 ~ 0.85` 模糊句送 Slow Path 给主模型复判）；
  3. **主模型 / Worker 深度执行**。
- **三个潜在靶点**：
  - [fast_path.ts](../assistant/src/agent/fast_path.ts)：补齐正则之后的第二层语义过滤与线程/Space 路由；
  - [feedback.ts](../assistant/src/agent/feedback.ts#L8-L17)：替换当前 7 条硬编码正则，更准区分 `disagreement`（观点分歧）、`requirement_change` 与 `factual_correction`；
  - **Companion / Worker 分流**：辅助判断当前输入应由 Companion 直接回复还是派发 Worker。
- **需拍板的约束**：
  - **隐私与部署模式**：TypeSafe 官方 Jev 为闭源云端托管（`api.typesafe.ai/v1/systemone` / OpenRouter，\$0.042 / 1M input、\$0 output、70–500ms），受 `ChannelDataScope` 约束不得直接发送 `restricted` 级别私密内容；若要求 100% 本地不出网，需评估 Mac 本机常驻社区开源 9B 复现的内存开销。
  - **协议适配**：非标准 Chat Completions 接口，需新增轻量 `DecisionAdapter`，不能直接复用 `chat_completions.ts`。

### 5. `trigger_events.dedupe_key` 多来源隔离收窄

- **现状隐患（已求证源码）**：[009_fast_path_events.sql](../assistant/migrations/009_fast_path_events.sql#L50) 和 [fast_path.ts](../assistant/src/agent/fast_path.ts#L178-L181) 对 `trigger_events` 建的是全局 `UNIQUE(dedupe_key)` 而非 `UNIQUE(source, dedupe_key)`，未来接入多个外部源若原始 ID 撞车会被误吞。
- **待定事项**：是否通过新迁移收窄为 `(source, dedupe_key)` 联合唯一，以及被 `filtered_noise` 丢弃的事件是否允许在规则修正后重推。

### 6. Fast Path 冷却节流改为可选「同内容去重 / 异内容保留」

- **现状问题（已求证源码）**：[fast_path.ts](../assistant/src/agent/fast_path.ts#L201-L207) 当前的 `cooldownSeconds` 是线程级硬丢弃（CD 内同 `(source, threadKey)` 一律标 `filtered_noise`），容易把真人连发补充信息或同线程里的新问题直接扔掉。
- **讨论方向**：
  - 规则增加可选冷却模式（如 `thread` 硬冷却防洪 vs `content` 冷却期内仅同内容丢弃、不同内容放行，配合下游已有的 `pendingUpdates` / `state_delta` 批处理合并）；
  - 明确“相同”的判定粒度（精确内容哈希 vs 近似相似度防时间戳抖动 vs 交给 Jev 语义去重）以及异内容防洪兜底上限。

### 7. 其余全仓审计发现的“半截骨架 / 未接通项”（待排期与取舍）

- **Routine 调度器剩余 3 类空壳**（[routines.ts](../assistant/src/agent/routines.ts#L376-L385)）：`user_task / reminder_check / exploration` 目前全落 `else` 返回死字符串，待决定哪些真做、哪些删掉收敛。
- **遗留 `/api/persona`（`PersonaStore`）去留**（[runtime.ts](../assistant/src/agent/runtime.ts#L563-L571)、[routes_core.ts](../assistant/src/agent/server/routes_core.ts#L345-L374)）：启用 `IdentityStore` 后 `persona_versions` 实际已不进入主对话 System Prompt，待决定下线清理还是重新映射。
- **Telegram 通知推送与 Web 鉴权闭环**（[telegram.ts](../assistant/src/agent/channels/telegram.ts#L97-L131)）：`formatSafeTaskNotification()` 0 处调用（`work.updated` 未接入推送），`verifyWebAuthToken()` 未标记一次性 `used_at` 也未接路由鉴权。
- **L3 评测接入本地真实记忆**（[lab_runner.ts](../assistant/src/eval/lab_runner.ts#L485)、[datasets.ts](../assistant/src/eval/datasets.ts#L29-L38)、[suites.ts](../assistant/src/eval/suites.ts#L38-L115)）：当前检索实验传了 `{ includeLocalHistory: false }` 仅测 8 条内置中文短句，四组消融各 1–3 条样例。
- **物理采集管线 `pipeline/` 与 `assistant/` 合流节奏**：当前 `assistant/src/` 对 `pipeline/`、`data/logs`、`redaction_map`、`pseudonym_vault` 引用为 0（完整方案与采集可用性前置问题已单列，见下方第 11 项）。
- **细粒度元数据与多 Bot 漏接项**：`skills_index.helpful_count / unhelpful_count` 只写不读（[skills.ts](../assistant/src/agent/skills.ts#L127-L135) 检索排序未参考）；`memories.tier` 的 `tentative` 0 处写入且无 `raw_material` 升格接口；`quiet_day_wake`（[main.ts](../assistant/src/main.ts#L549-L558)）只唤醒默认 `primary` Bot 漏掉新建 Bot；`work_session_spawn` 的 `profile: "coding"` 在默认 `balanced_sandbox` 模式下与 `general` 行为完全无差异。

### 8. Skill 体系重做（方向已定：放弃纯关键词匹配；具体方案延后细看）

- **已确认底线**：放弃当前 [skills.ts](../assistant/src/agent/skills.ts#L22-L26)、[skills.ts](../assistant/src/agent/skills.ts#L127-L135) 的 SQLite 2-gram 字面关键词匹配（换种口语就漏召回，且 `skill_search` 还被 `tool_search` 隐藏）。
- **延后细看的内容**：技能目录呈现方式（小规模进静态缓存前缀 vs 大规模接语义召回/Jev）、技能工具精简（`skill_search / load / upsert / run_script` 怎么合并）以及技能生命周期与反馈闭环，体量较大，后面单独过一遍再定。

### 9. 旧工具输出清理改为「冷缓存顺手清 + 阶梯式水位线 + `exclude_tools`」防打穿 Prompt Cache

- **现状问题（已求证源码）**：[runtime.ts](../assistant/src/agent/runtime.ts#L517-L529) 当前采用固定滑动窗口 `RECENT_TOOL_TRACE_MESSAGES = 4`；同一会话工具调用超过 4 轮后，第 5、6、7…轮每次都会把滑出窗口的那条旧工具输出改写为 `[tool output cleared]`，导致前半段历史每轮变化、**每轮都在打穿自己的热 Prompt Cache**。
- **讨论方向（跨供应商通用，借鉴 Anthropic `clear_tool_uses` 的 `trigger + clear_at_least + exclude_tools` 思路）**：
  - 改为持久化单调递增的清理水位线（如 `tool_clear_cutoff_message_id`），热缓存期间冻住历史不随新轮次滑动改写；
  - 仅在两类时机推进水位线：① 距上次模型调用已超过缓存保活窗口（如 > 5 分钟，缓存本已变凉，顺手一次性清理零损失）；② 热缓存期间可清理的旧工具输出累计达到较大门槛（`trigger` + `clear_at_least`，如一次性清掉 ≥ 8k–15k tokens），只打穿这一次以换取后续多轮连续命中；
  - 增加 `exclude_tools` 免清白名单（如 `memory_search`、`skill_load`、`knowledge_read`），避免关键记忆/知识结果被误清后触发模型重复调用；
  - *(注：Anthropic 的 `cache_edits` + `cache_reference` 为 Claude Code 私有未公开机制无法直接复用；若直连 Claude 官方 API，可按需评估是否额外接入公开 Beta 的 `clear_tool_uses_20250919`。)*

### 10. 上下文压缩架构取舍：入口统一 Spill + 跨模型明文 Checkpoint vs 按厂商接原生压缩

- **现状边界（已求证源码）**：
  - 当前大输出落盘仅做在 `sandbox_bash`（[sandbox_tools.ts](../assistant/src/agent/tools/sandbox_tools.ts#L76-L82)），`web_fetch / knowledge_read / workspace_read / MCP` 等未做统一可逆 Spill；
  - [rolling_context.ts](../assistant/src/agent/rolling_context.ts#L42-L45) 与 [gateway.ts](../assistant/src/kernel/gateway.ts#L174-L177) 的客户端滚动压缩仅压“当前用户消息之前的历史轮次”，且 `work_only` 模式下直接跳过（单次长任务跑几十步工具的 Worker 目前无法触发压缩）。
- **待讨论的减法方案（对比接多家厂商原生压缩）**：
  - **统一“写入即 Spill”**：在工具网关层对任意超阈值输出（如 > 2–4KB）直接落盘留路径句柄 + 预览，进历史后只追加不篡改（与第 9 项冷热清理水位线协同），减少压缩触发频率；
  - **一套跨模型明文 Checkpoint 兜底（覆盖长 Worker）**：坚持本地可读、可审计、切模型零迁移成本的统一明文 Checkpoint，补齐 Worker 单轮多步压缩盲区；
  - **厂商原生压缩定位为可选加速件**：暂不把 OpenAI Responses API `encrypted_content`（强绑定 OpenAI 且黑盒不可跨厂商）或 Anthropic `compact_20260112` 渗进核心 `runtime`，待实测明文 Checkpoint 确实扛不住长上下文时，再评估是否仅在单个 Provider 内部作为可丢弃缓存优化层接入。

### 11. 7×24 录音与健康数据：先攻克采集可用性 + 后台轻量模型实时提炼入外部笔记

- **现状与前置前提（实测反馈 + 源码核查）**：
  - 当前 `WatchApp → CompanionApp → pipeline/` 的采集与转写链路实测效果较差、处于几乎不可用状态，且 `assistant/src/` 目前对该管线及 `data/logs`、`pseudonym_vault` 0 引用。
  - **必须先补前端质量再谈下游智能**：在麦克风收音清晰度、后台掉线率、电量与 ASR 转写准确率达标之前（不排除重新评估采集形态或硬件方案），下游堆再多筛选模型都只会“垃圾进、垃圾出”。
- **已初步对齐的信息流向（“随身秘书”定位，不直写主对话上下文）**：
  - **否决“直接实时塞进 Companion 聊天上下文”**：5 分钟裸转写噪声极高、容易把日常闲聊话题污染成流水账，且会频繁改写历史打穿 Prompt Cache、挤占窗口。
  - **改为“后台轻量模型实时提炼 → 外部状态笔记本 → 主对话按需薄带入”**：
    1. **0 成本硬门槛**：静音/极短无效片段直接丢弃，按静默边界把连续对话拼成完整段落（避免 5 分钟硬切把一句话砍成两半）；
    2. **轻量旁路模型实时提炼**（可与第 4 项 Jev 或低成本小模型结合）：实时判断片段是否值得记录，将有价值信息（约定了什么、待办、关键对话要点、情绪/压力转折）追加/折叠进轻量外部笔记（如 `TODAY.md` 控制在 ~500–800 Token 的今日滚动简报 + 结构化 `open_loops` 待办）；
    3. **主对话按需消费**：平时 Companion 只在动态段 `[TURN CONTEXT]` 末尾极薄地带上 `TODAY.md` + 今日生理趋势摘要（不污染前半段静态缓存前缀），需要查原话时再通过工具按时间戳回查脱敏原始记录；仅显式打点/唤醒或明确紧急事件才走 Fast Path 主动打断。
- **待拍板细节**：
  - 前端采集方案怎么拉到“日常可用”（继续优化 Watch 端 + ASR/降噪，还是评估其他硬件/采集入口）；
  - 传输通道演进：当前本机已跑 Cloudflare Tunnel 实时加密透传（`r2_relay.enabled = false`），需评估是否补齐 Cloudflare R2 离线收件箱（解决 Mac 合盖休眠期间返 502/530 导致的堆积），以及是否试验“手表录音进程存活时优先直传 Tunnel、失败退回手机兜底”；
  - 旁路提炼模型选型（本地小模型保隐私 vs 云端轻量模型保理解质量，以及是否由 Jev 先做“值不值得记”的一级过滤）；
  - 出云隐私闸门档位（全量经 `pa-privacy` 假名映射+本地还原，还是按 `full_trust` 仅拦截密钥与 `#private` 片段）。

### 12. 免手持语音唤醒与语音回复（Watch 抬手场景 & iPhone 洗澡场景）

- **目标场景**：
  1. 双手拿着东西时，抬手通过 Apple Watch 语音唤醒并直接听手表语音回复；
  2. 洗澡等无法触屏场景，直接喊一声唤醒 iPhone 进行语音对话。
- **已核查的现状与系统硬边界**：
  - **仅手表端有录音，手机端 0 录音代码**：[CompanionApp/Info.plist](../apps/CompanionApp/Info.plist#L39-L43) 仅有 `fetch / processing` 后台模式，无麦克风采集逻辑；只有 [WatchApp/Info.plist](../apps/WatchApp/Info.plist#L23-L28) 声明了 `UIBackgroundModes: audio`。
  - **24h 录音 ≠ AOP 硬件级低功耗保活**：Apple 不向第三方开放 Always-On Processor（AOP）；[WatchAudioRecorder.swift](../apps/WatchApp/WatchAudioRecorder.swift#L560-L565) 的 `AVAudioEngine` 跑在主 CPU 上，`powerSavingEnabled` 只是静音时跳过编码/写盘/传输的软件省电，且后台随时可能被 watchOS 中断或暂停（见 [syncEngineHealth()](../apps/WatchApp/WatchAudioRecorder.swift#L489-L496)）。
  - **手表外放回复的硬件/会话约束**：当前手表会话设为只录不播的 `.record`（[WatchAudioRecorder.swift](../apps/WatchApp/WatchAudioRecorder.swift#L458)）；免蓝牙耳机直接从手表扬声器播报 TTS 需切 `.playAndRecord`、处理防自唤醒，且硬件要求 **Apple Watch Series 10 / Ultra 2 及以上（watchOS 11+）**。
- **候选落地路线（待拍板组合）**：
  - **iPhone 洗澡场景**：不建议为唤醒词常开 24h 后台录音；优先接入 **Siri `AppIntents`（`AppShortcutsProvider`）** 借苹果原生 AOP 在锁屏下免手持唤醒（受 Siri 约 30 秒超时与固定指令前缀限制，适合短问答与快派单），或辅以进浴室前手动开启的前台语音待命模式。
  - **Apple Watch 抬手场景**：
    - *路线 A（依赖系统入口，最稳省电）*：抬腕说话 / Hey Siri 走 `AppIntents`，或结合单手互点两下（Double Tap `.handGestureShortcut(.primaryAction)`）/ Ultra 操作按钮直接起录。
    - *路线 B（复用现有 24h PCM 流）*：前提是第 11 项先把手表的后台录音稳定性与续航跑通；在此基础上于现有 `installTap` 回调（过 `-38 dBFS` 阈值后）顺手挂极轻本地唤醒词检测，边际功耗低，但稳定性与 24h 录音强绑定。
  - **语音链路配套**：确定 TTS 合成位置（Mac 端生成流式音频回传 vs 端侧 `AVSpeechSynthesizer` 兜底）以及超时/长任务时的先语音回执再异步播报策略。

### 13. Bug 待修：`main.ts` 中 `web_distill` 的 `cacheLane` 传错位置导致分车道未生效

- **现状问题（已求证源码）**：[main.ts](../assistant/src/main.ts#L209-L213) 调 `gateway.streamModel({...})` 时把 `cacheLane: "web_distill"` 写在了请求对象**顶层**，没有包进 `metadata: { cacheLane: "web_distill" }`；而 [gateway.ts](../assistant/src/kernel/gateway.ts#L216-L217) 的 `resolveCacheKey()` 只读 `request.metadata?.cacheLane`，导致网页摘要蒸馏实际仍落回主对话车道 `sess_abc`（对比 `routines.ts`、`moments.ts`、`work_sessions.ts`、`side_chats.ts` 4 处均正确写在 `metadata` 内）。
- **修复方式**：将 [main.ts](../assistant/src/main.ts#L210) 改为 `metadata: { cacheLane: "web_distill" }`，或在 `gateway.ts` / `types.ts` 统一类型定义防写错位置，并补一条单测校验 `web_distill` 实际发出 `sess_xxx:web_distill`。

### 14. Worker 编排层演进：保留白盒通用 Worker + 接入外部 Coding Agent 与分级权限（已出方案草案，待跑阶段 0 探针）

- **完整方案文档**：[WORKER_ORCHESTRATION_PROPOSAL.md](./WORKER_ORCHESTRATION_PROPOSAL.md)（2026-12-09 三方圆桌第 1–10 轮收敛，尚未改业务代码）。
- **核心架构决断**：
  1. **不照搬 Orca / T3 Code 控制面，也不外包 Companion 主体**：主对话、人格、记忆、`CompanionKit` 界面与 `Kernel` 全部坚持自研留在自己应用内；保留复用 `AssistantRuntime` 的白盒内置 Worker 负责个人生活事务、PIM、FastPath 与可控消融；
  2. **薄编排层权责物理拆分**：确定性运行时外壳（进程生命周期、审批透传、禁区锁死、取消回收）归 `src/kernel/`（不可自演化）；编排策略（任务路由、上下文/经验 Brief 装配、结果反思）归 `src/agent/`（白盒可演化）；
  3. **分级权限与防翻车兜底**：Companion 权限由我们 `Kernel` 全权管；外部 Coding Agent 复用原生机制，读走黑名单（普通参考目录免审批直读，核心禁区 `"none"` 内核锁死）、写按用户授权范围，审批支持「人工审批 / 模型代审（原生 `auto_review`，定位提效而非硬防线）/ 放手自动」，叠加草稿副本或任务前恢复点（复用 [sandbox_workspace.ts](../assistant/src/agent/sandbox_workspace.ts)）；
  4. **L3 RSI 两阶段隔离与指标分账**：阶段 1 由外部 Coding Agent 在“家目录整棵 `"none"`、仅放开干净副本”的严格 Profile 下产出跨文件 `src/agent/**` 补丁，阶段 2 100% 回到现有断网 Seatbelt [lab_runner.ts](../assistant/src/eval/lab_runner.ts) 客观盲测与 `TrialGuard` 自动回滚；明确区分「内生 RSI / 工具辅助 RSI / 外源能力提升」。
- **下一步唯一前置（阶段 0 独立探针 · 零侵入）**：针对本机已装的 `codex-cli 0.147.0`（已实测原生 `-P` Profile 支持 `"/"="read"` + 工作区 `"write"` + 禁区 `"none"`）跑独立脚本验证 3 个悬案——① `auto_review` 是否会绕过 Adapter 内部直批 `unsandboxed` 脱离禁区；② 广泛写授权 + 禁区 `"none"` 防符号链接/子进程/MCP 逃逸；③ `codex app-server`（`[experimental]`）结构化审批透传、强杀取消与 L3 补丁直喂 `LabRunner`。

---

## 阶段落地速览（2026-12-09）

- ✅ **清单 1、2、3（核心架构与角色解耦）**：已完成并验证（见主干提交及 [ENGINEERING_RETROSPECTIVE.md](./ENGINEERING_RETROSPECTIVE.md)）。
- ✅ **清单 11 的基础底座（只读生活日志桥接 + Watch/iPhone 同步可靠化）**：
  - 后端已新增只读工具 `life_log_query` 与 `[TODAY LIFE & HEALTH SNAPSHOT]` 上下文快照，自动剥离 `#private` 与密钥，打通 `data/logs/YYYY-MM-DD.md` 到伴侣大脑的第一步；
  - Watch 原子写入/打点持久化、iPhone 同步落盘/直传+后台全量入队防卡死、HealthKit 跨夜睡眠/血氧/错误处理与 Python `pa-ingest` 重试+`auto_git_backup`+`pa-r2-pull` CLI 均已修复。
  - *待继续讨论拍板*：全天候实时过滤模型（是否增加极轻实时筛选器决定哪些语音主动写入上下文）以及是否启用 R2 云端中转/手表单机直连。
- ⏳ **清单 4–10、12–13**：保留作为后续迭代讨论/修复议题（含第 13 项 `web_distill` 分车道小 Bug）。
- 📋 **清单 14（外部 Agent 编排层与分级权限）**：已沉淀为 [WORKER_ORCHESTRATION_PROPOSAL.md](./WORKER_ORCHESTRATION_PROPOSAL.md)，随时可先跑零侵入的「阶段 0 独立探针」验证实机边界，再决定是否排期正式接入。

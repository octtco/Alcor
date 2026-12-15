# Mori 后端重构架构规格书：业务流程 · 数据流向 · 事务边界 · 模块划分

> **文档版本**：V1.1（首版取消内容敏感度判定，保留预留字段）  
> **日期**：2026-12-16 · 分支：`refactor/minimal-core`  
> **上游输入**：[BACKEND_REFACTOR_BRIEF.md](./BACKEND_REFACTOR_BRIEF.md) · GPT 独立评审与 30 条回放规格（A01–D05）  
> **核心铁律**：① 第一优先级是日常真实好用；② 人类认知资产以 Markdown 为唯一可写真源，SQLite 仅作可重建索引与机器运行态账本；③ 安全底座 `kernel/` 不可自改、单向依赖；④ 分期推进（Phase 1 认知与约束闭环 → Phase 2 运行时替换与 Codex 外部执行器 → Phase 3 技能复用与克制主动性）。

---

## 首版决策与取舍（取消内容敏感度判定 · 仅保留预留字段）

首版**不判断自然语言内容有多敏感**：取消输入与附件名的语义敏感度预检（不再因出现「密码」「病历」等词而拒收、降级或切换模型）、取消按内容密级动态路由模型的出站矩阵、取消摘要密级继承；无需用户逐条标注，不把所有数据统一改为 `public`，首版也不新增分类器或分级设置页。

**字段预留策略（零逻辑、保兼容）**：
- **既有 SQLite 表与 Swift DTO**（`sessions`、`messages`、`routines`、`approvals_executions`、`turn_traces`）中的 `data_class` / `dataClass` 字段原样保留（`RoutineDTO.dataClass` 等在现 Mac/iOS 端为非空字段），新记录统一沿用默认值 `"personal"`，保证客户端零破坏兼容，但不参与首版拦截或模型路由；
- **新建 Markdown frontmatter 与 `cognitive_index`** 保留可选字段 `classification`（首版默认省略 / `null`，**零自动赋值、零读取过滤、零出站路由逻辑**），为未来如具备可信本地模型时平滑启用留出结构位置。

**首版保留的两项「与内容无关」的硬隔离**：① **`visibility`（当前会话能访问什么）**；② **`scope`（哪些约定适用于这件事）**。由各调用方固定组装必要输入；用户配置云端模型时，本轮消息、选中附件、适用记忆、历史片段及工具返回值均可能随请求发往该服务（内置执行器亦同），在模型配置处一次说清，日常聊天不逐条弹窗。

| 去向 | 首版允许传递的内容 | 默认不传的内容 |
| :--- | :--- | :--- |
| **主聊、旁聊和内置任务使用的已配置模型** | 当前会话可见且任务所需的输入、历史、规则、文件片段和工具结果 | 未共享旁聊、无关项目、完整历史库；配置失效时**不静默改投**其他服务 |
| **后台学习** | 本地合并与归因；需模型归纳时**沿用该任务已选模型**，只传必要的纠错或结果片段 | 不为省成本自动改投其他服务；不上传整份工具日志、环境变量或完整原始请求响应 |
| **外部执行器（Phase 2）** | 任务目标、适用规则正文、任务指定的文件与工作区、必要的进度信息 | 原始纠错对话、原话摘录、全量记忆、个人目录与无关工具；另行验证执行器实际文件访问边界 |
| **Bark 推送** | 固定状态文案（如「有一项任务待确认」）及打开本机应用的深链入口 | 对话正文、任务标题、文件名、工具参数、可直接批准操作的链接 |

**明确凭证与已知边界保护照旧保留**：已知凭证通过 macOS Keychain 交给指定客户端使用，保留现有针对明确凭证字段、已知密钥模式（如环境变量/托管密钥）与 SSRF/工具参数的保护；不对自然语言做通用敏感度识别或自动脱敏承诺。

**旧数据保守兼容**：若存量库已有带旧出站限制（`restricted`）的记录，迁移不得批量改成公开、默认可发云端或借摘要间接外发；首版先将其及已知派生内容留在本地，排除出自动投递与历史重放，待用户重新选择可用范围（无存量数据时跳过此步）。

---

## 一、业务流程（6 条核心端到端主链路）

Mori 后端的所有运行行为收束为 6 条边界清晰的主链路，不另起割裂的平行系统：

### 1. 主聊 / 旁聊交互流（Foreground Turn）
1. **接收与持久化**：按现有消息格式、附件可读性与大小限制校验；用户消息写入 SQLite `messages`（`data_class` 保持默认值）。**不因输入出现「密码」「病历」等词或附件文件名而自动拒收、分级或换模型**。
2. **串行排队**：进入单会话队列；若该会话正在运行，按当前回合支持的 `steer` 语义处理。
3. **上下文装配**：
   - **确定可见范围**：根据会话、旁聊、项目和用户选定材料确定可用集合，按当前已配置槽位选择模型；
   - **统一约束解析**：调用 `resolveConstraints(snapshot, audience)`（`audience` 为 `main_chat` 或 `side_chat`），按结构化条件精确查出有效用户约定，处理临时覆盖、严格子集优先与交叉范围冲突；
   - **有界历史 + 按需证据**：按 `(created_at, rowid)` 倒序分页取有界尾窗（替代当前 `turn_loop.ts` 全量 `listMessages` 读取），补齐窗口边缘 `tool_call`/`tool_output` 配对；固定静态前缀，动态约束与证据追加在当前轮 `[TURN CONTEXT]`，维护单调 Prompt Cache 工具清理水位线。
4. **流式推理与工具循环**：
   - 每次模型调用经 `KernelGateway`（确认已配置目标端点，绝不静默切服务商 → `BEGIN IMMEDIATE` 预算预留 → 分车道 `promptCacheKey` → 结算与 `turn_traces`）；
   - 工具调用经 `ToolGateway`（权限、SSRF/已知密钥保护、副作用状态机）；若命中用户明确约定写入工具，**同步持久化 `.md` + 索引成功后**再向用户确认「记住了」；
   - 命中需审批工具、提醒确认卡、浏览器 `hand_off` 或 `unknown` 副作用 → 落盘待办、关闭本批剩余动作许可、优雅结束本轮（不再发下一次 LLM 请求）。
5. **回合提交与学习入队**：在同一 SQLite 事务内提交 `assistantMessage`（附 `factCard` / `toolTrace` / `inlineApprovals`）并写入 `learning_outbox`（不依赖不稳定的 `onIdle`）。

### 2. 后台任务全生命周期流（统一 `WorkSession` + `WorkAttempt`）
所有异步任务统一走 `WorkSession`。按耗时与交互需求决定前后台，按所需工具、授权范围、隔离与预算选择执行器：

```mermaid
flowchart TB
    In["任务请求或前台升级"] --> D1{"需要后台执行吗？"}
    D1 -->|"单步、可预测"| FG["Companion 前台完成"]
    D1 -->|"多步、长耗时或需要等待"| D2{"哪种执行器满足工具、授权和预算要求？"}
    D2 -->|"生活事务或通用任务"| Int["InternalExecutor"]
    D2 -->|"需要工程能力且已开放项目工作区"| Ext["ExternalExecutor · Phase 2"]
    D2 -->|"没有可用执行器"| Stop["保留进度，说明缺少的能力或授权"]
```

- **派单与版本围栏**：
  - 生成/递增 `sessions.revision`，创建 `work_attempts`（含唯一 `attemptId`、`ownerGeneration`、`executorKind`、`budgetCapMode`）；
  - 调用同一个 `resolveConstraints(snapshot, audience)` 针对接收者裁剪，编译版本化 **Task Brief**（目标、有效规则版本、本次临时覆盖、已确认约束、已完成副作用清单——涉及规则时**只向外部执行器提供约定正文，排除原话摘录、来源指针和无关上下文**），同步写入 `delivery_feedback` 投递审计；
  - 若任务指定硬预算而候选执行器不可强制封顶（`observable` / `unknown`），直接排除或明确告知缺口，绝不把超时熔断冒充预算封顶。
- **中途修改、插话与取消**：
  - 用户发“别发了”或修改目标 → 先递增 `revision`、撤销未执行许可、协议取消当前 `attempt`、核实已派发外部动作状态；
  - 旧 `attempt` 晚到的完成事件与产物按 `attemptId` 归档为旧版，已发生副作用单独核实，**严禁覆盖当前交付物或触发学习**。
- **交付与自然汇报**：
  - 完整产物落盘为版本化文件（Mac UI 直接可读完整原文与 Diff）；
  - 若存在 `unknown` 副作用或步数耗尽（`limit_reached`），任务禁止进入 `completed`；
  - 正常完成时，汇报前重查 `revision` 与未消费补充，由 Companion 走独立 `digest` 缓存车道自然转述结论。

### 3. 审批、人工接管与故障核实流
- **挂起**：待审批工具在 `approvals_executions` 落盘 `pending`（含 `bindingHash`、`attemptId`、`targetVersion`、`expiresAt`），推送 `inbox.updated`；
- **跨休眠/跨小时恢复**：用户点击批准时，先在事务内核对：① 原审批仍 `pending` 且未过期；② 对应执行器连接/会话代次仍有效；③ 目标资源版本与参数摘要未漂移。任一失效即关闭旧卡、拒绝盲执行，必要时按新状态重提审批；
- **崩溃核实**：外部写入在执行前先置 `pending`，回执前崩溃则重启标为 `unknown`；由 `Watchdog` 按业务 `idempotencyKey` 查目标状态/回执，无法确认则保留 `unknown` 等人工裁决，绝不自动重发。

### 4. 认知变更、冲突裁决与三态治理流
- **三种寿命、两种权威**：
  - **本次临时覆盖**：如“给老板看只写一句”“这份太长了”，仅写入当前任务 `revision`（SQLite），**绝不修改 `memory/rules/*.md`**；本次投递记录被覆盖规则为 `suppressed`，下个新任务自动恢复原约定。
  - **明确长期约定（`authority: user_explicit`）**：如“以后 WeBox 发版说明先写影响范围再写验证步骤”，同步落盘 `.md` + 刷新索引即时生效；同 `(scope, key)` 更新以串行写锁生成新版本并关闭旧版；跨范围仅严格子集优先；交叉范围冲突（如“WeBox 全中文” vs “所有对外公告英文”）禁止靠时间戳/相似度裁决，仅影响当前交付时问一次。
  - **推断观察候选（`authority: inferred`）**：模型归纳、轨迹提取、工具成功或用户沉默均不得自动升级为用户明确指令。
- **三态治理（严格区分）**：
  - **回滚**：从 `memory_history/<id>/v<N>.md` 恢复旧内容为新版本，保留完整历史；
  - **停用**：修改 `.md` frontmatter `state: disabled` 并同步索引，阻止继续投递；
  - **彻底遗忘**：明确范围（仅删规则/笔记 vs 连带原对话）→ 先落墓碑 → 删除 `.md` 与其单条历史快照 → 清理 SQLite 索引/倒排/缓存引用；对不可证已清除的外部历史、旧备份或云供应商副本诚实展示剩余范围。

### 5. 异步消化、长轨迹回收与归因流（Learning Flywheel）
- **持久化消费**：`learning_worker` 按单调游标消费 `learning_outbox`（带 `idempotencyKey` 与失败重试），启动时自动补处理重启前积压事件；
- **长轨迹本地预归并**：对外部或内置多步日志，先在本地合并同一任务内的重复重试（20 次重试只计 1 次独立任务样本）、提取用户改口、失败→成功变化、最终 Diff 与测试结论；无新信号直接跳过模型调用；有信号时按固定字段选取必要证据片段（初值 ≤ 2,000 输入 tokens，来源指针仅保存在本地），**沿用原任务已选模型**归纳生成 `inferred` 候选；原模型不可用或外部执行器无已配置模型可复用时，保留本地记录、跳过本次模型归纳（**绝不自动改投其他便宜模型**）；候选、摘要与索引延续源会话 `visibility`（多来源取交集）；提交前重查撤销墓碑与不可信来源（网页正文永不可生成用户规则）；
- **延迟反馈归因**：用户次日指出产物 v1 有误 → 反馈事件绑定到 `artifactId@v1` 与当时 `delivery_feedback` 行，不乱绑聊天最后一条消息；严格拆开 5 层状态：`selected` / `delivered` / `verified_followed` / `user_accepted` / `lift_over_baseline`（用户沉默记 `unknown`）。

### 6. 看门狗与克制主动性流
- **Watchdog（Kernel 确定性守护）**：监听服务启动、进程退出、macOS 休眠唤醒；区分等待用户、机器休眠、网络断开与真实超时；清理失效审批、核实 `unknown` 副作用、取消受管子进程组后核对残留资源；
- **克制主动性（Phase 3）**：显式提醒走 `Routines`；推断待办先在相关对话中浮现；触发前检查已完成/已取消/已提醒/免打扰，按 `(itemId, triggerWindow)` 去重，不因一次忽略反写永久偏好。

---

## 二、数据流向与单一可写真源（Single Source of Truth）

**核心原则：每类数据只有一个可写真源（Single Writer），禁止 Markdown、SQLite、Git 同时接受同一份数据的写入。**

```mermaid
flowchart LR
    subgraph HumanTruth["A. 人类认知资产（唯一可写真源 = 磁盘 Markdown）"]
        ID["identity/*.md\nSOUL / STYLE / USER / AGENTS"]
        MEM["memory/{rules,notes,skills}/*.md\nYAML Frontmatter + 正文"]
        HIST["memory_history/<id>/vN.md\n按条目独立快照（不用整仓 Git）"]
        TOMB["memory_meta/revocations.jsonl\n备份外最小墓碑（无敏感正文）"]
    end

    subgraph DerivedIdx["B. 只读可重建索引（SQLite 派生，随时可删表重建）"]
        CIDX["cognitive_index\n结构化 scope/visibility/key/state\n(+ 预留可选 classification)"]
        LIDX["lexical_terms + messages_fts\n实体别名精确索引 + 中文二元词倒排 + FTS5"]
    end

    subgraph RuntimeTruth["C. 机器运行态与强事务账本（唯一可写真源 = SQLite）"]
        CORE["sessions / messages / side_chats\napprovals_executions / budget_ledger / turn_traces"]
        EXTT["work_attempts / delivery_feedback\nlearning_outbox / object_links"]
    end

    subgraph BlobTruth["D. 大对象文件（磁盘正文 + SQLite 哈希引用）"]
        BLOBS["workspace/ · work_artifacts/<id>.vN.md · tool_spills/<id>.txt"]
    end

    MEM -->|"单向同步 / 启动校验"| CIDX
    MEM -->|"单向同步"| LIDX
    CORE -->|"单向同步"| LIDX
    TOMB -.->|"写入前拦截 & 恢复备份前清洗"| MEM
    TOMB -.->|"恢复前过滤"| CIDX
    CIDX -->|"resolveConstraints()"| EXTT
    CORE <--> EXTT
    EXTT -.->|"指针与内容哈希"| BLOBS
```

### 1. 存储分层与写入归属清单

| 数据类别 | 唯一可写真源 | 唯一写入模块 | 派生/消费方 | 备份与遗忘策略 |
| :--- | :--- | :--- | :--- | :--- |
| 身份与协作档案 | `identity/*.md` | `cognition/identity_store.ts`（含外部编辑同步） | `runtime/context_assembler.ts` | 单文件快照 + 审批提案 + 版本回滚 |
| 明确约定 / 记忆笔记 / 技能 | `memory/{rules,notes,skills}/*.md` | `cognition/markdown_store.ts`（含外部编辑同步） | `cognitive_index.ts` → `constraint_resolver.ts` | 按条目快照 `memory_history/<id>/`；遗忘精准粉碎单条文件与快照 + 落墓碑 |
| 防复活撤销墓碑 | `memory_meta/revocations.jsonl` | `cognition/markdown_store.ts` | 写入门禁、消化提交前校验、备份恢复清洗 | **独立于业务快照目录**；仅存 `sourceRef` / `keyHash` / `purgedAt`，零敏感正文 |
| 会话、消息、旁聊、审批、预算、Trace | SQLite 既有 6 表（`data_class` 保留兼容） | `kernel/db.ts`、`gateway.ts`、`tool_gateway.ts` | 全链路只读查询与分页 | `VACUUM INTO` 轮转热备；恢复后进 `restore_paused` |
| 任务尝试、投递归因、学习队列、对象边 | SQLite 新增 4 张运行态真源表 | `work_manager.ts`、`feedback_ledger.ts`、`learning_worker.ts`、`recall_graph.ts` | 编排、归因、回放评测、Watchdog | 随主库热备 |
| 认知结构化索引、词法倒排、FTS5 | SQLite 新增 2 类派生表 | `cognition/cognitive_index.ts`（**严禁业务直写**） | `constraint_resolver.ts`、`recall_graph.ts`、搜索 API | 可随时删表从 `.md` + `messages` 100% 无损重建 |
| 工作区文件、任务产物、超大 Spill | 磁盘目录 + 元数据哈希 | `workspace.ts`、`work_manager.ts`、`tool_executor.ts` | UI 展示、Chain of Recall 按需回查 | 工作区写前快照；产物按版本只追加不覆盖 |

### 2. Markdown 规则/记忆文件标准格式（示例）
以单条独立 `.md` 文件存放（如 `memory/rules/r17_webox_release_note.md`），兼顾人类在 Mac 端/编辑器原地阅读编辑与程序精确解析：

```markdown
---
id: r17
version: 2
kind: preference            # preference | fact | task_lesson | skill | observation
key: release_note.section_order   # 强结构化 key 或 freeform:<slug>
scope:
  projectId: webox          # 稳定项目 ID，null 表示不限项目
  taskKind: release_note    # 任务类型，null 表示不限类型
visibility: project         # global | project | session:<id> | side_chat:<id>
classification: null        # 【预留字段】首版固定 null/省略，不参与任何判定或路由
authority: user_explicit    # user_explicit | inferred
state: active               # active | disabled | superseded
validFrom: "2026-12-16T01:00:00+08:00"
validUntil: null
sourceRefs:
  - "message:msg_820"
supersedes: "r17@1"
---

WeBox 发版说明固定章节顺序：先写「影响范围」，再写「验证步骤」。

> 原话摘录：以后 WeBox 的改动说明先写影响范围，再写验证步骤。
```

### 3. 记忆的可见范围与适用条件（首版核心隔离）
1. **`visibility` 决定哪些上下文可以读取**：旁聊默认 `side_chat:<id>`，用户明确共享后才扩展到指定目标；检索、摘要、索引、引用回查与任务恢复均遵守同一范围；每次沿引用读取时复核目标对象，避免借已可见摘要穿透读取未共享原文。
2. **`scope` 决定当前任务是否适用**：项目按稳定 ID 匹配，结合任务类型与本次临时例外裁决；项目不明确时不靠词面猜测。
3. **来源与投递字段单独控制**：网页、文件和工具返回值作为低信任资料，永不自行升级为用户明确约定或审批；能读到某条记忆不代表可以把整份 Markdown 发给外部执行器（向外部执行器仅投递约定正文，排除原话摘录与无关文件）。

---

## 三、事务边界与一致性契约（6 条硬边界）

为消除并发竞态、崩溃脏状态、休眠失效审批与旧记忆复活，后端严格划分 **6 个事务与一致边界**：

| 边界编号 | 覆盖操作 | 原子机制与执行顺序 | 崩溃 / 并发兜底保证 |
| :--- | :--- | :--- | :--- |
| **T1 · SQLite 强原子事务** | 预算预留、任务 `revision` 递增与旧许可撤销、审批单状态跃迁、`assistantMessage` 提交 + `learning_outbox` 入队 | 单条 SQLite `BEGIN IMMEDIATE` 事务；**事务内严禁任何网络/模型/子进程/阻塞 I/O** | 并发预留不超额；主服务刚确认「记住」就重启也不丢待消化事件（B04） |
| **T2 · Markdown ↔ SQLite 跨介质写边界** | 写入/更新/回滚/停用/彻底遗忘 `memory/**/*.md` | **普通写/更新**：持进程内 `CognitiveWriteLock` → 查墓碑与幂等键 → 写单条快照 → 原子写 `.md`（`tmp`→`fsync`→`rename`→目录 `fsync`）→ 同步更新 SQLite 派生索引。<br>**彻底遗忘（反序）**：先 `fsync` 落 `revocations.jsonl` 墓碑 → 删 `.md` 与单条快照 → 删 SQLite 索引与缓存引用 | 写后崩：重启 `reconcileOnStartup()` 按 `mtime/sha256` 自动补齐 SQLite 索引；<br>删中崩：墓碑先落盘，重启继续扫除残余，旧摘要作业重放绝不复活（A07、A10） |
| **T3 · 外部副作用非事务边界（Outbox / Saga）** | 发消息、写日历/提醒、改外部目录、外部执行器写操作 | ① 事务 1 落 `approvals_executions` 为 `pending`（带 `idempotency_key`、`attempt_id`、`args_hash`）；② 事务外执行真实 I/O；③ 事务 2 转 `completed` / `failed` | ② 与 ③ 之间崩溃或超时 → 重启标 `unknown`；`Watchdog` 按业务唯一键核实，无法确认则保持 `unknown` 等人工裁决，**绝不盲重试**（C03） |
| **T4 · 任务版本与持有者围栏（Fencing）** | 用户修改要求、取消、重派、异步旧事件晚到 | 每次改要求/重派递增 `sessions.revision`；每次执行分配 `(attemptId, ownerGeneration)`；所有产物落终态与学习入队前在事务内校验 `attempt.revision === session.revision && ownerGeneration` 匹配 | 旧进程晚到事件仅按 `attemptId` 归档，旧副作用照常核实，**严禁覆盖当前产物或写入学习记录**（C04、C09） |
| **T5 · 工具批次与审批中断边界** | 单轮多工具调用、跨休眠审批恢复、步数上限 | 初期工具串行执行：遇首个需审批/接管工具立即落盘审批单并关闭本批后续执行许可，后续调用逐一返回“未执行”保持调用 ID 配对，在 `finishTurn` 结束本轮（零额外 LLM 调用）；批准时二次校验状态、有效期、目标版本与连接代次 | 拒绝 B 后绝不补跑 C（C01）；Mac 休眠两小时后目标已变则旧卡自动失效不盲写（C02）；剩余步数 N=1 自然完成不误标 `limit_reached`（C05、C06） |
| **T6 · 备份恢复与遗忘隔离边界** | SQLite 备份恢复 | ① `quiesce` 停止在途任务与定时任务；② 备份当前库；③ 原子切换库文件并置 `restore_paused`；④ **开放检索前先用备份外的 `revocations.jsonl` 清洗旧库中被遗忘条目**，并对存量旧限制记录保持本地隔离（V05）；⑤ 人工核实后解除暂停 | 恢复历史备份绝不会让已彻底遗忘的记忆或旧限制数据死灰复燃 |

---

## 四、模块划分与依赖守卫（5 层无环架构）

在现有 `assistant/src/` 基础上平滑演进，确立 **5 层严格单向无环依赖（`L0 ← L1 ← L2 ← L3 ← L4`）**：

```text
assistant/src/
├── types.ts                      # 共享领域契约（TS↔Swift DTO 与 RuntimeEvent，arch_guard 双向守卫）
├── main.ts                       # 极薄装配入口、依赖注入、启动自愈与优雅停机
│
├── kernel/                       # 【L0 · 不可自改安全底座 · 严格 5 文件 · 仅依赖 types.ts】
│   ├── db.ts                     # SQLite 真源、迁移、有界倒序分页、热备与带墓碑清洗的恢复
│   ├── gateway.ts                # 已配置模型端点（不静默改投）、原子预算账本、Prompt Cache 分车道、turn_traces
│   ├── tool_gateway.ts           # SSRF/已知密钥硬拦、权限策略、副作用状态机、审批绑定（取消自然语言敏感度拦截）
│   ├── cred_broker.ts            # macOS Keychain 凭证代理（强校验零 env 泄漏）
│   └── watchdog.ts               # 【新增】确定性看门狗：重启核实、休眠唤醒校验、超时审批失效、进程组清理
│
├── cognition/                    # 【L1 · 「越用越好用」认知与复利引擎 · 仅依赖 kernel/】
│   ├── identity_store.ts         # SOUL/STYLE/USER/AGENTS.md 真源、外部编辑同步与审批提案
│   ├── markdown_store.ts         # 【新增】memory/{rules,notes,skills}/*.md 原子写、单条快照、墓碑遗忘
│   ├── cognitive_index.ts        # 【新增】.md → SQLite 派生索引、实体短词别名、中文二元词倒排、FTS5
│   ├── constraint_resolver.ts    # 【新增】唯一 resolveConstraints(snapshot, audience) 解析与冲突检测
│   ├── feedback_ledger.ts        # 【新增】约束投递审计、确定性产物校验、延迟反馈与五层采用度归因
│   ├── learning_worker.ts        # 【新增】持久化消费 learning_outbox、长轨迹本地归并、沿用原模型归纳、候选与影子验证
│   └── recall_graph.ts           # 【新增】object_links 与 Context as a Cache（Inline/Spill + 逐跳 visibility 校验）
│
├── runtime/                      # 【L2 · 模型传输与回合循环 · 依赖 kernel/ + cognition/】
│   ├── providers/                # Phase 1 保留现有协议；Phase 2 独立 PR 换入 pi-ai（严格在 KernelGateway 后）
│   ├── context_assembler.ts      # 静态前缀 + 有界历史尾窗 + resolveConstraints + 按需证据 + 单调 Cache 水位线
│   ├── turn_loop.ts              # Phase 1 沿用稳定循环；Phase 2 独立 PR 接入 pi-agent-core（零 Patch 探针）
│   ├── tool_executor.ts          # 串行/规范化资源锁、审批优雅截停、超大输出 Spill 落盘
│   ├── rolling_context.ts        # 按完整交互边界分段压缩（保留源 ID 与规则版本）
│   └── chat_controls.ts          # 轮级模型/深度控制与提醒确认回执
│
├── orchestration/                # 【L3 · 统一任务编排、执行器与工具 · 依赖 L0–L2】
│   ├── router.ts                 # 【新增】两步路由（前后台 → 执行器能力、授权与预算封顶匹配）
│   ├── work_manager.ts           # 统一 WorkSession + WorkAttempt、revision 围栏、版本化 Brief 投影、自然汇报
│   ├── executors/
│   │   ├── types.ts              # 极窄执行器契约（start/steer/cancel/approve/resume/collect + budgetCapMode）
│   │   ├── internal_executor.ts  # 复用 runtime 承接生活与通用后台事务与可控回放基线
│   │   ├── codex_executor.ts     # 【Phase 2】直连 codex app-server + Git worktree / APFS 隔离 + 原生沙箱
│   │   └── acp_executor.ts       # 【Phase 3 按需】第二个外部执行器到位后再抽象通用 ACP Client
│   ├── side_chats.ts             # 旁聊（默认 visibility 隔离、锚点注入、AI 自动沉淀）
│   ├── routines.ts               # 显式定时任务 + Phase 3 克制主动性（完成态复核、免打扰、窗口去重）
│   ├── notifications.ts          # macOS 通知 + Bark 固定文案与深链入口
│   └── tools/                    # workspace / macos_pim / web_tools / browser_tools / runtime_inspect / cognitive_tools
│
└── server/                       # 【L4 · 传输适配层 · 仅依赖 L0–L3】
    ├── server.ts                 # HTTP + WebSocket 服务与 Bearer 鉴权
    └── routes.ts                 # 极薄路由层（保持现有 Mac 客户端契约兼容，增量暴露规则/反馈/尝试接口）
```

### 架构守卫升级规则（固化在 `assistant/tests/arch_guard.test.ts`）
1. **单向依赖硬门禁**：`L0(kernel) ← L1(cognition) ← L2(runtime) ← L3(orchestration) ← L4(server)`；严禁逆向 import（尤其 `cognition/` 不依赖 `runtime/` 或 `orchestration/`，确保规则解析与归因可独立离线回放测试）。
2. **唯一写源硬门禁**：`memory/**/*.md` 仅允许 `cognition/markdown_store.ts` 写入；SQLite 派生索引表仅允许 `cognition/cognitive_index.ts` 写入。
3. **受控表白名单（取代旧“死锁 6 表”）**：显式声明「核心真源表清单（6 旧 + 4 新）」与「可重建索引表清单」，任何新增表必须登记归属、迁移与恢复/遗忘测试。
4. **受控依赖白名单（取代旧“0 npm 依赖”）**：仅允许在白名单登记的高杠杆基础件（Phase 2 引入 `pi-ai`、`pi-agent-core` 等），拒绝重型黑盒框架；`pi-ai` 必须额外通过「Keychain 拒绝时零网络请求」测试。
5. **TS ↔ Swift 契约门禁不变**：现有核心 DTO（含保留兼容的 `dataClass` 字段）与 WebSocket 事件继续双向守卫，新增字段一律向后兼容。

---

## 五、分期落地映射与首版补充验收

| 阶段 | 本期落地模块 | 核心验收门禁（对应 `Mori_Replay_Cases.jsonl` + V01–V06） |
| :--- | :--- | :--- |
| **Phase 1 · 让用户少交代一次** | `cognition/{markdown_store, cognitive_index, constraint_resolver, feedback_ledger, learning_worker}` + `db.ts` 迁移与有界尾窗分页 + `work_manager.ts` 接通 `resolveConstraints` & `Task Brief` + `main.ts` 挂载 `onTurnCompleted` | **A01–A10、B01–B05、V01–V05 全绿**；对现有 199 项单测逐项核对，清理取消的自然语言内容分级断言（同时保留 Keychain 凭证、SSRF、权限策略与旧限制保守隔离测试），Mac/iOS 双端编译全绿；5 个真实重复任务记录首次 vs 第 3–5 次返工与补充字数变化 |
| **Phase 2 · 协议/循环升级 + 首个外部执行器** | 独立 PR 验证 `pi-ai`（含零凭证泄漏测试）→ 独立 PR 验证 `pi-agent-core`（零 Patch `finishTurn` 审批截停与步数控制）→ `kernel/watchdog.ts` + `orchestration/executors/codex_executor.ts`（直连 `codex app-server` + worktree/APFS 隔离）；仅在真实缺材料痛点被记录后开启受限只读 MCP | **C01–C10、V06 全绿** + Mac 真机休眠唤醒、跨小时审批、断线重连、主进程崩溃与进程组残留实测通过 |
| **Phase 3 · 经验复用、长历史与克制主动性** | `cognition/recall_graph.ts` 深化 + 短词/二元词检索 + 技能候选影子验证与受控晋升 + `routines.ts` 克制主动性 + 按真实缺口引入第二个外部执行器（ACP）与向量对照评测 | **D01–D05 全绿** + 十万条消息热查询 p95 / 峰值 RSS / 召回率 / 主动性信噪比量化达标 |

### 首版补充验收用例（V01–V06）

| 编号 | 输入或事件 | 预期结果 |
| :--- | :--- | :--- |
| **V01** | 在普通对话中讨论「如何设计密码输入框」，附名为「病历页面布局.md」的虚构设计说明 | 不按关键词拦截、不切模型；新增消息沿用默认 `dataClass`，新规则 `classification` 保持预留 `null`/省略，无需用户填等级 |
| **V02** | 旁聊生成摘要，后台学习抽取约定，随后主聊查询同一项目 | 原文、摘要和候选均未跨会话出现；显式共享某条约定后仅该条可用 |
| **V03** | 后台学习时原模型不可用，另有便宜模型可用 | **不自动改投**其他服务商，任务结果和本地反馈仍可查看 |
| **V04** | 待审批任务标题、工具参数和模拟凭证均含专用测试标记 | 检查实际 Bark 请求，只有固定状态文案与应用入口，无测试标记；Keychain 模拟凭证不进入模型上下文或普通日志 |
| **V05** | 从旧备份恢复带旧限制（`restricted`）的记录（有存量时） | 普通聊天、摘要、后台归纳与任务重放均不会自动把这些内容发给模型或外部执行器 |
| **V06** | 同一项目的约定文件带原话摘录，外部任务只需章节顺序（Phase 2） | 检查实际投递和执行器可读目录：能获取章节顺序正文，不能读取原话摘录与其他记忆文件 |

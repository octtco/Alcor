# Mori（Personal Agent）— 项目进度文档

> **最后更新**：2026-12-17  
> **当前分支**：`refactor/backend-v1`（核心功能与 6 轮对抗/体验审计收口已推送至 `origin/refactor/backend-v1` @ `81fd0e1`）  
> **当前阶段**：**V1.3 后端大重构 + 统一 ACP 编排 + 6 轮对抗/体验加固收官 → 进入真机日常试用期（冻结新功能）**  
> **配套活跃文档**：[项目入口 README](../README.md) · [Mori 双端设计规范](./MORI_DESIGN_SYSTEM.md) · [架构改造与待讨论总清单](./DISCUSSION_BACKLOG.md) · [全仓工程复盘与 10 条铁律](./ENGINEERING_RETROSPECTIVE.md) · [外部 Coding Agent 编排方案](./WORKER_ORCHESTRATION_PROPOSAL.md) · [采集管线设计（冻结）](../DESIGN.md) · [历史文档归档索引](./archive/README.md)

---

## 一、项目各层现状明细

### 1. 后端底座与核心能力（`assistant/src/`，51 个 TS 文件 / 20,440 行 / 0 第三方 npm 运行时依赖）

| 子模块 | 源码位置 | 当前状态 | 已实现内容与边界说明 |
| :--- | :--- | :--- | :--- |
| **不可自改 Kernel（严格 5 文件）** | `assistant/src/kernel/`（`db.ts`、`gateway.ts`、`tool_gateway.ts`、`cred_broker.ts`、`process_control.ts`） | ✅ 已稳固 | 3 份增量 SQLite 迁移（`001_core.sql` → `002_phase1a_runtime.sql` → `003_phase15_objects_rail.sql`，严格 12 张运行时真源表 + 2 张可重建派生索引表 + `cognitive_fts`）、`VACUUM INTO` 一致性热备与升级前自动备份、进程组强杀与 Git Worktree 隔离、四协议模型网关与 Prompt Cache 分车道、原子预算预留（含 `pending_settlement` 硬上限扣占）、工具权限策略与预 I/O 原子 `claimExecutionForDispatch` 副作用状态机、macOS Keychain 凭证代理、多设备稳定副本身份与 HLC 混合逻辑时钟。 |
| **L1 认知与长期记忆（1C MarkdownVault）** | `assistant/src/agent/cognition/`（`markdown_vault.ts`、`cognitive_index.ts`、`constraint_resolver.ts`、`feedback_ledger.ts`、`rule_tools.ts`）+ `assistant/src/agent/memory/vault_memory_adapter.ts` | ✅ 已稳固 | 唯一可写真源 `MarkdownVault`（规则 / Wiki 实体页 / 笔记 / 候选 / 技能，5 版本快照、`If-Match` 冲突保护、`revocations.jsonl` 独立墓碑防复生）；`CognitiveIndex` 单向派生索引（支持 2-gram 中文消息检索、`domain` SQL 下推 + 翻页防挤出、活跃实体目录 `[ACTIVE WIKI DIRECTORY]` 与滑出窗口历史召回）；`VaultMemoryModule` 统一接管旧 `FileMemory`（首次启动无损迁移，旧文件只读保留）并提供统一 `memory_search`；分层规则裁决与产物版本反馈账本（严格锚定原始 `attemptId/version`）。 |
| **L2 主对话与上下文引擎（3A 滞回窗口）** | `assistant/src/agent/core/`（`turn_loop.ts`、`context_builder.ts`、`tool_executor.ts`、`rolling_context.ts`、`chat_controls.ts`） | ✅ 已稳固 | 统一 Companion 入口 + Worker 后台执行、3A `20→60` 纯追加滞回窗口（前移先于动态上下文组装，自动衔接滑出历史索引并入队 `pre_compaction_flush`）、每轮可控模型与思考深度（默认 `maxOutputTokens=4096`，压缩与汇报统一拦截 `finishReason` 截断并确定性兜底）、软覆盖编辑重发（`supersede` 联动失效派生事实）、插话转向（`steer`）、网页搜索前用户原话独立入队学习且严格隔离网页内容与不可信助手回复。 |
| **L3 编排、学习、恢复与 ACP 多执行器** | `assistant/src/agent/orchestration/`（`companion_orchestrator.ts`、`learning_worker.ts`、`recovery_watchdog.ts`、`forget_and_backup.ts`、`multi_device_sync.ts`、`object_registry.ts`、`executors/acp_*.ts`、`executor_router.ts`） | ✅ 已稳固 | 0ms 控制快路径严格拆分「暂停止血（`停一下 / 先别发 / 暂停一下`）」与「终态取消（`取消`）」及系统确定性编号消歧；全异步 LLM JSON 提案驱动 `LearningWorker`（零正则门禁、5 秒防抖合批、目标消息 8,000 字完整覆盖与超长分段聚合、确定性安全闸门）；`RecoveryWatchdog`（含审批过期回调解除 ACP 阻塞）；T5 全链路遗忘清洗（含 Swift UI 删除路由）与 T6 SHA-256 清单快照备份/恢复（含 `state.json`、`routines.json`、`identity/`、`memory/`、`work_artifacts/` 与内存自动重载）；统一 **ACP v1** 编排（原生接通 `agy acp` 1.5.32 并预留 `claude_code / codex / opencode / custom`，支持 Worktree 隔离、实时权限审批卡、Bark 推送、运行中 `steer`、会话续跑复用与进程组强杀）；多设备离线双向同步预留层与稳定对象注册表。 |
| **旁聊、后台事务、定时任务与通知** | `assistant/src/agent/execution/`（`side_chats.ts`、`work_sessions.ts`、`routines.ts`、`notifications.ts`） | ✅ 已稳固 | 旁聊严格可见性隔离（未共享内容绝不泄漏主聊）、锚点原文注入与 AI 自动摘要带回；后台 `WorkSession` 任务派发与控制（彻底移除自然语言澄清正则自动恢复，改为 Companion 语义判断 + `update` 默认保留未答问题 + UI 按钮直达；移除自由文本候选正则升级，仅复用任务内已确认记录）；文件化可审计 `RoutineManager`（支持恢复重载）；Bark 推送（监听 `inbox.updated` 覆盖 ACP 权限审批、严格遵守 V04 固定脱敏文案、安静时段、冷却限频与 `personalagent://` 深链）。 |
| **内置工具集与 REST/WS 接口** | `assistant/src/agent/tools/`（`workspace.ts`、`conversation_history.ts`、`macos_pim.ts`、`web_tools.ts`、`browser_tools.ts`、`ego_script.ts`、`spill_read.ts`、`runtime_inspect.ts`）+ `assistant/src/agent/server/` | ✅ 已稳固 | 可逆沙箱工作区（规范化路径后大小写不敏感严格判定 `private/` 受限隔离）；新增只读同会话 `conversation_history`（`search / read / recent_drafts`）；本机日历/提醒；联网搜索与蒸馏；可插拔 `EgoLiteBrowserAdapter`；80KB+ 大输出无损落盘 `spill_read`；全量 REST API 与带 `eventSeq` 重放的 WebSocket 实时事件流。 |
| **多协议模型与扩展插槽** | `assistant/src/agent/providers/`、`assistant/src/agent/extensions/types.ts` | ✅ 已稳固 | 4 协议手写适配（OpenAI Responses / Anthropic / Chat Completions / Mock）与三槽位独立配置；完整保留 `MemoryModule`、`ContextContributor`、`LifecycleHooks`、`TaskExecutor`、`SyncTransportAdapter`、`TopicBoostSlot` 扩展预留位。 |

---

### 2. macOS 原生客户端（`apps/MacApp/` + `apps/CompanionKit/`，36 个 Swift 文件 / 18,510 行）

**状态：✅ Mac 59 + 61 版星轨跃下拨盘 UI + V1.3 后端对齐（1C Vault 冲突解决、对象固定、`If-Match`、ACP 外部执行器配置、截断回复续写提示），0 error 编译通过。**

| 区域 / 页面 | 核心文件 | 当前实现状态 |
| :--- | :--- | :--- |
| **品牌、动效与三栏框架** | `MoriStyle.swift`、`MoriMotion.swift`、`MoriMacShell.swift`、`MoriMenu.swift` | ✅ 统一 `Mori` 视觉体系、三断点响应式三栏框架、6 套主题色、减弱动态效果适配与全键盘快捷键支持。 |
| **主对话、审批卡与截断续写** | `DialogueStreamView.swift`、`MoriConversation.swift`、`InlineApprovalCard.swift`、`SystemErrorNoticeView.swift`、`BackendModels.swift` | ✅ 思考深度拨盘、两层聚焦阴影输入框、文件结果卡、无边框审批卡（含 ACP 权限审批与「回复此任务」直达按钮）、`isTruncated` 截断提示与一键「继续生成」、错误克制行。 |
| **旁聊、全局搜索、右栏与工作区** | `SideChatSheetView.swift`、`MoriSearch.swift`、`MoriReminder.swift`、`MoriRecents.swift`、`MoriWorkspace.swift`、`MoriWorkInspector.swift` | ✅ 旁聊输入法保护与自动沉淀、全局多分组搜索、右栏持久固定（对接 `object_registry` + `rail_user_prefs` 跨重命名保活）、原地任务详情与提醒标尺。 |
| **文件、记忆、Vault 冲突与设置窗口** | `MoriLibrary.swift`、`MoriReader.swift`、`MoriSettings.swift` | ✅ 档案/工作区/记忆中间栏原地编辑（含 `If-Match` 外部编辑冲突解决）、1C Vault 视图、7 大分类真实配置（含外部 ACP 执行器预设/探针/模式/沙箱/Worktree 开关、自动学习开关、T6 清单快照备份/恢复、Bark 推送与工具权限矩阵）。 |

---

### 3. iOS 伴侣端与物理冻结采集链路

| 模块 | 目录 | 当前状态 | 说明 |
| :--- | :--- | :--- | :--- |
| **iOS 原生客户端** | `apps/CompanionApp/`（共享 `apps/CompanionKit/`） | ⏸ 编译通过（旧版 UI） | 保持平台隔离，`PersonalAgentCompanion` 在 iOS Simulator 下实测 `BUILD SUCCEEDED`；界面改版按 `iPhone 05` 留待后续排期。 |
| **Apple Watch 采集端** | `apps/WatchApp/` | 🧊 物理冻结 | 原地保留，未改动。 |
| **Python 音频/生理/脱敏管线** | `pipeline/`、`tests/` | 🧊 物理冻结 | 原地保留，未改动（详细设计见根目录 [DESIGN.md](../DESIGN.md)）。 |

---

## 二、项目里程碑记录

1. **2026-11-28 – 12-02 · 物理采集与脱敏管线基线**：搭建 Apple Watch 录音/打点 → iPhone 队列上传 → Mac 归档转写、生理对齐与三层脱敏日志管线（后划入物理冻结区）。
2. **2026-12-03 – 12-11 · 探索复盘与最小黄金核收敛（`pre-refactor-baseline`）**：完成三方圆桌收敛与 10 条工程铁律沉淀（[ENGINEERING_RETROSPECTIVE.md](./ENGINEERING_RETROSPECTIVE.md)），确立 Kernel/Agent 物理隔离、`arch_guard.test.ts` 与 `bun run verify` 永久门禁。
3. **2026-12-12 – 12-16 · 核心闭环与 Mac 59/61 原生 UI 重构**：完成 Worker 澄清/产物/游标分页/Bark/Routines/`EgoLiteBrowserAdapter` 与全套原生 macOS SwiftUI 重构。
4. **2026-12-16 · V1.3 后端大重构与统一 ACP 编排（`refactor/backend-v1` → `8af31ae`）**：落地 `1C MarkdownVault + 2A 规则裁决 + 3A 20→60 滞回窗口`、全异步 `LearningWorker` 与 `RecoveryWatchdog`、T5 遗忘与 T6 清单快照、多设备同步预留（HLC + `eventSeq` + 幂等键）、统一 ACP v1 执行器编排，以及 Mac 客户端 Phase 1.5 对齐。
5. **2026-12-17 · 6 轮独立对抗审查与体验专项收口（`b1d447a` → `f98b3ed` → `5e30fc1` → `787fb2d` → `330d032` → `78d7ebc` → `81fd0e1`）**：
   - 彻底去除基于正则的自动学习与自然语言澄清盲恢，全面切换为 LLM 提案 + 确定性代码闸门；
   - 关闭遗忘误删、旁聊泄漏、清单恢复状态重载、工作区 `./private/` V05 绕过、Watchdog/ACP 过期死锁、Bark 静默、Swift 删除路由绕过 T5、压缩/汇报截断静默污染、`停一下` 误触终态取消、`list` 序号误杀、指定 `domain` 检索被 `LIMIT` 挤出等全部核心缺陷；
   - 补齐 `UX1`（`conversation_history` + 滑出草稿索引）、`UX2`（统一 `memory_search` + 活跃实体目录）、`UX3`（长消息完整分段学习）、`UX5`（`4096` 默认上限 + Swift 截断续写 UI）、`UX6`（网页搜索前用户原话安全学习）；
   - 安装本机官方 `agy` CLI `1.5.32` 并跑通真实 `Mori → agy acp` 端到端全链路（Worktree 隔离 + 实时权限审批 + Bark 推送 + 多轮续跑复用 + 运行中强杀回收）。

---

## 三、当前未收口项与后续路线

### A. 当前阶段（真机日常试用期 · 冻结新功能）
- [ ] **1–2 周真实日常使用验证**：在真实在线大模型 + Mac App + 真实 `agy acp` 编码任务下观察自动学习 Wiki 质量/费用（`UX7`）、记忆自然召回体感、任务详情与截断续写交互。
- [ ] **真机稳定后决定是否合并 `refactor/backend-v1` 回主分支**。

### B. 已登记延后排期项（全部汇总于 [DISCUSSION_BACKLOG.md](./DISCUSSION_BACKLOG.md)）
- **多端与高规模加固（`787fb2d` 延后）**：`S02`（多端局部遗忘后哈希收敛与 `side_chats` 重同步更新）、`S03`（`listMessagesAround` 显式选 `rowid` 与宽批次拆桶）、`S09`（失败重试学习事件单独隔离不合批）、`S10`（10 万行会话下编辑/重发消除 `listMessages` 全表扫）。
- **体验与规则演进（`330d032` / `78d7ebc` 延后）**：`UX7`（5 秒防抖合批频率实测调参）、`E`（单次观察候选偏好召回策略升级）、`G`（冻结区 `pipeline/audio/processor.py` 语音短语过滤）。
- **产品中长期方向**：iPhone 端 `iPhone 05` UI 适配、Topic 软关联索引离线三臂回放对比（Backlog #15）、MCP / Skills 重做、以及冻结区手表采集链路可用性攻关。

---

## 四、仓库文档结构总览

| 路径 | 分类 | 职责说明 |
| :--- | :--- | :--- |
| [README.md](../README.md) | 活跃（根目录） | 项目功能地图、快速启动命令、数据目录说明与文档总导航 |
| [DESIGN.md](../DESIGN.md) | 活跃（根目录 · 冻结区） | 物理冻结的 `pipeline/` 音频/转写/生理对齐与三层脱敏设计文档 |
| [docs/PROGRESS.md](./PROGRESS.md) | 活跃（本文档） | **项目实时进度文档**：各模块状态、里程碑时间线、验证基线与后续计划 |
| [docs/MORI_DESIGN_SYSTEM.md](./MORI_DESIGN_SYSTEM.md) | 活跃 | Mori 双端视觉、交互、动效规范（Mac 59 + 61 拨盘 / iPhone 05） |
| [docs/DISCUSSION_BACKLOG.md](./DISCUSSION_BACKLOG.md) | 活跃 | 架构改造、暂退模块、审计延后项与待讨论技术方向总清单 |
| [docs/ENGINEERING_RETROSPECTIVE.md](./ENGINEERING_RETROSPECTIVE.md) | 活跃 | 全仓 8 大类同类问题复盘与 10 条强制工程铁律 |
| [docs/WORKER_ORCHESTRATION_PROPOSAL.md](./WORKER_ORCHESTRATION_PROPOSAL.md) | 活跃专项方案 | 白盒通用 Worker + 外部 Coding Agent 分级权限编排方案 |
| [docs/archive/README.md](./archive/README.md) | 历史归档 | 早期调研、v0.2/v0.2.1/v5.4 架构、圆桌纪要与历史评审快照 |

---

## 五、最新验证基线（2026-12-17 实测 @ `81fd0e1`）

| 验证项 | 执行命令 | 实测结果 |
| :--- | :--- | :--- |
| 后端全量门禁（TypeScript + Lint + 单测 + `arch_guard` + macOS 构建） | `cd assistant && bun run verify` | ✅ **ALL PASS**（`typecheck` 0.22s / `lint` 52 文件 / **272 pass, 0 fail**, 3,490 assertions, 38 files / `PersonalAgentMac` 编译通过） |
| iOS 伴侣端 Simulator 构建 | `xcodebuild -project apps/PersonalAgentCapture.xcodeproj -scheme PersonalAgentCompanion -destination 'generic/platform=iOS Simulator' -configuration Debug build CODE_SIGNING_ALLOWED=NO` | ✅ **BUILD SUCCEEDED** |
| 真实外部 ACP 代理端到端实测 | 本机 `/Users/lelele/.local/bin/agy` (`1.5.32`) 经 Mori `AcpExecutor` 实跑 | ✅ **4/4 全通过**（探针就绪、Worktree 隔离修代码、严格模式权限审批卡 + V04 Bark 推送、多轮续跑会话复用、58ms 中途取消零残留进程） |
| 多轮独立对抗/体验回归套 | `787fb2d` 第 1 档、`5e30fc1 --bench`、`f98b3ed --bench`、`8af31ae` | ✅ **零回退**（第 1 档 `6/6`、`13/13`、`19/19`、`11/11` 全绿） |

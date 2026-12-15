# Mori（Personal Agent）— 项目进度文档

> **最后更新**：2026-12-16  
> **当前分支**：`refactor/minimal-core`（基准检查点提交 `1c6a47b`，本轮 Mac UI 重构与配置补齐改动暂留本地工作区待确认提交）  
> **当前阶段**：**Mac 端前端 UI 重构阶段收官 → 转入日常真机试用与下一阶段能力演进**  
> **配套活跃文档**：[项目入口 README](../README.md) · [Mori 双端设计规范](./MORI_DESIGN_SYSTEM.md) · [架构改造与待讨论总清单](./DISCUSSION_BACKLOG.md) · [全仓工程复盘与 10 条铁律](./ENGINEERING_RETROSPECTIVE.md) · [外部 Coding Agent 编排方案](./WORKER_ORCHESTRATION_PROPOSAL.md) · [采集管线设计（冻结）](../DESIGN.md) · [历史文档归档索引](./archive/README.md)

---

## 一、项目各层现状明细

### 1. 后端底座与核心能力（`assistant/src/`，32 个 TS 文件 / 8,547 行）

| 子模块 | 源码位置 | 当前状态 | 已实现内容与边界说明 |
| :--- | :--- | :--- | :--- |
| **不可自改 Kernel（严格 4 文件）** | `assistant/src/kernel/`（`db.ts`、`gateway.ts`、`tool_gateway.ts`、`cred_broker.ts`） | ✅ 已稳固 | 6 表 SQLite（`001_core.sql`）、`VACUUM INTO` 一致性热备与安全恢复（恢复后默认进入 `restore_paused`）、四协议模型网关与 Prompt Cache 分车道、原子预算预留（日上限 / 研究池上限 / 单轮上限）、工具权限策略（`auto_allow / scoped / single_approval / deny`）与副作用状态机（`planned → pending → completed/failed/unknown`）、macOS Keychain 凭证代理（`OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`GEMINI_API_KEY`、`CUSTOM_RELAY_API_KEY`、`BARK_DEVICE_KEY`）。 |
| **主对话与上下文引擎** | `assistant/src/agent/core/`（`turn_loop.ts`、`context_builder.ts`、`tool_executor.ts`、`rolling_context.ts`、`chat_controls.ts`） | ✅ 已稳固 | Companion / Worker 双 System Prompt 拆分、每轮可控模型与思考深度（`off/low/medium/high`，`worker` 与 `utility` 严格独立不继承 `companion` 深度）、软覆盖编辑重发（`supersede`）、插话转向（`steer`）、步数上限保护、提醒草案审批（防并发重放与超时后自动核实）。 |
| **人格档案与长期记忆** | `assistant/src/agent/identity/identity_store.ts`、`assistant/src/agent/memory/file_memory.ts` | ✅ 已稳固 | `USER.md / SOUL.md / STYLE.md / AGENTS.md` 磁盘真源、自动快照、外部编辑同步、审批提案与版本回滚（`GET /api/identity/:docKey` + `POST /api/identity/:docKey/rollback`）；`FileMemory V1` 本地 Markdown + `corrections.md` 防复生清单 + Git 自动快照 + 隐私清除（同步清理纠错记录与 Git 历史）。 |
| **旁聊与后台事务** | `assistant/src/agent/execution/`（`side_chats.ts`、`work_sessions.ts`、`routines.ts`、`notifications.ts`） | ✅ 已稳固 | 旁聊锚点原文注入、AI 自动摘要预览与人工确认带回主对话（总结失败不污染长期记忆）；后台 `WorkSession` 任务派发、暂停/继续/补充要求/取消、澄清提问闭环、版本化 `WorkArtifact` 产物、收尾经 Companion 消化汇报（固定关闭多余推理深度）；文件化可审计定时任务（Routines）；Bark 推送（脱敏、安静时段、冷却限频、手动测试、`personalagent://` 深链）。 |
| **内置工具集** | `assistant/src/agent/tools/`（`workspace.ts`、`macos_pim.ts`、`web_tools.ts`、`browser_tools.ts`、`runtime_inspect.ts`） | ✅ 已稳固 | 可逆沙箱工作区（含 `GET/PUT /api/workspace/file` 原地编辑与 `POST /api/workspace/file/undo` 快照恢复）；本机日历读取/创建与专属提醒列表 `Agent Inbox`；联网搜索（带摘要解析）与网页抓取（支持 `utility` 蒸馏与独立 `web_distill` 缓存车道）；可插拔 `BrowserAdapter` + `EgoLiteBrowserAdapter`（兼容 macOS `ego-browser` stderr sentinel JSON、分预算提取、人工接管登录/验证码/支付边界）；只读运行态审计查询工具。 |
| **多协议模型与配置管理** | `assistant/src/agent/providers/`（`openai.ts`、`anthropic.ts`、`chat_completions.ts`、`mock.ts`、`model_settings.ts`） | ✅ 已稳固 | 零第三方 npm 运行时依赖手写 4 协议；支持 `companion / worker / utility` 三槽位独立配置或继承、`slotReasoning` 独立深度、`slotScopes` 数据密级范围（`full_trust / work_only / public_only`）、`allowCrossProviderRestricted`、每日研究预算、主动关怀开关与上限、网页辅助蒸馏，以及 `secrets` 四组脱敏凭证状态透出。 |
| **4 个扩展插槽** | `assistant/src/agent/extensions/types.ts` | ✅ 已预留 | `MemoryModule`（当前接入 `FileMemory`）、`ContextContributor`、`LifecycleHooks`、`TaskExecutor`（当前接入 `RuntimeTaskExecutor`，为未来外部 Coding Agent 编排预留）。 |

---

### 2. macOS 原生客户端（`apps/MacApp/` + `apps/CompanionKit/`，36 个 Swift 文件 / 17,095 行）

**状态：✅ Mac 59 + 61 版星轨跃下拨盘 UI 重构收官，全量配置项补齐，0 error / 0 warning 编译通过。**

| 区域 / 页面 | 核心文件 | 当前实现状态 |
| :--- | :--- | :--- |
| **品牌与色彩/排版令牌** | `apps/MacApp/Info.plist`、`apps/CompanionKit/Design/Mori/MoriStyle.swift`、`ChromaticTheme.swift`、`MoriMark.swift` | ✅ 统一为 `Mori`；不透明 sRGB 混合中性色、`elevated` / `danger` 语义色、6 套主题色（含浅色高可读 `textColor` 与深色柔光色）；阅读字号（13–18pt）与系统/苹方字体全链路接入；`MoriMark` 接入应用内 `mori.reduceMotion` 与单/多色细节开关。 |
| **动效引擎** | `apps/MacApp/Shell/MoriMotion.swift` | ✅ 深度波浪 6pt 峰值对齐与键盘焦点环修复；Flow / Growth / Resonance 三套 `MoriThinking` 动效彻底隔离（仅 Flow 飘粒子，Resonance 联动小头像呼吸）且切离主对话自动暂停 40fps 计时器；`MoriTabs` 去掉未选中标签左侧 13pt 空洞；全部动效统一遵循系统 + 应用内减弱动态效果。 |
| **三栏主框架与菜单** | `apps/MacApp/Shell/MoriMacShell.swift`、`MoriMenu.swift` | ✅ 宽/中/窄三断点无缝适配；常驻态去竖线分隔、浮层态补微边与轻影；文件与记忆两套 `MoriLibraryState` 独立保留浏览位置；支持「跟随任务状态 / 固定心情状态」切换；`Esc` 逐层退出；浮层菜单深色层次与减弱动态效果修复。 |
| **主对话、审批卡、代码与错误态** | `apps/CompanionKit/Views/DialogueStreamView.swift`、`MoriConversation.swift`、`InlineApprovalCard.swift`、`SystemErrorNoticeView.swift`、`RichMarkdownView.swift`、`SandboxedHTMLPreview.swift`、`MessageImageStrip.swift` | ✅ 统一线性 `waveform` 思考深度图标与“恢复默认”；两层聚焦阴影输入框；文件结果卡展示真实摘录/类型徽标与悬停引用/旁聊操作；审批卡改无边框淡面 + 摘要/改动明细切换 + 单行回执；错误提示改 Mac 59 克制行（重试 + 放回输入框 + 折叠详情）；修复深色模式下分段控件、HTML 预览与图片灯箱漏底；对话时间戳可开关；消除 Mac 例行操作 Toast 噪音。 |
| **旁聊与提醒标尺** | `apps/CompanionKit/Views/SideChatSheetView.swift`、`MoriSearch.swift`、`MoriReminder.swift` | ✅ 旁聊补齐 macOS 中文输入法 `hasMarkedText` + `Shift+Return` 保护、紧凑窗口顶栏对齐与圆角底面带回摘要区；提醒标尺对齐下一整分钟边界、速度比例倾斜、边缘滚动死区修复、24 小时制回执、确认提交中提示与失败/跳过重新调整入口。 |
| **全局搜索** | `apps/MacApp/Shell/MoriSearch.swift` | ✅ 深色浮层描边层次、空状态混合最近记录、搜索结果按「文件 / 旁聊 / 任务 / 记忆 / 对话」分组、多词高亮、悬停同步键盘光标、`Esc` 容器级优先清空再关闭。 |
| **右栏「最近」** | `apps/MacApp/Shell/MoriRecents.swift` | ✅ 修复扇形文件叠层顺序（带回形针首卡置顶）与键盘聚焦展开、图片卡铺满裁切、详情顶栏直接固定/取消固定、右栏原地查看任务与待确认审批详情（不劫持中栏离开主对话）、展示真实待确认标题、管理模式不隐藏活跃任务、「草稿」点缀色高亮。 |
| **工作区与定时任务** | `apps/MacApp/Shell/MoriWorkspace.swift`、`MoriWorkInspector.swift`、`CompanionHubView.swift` | ✅ 去除多余日期与重复状态前缀、去掉切标签 `.id(...)` 硬重建闪烁、用 Mori 自定义折叠行替换系统 `DisclosureGroup`、定时任务弹窗与编辑器改用无边框淡面风格。 |
| **文件、记忆与原地编辑** | `apps/MacApp/Shell/MoriLibrary.swift`、`MoriReader.swift` | ✅ 记忆页 5 档完整标签（关于你 / 关于 Mori / 表达习惯 / 协作原则 / 长期记忆）1:1 精确高亮；文件网格去盒中盒改铺满裁切、取消选中行日期强染色；展开长期记忆右栏补齐真实元数据（类型、密级、范围、时间、来源会话跳转、关联修订记录）；**档案、工作区文本文件与长期记忆全部改为中间栏原地编辑**（带 `⌘S` 保存与未保存离开确认）并新增「记忆变化」记录页。 |
| **设置窗口（Mac 59 + 61 版星轨跃下拨盘）** | `apps/MacApp/Shell/MoriSettings.swift` | ✅ 7 大分类全部落地且 100% 接入真实配置：<br>1. **模型**：61 版星轨跃下 65 根波形拨盘（主对话 490ms / 后台任务 565ms 独立槽位）+ 辅助模型 + 可见**「服务商」列表**（OpenAI / Anthropic / Gemini / 自定义接入与第三方，含钥匙串脱敏预览、单存密钥与快捷应用槽位弹窗）+ 每槽位数据范围与跨服务商私密放行 + 每日研究预算上限 + 网页辅助模型摘要。<br>2. **人格与记忆**：4 份核心档案原地编辑 + 历史版本查看与一键回滚 + 允许主动关怀与每日触达上限 + 记忆变化。<br>3. **外观**：浅深跟随系统 + 6 套主题色（迷你 Mori 选中态）+ 标准/简约卡片 + 多色/单色细节 + 13–18pt 字号步进器 + 系统/苹方字体实时样句预览 + 减弱动态效果 + 恢复默认外观。<br>4. **通用**：界面语言、显示对话时间、Mori 状态跟随与固定心情、全局暂停后台任务与恢复暂停解除、快捷键速查。<br>5. **通知**：macOS 桌面通知总开关、待审批/任务更新分项、内容摘要隐私脱敏、桌面安静时段 + 原生 Mori 风格 Bark 推送子页。<br>6. **设备与连接**：服务地址与访问密钥 + 本地数据库热备份（一键备份、历史列表逐条校验与带快照恢复）。<br>7. **隐私与权限**：Ego Lite 浏览器控制状态与读写策略 + 全量后端工具权限矩阵（工作区读写、日历/提醒、联网检索、记忆写入）。 |

---

### 3. iOS 伴侣端与物理冻结采集链路

| 模块 | 目录 | 当前状态 | 说明 |
| :--- | :--- | :--- | :--- |
| **iOS 原生客户端** | `apps/CompanionApp/`（共享 `apps/CompanionKit/`） | ⏸ 编译通过（旧版 UI） | 本轮只改造 Mac 端，未按 `iPhone 05` 改版 iOS 界面；但所有 `CompanionKit` 改动均严格做平台隔离，`PersonalAgentCompanion` 在 iOS Simulator 下保持 0 错 0 警告编译通过。 |
| **Apple Watch 采集端** | `apps/WatchApp/` | 🧊 物理冻结 | 原地保留，未改动。 |
| **Python 音频/生理/脱敏管线** | `pipeline/`、`tests/` | 🧊 物理冻结 | 原地保留，未改动（详细设计见根目录 [DESIGN.md](../DESIGN.md)）。 |

---

## 二、项目里程碑记录

1. **2026-11-28 – 12-02 · 物理采集与脱敏管线基线**：搭建 Apple Watch 录音/打点 → iPhone 队列上传 → Mac 归档转写、生理对齐与三层脱敏日志管线（后于 12-11 划入物理冻结区；早期独立复核单归档于 [docs/archive/GEMINI_REVIEW_2026-11-29.md](./archive/GEMINI_REVIEW_2026-11-29.md)）。
2. **2026-12-03 – 12-09 · 本地研究线架构探索与工程复盘**：完成 v5.4、v0.2、v0.2.1 三方圆桌收敛与多轮全仓审计，沉淀出 10 条防再犯工程铁律（[ENGINEERING_RETROSPECTIVE.md](./ENGINEERING_RETROSPECTIVE.md)）与外部 Coding Agent 编排草案（[WORKER_ORCHESTRATION_PROPOSAL.md](./WORKER_ORCHESTRATION_PROPOSAL.md)）；早期方案与圆桌原始纪要归档于 [docs/archive/](./archive/README.md)。
3. **2026-12-11 · 最小黄金核大重构（Waves 1–4，`pre-refactor-baseline`）**：将过度膨胀的功能收拢为 4 文件不可自改 Kernel + 6 表 SQLite + 0 第三方 npm 运行时依赖 + 4 扩展插槽的最小黄金核，固化 `bun run verify` 与 `arch_guard.test.ts` 永久门禁，暂退进阶模块登记于 [DISCUSSION_BACKLOG.md](./DISCUSSION_BACKLOG.md)。
4. **2026-12-12 · 评审修复与核心闭环（`b2d6b13` → `be4cd21`）**：依据 2026-12-12 评审单（归档于 [PROJECT_REVIEW_2026-12-12.md](./archive/PROJECT_REVIEW_2026-12-12.md)）一次性关闭 R01–R09 全部 9 项可靠性缺陷（`6124413`），并连续落地 Phase 1（Worker 详情/澄清/软覆盖编辑/记忆搜索）、Phase 2（游标分页/全文搜索跳转/工作区文件浏览与导出）、Phase 3（macOS 通知/Bark 推送/文件化 Routines）。
5. **2026-12-12 – 12-13 · 浏览器控制与深链闭环（`73a378e` → `f5579c7`）**：接入可插拔 `BrowserAdapter` 与 `EgoLiteBrowserAdapter`，加固提取预算、Space 持久化、stderr sentinel JSON 解析与审批续跑，补齐 `personalagent://` Bark 通知深链。
6. **2026-12-15 – 12-16 · Mac 端 Mori UI 重构与配置补齐（`1c6a47b` → 当前工作区）**：先做 git 检查点，基于审核定稿的 Mac 59 + 61 版星轨跃下原型完成全套原生 Mac UI 重构、后端深度隔离与 `PUT /api/workspace/file` 原地编辑支持、7 大分类真实配置项及「服务商」独立入口补齐，并通过全量测试与 macOS/iOS 双端编译验证。

---

## 三、当前未收口项与后续路线

### A. 近期收尾与真机试用观察
- [ ] **确认并提交本轮 Mac UI 重构的 Git Commit**（待真机体验一轮后决定是否合并提交）。
- [ ] **对照 2026-12-15 试用备忘继续观察微调**（详见 [DISCUSSION_BACKLOG.md](./DISCUSSION_BACKLOG.md) 末尾）：
  - 工作区「任务详情」是否一眼就能看清当前任务在做什么，进展、补充、任务控制、来源与时间的主次是否清晰；
  - 不同场景下的「…已完成」反馈（系统通知、顶栏提示、提醒回执）是否区分清晰；
  - 新建提醒弹窗的信息密度与确认流程在真机上的实际手感。
- [ ] **对照 2026-12-12 评审单遗留的长期产品预期逐项实测**：
  - 主聊与 Worker 的工具职责边界（如后台整理文件时继续主聊的分工清晰度）；
  - 长期记忆在重复任务中的真实命中率、偏好适用范围边界（一次性要求不误存永久偏好）与纠错后采用率；
  - 长会话（数千/数万条消息）下的历史加载耗时与内存占用。

### B. 下一阶段可选推进方向（按真实使用痛点排期）
- [ ] **iPhone 端 `iPhone 05` UI 适配**：参照 [MORI_DESIGN_SYSTEM.md](./MORI_DESIGN_SYSTEM.md) 与 `docs/assets/mori-v1/iphone-05.png` 推进 iOS 端视觉统一（保持采集端冻结）。
- [ ] **外部 Coding Agent 编排 · 阶段 0 独立探针**：按 [WORKER_ORCHESTRATION_PROPOSAL.md](./WORKER_ORCHESTRATION_PROPOSAL.md)（Backlog #14）对 `codex-cli` 做零侵入权限与 `app-server` 探针验证。
- [ ] **按需恢复暂退能力与演进提案**：见 [DISCUSSION_BACKLOG.md](./DISCUSSION_BACKLOG.md)（涵盖 MCP / Skills 重做 / Topic 软关联索引 / Jev 轻量语义门禁 / Prompt Cache 冷热水位线与统一 Spill / 采集端可用性与语音唤醒等）。

---

## 四、仓库文档结构总览

| 路径 | 分类 | 职责说明 |
| :--- | :--- | :--- |
| [README.md](../README.md) | 活跃（根目录） | 最小黄金核功能地图、快速启动命令、数据目录说明与文档总导航 |
| [DESIGN.md](../DESIGN.md) | 活跃（根目录 · 冻结区） | 物理冻结的 `pipeline/` 音频/转写/生理对齐与三层脱敏设计文档 |
| [docs/PROGRESS.md](./PROGRESS.md) | 活跃（本文档） | **项目实时进度文档**：各模块状态、里程碑时间线、验证基线与后续计划 |
| [docs/MORI_DESIGN_SYSTEM.md](./MORI_DESIGN_SYSTEM.md) | 活跃 | Mori 双端视觉、交互、动效规范（Mac 59 + 61 拨盘 / iPhone 05） |
| [docs/DISCUSSION_BACKLOG.md](./DISCUSSION_BACKLOG.md) | 活跃 | 架构改造、暂退模块清单与全部 15 项待讨论技术方向（完整保留原文） |
| [docs/ENGINEERING_RETROSPECTIVE.md](./ENGINEERING_RETROSPECTIVE.md) | 活跃 | 全仓 8 大类同类问题复盘与 10 条强制工程铁律 |
| [docs/WORKER_ORCHESTRATION_PROPOSAL.md](./WORKER_ORCHESTRATION_PROPOSAL.md) | 活跃专项方案 | 白盒通用 Worker + 外部 Coding Agent 分级权限编排方案（Backlog #14） |
| [docs/archive/README.md](./archive/README.md) | 历史归档（11 份） | 完整保留所有早期调研、v0.2/v0.2.1/v5.4 架构、圆桌原始纪要、旧版 UI 规范与一次性评审快照，零删改 |

---

## 五、最新验证基线（2026-12-16 实测）

| 验证项 | 执行命令 | 实测结果 |
| :--- | :--- | :--- |
| 后端全量单测 + 架构契约守卫 | `cd assistant && bun test` | ✅ **199 pass / 0 fail**（2,147 assertions / 24 files） |
| macOS 客户端 Debug 构建 | `xcodebuild -project apps/PersonalAgentCapture.xcodeproj -scheme PersonalAgentMac -configuration Debug build CODE_SIGNING_ALLOWED=NO` | ✅ **BUILD SUCCEEDED**（0 error / 0 warning） |
| iOS 伴侣端 Simulator 构建 | `xcodebuild -project apps/PersonalAgentCapture.xcodeproj -scheme PersonalAgentCompanion -destination 'generic/platform=iOS Simulator' -configuration Debug build CODE_SIGNING_ALLOWED=NO` | ✅ **BUILD SUCCEEDED**（0 error / 0 warning） |
| 本地后端实时运行验证 | `cd assistant && bun run start` + `GET http://127.0.0.1:3789/api/status` | ✅ `online: true`，`chatControls: true`，`/api/settings/models` 正常返回三槽位与四组脱敏 `secrets` |

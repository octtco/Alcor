# Personal Agent — 外部 Agent 编排层与分级权限方案（草案）

> **文档状态**：2026-12-09 经三方圆桌（第 1–10 轮）碰撞沉淀；**尚未修改任何业务代码**，待后续决定何时启动「阶段 0 独立实机探针」。  
> **核心定位**：把「主体与大脑」留在自己应用内坚持自研，把「重度工程与跨文件代码施工」交由应用内极薄编排层调度外部成熟 Coding Agent（如本机 `codex-cli`），同时不破坏 RSI（递归自我改进）研究的可控性与归因纯净度。

---

## 一、一页纸全景：这次要改什么、不改什么？

### 核心边界表

| 模块 | 决策 | 原因（大白话） |
| :--- | :--- | :--- |
| **Companion 主体**（对话、人格、记忆、主动思考、`CompanionKit` 客户端） | **坚持完全自研，留在自己应用内** | 主对话的静态前缀缓存、分车道 `promptCacheKey`、顺风车唤醒、`Side Chat` 沉淀、多 Bot 隔离全耦合在主循环内；依附外部 Agent 做插件会直接失去架构与 RSI 研究自由度 |
| **内置白盒 Worker**（`AssistantRuntime` 复用） | **保留，不删除** | 承接个人生活事务（日历/提醒、可撤销工作区、私人调研、Fast Path 事件直通）以及需要严格控变量、完整 `turn_traces` 留痕的消融实验；本身与 Companion 共用同一 `AssistantRuntime`，不额外增加维护包袱 |
| **外部 Coding Agent**（首发探针：`codex app-server`） | **新增，按需调用，不常驻** | 解决两块短板：① 程序员日常复杂写代码任务（避免自研 36 步循环硬扛大工程）；② L3 自进化实验室的跨文件补丁生成（替代当前单轮 2048-token 替换单个函数的原始做法） |
| **Orca / T3 Code 本身** | **只借架构思想，不整套引入或 Fork** | 它们是面向人类盯屏的完整控制面（自带桌面/Web/Mobile UI、SQLite、RPC）；我们已经有了 `assistant/` + `CompanionKit`，直接嵌入等于两套控制面套娃 |
| **薄编排层**（拆成 Runtime + Policy） | **自研极薄层，权责物理隔离** | **确定性运行时外壳**（进程生命周期、权限边界、取消、结果归档）归 `src/kernel/`（永不可自修改）；**编排策略**（何时委托、装什么上下文/经验进 Brief、结果反思）归 `src/agent/`（白盒可演化） |

### 目标架构示意

```mermaid
flowchart TB
    UI["CompanionKit (Mac/iOS) & Web 控制台\n统一聊天 · 审批弹窗 · Diff 审阅 · 实验账本"]
    Comp["Companion 主体 (src/agent/ · 全自研)\n人格 · 记忆 · 主动感知 · 经验学习 · 目标所有权"]
    Policy["Orchestration Policy (src/agent/ · 白盒可演化)\n任务路由 · 上下文/Skill/Lesson 装配 · 结果验收"]

    subgraph Kernel["Trusted Kernel (src/kernel/ · 不可自演化)"]
        KPerm["Companion 权限 · 数据出站 · 预算 · SideEffectLedger"]
        OrchRT["Orchestration Runtime\n执行器生命周期 · 审批透传 · 禁区硬锁 · 取消与回收"]
        Checkpoint["草稿副本 / 任务前恢复点 (复用 SandboxWorkspaceManager)"]
    end

    subgraph Executors["双轨执行器 (统一 WorkExecutor 接口)"]
        IntW["Internal Worker (现有白盒 Runtime)\n个人生活事务 / PIM / FastPath / 可控消融"]
        ExtW["External Coding Agent (首发: codex app-server)\n日常重度编程 · L3 阶段 1 跨文件补丁施工"]
    end

    Lab["Local Research Lab (src/eval/lab_runner.ts)\n断网 Seatbelt 裁判 · dev/held_out 盲测 · TrialGuard 回滚"]

    UI <--> Comp
    Comp --> Policy
    Policy --> OrchRT
    Comp <--> KPerm
    OrchRT --> Checkpoint
    OrchRT --> IntW
    OrchRT --> ExtW
    ExtW -. "L3 阶段 1: 严格隔离副本产出 patch" .-> Lab
    Lab -. "L3 阶段 2: 断网验证通过 -> 灰度晋升" .-> Policy
```

---

## 二、为什么不是现在就全盘替换？（基于本地源码事实）

1. **当前代码里并不存在一套单独臃肿的 Worker 引擎**：[runtime.ts](../assistant/src/agent/runtime.ts) 中 Companion 与 Worker 共用同一个 `AssistantRuntime` 类，保留白盒通用 Worker 几乎是零成本。
2. **当前 `profile: "coding"` 与 L3 补丁生成确实是真实短板**：
   - [work_sessions.ts](../assistant/src/agent/work_sessions.ts#L27) 已预留 `profile: "general" | "coding"`，但在默认 `balanced_sandbox` 模式下二者行为几乎无差异；
   - [lab_runner.ts](../assistant/src/eval/lab_runner.ts#L427-L437) 的 L3 自动补丁生成目前仅靠单轮 2048-token `proxy.infer` 替换 `memory.ts` 中的单个 `searchMemories` 函数，难以支撑真正的跨文件架构改进实验。
3. **本机 CLI 现状与合规核查（2026-12-08 实机确认）**：
   - 本机已安装：`codex-cli 0.147.0`（`/Users/lelele/.local/bin/codex`）、`claude 2.1.212`（`/opt/homebrew/bin/claude`）、`opencode 1.17.8`（`/Users/lelele/.opencode/bin/opencode`）；
   - **合规与协议差异**：`codex app-server` 原生提供 JSON-RPC over stdio 线程/审批协议且支持读取本地 `~/.codex/auth.json` 复用 ChatGPT 订阅（CLI 标有 `[experimental]`，且自带 `generate-ts` 可生成协议类型）；而 Anthropic Consumer ToS 禁止将个人 Pro/Max 消费级 OAuth 令牌用于第三方编排器或 Agent SDK（程序化调用需走 Console API Key 或高阶方案附带的 API credits）。因此 **阶段 0 首发探针锁定 `codex app-server`**。

---

## 三、权限与防翻车设计（大白话版）

核心哲学：**把自由交给用户选择，把过程权限尽量复用外部 Agent 原生能力，把不可突破的禁区和出错恢复交给底层兜底。**

### 1. 三块权限各归各管（不造大一统超级权限引擎）

- **Companion 自身权限（我们全权管）**：主动行动、私人记忆读写、生活日志、数据出站、日历/提醒写入——继续沿用现有 `Kernel` 权限体系与 `autonomy` 预设。
- **外部 Agent 过程权限（复用原生机制 + 审批透传）**：不重造一遍每条 Shell 命令的规则判断；外部 Agent 发起权限申请时，直接转成卡片进现有 `Inbox` / `CompanionKit`（Companion 可用自然语言解释，但**不得篡改或隐瞒原始命令与路径**）。
- **核心禁区与恢复兜底（底层写死，不可关闭）**：无论用户选哪一档，受保护的核心资源目录始终由 OS 内核级机制强制禁读禁写。

### 2. 读写分离：为什么「改 A 目录、读 B 目录材料」零额外审批？

通过把「读」和「写」分开配置，消除日常使用中的频繁弹窗：
- **读（查材料）= 黑名单**：除核心禁区外，普通目录（如 B 项目、文档库、依赖配置）默认免审批直读；
- **写（改删文件）= 按用户授权范围**：默认只放开当前工作目录 A（或其草稿副本），防止手滑删改其他项目；如需跨目录操作，用户可切到广泛授权档或临时加目录。

**2026-12-08 本机 `codex-cli 0.147.0` 已实测验证通过**（原生 `-P / [permissions.<name>.filesystem]`，无需外层再套 Seatbelt，彻底避开 macOS 嵌套 `sandbox-exec` 冲突）：

```toml
default_permissions = "pa_daily"
[permissions.pa_daily.filesystem]
"/" = "read"                     # 除禁区外全盘可读（读 B 目录免审批）
"<目标工作区或副本>" = "write"     # 仅授权区域可写
"<受保护核心禁区>" = "none"        # OS 内核级硬拒读 + 写（实测返回 Operation not permitted）
```

> **核心禁区清单（底层写死，不提供关闭开关）**：`data/`（生产 SQLite、记忆、`identity/`、私人日志、恢复备份）、`assistant/src/kernel/`、`assistant/src/eval/`、`~/.ssh`、`~/.aws`、`~/.gnupg`（阶段 0 需进一步核查环境变量凭证与全局 MCP 隔离）。

### 3. 用户可选的极简权限开关（两组独立选择）

1. **资源访问范围**：
   - `工作区读写 + 普通目录可读`（**默认推荐**）
   - `广泛读写授权`（面向跨目录整理等高自由度场景，仍受核心禁区 `"none"` 保护；阶段 0 实测稳定性后再决定是否开放）
   - `严格白名单`（**L3 自进化实验强制使用**：家目录 `~` 整棵设为 `"none"`，仅放开系统运行库与干净源码副本，物理防止偷看任何宿主机文件或落在其他目录的 `held_out` 答案备份）
2. **审批方式**：
   - **人工审批**：越界/高危请求一律转 App 弹窗，没点同意就安静挂起等待；
   - **模型代审**：复用外部 Agent 原生模型审批（如 Codex `approvals_reviewer = "auto_review"` / Claude `Auto Mode`）减少弹窗疲劳——**明确定位为提效工具而非硬安全防线**（已知可被多步间接提示词注入绕过，且绝不允许批脱离沙箱或 L3 晋升）；
   - **放手自动**：在用户已授权范围内免逐条审批直接执行。

### 4. 防改烂兜底：草稿副本 + 任务前恢复点（Checkpoint）

不强求拦截外部 CLI 的每一次底层文件写操作（bash/脚本批量写入无法事前逐个拦截），改用两种务实路径并复用现有 [sandbox_workspace.ts](../assistant/src/agent/sandbox_workspace.ts)：
- **副本执行模式（开发项目 / 文档重构 / L3 实验）**：干活前开独立 `git worktree` 或副本，每轮结束自动打本地 `git` 存档点；跑完在 App 看 Diff，点「应用」前自动备份原文件（复用现有 `applyDelivery` + `sandbox_apply_backups/`），改烂了直接删副本，真目录零污染。
- **直接执行模式（整理下载目录 / 跨目录重命名等真实生活任务）**：动手前对目标目录创建任务级恢复点（如 macOS APFS `cp -Rc` 写时复制克隆，恢复点归 Kernel 保护、外部 Agent 无权删除）。
- **诚实边界**：任何本地快照/副本都**救不回两类不可逆动作**——① 已发生的隐私读外泄；② 外部世界副作用（`git push --force`、删远端库、发消息/邮件）。这类不可逆外发动作必须保持独立授权边界。

---

## 四、RSI 研究纪律（确保不把实验做偏）

1. **三类成长严格分账**（写入 `turn_traces` 与 `evolution_ledger`）：
   - **内生 RSI**：自研主体（记忆、人格、技能、上下文、编排策略）的改进收益；
   - **工具辅助 RSI**：借助外部 Coding Agent 实施补丁、但最终成果沉淀在自研 `src/agent/**` 内的改进；
   - **外源能力提升**：外部 CLI 或底层模型版本升级带来的收益（**不得计入自身演化成果**）。
2. **L3 两阶段物理隔离**：
   - **阶段 1（生成补丁）**：外部 Coding Agent 在**家目录整棵 `"none"`** 的严格隔离干净副本里写跨文件补丁并跑基础单测，宿主按白名单提取纯 diff；
   - **阶段 2（客观裁判）**：100% 回到现有断网 Seatbelt [lab_runner.ts](../assistant/src/eval/lab_runner.ts) 跑全量单测 + `dev / frozen_regression / held_out` 跨进程盲测 + `trustedHash` 校验 + `TrialGuard` 单槽灰度与崩溃自动回滚。
3. **本阶段明确不做清单（防过度工程）**：
   - 不提前做多 Agent 并行 DAG、第二个外部 Provider、远程调度；
   - 不把高频轻量的 `L1 认知` 与 `L2 Skill` 塞进重型 `Research Lab` 官僚流程；
   - 不提前建设“向外部强 Agent 拜师学艺 / 能力迁移”流水线（仅保留可观察执行证据供以后有样本时再研究）。

---

## 五、分阶段落地与「阶段 0 独立探针」验收线

### 阶段 0：独立技术探针（唯一前置 · 零侵入现有系统）

**铁律**：不改 `WorkSession`、不改 UI、不加数据库表，仅写独立探针脚本针对本机 `codex-cli 0.147.0` 实测出真机 Pass/Fail 报告，专门裁决目前仍未解决的 **3 个核心悬案**：

| 编号 | 实测项 | 裁决目标 / 失败降级策略 |
| :--- | :--- | :--- |
| **P0-1** | `codex app-server` 结构化 JSON-RPC 会话 + 审批透传 + 中途 `cancel` 进程树清理 | 确认无僵尸进程且事件结构足够稳定（注意其 `[experimental]` 标记） |
| **P0-2** | 日常 Profile（`"/"="read"` + 工作区 `"write"` + 禁区 `"none"`）防逃逸测试（含符号链接、子进程、不继承全局 MCP/配置） | 确认核心禁区与环境变量凭证无法通过间接路径被读出 |
| **P0-3** | **悬案 1**：`approvals_reviewer = "auto_review"` 与自定义 Profile 的兼容性，以及 **`auto_review` 会不会绕过外层 Adapter 直接在内部批准 `unsandboxed` 脱离禁区？** | 若会且无法从配置底层禁止沙箱逃逸升级，则「模型代审」不得设为默认档，降级为人工审批或外层容器隔离 |
| **P0-4** | **悬案 2**：广泛写授权 Profile（跨目录写 + 禁区 `"none"`）能否稳定共存 | 决定第一版是否开放“广泛授权”档位 |
| **P0-5** | **悬案 3**：L3 严格 Profile（家目录整棵 `"none"` + 仅放开干净副本）产出一份 `src/agent/**` 补丁，直接喂入现有 `LabRunner` 断网单测与 `trustedHash` 校验 | 验证外部施工队 + 现有断网裁判能否一跳打通 |
| **P0-6** | 实际耗时与订阅额度消耗观察 | 评估日常与 L3 跑一次的真实体感与成本压力 |

### 阶段 1（探针通过后）：单执行器最小集成
- 将 [work_sessions.ts](../assistant/src/agent/work_sessions.ts#L478) 的 `runWorkPass` 抽为统一 `WorkExecutor` 接口；
- 在 `src/kernel/` 下落确定性 `Orchestration Runtime` 外壳 + `CodexAppServerAdapter`（仅 1 个外部 Provider）；
- 审批透传复用现有 `Inbox` / `CompanionKit`，Diff 审阅复用 [sandbox_workspace.ts](../assistant/src/agent/sandbox_workspace.ts)（扩展为按任务 ID 开独立副本），结果回流继续走 `digestWorkerResultForParent` 交给 Companion 自然汇报；
- 升级 [lab_runner.ts](../assistant/src/eval/lab_runner.ts) 的 L3 补丁生成阶段接入该执行器，并支持和现有白盒方案做可控对照。

### 阶段 2（真实使用跑出需求后）：按需演化
- 再根据真实任务样本决定是否接入第二个外部 Provider（如 Claude Code / OpenCode）、多 Agent 交叉 Review，以及将 `src/agent/` 下的编排策略纳入 RSI 演化实验。

---

## 六、相关本地源码索引（方便随时翻查）

- 任务生命周期与 Companion 回流汇报：[assistant/src/agent/work_sessions.ts](../assistant/src/agent/work_sessions.ts)
- Companion / Worker 共用主循环：[assistant/src/agent/runtime.ts](../assistant/src/agent/runtime.ts)
- 沙箱工作副本、Diff 与合入前备份：[assistant/src/agent/sandbox_workspace.ts](../assistant/src/agent/sandbox_workspace.ts)
- 内核级 Seatbelt 沙箱与 7 项探针：[assistant/src/kernel/sandbox.ts](../assistant/src/kernel/sandbox.ts)
- L3 自进化实验室、盲测裁判与 `TrialGuard`：[assistant/src/eval/lab_runner.ts](../assistant/src/eval/lab_runner.ts)
- 三槽位模型网关、密级与预算账本：[assistant/src/kernel/gateway.ts](../assistant/src/kernel/gateway.ts)

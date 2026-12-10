# Personal Agent — 极简大重构规则与施工蓝图（封版）

> **制定日期**：2026-12-10  
> **重构目标**：把当前膨胀到 ~5.2 万行、3,975 个历史原型文件、40 张表的仓库，大刀阔斧瘦身回**一眼看穿、完全可控、0 第三方 npm 运行时依赖**的 Personal Agent 最小黄金核（后端 ~5.5k–6.5k 行 + 原生 Swift ~5.5k–6.5k 行），并浇筑确定性验证门禁，为后续真实日常使用、记忆独立研究与 RSI 实验打牢底座。  
> **生命周期**：本文为本次重构执行规范；Wave 4 收官后按 `/no-prose` 原则归档或移除，永久保留的约束全部沉淀进代码门禁（`bun run verify` + `arch_guard.test.ts`）与新版 `README.md` 功能地图。

---

## 一、方法论取舍（借鉴 `@poteto`，不盲目照搬）

- **借用**：确定性检查高于文字规矩（先建自动门禁再改代码）、先除草净化仓库输入、小步单职责可回滚、以真实命令输出证明完成（`Prove It Works`）、净删行硬预算。
- **不照搬**：不上重型形式化验证（`TLA+ / Lean`）与自研 UI 框架；不搞“禁 99% 注释”一刀切（保留解释 OS 暗坑与安全/并发不变量的 `Why` 短注释）；不拿纯工程化铁律框死伴侣的 `SOUL / STYLE / 记忆` 认知演化。

---

## 二、核心架构裁决（已封版）

1. **引擎路线**：**路线 A · 纯手搓零依赖**（保留自研 4 协议 `providers/` 与主循环，暂不引入 `pi-ai` / `pi-agent-core`；砍掉 Web 端与 255 MB `node_modules`，后端纯 Bun 零第三方运行时依赖）。
2. **数据与记忆**：**方案 1 · 独立文件化记忆 + 极薄 `bun:sqlite`**
   - **认知记忆层（`agent/memory/`）**：做成完全可替换的独立研究模块 `MemoryModule`；V1 默认实现极简 `FileMemory`（本地 Markdown + `corrections.md` + Git 自动快照），**不被死板三层 LLM Wiki 教条框死**，方便日后单独深度研究与消融对比；
   - **运行态层（`kernel/db.ts`）**：保留极薄 6 表 `bun:sqlite`（`sessions / messages / side_chats / approvals_executions / budget_ledger / turn_traces`）+ 一致性热备，零依赖白嫖原子事务、分页与指标统计；本地现有 `identity/*.md` 与已有记忆无损迁移，旧库冷备留底。
3. **前端唯一主力**：只保留原生 Swift **`apps/CompanionKit` + `MacApp`**，彻底删除 `assistant/web-src/` 与 `assistant/web/`，消除双前端 DTO 同步税。
4. **最小黄金核保留清单**：
   - `Companion` 主对话 + `Identity (.md)` + 独立可插拔 `MemoryModule`（V1 `FileMemory`）
   - `Side Chats`（支线旁聊）+ 基础 `Work Session`（直接挂在新的 `TaskExecutor` 插槽上）
   - 基础日常工具：`workspace`、`web_tools`、`macos_pim`
   - `Kernel` 极简安全底座：6 表 `db` + 热备、`gateway`（多协议 + Prompt Cache 分车道 + 原子预算）、`tool_gateway`（权限审批 + 副作用状态机 + 密钥/SSRF 硬拦）、`cred_broker`（Keychain）
5. **只留 4 个极薄扩展插槽（严禁空表、空路由与兼容空壳）**：
   - `MemoryModule`（独立记忆研究与替换）
   - `ContextContributor`（静态前缀后的动态上下文追加点，未来接 `skills/` 等）
   - `LifecycleHooks`（`onTurnCompleted` / `onIdle`，未来接顺风车唤醒、`Moments`、反馈归因等）
   - `TaskExecutor`（未来无缝插接 `codex app-server` 等外部 Coding Agent 双轨编排）

---

## 三、模块去留与边界表

| 类别 | 具体模块 / 目录 | 处理方式 |
| :--- | :--- | :--- |
| **保留（核心瘦身 & 拆分）** | `assistant/src/kernel/`（精简版）、`assistant/src/agent/`（主循环 / `identity` / `FileMemory` / `SideChats` / 基础 `WorkSession` / 4 协议 `providers` / `workspace` + `web` + `macos_pim` / 极简 `server`）、`apps/CompanionKit` + `apps/MacApp` | 按领域分目录，拆分巨无霸文件，同步瘦身 |
| **彻底删除（Git 留底）** | `assistant/prototypes/`（3,975 文件 / 82 MB）、`assistant/web-src/` + `assistant/web/` + 255 MB `node_modules`、`hermes/`、`PersonaStore`、`CodingTools`、`routines` 空壳分支 | 直接清理，不留兼容空壳 |
| **暂撤回待办（进 `DISCUSSION_BACKLOG.md`）** | `MCP Client`、外部 Coding Agent 编排（阶段 0 探针）、`skills/`、`Spaces / 她的书房`、`Moments`、顺风车唤醒、`Fast Path`、`Telegram`、`Multi-Bot`（切回单主 Bot）、重型 `Telemetry`、`life_log_query`、旧 `src/eval/`（保留 `turn_traces` 留痕与现有 `data/assistant/day0_baseline/`） | 从主干代码中撤出以压降体积，保留 4 个极薄插槽，后续按真实使用痛点逐项插回 |
| **物理冻结（原地不动）** | `pipeline/`（Python 音频/转写/脱敏）、`apps/WatchApp`、`apps/CompanionApp`（采集部分） | 零改动，仅保原有 Python 测试不被破坏 |

### 目标后端目录骨架（目标 ~5,500–6,500 行 · 0 npm 依赖）

```text
assistant/src/
├── main.ts                 # 极薄组装入口
├── types.ts                # 精简核心契约（与 Swift BackendModels 自动守卫对齐）
├── kernel/                 # 【不可自改底座 · ~1,800 行】
│   ├── db.ts               # 极薄 6 表 bun:sqlite + 一致性热备
│   ├── gateway.ts          # 多协议模型网关 + Prompt Cache 分车道 + 原子预算
│   ├── tool_gateway.ts     # 工具注册表 + 权限审批 + 副作用状态机 + 密钥/SSRF 硬拦
│   └── cred_broker.ts      # macOS Keychain 凭证代理
└── agent/                  # 【白盒可演化主体 · ~3,800 行】
    ├── core/               # 拆清主循环（turn_loop / context_builder / tool_executor / rolling_context）
    ├── identity/           # SOUL.md / STYLE.md / USER.md / AGENTS.md 真源与快照
    ├── memory/             # 独立可插拔 MemoryModule（V1 极简 FileMemory: Markdown + Git）
    ├── execution/          # Side Chats + 基础 Work Session（基于 TaskExecutor 插槽）
    ├── providers/          # 纯手搓 4 协议（openai / anthropic / chat_completions / mock）
    ├── tools/              # workspace / web_tools / macos_pim
    ├── extensions/         # 4 个极薄扩展插槽类型定义
    └── server/             # 极简 HTTP + WS（服务唯一主力端 CompanionKit + MacApp）
```

---

## 四、8 条锁定施工铁律

1. **【零新功能】** 重构期绝不夹带新特性，只做减法、拆分、门禁、及 2 个已实锤小 Bug（`web_distill` 分车道 + `wake_traces` 空转噪音，若随调度器撤回则自然消除）。
2. **【门禁先行】** 动业务代码前，先落并跑通一键 `bun run verify`：`tsc --noEmit` + 轻量 lint（禁空 `catch`）+ `arch_guard.test.ts`（锁死 `kernel ← agent` 单向依赖与 TS↔Swift 核心契约一致）+ 全量 `bun test` + Swift `PersonalAgentMac` 编译检查。
3. **【净删行硬指标】** 目标后端压至 **≤ 6,500 行**、SQLite 压至 **≤ 6 张核心表**、Swift `CompanionKit` 压至 **≤ 6,500 行**；每个切片交付必须汇报精确 `+ / -` 行数净变化。
4. **【单职责小步提交】** 每个切片只干一件事、独立 git commit、全绿验收，随时可单步 `git revert`。
5. **【真实个人资产零损耗】** 完整保护 `data/assistant/identity/*.md`、`data/assistant/day0_baseline/` 与现有记忆；若重置为极简 `001_core.sql`，必须先冷备原 `assistant.sqlite` 再无损迁入现存记忆。
6. **【注释只留 Why】** 删废话与 hack 借口注释，仅保留解释 OS/平台暗坑与安全/并发不变量的短注释。
7. **【先对齐后动手】** 每个波次/切片开工前，先用 ≤ 5 行大白话确认删/留边界，用户点头后再动代码，不一口气连改十几个模块。
8. **【地图收口即强制停手】** Wave 4 写完 ≤ 2 页的新版 `README.md` 功能地图且 `bun run verify` 全绿后，**立即冻结重构、转入 2 周真实日常使用**，杜绝无止境重构洁癖。

---

## 五、分波次执行清单（切回主对话后按序推进）

- [ ] **Wave 1 · 立门禁 + 清纯死肉**
  - 配齐 `bun run verify`（`typecheck` + 轻量 lint + `arch_guard.test.ts` 依赖方向与契约守卫）
  - 删除 `assistant/prototypes/`、`assistant/web-src/`、`assistant/web/`、`assistant/node_modules/`、`hermes/`、退役 `PersonaStore` / `CodingTools`
  - 跑通全量验证，汇报首波净删行与磁盘瘦身
- [ ] **Wave 2 · 后端大瘦身与极简核心分域**
  - 撤出暂退待办的进阶模块（`MCP`、`FastPath`、`Telegram`、`Multi-Bot`、`skills`、`spaces`、`moments`、`routines/wake`、重型 `telemetry`、`life_log_query`、旧 `eval/`）
  - 重置极简 6 表 `001_core.sql`（自动冷备原库并无损迁移现有记忆与 `identity/`）
  - 落地 4 个极薄扩展插槽与独立 `MemoryModule`（V1 `FileMemory`）
  - 拆清 `runtime.ts` / `main.ts` 并按目录归位，保留精简 `SideChats` 与基于 `TaskExecutor` 的基础 `WorkSession`
  - 全量 `bun run verify` 绿灯，后端体量压至目标线内
- [ ] **Wave 3 · Swift 原生端同步瘦身与拆巨无霸**
  - 删掉与已撤模块对应的面板与 `BackendModels.swift` 冗余 DTO
  - 拆清 `CompanionHubView.swift`（2,100 行）与 `CompanionStore.swift`（1,943 行）
  - 通过 `arch_guard.test.ts` TS↔Swift 契约校验与 `PersonalAgentMac` 真机目标编译
- [ ] **Wave 4 · 功能地图收官 → 强制停手开跑日常**
  - 重写 ≤ 2 页的新版 `README.md` 功能地图（核心入口、数据位置、冻结区、`bun run verify`）
  - 同步更新 `docs/DISCUSSION_BACKLOG.md` 标明本轮退回待办的进阶功能清单
  - 确认 `bun run verify` + Python `pytest` 全绿，停止重构，进入 2 周真实使用期

# Personal Agent — 本地研究线 v0.2 冻结架构与全链路留痕规范

> **版本状态**：2026-12-04 经三方圆桌（User + Antigravity + ChatGPT 共 8 轮交叉挑刺）定稿冻结  
> **配套圆桌原始纪要**：`docs/ROUNDTABLE_MINUTES_V0.2.md`  
> **演进哲学**：架构冻结是为了开始真实实验，而不是宣布今天的设计永远正确。一切决策、运行轨迹、人设微调、记忆命中与失败实验**全面结构化留痕**，为后续 Agent 自主诊断、升级与「删除简化实验」提供硬证据。

---

## 一、核心设计决断与取舍理由（供未来演进与自我简化备查）

| 议题 | 最终决断 | 为什么这么选 / 为什么否决了替代方案 |
| :--- | :--- | :--- |
| **1. 认知档案权威源** | **磁盘 `data/assistant/identity/{SOUL,STYLE,USER,AGENTS}.md` 为唯一正文真源** + 不可变文件快照（`identity/snapshots/`）+ SQLite `identity_revisions` 存哈希指针与审批态 | 否决双写同步（易脑裂）；否决把 `.md` 降级为只读投影或本地保存需弹窗导入（毁掉编辑器一等公民体验）。崩溃恢复协议：**先写快照文件并 `fsync`，再原子更新 SQLite 生效指针**。 |
| **2. 人格内生进化 vs 防注入** | **两阶段解耦 + 物理权限隔离**：外部网页/MCP 经轻量隔离提纯写入 `memories[subject='agent']`；后台反刍时由主对话模型自主改写 `STYLE.md`（永久生效，免审批留痕），改 `SOUL.md` / `AGENTS.md` 出绑定哈希的带外 Diff 卡由人确认 | 否决「只读 `role='user'` 原话」（会把 Agent 阉割成只懂迎合用户的传声筒，失去内生成长）；否决全链路复杂 `Provenance` 因果图（LLM 输出非线性混合，事后标记自欺欺人）。同时明确：`STYLE.md` 与记忆仅作低权限表达材料，**绝不赋予工具或安全控制权**；普通文件/Coding 工具物理禁触 `identity/`。 |
| **3. `USER.md` 热层 vs SQLite 冷层** | 新增 `USER.md`（软预算 ~800 Tokens）作为高频核心画像热缓存；海量事实、`task_lesson` 与 Agent 自身研究思考存 SQLite `memories`（新增 `subject: 'user' \| 'agent'`） | 解决每次对话连基础偏好都要跑 FTS5 的不稳定与开销；同时强制打通 `corrections` 失效链——用户改 `USER.md` 或对话纠偏时同步写入 `corrections` 并失效旧记忆，压缩 `USER.md` 时严禁复生已撤销结论。 |
| **4. 多模型三槽位路由** | **3 个角色槽位**：`companion`（主对话、Side Chat、动态、自由唤醒与人设反刍） / `worker`（后台通用 Work + Coding + 架构实验，中性执行） / `utility`（机械分类、摘要、网页隔离提纯）；未配置槽位自动继承 `companion` | 否决把「通用 Work」和「Coding」拆成 4 槽（同一次任务查资料+写代码切模型会导致 Prompt Cache 归零、成本翻倍）；否决让廉价后台模型代管自由思考（防弱模型幕后夺舍人设）；否决 `v0.2` 自进化模型路由（防刷最贵模型污染实验控制变量）。坚守 **「大脑可换、嘴巴唯一」** 与 **跨供应商最小上下文裁剪**。 |
| **5. 免切换 Coding 与统一沙箱** | 用户在同一连续主对话说话，无需手动切模式；涉及编码/脚本/排查自动委派 `Coding Execution Profile` 的 `Work Session`。普通 Coding 与自修改实验共用同一 `SandboxRunner`（macOS XNU `sandbox-exec` Seatbelt） | 否决普通 Coding 只做路径字符串检查（运行 `bun`/`python` 子进程会绕过 TS 层路径检查）。`SandboxRunner` 支持可替换后端抽象，启动前强制跑 **7 项越界拒绝探针 + 合法操作探针**，不通过即闭锁（Fail-Closed），绝不降级裸跑。 |
| **6. 自由思考、动态与主动搭话** | 三层解耦：**自由唤醒**（允许无功利胡思乱想或睡回去，受后台研究预算硬控）→ **她的动态**（真实经历驱动，严禁伪造看雨喝咖啡等肉身体验，语义去重，允许长期留白）→ **主动搭话**（独立开关 + 免打扰 + 每日上限 + 频道/话题未回复指数退避；未回复 ≠ 不喜欢） | 既保留陪伴灵气与独立精神世界，又从机制上根治 Meta Muse「第二周没话找话沦为骚扰」和「AI 矫情水文」两大通病。 |
| **7. L3 自身架构实验闭环** | 弃用共享 `.git` 的 `worktree` 与 `git diff --name-only`；改为**干净源码副本重建白名单补丁（仅限 `src/agent/**`）+ 跨进程物理隔离裁判 + `LabRunner -> KernelGateway` 受控 `stdio` 推理代理** | 解决三个硬漏洞：① 防候选代码通过共享 `.git` 或未跟踪文件污染宿主；② 防同进程候选代码篡改 `globalThis` 或偷看 `Held-out` 答案卷；③ 解决断网沙箱内无法测检索变更后真实大模型表现的矛盾。失败实验静默归档进 `evolution_ledger`（保留失败补丁与死胡同冷却墓碑），仅跑赢基线的候选才出绑定补丁哈希的晋升卡。 |

---

## 二、全面留痕体系（Evidence-First Provenance）

为满足后续自我诊断、归因分析与删除简化实验，系统在所有关键切面执行结构化留痕（**严禁留存明文密钥；标记为 `restricted` 的私密内容绝不进入评测开发集或跨供应商无授权上下文**）：

1. **推理与检索留痕（`turn_traces`）**
   - 每次模型调用记录：`trace_id`, `session_id`, `message_id`, `role_slot ('companion'|'worker'|'utility')`, `provider`, `model`, `identity_hashes_json`（当时生效的 4 份 `.md` 版本哈希）, `recalled_memory_ids_json`, `input_tokens`, `cached_tokens`, `output_tokens`, `cost_usd`, `latency_ms`, `outcome_signal ('normal'|'retried'|'aborted'|'user_corrected'|'tool_failed')`。
2. **认知档案留痕（`identity/snapshots/` + `identity_revisions`）**
   - 每次 `SOUL.md` / `STYLE.md` / `USER.md` / `AGENTS.md` 变更（含用户直改磁盘文件、UI 编辑、Agent 自主改 `STYLE.md`、提案审批、版本回滚）均保存不可变快照文件，记录完整统一 Diff、`actor`、`rationale`、`trigger_trace_ids_json` 与前后哈希链。
3. **后台唤醒与注意力留痕（`wake_traces` / `audit_events`）**
   - 每次定时或自由唤醒，哪怕最终决定「保持沉默不发声」，也如实记录：`wake_kind ('event'|'free_ponder'|'proactive_check'|'research_cycle')`, `seed_summary`, `decision ('silent'|'note_only'|'moment'|'chat_outreach'|'lab_experiment'|'skipped_backoff'|'skipped_budget')`, `reason`, `backoff_level`, `cost_usd`。
4. **自进化与评测留痕（`evolution_ledger` + `data/assistant/lab_archive/<exp_id>/`）**
   - 无论是跑基线评测还是自修改实验，完整留存：`kind ('baseline_eval'|'targeted_experiment'|'open_discovery'|'simplification_test')`, `experiment_group_id`, `target_module`, `hypothesis`, `competing_causes_json`, `baseline_hash`, `candidate_patch_hash`, `candidate_patch_path`（失败补丁同样归档备查，防重复踩坑）, `model_fingerprint_json`, `dataset_Version`, `unit_summary_json`, `replay_summary_json`, `live_eval_summary_json`（含 `Recall@K`, `Precision@K`, `MRR`, `revoked_resurrection_rate`, `avg_tokens`, `avg_steps`, `task_success_rate`）, `verdict ('improved'|'regressed'|'inconclusive')`, `decision ('promoted'|'rejected'|'cooldown_tombstone'|'rolled_back')`, `cooldown_until`。

---

## 三、高内聚模块化目录契约（`assistant/`）

严格保持单向依赖：**`src/kernel/`（零向上依赖）← `src/agent/` ← `src/eval/` ← `src/main.ts`（组合根）**。

```text
assistant/
├── migrations/
│   ├── 001_slice01_core.sql ... 005_slice05_routines.sql
│   └── 006_v02_research_lab.sql      # 新增增量迁移（budget pool + memories.subject + 认知/画布/支线/动态/留痕与进化账本）
├── src/
│   ├── types.ts                      # 核心领域与契约类型
│   ├── config.ts                     # 配置加载（预算池、沙箱、默认模型与目录）
│   ├── main.ts                       # 组合根（支持 --data-dir, --backup-only, --run-eval）
│   ├── kernel/                       # 【可信控制核心 — Agent 永不可自修改】
│   │   ├── db.ts                     # SQLite WAL、增量迁移、热备前快照、会话/消息/审计/留痕仓储
│   │   ├── budget.ts                 # 双池原子预留账本（foreground vs background_research）
│   │   ├── cred_broker.ts            # 多供应商凭证代理（OpenAI / Gemini / Anthropic / Custom Relay + Keychain）
│   │   ├── egress.ts                 # 跨供应商出站矩阵与最小上下文裁剪校验
│   │   ├── classifier.ts             # <1ms 本机敏感度与密钥拦截分类器
│   │   ├── sandbox.ts                # SandboxRunner 接口 + macOS Seatbelt 实现 + 7 项启动自检探针
│   │   ├── launchd.ts                # macOS LaunchAgent 生成、状态检测与安装/卸载辅助
│   │   ├── gateway.ts                # 三槽位 ModelRouter（companion / worker / utility）+ 会话锁定 + 自动写入 turn_traces
│   │   ├── policy.ts                 # 四档工具权限与参数 SHA-256 绑定
│   │   ├── side_effects.ts           # 外部副作用状态机与带外审批单
│   │   ├── tool_gateway.ts           # 统一工具执行网关（含 identity/ 与生产库硬保护）
│   │   ├── backup.ts & recovery.ts & ssrf.ts
│   ├── agent/                        # 【可演化智能体主体 — L3 实验允许在干净副本修改并经门禁晋升】
│   │   ├── identity.ts               # SOUL/STYLE/USER/AGENTS.md 真源读写、fsync 快照、Diff 提案、回滚与 corrections 联动
│   │   ├── memory.ts                 # FTS5 + subject('user'|'agent')、对比经验提炼、ReMem 修剪整理与检索命中留痕
│   │   ├── providers/
│   │   │   ├── openai.ts             # OpenAI Responses API 适配器
│   │   │   ├── chat_completions.ts   # OpenAI Chat Completions 适配器（兼容 Gemini / DeepSeek / OpenRouter 等）
│   │   │   ├── anthropic.ts          # Anthropic Messages API 流式与工具调用适配器
│   │   │   └── mock.ts               # 离线确定性 Mock 适配器
│   │   ├── runtime.ts                # 连续对话与支线流式执行、「大脑可换嘴巴唯一」汇报合成、轨迹采集
│   │   ├── work_sessions.ts          # 统一 Work & Coding ExecutionProfile + 1 轮受限内部澄清协议
│   │   ├── spaces.ts                 # Spaces 持久对象（聚合 Work/Coding 会话、Artifacts、结构化清单与状态看板）
│   │   ├── side_chats.ts             # Side Chats 支线创建、独立交流与一键沉淀回主线/记忆/Space
│   │   ├── moments.ts                # 她的动态、自由唤醒思考、无肉身伪造校验、语义去重与未回复指数退避主动搭话
│   │   ├── routines.ts               # 确定性例行调度 + 自由唤醒 / 研究周期触发器 + 全程 wake_traces 留痕
│   │   ├── tools/                    # workspace, coding_sandbox_tools, macos_pim, web_tools(隔离提纯), mcp_client, host_command
│   │   └── server/                   # 模块化 REST + WebSocket 路由（core, identity, muse, lab）
│   └── eval/                         # 【独立评测与 L3 自进化实验室 — 与候选代码跨进程物理隔离】
│       ├── datasets.ts               # 时间切分防泄漏构建器（dev / frozen_regression / held_out，自动过滤 restricted）
│       ├── metrics.ts                # Recall@K, Precision@K, MRR, 防复生率, 参数准确率与 Token/步数复杂度评分
│       ├── suites.ts                 # Slice 06 四维消融套件（Personalization / Capability / Metacognition / Persona）
│       ├── inference_proxy.ts        # LabRunner <-> KernelGateway 受控 stdio 推理代理（0 密钥进沙箱）
│       └── lab_runner.ts             # 干净源码副本重建、派生索引测试库、跨进程评测、evolution_ledger 与 FTS5 首轮自修改实验
└── web/                              # 【Muse 式桌面研究实验场前端】
    ├── index.html
    ├── styles.css
    └── js/                           # 模块化 ES Modules（api, state, markdown, render_chat, render_muse, render_lab, main）
```

---

## 四、分阶段实施与 P1 强门禁清单

- **Step 0（底座与安全门禁先行）**：完成 `006` 迁移、`SandboxRunner`（Seatbelt + 7 探针真机通过）、双预算池 `BudgetLedger`、三协议三槽位 `ModelRouter` 与 `CredentialBroker` 扩展。*未过探针严禁启用沙箱代码执行。*
- **Step 1（认知档案 + 全链路留痕 + 日常/Coding/Muse 后端）**：完成 `identity.ts`（含崩溃一致性与 `USER.md` 纠偏链）、`memory.ts` 升级、`spaces.ts`、`side_chats.ts`、`moments.ts`、统一 `Work/Coding` 执行配置、`launchd.ts` 与全套 API/WS 契约。
- **Step 2（跨进程评测器 + L3 自进化实验室）**：完成 `src/eval/` 三层验证器、受控 `stdio` 推理代理、`LabRunner` 干净副本补丁验证与首轮 `memory.ts` 中文检索改进实验链路。
- **Step 3（Muse 式桌面研究实验场前端与端到端联调）**：交付温暖消费级 UI（动态在场光环、连续主对话 + Side Chats 分栏、她的动态、Spaces 画布、带外 Diff/Sentinel 确认卡、Markdown 认知工作室、全链路留痕与自进化实验台），跑通全量测试与 Codex Review。

# Personal Agent — 本地研究线任务书（Local Research Track Brief）

> **当前定位**：自 2026-12-03 起，项目拆分为**双线独立仓库并行**：
> 1. **本仓库（`/Users/lelele/Documents/01_Projects/personal-agent`）**：专注 **本地研究性质（Local Research Lab）**，不受移动端内存、后台唤醒或 App Store 审核规则束缚，全力探索「真正具有持续双向成长、元认知与受控自演化能力的个人智能助理」上限。
> 2. **兄弟仓库（`/Users/lelele/Documents/01_Projects/companion-app`）**：专注 **移动端商业化 ToC 陪伴生活助手 App**（纯原生 Swift + BYOK 多协议网关 + 手表省电感知 + 现实生活动作闭环）。
> 3. **双线关系**：两套工程**完全解耦、不共用运行时代码**；本仓库验证成熟的认知机制（如 `SOUL.md` 自演化边界、高 ROI 记忆准入规则、防打扰退避阈值与高质量动态生成 Prompt）以“设计配方”形式单向反哺商业端。

---

## 一、已完成基线（Slice 01–05）

- **TypeScript + Bun 模块化助理（`assistant/`）**：
  - `src/kernel/`：统一出站受控网关、原子预算预留、两层数据分级与本地意图自动分类器（`classifier.ts`）、四档操作权限、副作用落盘状态机（`planned -> pending -> completed/failed/unknown`）、`VACUUM INTO` 热备与安全恢复、macOS Keychain 凭证代理。
  - `src/agent/`：单 Session 串行 + 跨 Session 并发 Runtime、人格与结构化事实分离渲染（`persona.ts`）、复杂事务 `Work Session` + 两层信任 MCP Client、双向成长记忆库（`memories` 偏好假设 + `task_lesson` 经验迁移 + `correction` 纠错防复生）、确定性 `Routine` 与 5 类休眠分类恢复。
  - 详细架构规范见 [ARCHITECTURE_BASELINE_V5.4.md](./ARCHITECTURE_BASELINE_V5.4.md)。
- **本地全天候感知与脱敏管线（`pipeline/` + `hermes/` + `apps/` 本地采集参考）**：
  - 本地 `mlx-whisper` 转写、生理对齐、三层脱敏与 Append-Only 溯源日志。

---

## 二、下一阶段同步推进的三大核心研究课题

结合前期积累与 [MUSE_COMPETITIVE_RESEARCH.md](./MUSE_COMPETITIVE_RESEARCH.md)，本仓库接下来的推进主线：

### 1. 文件化认知体系与受控自演化（`SOUL.md` / `STYLE.md` / `AGENTS.md`）
- 将硬编码表单式人格升级为可读、可版本化、支持 Agent 受控自修改的 Markdown 认知档案：
  - `SOUL.md`：核心身份、价值观与关系边界（高保护级，修改需出 Diff 确认卡并支持历史一键回滚）；
  - `STYLE.md`：随长期相处自然演化的表达习惯与沟通默契（允许低摩擦微调并留痕）；
  - `AGENTS.md`：工作流习惯、本机环境约定与协作准则。
- **核心安全研究点**：当本轮会话接触过不可信外部输入（网页正文、第三方 MCP 返回值）时，Kernel 硬性锁死认知档案写权限，防止间接提示词注入持久化篡改人设。

### 2. Slice 06 多维度可控消融实验与观测体系
- 建立无未来信息泄漏的历史时间切分评测集与对照脚本（将上下文 Token 预算与调用成本纳入控制变量）：
  - **Personalization 消融**：无记忆 vs 原始历史检索 vs 普通总结 vs 假设+纠偏（`hypothesis` + `correction`），实证检验 Dreaming/总结是否真的优于直接检索；
  - **Capability 迁移验证**：固定模型与工具集，对照有无 `task_lesson` 时处理陌生多步任务的成功率、步骤数与重试成本；
  - **Metacognition 评估**：识别信息不足、工具静默失败与错误前提的能力变化；
  - **Persona 降智检验**：实测注入鲜明性格前后的路由准确率与工具参数正确率。
- 落地成本/缓存命中率/审批频次观测面板与 `capability_gaps` 自动归档。

### 3. Muse 式桌面实验场与后台主动琢磨机制
- 升级 `assistant/web/` 为消费级研究实验台：
  - **唯一连续主对话 + `Side Chats` 支线会话**（讨论完沉淀结论回主线/记忆，不污染主时间轴）；
  - **「她的动态（Moments）」与克制主动搭话研究**：研究后台思考门禁与未回复指数退避机制，解决 Meta Muse「第一周惊艳、第二周没话找话沦为骚扰」的行业通病；
  - **`Spaces` 结构化微画布**与 macOS `launchd` 无感常驻；
  - **远期探索**：在严格隔离环境（零生产密钥、独立沙箱进程）下委托外部 Coding Agent 进行工具扩展与架构自改进实验。

---

## 三、关联上下文索引
- 总控统筹会话：`bdb7b1ab-e587-447c-8147-d003dc53edff`
- 本地架构与 Muse 调研原会话：`a0902993-2ffd-4a11-b22c-eccfe65444c7`

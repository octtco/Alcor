# Personal Agent · UI 设计与开发日志（UI Devlog）

## 视觉基线（已定案方向）

- **主视觉语言**：Demo 3 · 高定单色画廊（Chromatic Monolith）+ Family 液体触感
  - **画布**：极简纯白画布（`#FFFFFF`）+ 极细分割线无容器台账（Containerless Hairline Ledger）
  - **点缀色**：单一克制低饱和单色（当前原型默认「温润赤陶 `#A85540`」，设置页保留 6 组非绿高定色板）
  - **阴影与圆角**：克制多层冷瓷阴影 + Family 严格同心圆角（`20px / 13px`）
  - **核心架构**：多 Bot 完全隔离（独立人设、记忆、主对话、旁聊、空间、动态、审批、实验）；主画面保持纯净对话，点击头像打开完整个人主页（Companion Hub）

---

## 远期规划（Backlog / 后话）

### 1. 头像主色自适应主题色（Muse 风格动态色彩引擎）
- **来源**：用户明确提出（2026-12-06）——参考 Meta Muse 的做法，待后续接入高质量角色/人物大头像后，主题色应**自动跟随当前 Bot 头像的主体色**，而不是固定写死某一个颜色。
- **工程落地思路**：
  1. **主色提取（Dominant Palette Extraction）**：当 Bot 上传或切换头像时，在本地提取头像的代表色（避开过亮背景与纯黑/纯白像素）。
  2. **OKLCH 安全钳位（Chromatic Restraint）**：将提取出的主色映射至高定单色安全区间（控制 chroma 避免荧光廉价感、钳位 lightness 保证白字气泡 AA/AAA 对比度、排除高饱和荧光绿）。
  3. **多 Bot 独立氛围**：每个 Bot 拥有独立的 `--accent`、`--accent-hover`、`--accent-soft` 与 `--halo-rgb`，切换 Bot 时整套单色气泡、台账圆点/数值和瓷釉微光晕平滑过渡，实现「一头像一气质」。
  4. **手动覆写兜底**：在 Bot 主页 `设置 → 细线点缀色` 中保留「跟随头像主色（默认）/ 手动指定色板」切换开关。

---

## 交互与布局细则（2026-12-06 确认）

1. **主界面去噪**：移除左下角临时试色条与 Demo 切换条，主对话画面不出现任何调试或全局风格切换控件。
2. **审批卡片默认态**：对话内审批卡片（如 `STYLE.md` 修订）默认展示「摘要（Summary）」，用户按需点击「改动明细（Diff）」原位切换查看代码/配置差异。
3. **不定量步骤状态胶囊（Family Trace）**：
   - 后台核查步骤数量不固定，不再为每一步分配独立图标；
   - 改为极简的**空心圆（未选中）/ 实心圆（已选中）**圆点序列；
   - 第 1 个圆点代表「总结」，视觉尺寸略大于后续明细圆点；
   - 设置页固定 3 档自治边界（审慎 / 均衡 / 探索）保持定量语义图标。
4. **顶到头布局与响应式伴侣简介位**：
   - 取消占位顶栏，主对话滚动区与右侧「旁聊」抽屉均顶到视口最顶部（`100vh` 全高）；
   - 通过容器宽度响应式适配（`@container` 同时感知窗口宽度变化与右侧旁聊展开挤压）：
     - **宽屏（左侧留白充裕时）**：在对话列左侧留出克制的伴侣简介位（大号 Muse 预留头像 + Bot 名称 + 简短定位简介），点击进入完整主页；
     - **窄屏 / 旁聊展开时**：自动收敛为左上角轻量悬浮头像（无名字占位），悬浮于顶到头滚动的对话之上。
5. **主页面极简克制 & 图标优先原则（长期铁律）**：
   - 主对话页面与气泡附属操作（复制、删除、拉起旁聊、右上角旁聊入口等）**只放克制的单图标**，不堆砌文字标签（桌面端用 tooltip 辅助提示，复制反馈直接由图标切为 `checkmark`）；
   - 输入框左侧辅助功能（文件、图片、新建旁聊等）统一收口进单个极简 `+` 菜单，严禁在首页底部铺开一排工具栏图标；
   - 次级页面（档案、设置）坚持顶对齐单栏/平衡双栏分组列表，拒绝盒中套盒与满屏高饱和点缀色块，低频工程项默认折叠。

---

## Native Beta v0.1（Apple 双端原生落地 · 2026-12-06）

- **工程架构**：扩展 [apps/project.yml](../apps/project.yml)，共享核心库 `apps/CompanionKit`（设计系统 + API/WS 客户端 + `CompanionStore` + 完整对话/旁聊/主页/定制弹窗视图）同时编译进：
  1. **`PersonalAgentMac`**（macOS 14+ 桌面原生端）：无标题栏顶到头窗口（`.windowStyle(.hiddenTitleBar)`）、`GeometryReader` 宽屏侧边伴侣位 / 窄态及旁聊展开自动折成左上悬浮头像、右侧全高滑出旁聊抽屉、背景虚化退后浮动主页与 `Esc` 逐层关闭。
  2. **`PersonalAgentCompanion`**（iOS 17+ 手机/iPad 原生端）：完整保留原有 HealthKit / Apple Watch / Tailscale 采集同步管线，并收进「主页 → 设置 → Apple Watch 与健康采集同步」入口；主画面为纯净对话 + 原生 Sheet 旁聊与主页 + 轻触觉反馈。
- **真实后端接入**：直连本机 Bun 服务（默认 `http://127.0.0.1:3789`，绕过系统代理直连本机/局域网/Tailscale），已完整对接对话流（HTTP + WebSocket 实时增量）、旁聊与沉淀、空间与清单、动态与巡检、待拍板审批（默认摘要 + 原位 Diff）、认知档案 `.md` 编辑、自造技能、自治边界与模型槽位；UI 已预留多 Bot 切换与新建架构位，待第二阶段后端按 `bot_id` 物理隔离后无缝接通。

---

## 本地全链路埋点与任务能耗观测（2026-12-06）

- **100% 本地 SQLite 落盘、零外部上报**（Migration `010_telemetry_observability.sql` + `src/kernel/telemetry.ts`，严格遵守 `kernel/` 不依赖 `agent/` 边界与自动密钥/私密正文脱敏）：
  1. **按任务类型 Token 与成本统计（`execution_spans`）**：自动区分 `main_chat`、`side_chat`、`work_session`、`work_fast_path`、`moment_wake`、`web_distill`、`eval_lab`、`routine`，记录每步模型调用的 `input / cached / output tokens`、缓存命中率、成本 `cost_usd`、首字延迟 `ttft_ms` 与耗时 `duration_ms`。
  2. **严格有序的执行瀑布流（`trace_id` + `seq 1 → N`）**：自动串联单轮任务中的 `context_assemble → model_call (step 1) → tool_search / tool_call → model_call (step 2) → turn`，并将 `traceId` 写入助手消息元数据供前端按钮点击 1:1 关联。
  3. **双端原生 UI 交互与升级信号埋点（`telemetry_events` + `TelemetryTracker.swift`）**：macOS / iOS 共享非阻塞批量埋点 SDK（离线本地缓存 + 4s/12条批量回传 + 退后台冲刷），全面采集按钮点击、审批「摘要 vs 改动明细」查看率、核查圆点展开/切换率、旁聊创建→沉淀转化率、中断率与宽窄屏布局占比。
  4. **查询、导出与可视化**：后端开放 `POST /api/telemetry/events`、`GET /api/telemetry/summary`、`GET /api/telemetry/traces`、`GET /api/telemetry/events` 与 `GET /api/telemetry/export`（NDJSON 导出）；原生客户端主页「演化与审批 → 自进化观测」内置极简能耗与执行链路面板，「设置」内提供开关。

---

## 原生富文本 Markdown 与 H5/SVG 沙箱渲染（2026-12-06）

- **原生块级 Markdown 引擎（`RichMarkdownView.swift`）**：覆盖主对话、旁聊、沉淀卡片、空间简报与动态正文，支持多级标题、粗斜体/行内代码/可点击链接、带主题色圆点的无序/有序/任务清单、引用块、分割线、**高定无容器细线台账表格**（支持对齐与等宽数值高亮），以及带语言标签和一键复制按钮的代码块。
- **沙箱 H5 / SVG 实时预览卡（`SandboxedHTMLPreview.swift`）**：自动识别 ` ```html / ```h5 / ```svg ` 围栏块以及裸输出 `<!doctype html>`、`<html>`、`<svg>` 或带样式 HTML 片段；流式生成中先以源码稳态显示避免闪烁，结束后默认切入沙箱 `WKWebView` 实时交互预览（`ResizeObserver` 自适应高度、支持「预览 / 源码」原位切换、一键复制与全屏放大预览，禁读本地文件、外链安全交系统浏览器打开）。




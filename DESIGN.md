# Personal Agent 技术设计文档（v1.0）

## 1. 设计目标与约束

1. **全天候低摩擦采集**：以 Apple Watch 为主入口，持续录制全天语音与环境声，并自动结合 Apple Health 客观生理指标。
2. **全环境声保留**：环境声本身包含重要上下文（环境噪音、通勤、会议、咳嗽、敲键盘、静默时长等），原始音频切片全量归档到本地，不因静音而丢弃原始文件。
3. **脱离局域网的实时同步**：在无付费 Apple 开发者账号（不使用 iCloud Capability）的前提下，支持 4G/5G 实时回传至 Mac。
4. **本地真相 + 云端脱敏**：原始音频、完整日志与身份映射表 100% 留存本地 Mac；调用云端大模型时经过本地脱敏网关，做到「可推理、可跨天关联、不可还原真实身份」。
5. **诚实三条铁律**：只追加不篡改、事实与推测隔离、复盘强制溯源。

---

## 2. 总体架构

```mermaid
flowchart LR
    subgraph Watch["Apple Watch (watchOS)"]
        W1["分段常驻录音 (5-10min .m4a)"]
        W2["中断监听 & 自动续录"]
        W3["手腕一键打点 (markers)"]
    end

    subgraph Phone["iPhone Companion (iOS)"]
        P1["WCSession 接收切片"]
        P2["HealthKit 定时采样"]
        P3["本地 Outbox 队列"]
        P4["SyncUploader (HTTPS)"]
    end

    subgraph Transport["实时同步通道（可切换）"]
        T1["① Tailscale 直连"]
        T2["② Cloudflare Tunnel"]
        T3["③ Cloudflare R2 加密中转（阅后即焚）"]
    end

    subgraph Mac["Mac 本地管线 (Apple Silicon)"]
        M1["Ingest 接收器 / R2 拉取器"]
        M2["原始归档 data/raw/YYYY-MM-DD/"]
        M3["声学特征 + Silero VAD + mlx-whisper + 说话人分离/声纹"]
        M4["时间轴对齐 (语音+环境+打点+心率/HRV)"]
        M5["Append-Only 写入 data/logs/YYYY-MM-DD.md"]
        M6["本地 Git 自动备份"]
    end

    subgraph Privacy["出站脱敏网关"]
        D1["Tier 1: 正则 + 敏感词假名映射"]
        D2["Tier 2: 本地轻量 NER/小模型兜底"]
        D3["Tier 3: 密文映射表本地还原"]
    end

    subgraph Agent["Hermes Agent"]
        A1["诚实记录 Skill"]
        A2["云端大模型 API (仅见脱敏文本)"]
    end

    Watch --> Phone --> Transport --> M1
    M1 --> M2
    M1 --> M3 --> M4 --> M5 --> M6
    M5 --> Privacy <--> Agent
```

---

## 3. 目录结构

代码仓库与个人隐私数据分离：`data/` 在主仓库中被 `.gitignore`，并在 `data/` 内单独初始化本地 Git 仓库用于自动化历史备份。

```text
personal-agent/
├── README.md
├── DESIGN.md
├── .gitignore                      # 忽略 data/、密钥、构建产物
├── apps/                           # WatchOS + iOS 采集端 (SwiftUI / Xcode 26)
│   ├── WatchApp/                   # 手表端：分段录音、中断续录、一键打点、WCSession 传输
│   ├── CompanionApp/               # 手机端：接收切片、HealthKit 导出、Outbox 队列、HTTPS 上传
│   └── Shared/                     # 共享协议与数据模型 (AudioChunkMeta, MarkerEvent, HealthSnapshot)
├── pipeline/                       # Mac 本地处理管线 (Python 3.11+)
│   ├── config/                     # 运行配置模板 (sync, asr, privacy)
│   ├── ingest/                     # 本地 FastAPI 接收端 + R2 拉取并删除 (pull-and-delete) 守护进程
│   ├── audio/                      # 声学环境分析（分贝/事件标签）+ Silero VAD + mlx-whisper 中英混合转写
│   ├── align/                      # 语音、环境声、打点与 HealthKit 心率/HRV/睡眠时间轴对齐
│   ├── store/                      # Append-Only 写入校验器、日志检索 CLI、Git 自动备份脚本
│   └── privacy/                    # 三层出站脱敏器、一致性假名映射库、响应本地还原器
├── hermes/                         # Hermes Agent 集成
│   ├── skills/honest-logger/       # 「诚实记录 Skill」指令与工具封装
│   └── schedules/                  # 晚间复盘、周报复盘定时任务配置
└── data/                           # 【本地隐私数据目录，独立 Git 仓库，永不推送公网】
    ├── raw/YYYY-MM-DD/             # 原始 .m4a 切片、markers.jsonl、health.json
    ├── logs/YYYY-MM-DD.md          # 每日只追加事实日志（核心真相源）
    ├── profile/                    # 长期档案 + voiceprints/ (本地声纹库) + redaction_map.yaml + pseudonym_vault.json
    └── reviews/                    # 每日/每周/每月复盘（脱敏推理、本地还原并保留溯源链接）
```

---

## 4. 模块详细设计

### 4.1 WatchOS + iOS 采集端（路线 B）

> **无付费开发者账号说明**：使用免费 Apple ID 真机签名时，不启用 iCloud / Push Notifications 等付费 Capability；Xcode 每 7 天需重新签名一次（后续若升级付费账号可无缝切换）。

- **全天分段录音（WatchOS）**：
  - 使用 `AVAudioSession`（`.record` + `WKBackgroundModes: audio`）持续采集。
  - 格式：AAC (`.m4a`)，16kHz 单声道，24kbps（约 **10.8 MB/小时**，12 小时约 130 MB，清晰保留人声与环境声）。
  - 切片周期：默认每 **5 分钟**无缝轮转一个新文件，文件名采用 ISO 时间戳（如 `20261128T093000+0800.m4a`）。
  - 容错：监听 `AVAudioSession.interruptionNotification`（来电、Siri、闹钟）与 `routeChangeNotification`，中断结束后自动恢复录制并记录中断事件。
- **手腕一键打点（Moment Marker）**：
  - 主界面大按钮（支持表盘复杂功能快捷进入），点击仅在 `markers.jsonl` 追加时间戳与可选快捷标签（如 `身体不适`、`重要事件`、`灵感`），不中断当前录音。
- **手表 → 手机传输**：
  - 切片结束后立即调用 `WCSession.default.transferFile(_:metadata:)` 后台传输给 iPhone；收到 iPhone 确认回执后再删除手表本地已传文件，避免占满手表存储。
- **HealthKit 采集（iOS）**：
  - 定时（每 15 分钟及每次收到新音频切片时）增量拉取 Apple Health 指标：心率（按分钟）、HRV、静息心率、睡眠分期、步数、活动能量、体能训练、血氧、呼吸频率。
- **Outbox 断点续传队列（iOS）**：
  - 所有待上传的音频切片、打点、健康 JSON 先入本地 SQLite/文件队列，支持后台 `URLSession` 上传，失败指数退避重试，确保零丢失。

### 4.2 非局域网实时同步方案（1 / 2 / 3 统一抽象）

iOS 端只面向统一的 `SyncTransport` 接口，按配置切换底层通道，**无需修改采集逻辑**：

1. **方案 ① Tailscale 直连（适合常开机 Mac）**：
   - iPhone 与 Mac 安装 Tailscale，iPhone 直接向 `http://<mac-tailscale-ip>:8765/ingest` 携带 Bearer Token 上传。
   - 音频与健康数据点对点 WireGuard 加密直达 Mac，不经任何第三方存储。
2. **方案 ② Cloudflare Tunnel 直连（适合常开机 Mac、不想开 VPN）**：
   - Mac 运行 `cloudflared` 映射本地 `:8765` 到私有 HTTPS 域名，配置 Bearer Token + Cloudflare Access 鉴权。
   - 手机在任意 4G/5G 网络下直接后台 HTTPS 上传，稳定性最高。
3. **方案 ③ Cloudflare R2 加密中转（适合经常合盖休眠的 MacBook）**：
   - iPhone 上传前用本地预共享密钥（AES-256-GCM）对切片与 JSON 加密，通过预签名 URL 或 S3 API 实时上传至 R2（10GB/月免费）。
   - Mac 开机后守护进程自动拉取、本地解密落盘，确认写入成功后**立即删除 R2 云端对象（阅后即焚）**。

### 4.3 Mac 本地音频与环境声管线

1. **原始归档（永不删改）**：
   - 接收到的 `.m4a` 原封不动存入 `data/raw/YYYY-MM-DD/`，保留完整环境声。
2. **环境声分析（不丢非人声信息）**：
   - 对每个 5 分钟切片计算分段声学特征：平均/峰值分贝（判断安静、嘈杂、户外/室内变化）与轻量本地音频事件标签（如 `静默`、`对话`、`键盘/办公`、`交通/通勤`、`音乐`、`咳嗽/喷嚏` 等，后续可接入轻量本地音频分类模型如 YAMNet / AST）。
3. **人声转写（中英混合优化）**：
   - 使用 **Silero VAD** 定位有人声的时间段（避免 Whisper 在纯环境声/静音段产生幻觉复读）。
   - 对 VAD 切出的人声段调用 **`mlx-whisper`（`whisper-large-v3-turbo`）** 在 Apple Silicon GPU 上高速本地转写，输出带词/句级起止秒数的时间戳文本。
4. **说话人分离与被动声纹建档（会议多角色区分，无需他人配合）**：
   - **说话人分离（Diarization）**：对音频切片运行本地说话人分离模型（如 `pyannote.audio` 或 `FunASR CAM++` / `sherpa-onnx`），将每一句转写结果与说话人时间段对齐。
   - **被动自动建档与跨天聚类**：
     - 仅需本人提前录 15–30 秒基线即可稳定识别 `[我]`。
     - 对其他所有人（老板、同事、朋友等）**完全无需对方配合注册**：管线自动从清晰语音段提取声纹向量（Embedding）并与本地 `data/profile/voiceprints/` 比对——命中已有簇则自动归为同一匿名 ID（如 `[SPK_003]`）并增量优化该声纹，未命中则自动新建匿名簇。跨 5 分钟切片及跨天均保持同一 ID 稳定一致。
   - **事后随手命名（严格遵守诚实铁律）**：
     - 复盘时若你想给某个匿名声纹命名，只需随手告知（如「14:14 的 `SPK_003` 是老板」），本地声纹库即绑定名称（出站脱敏时仍自动映射为 `[人_A]`），以后每次开口自动识别。
     - 若对话中出现称呼线索，系统**绝不擅自脑补改名**，仅可在晚间复盘时向你发起确认，经你同意后才写入绑定。
     - 历史日志遵循铁律不篡改，原始记录保留 `SPK_xxx` 稳定 ID，检索/展示层按声纹库动态呈现映射名。
5. **时间轴对齐与 Append-Only 落盘**：
   - 根据绝对时间戳，将语音转写（含说话人标签）、环境声摘要、手腕打点与该时间窗口内的 Apple Health 心率/HRV 合并，通过专用 Append-Only 脚本追加到 `data/logs/YYYY-MM-DD.md`。
   - 脚本强制校验：**仅允许文件末尾追加（`O_APPEND`）**，任何修改历史行的行为均被拒绝；勘误必须以 `[更正]` 条目追加。

#### `logs/YYYY-MM-DD.md` 标准格式

```markdown
# 2026-11-28

## 生理快照（Apple Health）
- [08:15] 睡眠：7h 12m（深睡 1h 20m / REM 1h 45m / 清醒 18m）｜静息心率 58 bpm｜夜间 HRV 64 ms

## 时间线（只追加，不修改）
- [09:30:00–09:35:00] `环境` 安静室内（平均 -42 dBFS，检测到键盘敲击）｜HR 68–72 bpm｜`raw/2026-11-28/20261128T093000+0800.m4a`
- [09:32:10–09:33:45] `语音` `[我]` `raw/2026-11-28/20261128T093000+0800.m4a#130s-225s` ｜HR 72 bpm
  > 早上起来左肩有点酸，可能是昨晚睡姿不好，先喝了杯温水。
- [14:14:20–14:15:10] `语音` `[SPK_003]` `raw/2026-11-28/20261128T141000+0800.m4a#260s-310s` ｜HR 96 bpm
  > Q4 排期这边需要再压缩一周，不然上线赶不上。
- [14:15:02] `打点` ★ 身体不适 ｜HR 104 bpm
- [14:15:12–14:16:05] `语音` `[我]` `raw/2026-11-28/20261128T141000+0800.m4a#312s-365s` ｜HR 102→108 bpm
  > 测试周期压不了太多，刚才听完感觉胸口有点闷，我们先把风险项列一下。
- [21:10:00] `[更正]` 针对 09:32:10 记录：想起来昨晚做了 30 个俯卧撑，左肩酸痛可能是运动导致。
```

---

## 5. 隐私与出站脱敏方案（核心安全层）

由于本地算力有限、复杂长期复盘需要借助云端大模型 API，系统在 **本地日志 → 云端 LLM** 之间强制插入一层 **本地脱敏网关（`pipeline/privacy/`）**：

### 三层脱敏流水线

1. **硬拦截（零出站边界）**：
   - 原始音频 `.m4a` 与本地声纹库 `data/profile/voiceprints/` **永远不出本机**。
   - 日志中标记 `#private` 的条目或指定敏感时间段，在检索层直接过滤，**绝不发送给任何云端模型**。
2. **Tier 1：确定性规则 + 用户词典（毫秒级，100% 精准）**：
   - 正则替换高危 PII：手机号、身份证号、银行卡、邮箱、精确门牌地址、URL/Token、车牌号 → `[PHONE_1]`、`[ADDR_1]` 等。
   - 读取用户维护的 `data/profile/redaction_map.yaml`（真实姓名、公司、项目名、常去医院/地点），执行**一致性假名映射（Deterministic Pseudonymization）**，例如：
     - `张三` → `[人_A]`
     - `某科技公司` → `[公司_1]`
     - 同一实体跨天始终映射为同一代号，保证云端模型仍能准确分析“过去 30 天每次和 `[人_A]` 开会后心率都会飙升”，却不知道现实身份。
3. **Tier 2：本地轻量模型二次扫描（兜底未登录实体）**：
   - 在本机 Apple Silicon 上运行轻量本地 NER / 3B–4B 量化小模型（如 MLX / Ollama 上的 Qwen-4B），专门扫描 Tier 1 漏掉的生僻人名、地名、具体金额或敏感隐私细节，动态生成新假名并写入本地映射库。
4. **Tier 3：本地还原与无损溯源（Re-hydration）**：
   - 映射表保存在 `data/profile/pseudonym_vault.json`（仅本机可读，不入云）。
   - 发给云端的文本完整保留**日期、时间戳、生理数值（心率/HRV/睡眠）与原始行引用 ID**。
   - 云端返回复盘结论后，本地网关自动将 `[人_A]`、`[公司_1]` 还原为真实名称呈现给用户，同时校验每一条结论是否都附带真实存在的本地日期与时间戳引用。

### 最小上下文原则
- 常规问答与复盘通过本地检索脚本先筛选相关日期/片段，**只发送脱敏后的必要上下文**，避免无差别把整周/整月日志打包发给云端。

---

## 6. 分阶段落地计划

- **阶段 1：项目骨架与本地存储层**
  - 初始化目录结构、`.gitignore`、`data/` 独立 Git 仓库。
  - 实现 `pipeline/store/`：防篡改 Append-Only 写入器、按日期/标签/关键词检索 CLI、Git 自动备份脚本，并补齐单元测试。
- **阶段 2：WatchOS + iOS 采集端**
  - 创建 Xcode 工程（WatchApp + CompanionApp + Shared）。
  - 实现全天分段录音、中断续录、手腕打点、WCSession 传输、HealthKit 增量导出与 Outbox HTTPS 上传器（支持直连与 R2 中转配置）。
- **阶段 3：Mac 本地管线与三层脱敏层**
  - 实现 `ingest/`（本地 FastAPI 接收端 + R2 阅后即焚拉取器）。
  - 实现 `audio/`（声学分贝/环境分析 + Silero VAD + `mlx-whisper`）与 `align/`（生理数据时间轴对齐）。
  - 实现 `privacy/`（Tier 1 规则词典 + Tier 2 本地模型兜底 + Tier 3 本地还原与 `#private` 拦截）。
- **阶段 4：Hermes Agent 接入与联调**
  - 编写 `hermes/skills/honest-logger/`，将脱敏检索工具暴露给 Hermes Agent。
  - 配置晚间复盘与周报定时任务，完成端到端真实场景测试。

# Personal Agent — 诚实的生活与身体记录助手

> 目标：打造一个**诚实、低摩擦、本地隐私可控**的个人助手，通过 Apple Watch 全天候采集语音、环境声与客观生理数据，沉淀为可溯源的本地纯文本日志，并在严格脱敏的前提下借助大模型完成长期复盘。

## 选定方向

- **采集终端**：自研极简 **WatchOS + iOS 伴侣端**（参考 [auday.ai](https://auday.ai/) 思路，无付费开发者账号亦可真机运行）
  - WatchOS：全天候分段录音（保留所有环境声）、中断自动续录、手腕一键打点
  - iOS：接收手表切片、定时采集 Apple Health（心率/HRV/睡眠/运动等）、通过本地 Outbox 队列实时同步至 Mac
- **同步通道**：统一 HTTPS 上传抽象，支持 **Tailscale 直连 / Cloudflare Tunnel 直连 / Cloudflare R2 阅后即焚中转**（脱离局域网，4G/5G 实时同步）
- **本地处理管线（Mac / Apple Silicon）**：完整原始环境音频归档 + 本地声学/静音分析 + `mlx-whisper`（中英混合）转写 + 生理数据时间轴对齐 + Append-Only Markdown 写入 + 本地 Git 自动备份
- **隐私与脱敏层**：原始音频与完整日志 100% 留存本地；出站至云端大模型前经过**规则 + 词典 + 本地轻量模型**三层脱敏与一致性假名映射，返回后本地还原，`#private` 片段永不出站
- **运行底座**：Hermes Agent（`NousResearch/hermes-agent`）+ 自定义「诚实记录 Skill」

## 核心设计原则（诚实三条铁律）

1. **只追加，不篡改**：原始事实日志按天归档，禁止删除或润色历史记录；如有勘误，仅允许追加 `[更正]` 条目。
2. **事实与推测隔离**：只记录用户明确陈述的内容与客观传感器/环境数据，不脑补、不美化、不做讨好式粉饰。
3. **复盘必须溯源**：任何总结与问答都需引用具体日期、时间戳与原始音频/日志定位，查不到则如实告知。

## 架构与文档

- 详细技术方案、目录结构、数据格式与脱敏设计见 [DESIGN.md](./DESIGN.md)

## 分阶段实施清单

- [x] **阶段 0：方向与技术设计定稿**（Apple Watch 路线 B、非局域网实时同步、全环境声保留、被动声纹建档、出站脱敏方案）
- [x] **阶段 1：项目骨架与本地存储层**（目录初始化、`data/` 独立 Git 仓库、Append-Only 写入/检索/声纹命名 CLI 与单元测试）
- [x] **阶段 2：WatchOS + iOS 采集端**（全天分段录音、中断续录、手腕打点、HealthKit 导出、Outbox 实时上传，已通过 Xcode 26.6 双端编译）
- [x] **阶段 3：Mac 本地处理与脱敏管线**（直连接收服务 + R2 阅后即焚拉取器、AES-256-GCM 解密、环境声 + `mlx-whisper` + 被动声纹聚类、生理对齐、三层脱敏与还原网关）
- [x] **阶段 4：Hermes Agent 接入**（自定义「诚实记录 Skill」、安全脱敏检索/溯源校验还原脚本、晚间打卡与周报定时任务、全链路端到端验证）

## 快速试用（CLI）

```bash
# 1. 初始化 data/ 目录、独立 Git 仓库与敏感词库模板
.venv/bin/pa-log init
.venv/bin/pa-privacy init-map

# 2. 启动 Mac 本地接收服务（供 Tailscale / Cloudflare Tunnel 实时上传）
cp pipeline/config/default.yaml pipeline/config/local.yaml
.venv/bin/pa-ingest --config pipeline/config/local.yaml

# 3. 挂载「诚实记录 Skill」到本机 Hermes Agent
ln -s "$(pwd)/hermes/skills/honest-logger" ~/.hermes/skills/honest-logger

# 4. 只追加写入与溯源检索（默认自动过滤 #private）
.venv/bin/pa-log append speech "今天左肩有点酸" --speaker 我 --biometrics "HR 72 bpm" --tag 身体不适
.venv/bin/pa-log speaker label SPK_003 老板
.venv/bin/pa-log query --speaker 老板 --json

# 5. 出站脱敏与本地还原测试
.venv/bin/pa-privacy redact --date 2026-11-28
.venv/bin/pa-privacy rehydrate "根据 logs/2026-11-28.md#L5-L6，[人_1] 安排了会议。"

# 6. 触发 data/ 独立 Git 快照备份
.venv/bin/pa-log backup
```

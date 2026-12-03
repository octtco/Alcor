# Hermes Agent 接入指南

## 1. 挂载「诚实记录 Skill」

将本仓库的 Skill 目录软链到 Hermes Agent 的本地 Skills 目录（无需复制，代码更新自动生效）：

```bash
mkdir -p ~/.hermes/skills
ln -s "$(pwd)/hermes/skills/honest-logger" ~/.hermes/skills/honest-logger
```

## 2. 启用定时复盘任务

将以下两个任务模板导入 Hermes Agent 调度器（或配合 `hermes cron` / macOS `launchd` 使用）：

- 晚间日复盘与声纹确认：`hermes/schedules/evening_checkin.yaml`（每日 21:30）
- 周度趋势溯源复盘：`hermes/schedules/weekly_review.yaml`（每周日 20:00）

## 3. 安全边界自检

- Hermes Agent 仅通过 `safe_query.py` 获取脱敏上下文，**不会**把 `#private` 记录、原始音频或真实姓名发给云端大模型。
- 云端生成的复盘经 `review_helper.py` 校验所有 `logs/YYYY-MM-DD.md#L起-L止` 引用均真实存在后，才会在本地还原假名并写入 `data/reviews/`。

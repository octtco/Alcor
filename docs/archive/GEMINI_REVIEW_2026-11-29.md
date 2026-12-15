# Personal Agent 项目独立复核单

复核日期：2026-11-29。本文对应当前项目工作区，路径相对于仓库根目录。

## 给 Gemini 的任务

请只审查，不修改代码。项目的主要链路是 Apple Watch 录音或打点 → iPhone 持久化队列 → 加密中转或直连 → Mac 归档、转写和日志检索。请从实际入口沿调用链验证以下六项，主动寻找能推翻判断的路径，例如已有后台任务、框架自动重试或其他消费者。每项给出「成立 / 部分成立 / 不成立 / 证据不足」、源码位置、触发条件、用户影响和建议优先级。需要真机才能确认的行为请单列。

上一轮在项目虚拟环境运行 `.venv/bin/python -m pytest -q -p no:cacheprovider`，结果为 10 项通过。另在临时数据目录验证了下文第 2、3、4 项的具体场景。第 1、5、6 项来自 Swift 源码审查，尚未做真机联调。P1、P2 是初审建议，可重新评定。

### 1. P1 · 加密中转仍能读到打点内容

- **证据**　`apps/CompanionApp/OutboxStore.swift:69` 将完整 MarkerEvent JSON 保存为 metadataJSON。`apps/CompanionApp/SyncUploader.swift:89` 加密请求体，第 108 行又将 metadataJSON 做 Base64 后放入 X-PA-Meta-Base64 请求头。该事件包含 label、tags 和 timestamp。
- **复核方法**　用虚构标签构造加密模式的打点请求，在测试接收端检查请求头能否还原标签。影响范围是能读取 HTTP 请求头的接收端或中转组件。未检查实际部署的日志留存情况。
- **修复验收**　中转所见请求头不含可还原的打点内容，Mac 解密后仍能完整恢复事件。

### 2. P1 · 默认接收服务归档音频后缺少转写触发点

- **证据**　`pipeline/ingest/server.py:28` 创建 IngestProcessor 时省略 on_audio_archived，该参数默认值见 `pipeline/ingest/handler.py:34`。实际日志生成入口是 `pipeline/audio/processor.py` 中的 AudioChunkProcessor.process_chunk。
- **已观察**　通过 FastAPI TestClient 向默认应用提交占位字节，返回 HTTP 200，文件已归档，Markdown 日志数为 0。这个实验只验证接收和归档；转写是否接入需看调用链。
- **独立核验**　搜索 process_chunk、on_audio_archived 和部署入口，确认有无独立消费者。对有效短录音，从 README 的启动命令验证能否自动生成带时间戳和音频引用的日志。

### 3. P1 · 归档回调失败后，同 ID 重试跳过处理

- **证据**　`pipeline/ingest/handler.py:86` 先登记已交付 ID，随后调用 on_audio_archived。入口对已登记 ID 直接返回 duplicate。
- **已观察**　在临时目录注册一个抛出 OSError 的归档回调，提交音频后收到异常。再提交同一 ID，结果为 duplicate，回调没有再次执行。该场景需要启用回调，与第 2 项的默认启动路径不同。
- **修复验收**　让处理器第一次失败、第二次成功，检查音频只归档一次，处理能够恢复。再检查已经追加部分日志时重试是否产生重复条目。

### 4. P2 · 跨午夜导出导致健康样本无法按采样时间检索

- **证据**　`pipeline/ingest/handler.py:157` 将整批样本写入导出日期对应的时间线。`pipeline/align/biometrics.py:100` 查询时只打开窗口开始日的文件。
- **已观察**　样本时间为 11 月 27 日 23:55，心率为 72 bpm，导出时间为 11 月 28 日 00:10，两者均为 UTC+8。查询 23:55 的窗口，实际得到 None。
- **修复验收**　上述查询应返回 HR 72 bpm。另测查询窗口本身横跨午夜时，两侧样本是否都能读到，并核对已有历史文件的兼容方案。

### 5. P2 · 上传期间新到的队列项可能滞留

- **证据**　`apps/CompanionApp/SyncUploader.swift:35` 在同步期间忽略新的 flush，第 41 行取得单次队列快照。循环结束后没有再次检查队列。
- **复核方法**　让 A 的上传响应延迟，此时将 B 入队并触发 flush。随后让 A 成功，在没有后续入队或手动同步的条件下，观察 B 是否发出。另查应用生命周期中是否存在补偿触发点。
- **修复验收**　A 成功后 B 能自行发出。网络失败时保留队列，避免持续立即重试。

### 6. P2 · 手表文件传输最终失败后缺少应用级补传

- **证据**　`apps/WatchApp/WatchConnectivityManager.swift:92` 的 didFinish 错误分支只更新状态。录音保存在 WatchAudioRecorder 创建的 PendingChunks 目录，初审未找到重启后扫描该目录并重新提交的入口。
- **复核方法**　区分「暂时离线，文件仍在系统传输队列中」与「系统已调用 didFinish 并返回错误」。只在后一种状态下检查文件是否仍在、恢复连接或重启后是否重新入队。仅断开蓝牙不足以验证这一项。
- **修复验收**　最终失败的切片能带原 ID 和元数据重新交付，系统仍在传输的切片不会重复提交。

## 希望拿到的复核结果

请先列出与初审不同的判断及依据，再按编号返回六项结论。注明哪些是实际运行结果、哪些是静态推断。若缺少工程文件、真机或部署信息，请指出需要补哪条证据。

## 补充复核 · 手表功耗与处理性能

目标是保留全天环境声和手腕打点。以下是源码可见的工作量，暂无真机耗电数据。

| 位置 | 候选改动 | 怎么验 |
|---|---|---|
| WatchAudioRecorder.swift 的 startTimers，WatchContentView.swift 的时长文本 | 移除录音器里只为显示时长运行的 1 秒 Timer。用开始时间驱动独立计时视图，抬腕显示秒，常亮时降频。 | 比较手腕放下期间应用计时回调、主线程活动与每小时掉电；抬腕后时长应立即准确。 |
| WatchAudioRecorder.swift 的中断处理和 rotateChunk | 中断开始时停切片定时器，成功续录后重新计时。首次启动失败时也应避免启动定时器。 | 制造跨过原切片时刻的中断，记录启动次数、录音间隙和恢复后首片时长。 |
| WatchAudioRecorder.swift 的 chunkDurationSeconds 与 WatchConnectivityManager.swift 的 transferFile | A/B 测试 5 分钟与 10 分钟切片。连续一小时分别约 12 与 6 次封片、入队。系统自行调度实际传输；更长切片会延后手机收到首片。 | 单独改变切片长度，比较每小时掉电、到达延迟、有效录音总长和切片交界处的缺口。 |
| pipeline/audio/processor.py 的 process_chunk 与 pipeline/align/biometrics.py 的 format_window_biometrics | 接通转写后，同一切片的环境摘要和每个语音片段都会重新读取、解析当天健康时间线。建议每个切片读取一次所需日期的数据并复用。 | 用相同音频段和健康数据比较文件读取次数、总耗时、跨午夜对齐结果。此项收益在 Mac 端。 |

真机测试建议使用同一块表、相同常亮设置和手机连接条件，先测现版本，再每次只改一项。每组录制至少两小时并重复；记录电量百分点/小时及完整录音分钟数，防止漏录造成表面省电。

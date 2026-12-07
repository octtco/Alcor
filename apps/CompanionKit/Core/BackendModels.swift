import Foundation

// MARK: - Resilient JSON Value for Dynamic Backend Metadata

public enum JSONValue: Codable, Equatable, Sendable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case object([String: JSONValue])
    case array([JSONValue])
    case null

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let b = try? container.decode(Bool.self) {
            self = .bool(b)
        } else if let n = try? container.decode(Double.self) {
            self = .number(n)
        } else if let s = try? container.decode(String.self) {
            self = .string(s)
        } else if let arr = try? container.decode([JSONValue].self) {
            self = .array(arr)
        } else if let obj = try? container.decode([String: JSONValue].self) {
            self = .object(obj)
        } else {
            self = .null
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .string(let s): try container.encode(s)
        case .number(let n): try container.encode(n)
        case .bool(let b): try container.encode(b)
        case .object(let o): try container.encode(o)
        case .array(let a): try container.encode(a)
        case .null: try container.encodeNil()
        }
    }

    public var stringValue: String? {
        if case .string(let s) = self { return s }
        return nil
    }

    public var boolValue: Bool? {
        if case .bool(let b) = self { return b }
        return nil
    }

    public var numberValue: Double? {
        if case .number(let n) = self { return n }
        return nil
    }

    public var objectValue: [String: JSONValue]? {
        if case .object(let o) = self { return o }
        return nil
    }

    public var arrayValue: [JSONValue]? {
        if case .array(let a) = self { return a }
        return nil
    }
}

// MARK: - Multi-Bot Physical Isolation DTO

public struct BotSlot: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public var name: String
    public var bio: String
    public var colorKey: String
    public var status: String
    public var isDefault: Bool
    public var primarySessionId: String?
    public var pendingApprovalsCount: Int?
    public var memoriesCount: Int?
    public var spacesCount: Int?

    public var isLiveBackend: Bool { status != "archived" }

    enum CodingKeys: String, CodingKey {
        case id, name, bio, colorKey, status, isDefault
        case primarySessionId, pendingApprovalsCount, memoriesCount, spacesCount
    }

    public init(
        id: String,
        name: String,
        bio: String,
        colorKey: String,
        status: String = "active",
        isDefault: Bool = false,
        primarySessionId: String? = nil,
        pendingApprovalsCount: Int? = nil,
        memoriesCount: Int? = nil,
        spacesCount: Int? = nil
    ) {
        self.id = id
        self.name = name
        self.bio = bio
        self.colorKey = colorKey
        self.status = status
        self.isDefault = isDefault
        self.primarySessionId = primarySessionId
        self.pendingApprovalsCount = pendingApprovalsCount
        self.memoriesCount = memoriesCount
        self.spacesCount = spacesCount
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        bio = (try? c.decode(String.self, forKey: .bio)) ?? ""
        colorKey = (try? c.decode(String.self, forKey: .colorKey)) ?? "terracotta"
        status = (try? c.decode(String.self, forKey: .status)) ?? "active"
        isDefault = (try? c.decode(Bool.self, forKey: .isDefault)) ?? (id == "primary")
        primarySessionId = try? c.decode(String.self, forKey: .primarySessionId)
        pendingApprovalsCount = try? c.decode(Int.self, forKey: .pendingApprovalsCount)
        memoriesCount = try? c.decode(Int.self, forKey: .memoriesCount)
        spacesCount = try? c.decode(Int.self, forKey: .spacesCount)
    }
}

public struct BotsResponseDTO: Codable, Sendable {
    public let bots: [BotSlot]
}

public struct BotEnvelopeDTO: Codable, Sendable {
    public let bot: BotSlot
}

public struct CreateBotResponseDTO: Codable, Sendable {
    public let bot: BotSlot
    public let primarySession: SessionDTO?
}

// MARK: - System Status

public struct ProviderInfoDTO: Codable, Equatable, Sendable {
    public let name: String?
    public let model: String?
    public let isMock: Bool?
}

public struct PersonaSummaryDTO: Codable, Equatable, Sendable {
    public let version: Int?
    public let name: String?
}

public struct StatusResponseDTO: Codable, Equatable, Sendable {
    public let online: Bool?
    public let slice: String?
    public let startedAt: String?
    public let provider: ProviderInfoDTO?
    public let pauseAllBackground: Bool?
    public let pendingInboxCount: Int?
    public let pendingDeliveriesCount: Int?
    public let activePersona: PersonaSummaryDTO?
}

// MARK: - Sessions & Messages

public struct SessionDTO: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let botId: String?
    public let kind: String
    public let title: String
    public let status: String
    public let channel: String?
    public let dataClass: String?
    public let isPrimary: Bool?
    public let createdAt: String?
    public let updatedAt: String?
}

public struct MessageDTO: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let sessionId: String
    public let role: String
    public var content: String
    public var status: String
    public let dataClass: String?
    public let metadata: [String: JSONValue]?
    public let createdAt: String?
    public let updatedAt: String?

    public var isUser: Bool { role == "user" }
    public var isAssistant: Bool { role == "assistant" }
    public var isDistilled: Bool { metadata?["sideChatDistillation"] != nil }
    public var isProactive: Bool { metadata?["proactive"]?.boolValue == true }
    public var isWorkerDigest: Bool { metadata?["workerDigest"] != nil }
    public var workClarificationQuestion: String? {
        guard let obj = metadata?["workClarification"]?.objectValue,
              let q = obj["question"]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines),
              !q.isEmpty else { return nil }
        return q
    }

    public var isSystemContinuation: Bool {
        isUser && content.trimmingCharacters(in: .whitespacesAndNewlines)
            .hasPrefix("[系统通知：用户已在对话提权卡片中批准并执行了")
    }

    public var systemContinuationToolName: String? {
        guard isSystemContinuation else { return nil }
        let trimmed = content.trimmingCharacters(in: .whitespacesAndNewlines)
        let prefix = "[系统通知：用户已在对话提权卡片中批准并执行了 "
        guard trimmed.hasPrefix(prefix) else { return nil }
        let rest = trimmed.dropFirst(prefix.count)
        if let end = rest.firstIndex(of: "]") {
            return String(rest[..<end]).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return nil
    }

    /// Parses user-attached file blocks produced by the native/web composer into clean display text + attachment tags.
    public var parsedUserAttachments: (prompt: String, attachments: [ParsedMessageAttachment]) {
        guard isUser, content.contains("[用户主动附带文件") else {
            return (content, [])
        }
        let sections = content.components(separatedBy: "\n\n[用户主动附带文件")
        let leadPrompt = sections.first?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        var attachments: [ParsedMessageAttachment] = []

        let rawBlocks: [String]
        if sections.count > 1 {
            rawBlocks = Array(sections.dropFirst()).map { "[用户主动附带文件" + $0 }
        } else {
            rawBlocks = [content]
        }

        for block in rawBlocks {
            let lines = block.components(separatedBy: .newlines)
            guard let header = lines.first, header.hasPrefix("[用户主动附带文件") else { continue }
            var name = "附带文件"
            var workspacePath = ""
            if let colon = header.firstIndex(of: ":") ?? header.firstIndex(of: "：") {
                var tail = String(header[header.index(after: colon)...]).trimmingCharacters(in: .whitespacesAndNewlines)
                if tail.hasSuffix("]") { tail.removeLast() }
                if !tail.isEmpty { name = tail }
            }
            for line in lines.dropFirst().prefix(4) {
                if line.hasPrefix("工作区路径：") || line.hasPrefix("工作区路径:") {
                    workspacePath = line.replacingOccurrences(of: "工作区路径：", with: "")
                        .replacingOccurrences(of: "工作区路径:", with: "")
                        .trimmingCharacters(in: .whitespacesAndNewlines)
                    break
                }
            }
            attachments.append(ParsedMessageAttachment(name: name, workspacePath: workspacePath))
        }

        let cleanPrompt = leadPrompt.hasPrefix("[用户主动附带文件") ? "" : leadPrompt
        return (cleanPrompt, attachments)
    }

    public var attachedImages: [MessageImageAttachmentDTO] {
        guard let arr = metadata?["images"]?.arrayValue, !arr.isEmpty else { return [] }
        let encoder = JSONEncoder()
        let decoder = JSONDecoder()
        return arr.compactMap { item in
            guard let data = try? encoder.encode(item) else { return nil }
            return try? decoder.decode(MessageImageAttachmentDTO.self, from: data)
        }
    }

    public var reasoningSummary: String? {
        guard let raw = metadata?["reasoningSummary"]?.stringValue else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    public var isSteered: Bool {
        metadata?["steered"]?.boolValue == true
    }

    public var isSystemError: Bool {
        status == "error"
            || metadata?["systemError"]?.boolValue == true
            || metadata?["errorCode"] != nil
            || metadata?["errorMessage"] != nil
            || content.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("[错误]")
    }

    public var systemErrorCode: String? {
        metadata?["errorCode"]?.stringValue
    }

    public var systemErrorDetail: String {
        if let explicit = metadata?["errorMessage"]?.stringValue,
           !explicit.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return explicit.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        let trimmed = content.trimmingCharacters(in: .whitespacesAndNewlines)
        if let range = trimmed.range(of: "\n\n[错误]") {
            return String(trimmed[range.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if trimmed.hasPrefix("[错误]") {
            return String(trimmed.dropFirst("[错误]".count)).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return trimmed
    }

    public var partialAssistantContent: String {
        guard isSystemError else { return content }
        if let explicit = metadata?["partialContent"]?.stringValue {
            return explicit.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        let trimmed = content.trimmingCharacters(in: .whitespacesAndNewlines)
        if let range = trimmed.range(of: "\n\n[错误]") {
            return String(trimmed[..<range.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if trimmed.hasPrefix("[错误]") {
            return ""
        }
        if let explicitErr = metadata?["errorMessage"]?.stringValue {
            let cleanErr = explicitErr.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed == cleanErr || trimmed == "[错误] \(cleanErr)" {
                return ""
            }
        }
        return ""
    }

    public var errorProviderModel: String? {
        let provider = metadata?["provider"]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let model = metadata?["model"]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !provider.isEmpty && !model.isEmpty { return "\(provider) · \(model)" }
        if !model.isEmpty { return model }
        if !provider.isEmpty { return provider }
        return nil
    }

    public var distilledSessionId: String? {
        metadata?["sideChatDistillation"]?.objectValue?["sessionId"]?.stringValue
    }

    public var traceId: String? {
        metadata?["traceId"]?.stringValue
    }

    public var inlineApprovals: [ApprovalDTO] {
        guard let arr = metadata?["inlineApprovals"]?.arrayValue, !arr.isEmpty else { return [] }
        let encoder = JSONEncoder()
        let decoder = JSONDecoder()
        return arr.compactMap { item in
            guard let data = try? encoder.encode(item) else { return nil }
            return try? decoder.decode(ApprovalDTO.self, from: data)
        }
    }

    public var traceSteps: [TraceStepItem] {
        if let card = metadata?["factCard"]?.objectValue,
           let items = card["items"]?.arrayValue, !items.isEmpty {
            var steps: [TraceStepItem] = []
            let title = card["title"]?.stringValue ?? "已完成 \(items.count) 项后台核查"
            let statusRaw = card["status"]?.stringValue ?? "completed"
            let summaryStatus = TraceStepStatus.fromBackend(statusRaw)
            steps.append(TraceStepItem(
                id: "\(id)-summary",
                title: title,
                subtitle: TraceStepStatus.summarySubtitle(status: summaryStatus, count: items.count),
                meta: "\(items.count) 项",
                isSummary: true,
                status: summaryStatus
            ))
            for (idx, item) in items.enumerated() {
                let obj = item.objectValue ?? [:]
                let rawLabel = obj["label"]?.stringValue ?? "步骤 \(idx + 1)"
                let label = ToolDisplayHelper.friendlyTitle(for: rawLabel)
                let rawStatus = obj["status"]?.stringValue ?? "completed"
                let detail = obj["detail"]?.stringValue ?? rawStatus
                steps.append(TraceStepItem(
                    id: "\(id)-step-\(idx)",
                    title: label,
                    subtitle: detail,
                    meta: TraceStepStatus.shortLabel(rawStatus),
                    isSummary: false,
                    status: TraceStepStatus.fromBackend(rawStatus)
                ))
            }
            return steps
        }

        guard let traceArr = metadata?["toolTrace"]?.arrayValue, !traceArr.isEmpty else { return [] }
        let completedCount = traceArr.filter { $0.objectValue?["status"]?.stringValue == "completed" }.count
        let awaitingCount = traceArr.filter { $0.objectValue?["status"]?.stringValue == "awaiting_approval" }.count
        let failedCount = traceArr.filter {
            let st = $0.objectValue?["status"]?.stringValue ?? ""
            return st == "failed" || st == "rejected"
        }.count
        let overallStatus: TraceStepStatus = awaitingCount > 0 ? .awaitingApproval : (failedCount > 0 && completedCount == 0 ? .failed : .completed)
        let summaryTitle: String
        if awaitingCount > 0 {
            summaryTitle = "已执行 \(traceArr.count) 步 · \(awaitingCount) 项待授权"
        } else if failedCount > 0 {
            summaryTitle = "已执行 \(traceArr.count) 步 · \(failedCount) 项异常"
        } else {
            summaryTitle = "已执行 \(traceArr.count) 步工具核查"
        }

        var steps: [TraceStepItem] = [
            TraceStepItem(
                id: "\(id)-trace-summary",
                title: summaryTitle,
                subtitle: TraceStepStatus.summarySubtitle(status: overallStatus, count: traceArr.count),
                meta: "\(traceArr.count) 步",
                isSummary: true,
                status: overallStatus
            )
        ]
        for (idx, item) in traceArr.enumerated() {
            let obj = item.objectValue ?? [:]
            let toolName = obj["toolName"]?.stringValue ?? "tool"
            let rawStatus = obj["status"]?.stringValue ?? "completed"
            let detail = obj["errorText"]?.stringValue
                ?? obj["argsPreview"]?.stringValue
                ?? obj["outputPreview"]?.stringValue
                ?? ""
            steps.append(TraceStepItem(
                id: "\(id)-trace-\(obj["callId"]?.stringValue ?? "\(idx)")",
                title: ToolDisplayHelper.friendlyTitle(for: toolName),
                subtitle: detail,
                meta: TraceStepStatus.shortLabel(rawStatus),
                isSummary: false,
                status: TraceStepStatus.fromBackend(rawStatus)
            ))
        }
        return steps
    }

    public var displayTime: String {
        LocalTimestampFormatter.timeOnly(from: createdAt)
    }

    public func displayDateHeader(isZh: Bool) -> String {
        LocalTimestampFormatter.dialogueHeader(from: createdAt, isZh: isZh)
    }
}

public enum LocalTimestampFormatter {
    private static let isoWithFractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    private static let isoStandard: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f
    }()

    private static let sqliteUtc: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(secondsFromGMT: 0)
        f.dateFormat = "yyyy-MM-dd HH:mm:ss"
        return f
    }()

    public static func parse(_ raw: String?) -> Date? {
        guard let raw = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else { return nil }
        if let d = isoWithFractional.date(from: raw) { return d }
        if let d = isoStandard.date(from: raw) { return d }
        return sqliteUtc.date(from: raw)
    }

    public static func timeOnly(from raw: String?) -> String {
        guard let date = parse(raw) else { return "" }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone.current
        f.dateFormat = "HH:mm"
        return f.string(from: date)
    }

    public static func momentDateTime(from raw: String?) -> String {
        guard let date = parse(raw) else { return "" }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone.current
        f.dateFormat = "MM-dd HH:mm"
        return f.string(from: date)
    }

    public static func dialogueHeader(from raw: String?, isZh: Bool) -> String {
        guard let date = parse(raw) else { return "" }
        let cal = Calendar.current
        let hhmm = timeOnly(from: raw)
        if cal.isDateInToday(date) {
            return "\(isZh ? "今天" : "Today") \(hhmm)"
        }
        if cal.isDateInYesterday(date) {
            return "\(isZh ? "昨天" : "Yesterday") \(hhmm)"
        }
        let f = DateFormatter()
        f.timeZone = TimeZone.current
        let sameYear = cal.component(.year, from: date) == cal.component(.year, from: Date())
        if isZh {
            f.locale = Locale(identifier: "zh_CN")
            f.dateFormat = sameYear ? "M月d日 HH:mm" : "yyyy年M月d日 HH:mm"
        } else {
            f.locale = Locale(identifier: "en_US")
            f.dateFormat = sameYear ? "MMM d, HH:mm" : "yyyy-MM-dd HH:mm"
        }
        return f.string(from: date)
    }
}

public struct ParsedMessageAttachment: Identifiable, Equatable, Sendable {
    public var id: String { workspacePath.isEmpty ? name : workspacePath }
    public let name: String
    public let workspacePath: String
}

public enum TraceStepStatus: String, Equatable, Sendable {
    case running
    case completed
    case awaitingApproval
    case failed
    case unknown

    public static func fromBackend(_ raw: String) -> TraceStepStatus {
        switch raw.lowercased() {
        case "running", "in_progress", "pending":
            return .running
        case "completed", "done", "succeeded":
            return .completed
        case "awaiting_approval":
            return .awaitingApproval
        case "failed", "error", "rejected", "cancelled":
            return .failed
        default:
            return .unknown
        }
    }

    public static func shortLabel(_ raw: String) -> String {
        switch raw.lowercased() {
        case "running", "in_progress": return "执行中"
        case "completed", "done", "succeeded": return "完成"
        case "awaiting_approval": return "待授权"
        case "failed", "error": return "失败"
        case "rejected": return "已拦截"
        case "unknown": return "待核实"
        default: return raw
        }
    }

    public static func summarySubtitle(status: TraceStepStatus, count: Int) -> String {
        switch status {
        case .running: return "正在同步执行（已触发 \(count) 项）"
        case .completed: return "\(count) 项核查已完成"
        case .awaitingApproval: return "包含待你授权的受控操作"
        case .failed: return "部分步骤未能完成，已如实记录"
        case .unknown: return "\(count) 项执行记录"
        }
    }
}

public enum ToolDisplayHelper {
    public static func friendlyTitle(for toolName: String) -> String {
        switch toolName {
        case "web_fetch": return "抓取网页内容"
        case "web_search": return "搜索公开网页"
        case "tool_search": return "按需检索扩展工具"
        case "knowledge_read": return "检索授权知识库"
        case "host_read_file": return "申请单次读取本地文件"
        case "host_command": return "执行宿主机命令"
        case "workspace_read": return "读取工作区文件"
        case "workspace_write": return "写入工作区文件"
        case "workspace_list": return "查看工作区目录"
        case "workspace_delete": return "删除工作区文件"
        case "workspace_undo": return "撤销工作区改动"
        case "memory_search": return "检索隔离记忆"
        case "memory_write", "memory_record", "memory_add": return "沉淀隔离记忆"
        case "memory_save_raw": return "暂存原始阅读素材"
        case "memory_lesson_feedback": return "记录任务经验反馈"
        case "open_loop_manage": return "管理待跟进事项"
        case "life_log_query": return "查阅手表录音与健康日志"
        case "work_session", "work_session_spawn", "work_spawn": return "管理后台 Worker 事务"
        case "work_session_control": return "控制后台 Worker 事务"
        case "work_request_clarification": return "请求用户澄清确认"
        case "wakeup_manage", "schedule_wakeup", "cancel_wakeup", "reschedule_wakeup": return "管理自主定时唤醒"
        case "skill_load": return "载入本地技能"
        case "skill_search": return "检索本地技能"
        case "skill_upsert": return "更新本地技能"
        case "skill_run_script": return "沙箱运行技能脚本"
        case "space_manage": return "管理项目空间"
        case "fast_path_subscribe": return "订阅外部快轨事件"
        case "calendar_list_events": return "查看日历日程"
        case "calendar_create_event": return "创建日历日程"
        case "reminder_agent_inbox": return "管理提醒收件箱"
        case "sandbox_bash": return "沙箱执行命令"
        case "sandbox_read": return "读取沙箱文件"
        case "sandbox_edit": return "编辑沙箱代码"
        case "sandbox_propose_diff": return "生成沙箱改动 Diff"
        case "identity_write", "identity_propose": return "修订认知档案"
        default: return toolName
        }
    }
}

public struct TraceStepItem: Identifiable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let subtitle: String
    public let meta: String
    public let isSummary: Bool
    public let status: TraceStepStatus

    public init(
        id: String,
        title: String,
        subtitle: String,
        meta: String,
        isSummary: Bool,
        status: TraceStepStatus = .completed
    ) {
        self.id = id
        self.title = title
        self.subtitle = subtitle
        self.meta = meta
        self.isSummary = isSummary
        self.status = status
    }
}

public struct LiveToolActivityItem: Identifiable, Equatable, Sendable {
    public var id: String { callId }
    public let callId: String
    public let toolName: String
    public var summary: String
    public var status: String
    public var detail: String?
    public var approval: ApprovalDTO?

    public var stepStatus: TraceStepStatus {
        TraceStepStatus.fromBackend(status)
    }
}

public struct ImportedWorkspaceFileDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { workspacePath }
    public let workspacePath: String
    public let basename: String
    public let sizeBytes: Int
    public let preview: String
    public let fullIncluded: Bool
    public let content: String?
    public let hostPath: String?
    public let truncated: Bool?

    public var formattedSize: String {
        if sizeBytes >= 1024 * 1024 {
            return String(format: "%.1f MB", Double(sizeBytes) / (1024 * 1024))
        }
        if sizeBytes >= 1024 {
            return String(format: "%.1f KB", Double(sizeBytes) / 1024)
        }
        return "\(sizeBytes) B"
    }
}

public struct MessageImageAttachmentDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { workspacePath }
    public let workspacePath: String
    public let basename: String
    public let mimeType: String
    public let sizeBytes: Int

    public init(workspacePath: String, basename: String, mimeType: String, sizeBytes: Int) {
        self.workspacePath = workspacePath
        self.basename = basename
        self.mimeType = mimeType
        self.sizeBytes = sizeBytes
    }

    public var formattedSize: String {
        if sizeBytes >= 1024 * 1024 {
            return String(format: "%.1f MB", Double(sizeBytes) / (1024 * 1024))
        }
        if sizeBytes >= 1024 {
            return String(format: "%.1f KB", Double(sizeBytes) / 1024)
        }
        return "\(sizeBytes) B"
    }
}

public struct ImportedImageResponseDTO: Codable, Sendable {
    public let image: MessageImageAttachmentDTO
    public let url: String?
}

public struct ActiveLiveToolDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { callId }
    public let callId: String
    public let toolName: String
    public let summary: String
    public let status: String
    public let detail: String?
    public let approval: ApprovalDTO?
}

public struct ActiveTurnSnapshotDTO: Codable, Equatable, Sendable {
    public let messageId: String
    public let tools: [ActiveLiveToolDTO]
    public let reasoningSummary: String?
    public let pendingSteerCount: Int?
}

public struct SteerMessageResponseDTO: Codable, Sendable {
    public let mode: String?
    public let session: SessionDTO?
    public let userMessage: MessageDTO?
    public let accepted: Bool?
    public let error: String?
}

public struct ApproveInboxResponseDTO: Codable, Sendable {
    public let continuedSessionId: String?
    public let continuedMessageId: String?
    public let continuationError: String?
}

public struct MainChatResponseDTO: Codable, Sendable {
    public let session: SessionDTO
    public let messages: [MessageDTO]
    public let active: Bool?
    public let activeTurn: ActiveTurnSnapshotDTO?
}

public struct SessionMessagesResponseDTO: Codable, Sendable {
    public let session: SessionDTO
    public let messages: [MessageDTO]
    public let active: Bool?
    public let activeTurn: ActiveTurnSnapshotDTO?
}

public struct SendMessageResponseDTO: Codable, Sendable {
    public let mode: String?
    public let session: SessionDTO?
    public let userMessage: MessageDTO?
    public let accepted: Bool?
    public let needsRestrictedConfirm: Bool?
    public let summary: String?
    public let error: String?
}

// MARK: - Side Chats

public struct SideChatDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { sessionId }
    public let sessionId: String
    public let parentSessionId: String
    public let anchorMessageId: String?
    public let spaceId: String?
    public let topic: String
    public var status: String
    public var distilledSummary: String?
    public let createdAt: String?
    public let updatedAt: String?

    public var isDistilled: Bool { status == "distilled" }
}

public struct SideChatsResponseDTO: Codable, Sendable {
    public let sideChats: [SideChatDTO]
}

public struct SideChatEnvelopeDTO: Codable, Sendable {
    public let sideChat: SideChatDTO
}

// MARK: - Spaces & Checklists

public struct ChecklistItemDTO: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public var label: String
    public var done: Bool

    public init(id: String, label: String, done: Bool) {
        self.id = id
        self.label = label
        self.done = done
    }

    enum CodingKeys: String, CodingKey {
        case id, label, text, done
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = (try? c.decode(String.self, forKey: .id)) ?? UUID().uuidString
        self.label = (try? c.decode(String.self, forKey: .label))
            ?? (try? c.decode(String.self, forKey: .text))
            ?? ""
        self.done = (try? c.decode(Bool.self, forKey: .done)) ?? false
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(label, forKey: .label)
        try c.encode(done, forKey: .done)
    }
}

public struct SpaceDTO: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let botId: String?
    public let title: String
    public let subtitle: String?
    public let icon: String?
    public let status: String
    public let owner: String?
    public let accessMode: String?
    public let sandboxMode: String?
    public let boundRepoPath: String?
    public let briefMarkdown: String
    public var checklist: [ChecklistItemDTO]
    public let createdAt: String?
    public let updatedAt: String?

    enum CodingKeys: String, CodingKey {
        case id, botId, title, subtitle, icon, status, owner, accessMode, sandboxMode, boundRepoPath, briefMarkdown, checklist, createdAt, updatedAt
    }

    public init(
        id: String,
        botId: String? = nil,
        title: String,
        subtitle: String? = nil,
        icon: String? = nil,
        status: String = "active",
        owner: String? = "user",
        accessMode: String? = nil,
        sandboxMode: String? = nil,
        boundRepoPath: String? = nil,
        briefMarkdown: String = "",
        checklist: [ChecklistItemDTO] = [],
        createdAt: String? = nil,
        updatedAt: String? = nil
    ) {
        self.id = id
        self.botId = botId
        self.title = title
        self.subtitle = subtitle
        self.icon = icon
        self.status = status
        self.owner = owner
        self.accessMode = accessMode
        self.sandboxMode = sandboxMode
        self.boundRepoPath = boundRepoPath
        self.briefMarkdown = briefMarkdown
        self.checklist = checklist
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        botId = try? c.decode(String.self, forKey: .botId)
        title = try c.decode(String.self, forKey: .title)
        subtitle = try? c.decode(String.self, forKey: .subtitle)
        icon = try? c.decode(String.self, forKey: .icon)
        status = (try? c.decode(String.self, forKey: .status)) ?? "active"
        owner = try? c.decode(String.self, forKey: .owner)
        accessMode = try? c.decode(String.self, forKey: .accessMode)
        sandboxMode = try? c.decode(String.self, forKey: .sandboxMode)
        boundRepoPath = try? c.decode(String.self, forKey: .boundRepoPath)
        briefMarkdown = (try? c.decode(String.self, forKey: .briefMarkdown)) ?? ""
        checklist = (try? c.decode([ChecklistItemDTO].self, forKey: .checklist)) ?? []
        createdAt = try? c.decode(String.self, forKey: .createdAt)
        updatedAt = try? c.decode(String.self, forKey: .updatedAt)
    }

    public var sandboxModeLabelZh: String {
        switch sandboxMode {
        case "isolated_copy": return "隔离副本"
        case "direct_write": return "直写"
        case "read_only": return "只读"
        default: return "隔离副本"
        }
    }
}

public struct SpacesResponseDTO: Codable, Sendable {
    public let spaces: [SpaceDTO]
}

public struct SpaceEnvelopeDTO: Codable, Sendable {
    public let space: SpaceDTO
}

// MARK: - Moments

public struct MomentDTO: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let botId: String?
    public let category: String
    public let title: String
    public let content: String
    public var reaction: String
    public let linkedSideChatId: String?
    public let linkedSpaceId: String?
    public let createdAt: String?

    public var categoryLabel: String {
        switch category {
        case "thought": return "思考"
        case "whim": return "灵感"
        case "discovery": return "发现"
        case "follow_up": return "跟进"
        case "lesson": return "沉淀"
        default: return category
        }
    }

    public var displayTime: String {
        LocalTimestampFormatter.momentDateTime(from: createdAt)
    }
}

public struct MomentsResponseDTO: Codable, Sendable {
    public let moments: [MomentDTO]
}

public struct MomentEnvelopeDTO: Codable, Sendable {
    public let moment: MomentDTO
}

// MARK: - Approvals (Inbox & Identity Proposals)

public struct ApprovalDTO: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let kind: String
    public let sessionId: String?
    public let toolExecutionId: String?
    public let title: String
    public let summary: String
    public let details: [String: JSONValue]?
    public var status: String
    public let createdAt: String?

    public var isIdentityProposal: Bool {
        details?["docKey"] != nil || details?["proposalId"] != nil
    }

    public var isHostReadElevation: Bool {
        details?["toolName"]?.stringValue == "host_read_file"
            || details?["hostPath"] != nil
            || (details?["args"]?.objectValue?["path"] != nil && title.contains("读取"))
    }

    public var supportsContinueInChat: Bool {
        !isIdentityProposal && toolExecutionId != nil
    }

    public var proposalId: String? {
        details?["revisionId"]?.stringValue ?? details?["proposalId"]?.stringValue
    }

    public var diffText: String {
        if let diff = details?["diff"]?.stringValue, !diff.isEmpty {
            return diff
        }
        if let diff = details?["diffText"]?.stringValue, !diff.isEmpty {
            return diff
        }
        if let details, !details.isEmpty {
            var lines: [String] = []
            for (k, v) in details.sorted(by: { $0.key < $1.key }) {
                if case .object(let nested) = v, !nested.isEmpty {
                    lines.append("\(k):")
                    for (nk, nv) in nested.sorted(by: { $0.key < $1.key }) {
                        lines.append("  \(nk): \(formatJSONValue(nv))")
                    }
                } else {
                    lines.append("\(k): \(formatJSONValue(v))")
                }
            }
            return lines.joined(separator: "\n")
        }
        return summary
    }

    public var kindLabel: String {
        if isIdentityProposal { return "人设与档案修订" }
        if isHostReadElevation { return "单次本地文件读取提权" }
        switch kind {
        case "tool_approval": return "受控动作提权"
        case "unknown_side_effect": return "外部结果核实"
        default: return "待拍板确认"
        }
    }

    public var scopeHintZh: String {
        if isHostReadElevation { return "单次生效 · 路径哈希绑定，不永久授权" }
        if isIdentityProposal { return "仅影响当前 Bot" }
        return "仅针对本次调用生效"
    }

    public var scopeHintEn: String {
        if isHostReadElevation { return "One-shot · SHA-256 bound, no permanent grant" }
        if isIdentityProposal { return "Scoped to active bot" }
        return "Applies to this single action"
    }

    private func formatJSONValue(_ value: JSONValue) -> String {
        switch value {
        case .string(let s): return s
        case .number(let n): return String(n)
        case .bool(let b): return b ? "true" : "false"
        case .null: return "null"
        case .array(let arr): return "[\(arr.count) items]"
        case .object(let obj): return "{\(obj.count) fields}"
        }
    }
}

public struct InboxResponseDTO: Codable, Sendable {
    public let approvals: [ApprovalDTO]
}

// MARK: - Identity, Memories, Skills

public struct IdentityDocDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { docKey }
    public let docKey: String
    public var content: String
}

public struct IdentityListResponseDTO: Codable, Sendable {
    public let documents: [IdentityDocDTO]
}

public struct MemoryDTO: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let kind: String?
    public let content: String
    public let status: String?
    public let createdAt: String?
}

public struct MemoriesResponseDTO: Codable, Sendable {
    public let memories: [MemoryDTO]
}

public struct SkillDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { slug }
    public let slug: String
    public let title: String
    public let description: String
    public let kind: String
    public var status: String
    public let usedCount: Int?

    public var isEnabled: Bool { status == "active" }
}

public struct SkillsResponseDTO: Codable, Sendable {
    public let skills: [SkillDTO]
}

// MARK: - Autonomy, Model Settings, Lab Overview

public struct AutonomySettingsDTO: Codable, Equatable, Sendable {
    public var preset: String
    public var autoApproveCoreIdentity: Bool?
    public var autoTrialCodeEvolution: Bool?
    public var warmCachePiggybackEnabled: Bool?
    public var proactiveOutreachEnabled: Bool?
    public var workerHarnessMode: String?
    public var sandboxMeterEnabled: Bool?
    public var companionToolSlimming: Bool?
    public var liveWorkMapEnabled: Bool?
    public var readOnlyKnowledgeDirs: [String]?
    public var allowReadBoundSpaces: Bool?
}

public struct SandboxDeliveryDTO: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let spaceId: String
    public let sessionId: String?
    public let sandboxDir: String
    public let targetRepoPath: String
    public let strategy: String
    public let baseRef: String?
    public let summary: String
    public let diffText: String
    public let changedFiles: [String]
    public var status: String
    public let createdAt: String?
}

public struct SandboxDeliveriesResponseDTO: Codable, Sendable {
    public let deliveries: [SandboxDeliveryDTO]
}

public struct SandboxDeliveryEnvelopeDTO: Codable, Sendable {
    public let delivery: SandboxDeliveryDTO
}

public struct FastPathStatsDTO: Codable, Equatable, Sendable {
    public let totalEvents: Int
    public let filteredNoise: Int
    public let fastPathWorker: Int
    public let slowPathRouter: Int
    public let enabledRules: Int
    public let activeSubscriptions: Int
}

public struct FastPathStatusResponseDTO: Codable, Sendable {
    public let stats: FastPathStatsDTO
}

public struct AutonomyEnvelopeDTO: Codable, Sendable {
    public let settings: AutonomySettingsDTO?
}

public struct ModelSlotInfoDTO: Codable, Equatable, Sendable {
    public let protocolName: String?
    public let model: String?
    public let name: String?
    public let isMock: Bool?
    public let inherited: Bool?
    public let secretPresent: Bool?
    public let baseUrl: String?
    public let vendor: String?
    public let secretName: String?
    public let allowCrossProviderRestricted: Bool?
    public let channelDataScope: String?
    public let reasoningEffort: String?
    public let reasoningSummary: Bool?

    enum CodingKeys: String, CodingKey {
        case protocolName = "protocol"
        case model, name, isMock, inherited, secretPresent, baseUrl, vendor, secretName
        case allowCrossProviderRestricted, channelDataScope
        case reasoningEffort, reasoningSummary
    }
}

public struct ModelSettingsInnerDTO: Codable, Equatable, Sendable {
    public let slots: [String: ModelSlotInfoDTO]?
    public let researchDailyBudgetUsd: Double?
}

public struct ModelSettingsEnvelopeDTO: Codable, Sendable {
    public let settings: ModelSettingsInnerDTO?
}

public struct LabOverviewDTO: Codable, Equatable, Sendable {
    public let activeTrial: JSONValue?
    public let recentExperiments: [JSONValue]?
    public let latestBaseline: JSONValue?
}

// MARK: - Telemetry & Execution Observability DTOs

public struct TelemetryTotalsDTO: Codable, Equatable, Sendable {
    public let traces: Int
    public let modelCalls: Int
    public let toolCalls: Int
    public let uiEvents: Int
    public let inputTokens: Int
    public let cachedTokens: Int
    public let outputTokens: Int
    public let totalTokens: Int
    public let cacheHitRate: Double
    public let costUsd: Double
}

public struct TelemetryTaskBreakdownDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { taskKind }
    public let taskKind: String
    public let traceCount: Int
    public let modelCalls: Int
    public let inputTokens: Int
    public let cachedTokens: Int
    public let outputTokens: Int
    public let totalTokens: Int
    public let cacheHitRate: Double
    public let costUsd: Double
    public let avgDurationMs: Int
    public let avgTtftMs: Int?
    public let errorCount: Int
    public let abortCount: Int

    public var displayNameZh: String {
        switch taskKind {
        case "main_chat": return "主对话"
        case "side_chat": return "旁聊分支"
        case "work_session": return "后台事务"
        case "work_fast_path": return "快轨事件"
        case "moment_wake": return "自主巡检"
        case "web_distill": return "网页摘要"
        case "eval_lab": return "自进化评测"
        case "routine": return "定时任务"
        default: return taskKind
        }
    }
}

public struct TelemetryToolStatDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { toolName }
    public let toolName: String
    public let calls: Int
    public let succeeded: Int
    public let failed: Int
    public let approvalGated: Int
    public let avgDurationMs: Int
    public let maxDurationMs: Int
}

public struct TelemetryInteractionDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { "\(eventName)-\(surface)-\(target ?? "")" }
    public let eventName: String
    public let surface: String
    public let target: String?
    public let count: Int
    public let platforms: [String]
}

public struct TelemetryUpgradeSignalsDTO: Codable, Equatable, Sendable {
    public let approvalDiffInspectCount: Int
    public let approvalApproveCount: Int
    public let approvalRejectCount: Int
    public let traceExpandCount: Int
    public let traceDotClickCount: Int
    public let sideChatCreateCount: Int
    public let sideChatDistillCount: Int
    public let streamAbortCount: Int
    public let layoutWideCount: Int
    public let layoutNarrowCount: Int
}

public struct TelemetrySummaryDTO: Codable, Equatable, Sendable {
    public let windowHours: Int
    public let generatedAt: String
    public let totals: TelemetryTotalsDTO
    public let byTaskKind: [TelemetryTaskBreakdownDTO]
    public let byTool: [TelemetryToolStatDTO]
    public let topInteractions: [TelemetryInteractionDTO]
    public let upgradeSignals: TelemetryUpgradeSignalsDTO
}

public struct TelemetrySummaryEnvelopeDTO: Codable, Sendable {
    public let summary: TelemetrySummaryDTO
}

public struct TelemetrySpanDTO: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let seq: Int
    public let spanKind: String
    public let name: String
    public let status: String
    public let inputTokens: Int
    public let cachedTokens: Int
    public let outputTokens: Int
    public let costUsd: Double
    public let ttftMs: Int?
    public let durationMs: Int
}

public struct TelemetryTraceDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { traceId }
    public let traceId: String
    public let taskKind: String
    public let status: String
    public let totalInputTokens: Int
    public let totalCachedTokens: Int
    public let totalOutputTokens: Int
    public let totalCostUsd: Double
    public let totalDurationMs: Int
    public let startedAt: String
    public let spans: [TelemetrySpanDTO]

    public var taskLabelZh: String {
        switch taskKind {
        case "main_chat": return "主对话"
        case "side_chat": return "旁聊"
        case "work_session": return "后台事务"
        case "work_fast_path": return "快轨"
        case "moment_wake": return "自主巡检"
        case "web_distill": return "网页摘要"
        case "eval_lab": return "评测"
        default: return taskKind
        }
    }
}

public struct TelemetryTracesEnvelopeDTO: Codable, Sendable {
    public let traces: [TelemetryTraceDTO]
}

// MARK: - WebSocket Runtime Stream Events

public enum RuntimeStreamEvent: Sendable {
    case toolStarted(sessionId: String, messageId: String, callId: String, toolName: String, summary: String)
    case toolCompleted(sessionId: String, messageId: String, callId: String, toolName: String, status: String, detail: String?, approval: ApprovalDTO?)
    case fastPathRouted
    case messageCreated(sessionId: String, message: MessageDTO)
    case messageDelta(sessionId: String, messageId: String, delta: String)
    case messageReasoningDelta(sessionId: String, messageId: String, delta: String)
    case messageCompleted(sessionId: String, message: MessageDTO)
    case messageInterrupted(sessionId: String, message: MessageDTO)
    case messageError(sessionId: String, message: MessageDTO, error: String)
    case turnSteered(sessionId: String, message: MessageDTO)
    case turnSteerApplied(sessionId: String, messageId: String, steerMessageIds: [String])
    case botUpdated(BotSlot)
    case sideChatUpdated(SideChatDTO)
    case spaceUpdated(SpaceDTO)
    case momentUpdated(MomentDTO)
    case identityUpdated(docKey: String, botId: String?)
    case inboxUpdated(approvalId: String, botId: String?)
    case workUpdated(sessionId: String, status: String)
    case wakeCompleted(botId: String?)
    case personaUpdated
    case systemStatus
}

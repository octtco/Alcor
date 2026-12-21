import SwiftUI

// MARK: - Dynamic Reasoning Capability & Unified Effort Catalog

public struct MoriReasoningCapability: Equatable, Hashable, Sendable {
    public let mode: String
    public let supported: [String]
    public let defaultEffort: String
    public let source: String

    public init(mode: String, supported: [String], defaultEffort: String, source: String) {
        self.mode = mode
        self.supported = supported
        self.defaultEffort = defaultEffort
        self.source = source
    }

    public var isSupported: Bool { mode != "none" && !supported.isEmpty }
    public var isToggle: Bool { mode == "toggle" || (supported.count == 2 && supported.first == "off") }
    public var supportsOff: Bool { supported.contains("off") }
    public var isCustom: Bool { source == "custom" }

    public static let none = MoriReasoningCapability(mode: "none", supported: [], defaultEffort: "off", source: "inferred")
    public static let defaultFour = MoriReasoningCapability(
        mode: "levels",
        supported: ["off", "low", "medium", "high"],
        defaultEffort: "off",
        source: "inferred"
    )
}

public enum MoriEffortCatalog {
    public static let allKeys: [String] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"]
    public static let legacyKeys: [String] = ["off", "low", "medium", "high"]

    public static func normalize(_ efforts: [String]) -> [String] {
        let lower = Set(efforts.map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() })
        return allKeys.filter { lower.contains($0) }
    }

    public static func capability(for slot: ModelSlotInfoDTO?) -> MoriReasoningCapability {
        if let dto = slot?.reasoningCapability {
            let normalized = normalize(dto.supported)
            let resolvedMode: String
            if normalized.isEmpty || dto.mode == "none" {
                resolvedMode = "none"
            } else if dto.mode == "toggle" || (normalized.count == 2 && normalized.first == "off") {
                resolvedMode = "toggle"
            } else {
                resolvedMode = "levels"
            }
            let rawDefault = dto.defaultEffort?.lowercased()
            let resolvedDefault = (rawDefault.flatMap { normalized.contains($0) ? $0 : nil }) ?? normalized.first ?? "off"
            return MoriReasoningCapability(
                mode: resolvedMode,
                supported: resolvedMode == "none" ? [] : normalized,
                defaultEffort: resolvedDefault,
                source: dto.source ?? "inferred"
            )
        }
        if let custom = slot?.reasoningSupportedEfforts {
            let normalized = normalize(custom)
            if normalized.isEmpty {
                return MoriReasoningCapability(mode: "none", supported: [], defaultEffort: "off", source: "custom")
            }
            let mode = (normalized.count == 2 && normalized.first == "off") ? "toggle" : "levels"
            return MoriReasoningCapability(
                mode: mode,
                supported: normalized,
                defaultEffort: normalized.first ?? "off",
                source: "custom"
            )
        }
        if slot?.isMock == true
            || slot?.protocolName?.lowercased() == "mock"
            || slot?.model?.lowercased() == "mock" {
            return .none
        }
        return .defaultFour
    }

    public static func clampedEffort(_ effort: String, in capability: MoriReasoningCapability) -> String {
        guard !capability.supported.isEmpty else { return "off" }
        let raw = effort.lowercased()
        if capability.supported.contains(raw) { return raw }
        if let rawIdx = allKeys.firstIndex(of: raw) {
            var best = capability.supported[0]
            var bestDist = Int.max
            var bestCanonIdx = Int.max
            for candidate in capability.supported {
                guard let cIdx = allKeys.firstIndex(of: candidate) else { continue }
                let dist = abs(cIdx - rawIdx)
                if dist < bestDist || (dist == bestDist && cIdx < bestCanonIdx) {
                    bestDist = dist
                    bestCanonIdx = cIdx
                    best = candidate
                }
            }
            return best
        }
        return capability.supported.contains(capability.defaultEffort) ? capability.defaultEffort : capability.supported[0]
    }

    public static func index(for effort: String, in capability: MoriReasoningCapability) -> Int {
        guard !capability.supported.isEmpty else { return 0 }
        let clamped = clampedEffort(effort, in: capability)
        return capability.supported.firstIndex(of: clamped) ?? 0
    }

    public static func key(for index: Int, in capability: MoriReasoningCapability) -> String {
        guard !capability.supported.isEmpty else { return "off" }
        return capability.supported[max(0, min(capability.supported.count - 1, index))]
    }

    public static func label(for effort: String, zh: Bool, compact: Bool = false) -> String {
        switch effort.lowercased() {
        case "off": return "off"
        case "minimal": return "minimal"
        case "low": return "low"
        case "medium": return "medium"
        case "high": return "high"
        case "xhigh": return "xhigh"
        case "max": return "max"
        default: return effort.lowercased()
        }
    }

    public static func label(
        for effort: String,
        in capability: MoriReasoningCapability,
        zh: Bool,
        compact: Bool = false
    ) -> String {
        guard capability.isSupported else { return zh ? "无思考档位" : "Not supported" }
        let clamped = clampedEffort(effort, in: capability)
        if capability.isToggle {
            return clamped == "off" ? "off" : "on"
        }
        return label(for: clamped, zh: zh, compact: compact)
    }

    public static func labels(
        for capability: MoriReasoningCapability,
        zh: Bool,
        compact: Bool = false
    ) -> [String] {
        guard capability.isSupported else { return [] }
        if capability.isToggle {
            return ["off", "on"]
        }
        return capability.supported.map { label(for: $0, zh: zh, compact: compact) }
    }

    public static func summary(for capability: MoriReasoningCapability, zh: Bool) -> String {
        guard capability.isSupported else { return zh ? "无思考档位" : "No thinking levels" }
        return labels(for: capability, zh: zh, compact: false).joined(separator: " / ")
    }
}

// MARK: - Single Source of Truth for Mori Mascot Mood

@MainActor
enum MoriMoodResolver {
    static let allFixedMoods: [(key: String, mood: MoriMark.Mood)] = [
        ("idle", .idle),
        ("thinking", .thinking),
        ("working", .working),
        ("waiting", .waiting),
        ("happy", .happy),
        ("resting", .resting),
    ]

    static func label(for mood: MoriMark.Mood, zh: Bool) -> String {
        switch mood {
        case .idle: return zh ? "等你开口" : "Listening"
        case .thinking: return zh ? "正在思考" : "Thinking"
        case .working: return zh ? "正在处理" : "Working"
        case .waiting: return zh ? "等你确认" : "Needs review"
        case .happy: return zh ? "完成啦" : "All done"
        case .resting: return zh ? "休息一下" : "Resting"
        }
    }

    static func fixedMood(_ key: String, zh: Bool) -> (mood: MoriMark.Mood, label: String) {
        let mood: MoriMark.Mood
        switch key {
        case "thinking": mood = .thinking
        case "working": mood = .working
        case "waiting": mood = .waiting
        case "happy": mood = .happy
        case "resting": mood = .resting
        default: mood = .idle
        }
        return (mood, label(for: mood, zh: zh))
    }

    static func resolve(
        store: CompanionStore,
        followMood: Bool,
        fixedMood key: String,
        celebrating: Bool,
        zh: Bool
    ) -> (mood: MoriMark.Mood, label: String) {
        if !store.connectionState.isConnected {
            return (.resting, label(for: .resting, zh: zh))
        }
        if !followMood {
            return fixedMood(key, zh: zh)
        }
        if store.pendingApprovalsCount > 0 || hasPendingClarification(in: store) {
            return (.waiting, label(for: .waiting, zh: zh))
        }
        let hasLiveTool = store.streamingTurn.hasRunningLiveTool
        let activeWorkStatuses: Set<String> = ["active", "running", "queued", "pending", "in_progress"]
        let hasActiveWork = store.workSessions.contains { activeWorkStatuses.contains($0.status) }
        if hasLiveTool || hasActiveWork {
            return (.working, label(for: .working, zh: zh))
        }
        if store.isSendingMain || store.isSendingSide {
            return (.thinking, label(for: .thinking, zh: zh))
        }
        if celebrating {
            return (.happy, label(for: .happy, zh: zh))
        }
        return (.idle, label(for: .idle, zh: zh))
    }

    private static func hasPendingClarification(in store: CompanionStore) -> Bool {
        if let detail = store.activeWorkDetail,
           detail.session.status == "paused",
           detail.spec?.pendingClarification?.question != nil {
            return true
        }
        for session in store.workSessions {
            if session.status == "waiting_user" || session.status == "awaiting_approval" {
                return true
            }
            guard session.status == "paused",
                  let raw = session.taskSpecJson,
                  raw.contains("pendingClarification"),
                  let spec = MoriJSONCache.decodeTaskSpec(raw),
                  let question = spec.pendingClarification?.question?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !question.isEmpty else {
                continue
            }
            return true
        }
        return false
    }
}

// MARK: - Thread-Safe JSON & File Snippet Caches

enum MoriJSONCache {
    private final class TaskSpecEntry: NSObject {
        let value: WorkTaskSpecDTO?
        init(_ value: WorkTaskSpecDTO?) { self.value = value }
    }

    private final class ToolArgsEntry: NSObject {
        let value: [String: JSONValue]?
        init(_ value: [String: JSONValue]?) { self.value = value }
    }

    private static let taskSpecCache: NSCache<NSString, TaskSpecEntry> = {
        let c = NSCache<NSString, TaskSpecEntry>()
        c.countLimit = 256
        return c
    }()

    private static let toolArgsCache: NSCache<NSString, ToolArgsEntry> = {
        let c = NSCache<NSString, ToolArgsEntry>()
        c.countLimit = 512
        return c
    }()

    static func decodeTaskSpec(_ raw: String?) -> WorkTaskSpecDTO? {
        guard let raw, !raw.isEmpty else { return nil }
        let key = raw as NSString
        if let hit = taskSpecCache.object(forKey: key) { return hit.value }
        let decoded = try? JSONDecoder().decode(WorkTaskSpecDTO.self, from: Data(raw.utf8))
        taskSpecCache.setObject(TaskSpecEntry(decoded), forKey: key)
        return decoded
    }

    static func decodeToolArgs(_ raw: String?) -> [String: JSONValue]? {
        guard let raw, !raw.isEmpty else { return nil }
        let key = raw as NSString
        if let hit = toolArgsCache.object(forKey: key) { return hit.value }
        let decoded = try? JSONDecoder().decode([String: JSONValue].self, from: Data(raw.utf8))
        toolArgsCache.setObject(ToolArgsEntry(decoded), forKey: key)
        return decoded
    }
}

enum MoriFileSnippetCache {
    private static let cache: NSCache<NSString, NSString> = {
        let c = NSCache<NSString, NSString>()
        c.countLimit = 256
        return c
    }()

    private static func key(baseURL: String, path: String, updatedAt: String) -> NSString {
        "\(baseURL)|\(path)|\(updatedAt)" as NSString
    }

    static func get(baseURL: String, path: String, updatedAt: String) -> String? {
        cache.object(forKey: key(baseURL: baseURL, path: path, updatedAt: updatedAt)) as String?
    }

    static func set(_ snippet: String, baseURL: String, path: String, updatedAt: String) {
        cache.setObject(snippet as NSString, forKey: key(baseURL: baseURL, path: path, updatedAt: updatedAt))
    }
}

// MARK: - Shared Pure-SwiftUI Mori Controls & Styles

struct MoriRowStyle: ButtonStyle {
    var selected = false
    func makeBody(configuration: Configuration) -> some View {
        Row(configuration: configuration, selected: selected)
    }
    private struct Row: View {
        let configuration: ButtonStyleConfiguration
        let selected: Bool
        @State private var hovering = false
        var body: some View {
            configuration.label
                .background(
                    MoriStyle.ink.opacity(configuration.isPressed ? 0.085 : selected ? 0.035 : hovering ? 0.023 : 0),
                    in: RoundedRectangle(cornerRadius: 10, style: .continuous)
                )
                .onHover { hovering = $0 }
        }
    }
}

struct MoriIconButton: View {
    let symbol: String
    let label: String
    var size: CGFloat? = nil
    let action: () -> Void

    private var resolvedFrame: CGFloat {
        if let size { return size }
        #if os(iOS)
        return 44
        #else
        return 30
        #endif
    }

    private var iconSize: CGFloat {
        #if os(iOS)
        return 19
        #else
        return 15
        #endif
    }

    var body: some View {
        Button {
            ChromaticHaptics.soft()
            action()
        } label: {
            Image(systemName: symbol)
                .font(.system(size: iconSize, weight: .light))
                .foregroundStyle(MoriStyle.secondary)
                .frame(width: resolvedFrame, height: resolvedFrame)
                .contentShape(Rectangle())
        }
        .buttonStyle(MoriRowStyle())
        .accessibilityLabel(label)
        .help(label)
    }
}

struct MoriReplyHeaderContent: View, Equatable {
    let isThinkingPlaceholder: Bool
    let thinkingStyle: Int
    let accent: Color
    let fileActivity: String?
    let compact: Bool
    let tilt: Double
    let messageId: String

    var body: some View {
        if isThinkingPlaceholder {
            MoriThinking(style: thinkingStyle, accent: accent, file: fileActivity, compact: compact).id(messageId)
        } else {
            #if os(iOS)
            HStack(spacing: 8) {
                MoriMark().frame(width: compact ? 20 : 24).rotationEffect(.degrees(tilt))
                Text("Alcor")
                    .font(.system(size: compact ? 14.5 : 16.5, weight: .semibold))
                    .tracking(-0.3)
            }
            #else
            HStack(spacing: 6) {
                MoriMark().frame(width: compact ? 16 : 19).rotationEffect(.degrees(tilt))
                Text("Alcor").font(.system(size: compact ? 13 : 14.5, weight: .semibold))
            }
            #endif
        }
    }
}

struct MoriReplyHeader: View {
    let store: CompanionStore
    let message: MessageDTO
    var compact = false
    var tilt: Double = 10
    private static let fileTools: Set<String> = ["workspace_read", "workspace_write", "workspace_list", "workspace_delete", "workspace_undo"]

    static func fileActivity(from activities: [LiveToolActivityItem]?, isZh: Bool) -> String? {
        guard let running = activities?.last(where: { $0.stepStatus == .running }) else { return nil }
        let raw = running.summary.trimmingCharacters(in: .whitespacesAndNewlines)
        if Self.fileTools.contains(running.toolName) || running.toolName.hasPrefix("workspace_") {
            if let sep = raw.firstIndex(of: "：") ?? raw.firstIndex(of: ":") {
                let tail = raw[raw.index(after: sep)...].trimmingCharacters(in: .whitespacesAndNewlines)
                let name = (tail as NSString).lastPathComponent
                if !name.isEmpty { return (isZh ? "正在处理 " : "Working on ") + name }
            }
        }
        if !raw.isEmpty {
            return raw.count > 44 ? String(raw.prefix(43)) + "…" : raw
        }
        let friendly = ToolDisplayHelper.friendlyTitle(for: running.toolName)
        return isZh ? "正在\(friendly)…" : "\(friendly)…"
    }

    var body: some View {
        let liveContent = store.streamingTurn.effectiveContent(for: message)
        let isThinking = message.status == "streaming" && liveContent.isEmpty && store.inlineApprovals(for: message).isEmpty
        MoriReplyHeaderContent(
            isThinkingPlaceholder: isThinking,
            thinkingStyle: isThinking ? store.inkStyle(for: message.id) : 0,
            accent: store.accent.color,
            fileActivity: isThinking ? Self.fileActivity(from: store.streamingTurn.liveActivitiesByMessage[message.id], isZh: store.language == .zh) : nil,
            compact: compact,
            tilt: tilt,
            messageId: message.id
        )
        .equatable()
    }
}

// MARK: - MessageDTO File-Result Helpers

extension MessageDTO {
    func fileSnippet(_ path: String) -> String? {
        for entry in (metadata?["toolTrace"]?.arrayValue ?? []).reversed() {
            guard let tool = entry.objectValue, tool["toolName"]?.stringValue == "workspace_write",
                  tool["status"]?.stringValue == "completed",
                  let args = MoriJSONCache.decodeToolArgs(tool["argumentsJson"]?.stringValue),
                  args["path"]?.stringValue == path, let content = args["content"]?.stringValue else { continue }
            return Self.previewText(content, filename: (path as NSString).lastPathComponent)
        }
        return nil
    }

    static func previewText(_ content: String, filename: String) -> String? {
        let title = (filename as NSString).deletingPathExtension
        let trim = CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "#"))
        let lines = content.prefix(512).split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: trim) }.filter { !$0.isEmpty }
        let text = lines.dropFirst(lines.first == title ? 1 : 0).joined(separator: " ")
        return text.isEmpty ? nil : String(text.prefix(100))
    }

    var resultPaths: [String] {
        var seen: Set<String> = []
        return (metadata?["toolTrace"]?.arrayValue ?? []).compactMap { entry in
            guard let trace = entry.objectValue, trace["status"]?.stringValue == "completed",
                  trace["toolName"]?.stringValue == "workspace_write" else { return nil }
            let raw = trace["argumentsJson"]?.stringValue ?? trace["argsPreview"]?.stringValue
            let args = MoriJSONCache.decodeToolArgs(raw)
            guard args?["action"]?.stringValue != "delete", let path = trace["workspacePath"]?.stringValue ?? args?["path"]?.stringValue,
                  !path.isEmpty, !path.hasPrefix("/"), path != "[redacted secret]", seen.insert(path).inserted else { return nil }
            return path
        }
    }
}

struct MoriFileResult: View {
    let store: CompanionStore
    let path: String
    var snippet: String? = nil
    var onOpen: (() -> Void)? = nil
    var onQuote: (() -> Void)? = nil
    var onSideChat: (() -> Void)? = nil
    @State private var hovered = false
    @AppStorage("mori.minimal") private var simple = false
    @AppStorage("mori.reduceMotion") private var appReduce = false
    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @Environment(\.recordMoriVisit) private var record
    private var still: Bool { sysReduce || appReduce }
    private var zh: Bool { store.language == .zh }
    private var name: String { (path as NSString).lastPathComponent }
    private var ext: String { (name as NSString).pathExtension.uppercased() }
    private var metaLine: String {
        if let snippet, !snippet.isEmpty { return snippet }
        var parts: [String] = []
        if !ext.isEmpty { parts.append(ext) }
        if let item = store.workspaceFiles.first(where: { $0.path == path }) {
            parts.append(LocalTimestampFormatter.dialogueHeader(from: item.updatedAt, isZh: zh))
        } else if path != name {
            parts.append(path)
        } else {
            parts.append(zh ? "工作区文件" : "Workspace file")
        }
        return parts.joined(separator: " · ")
    }

    private func triggerOpen() {
        record(.file(path))
        if let onOpen {
            onOpen()
        } else {
            store.isSideChatOpen = false
            store.inspectorPath = path
        }
    }

    private func triggerQuote() {
        if let onQuote {
            onQuote()
        } else {
            store.isHubOpen = false
            store.quotedText = (zh ? "工作区文件：\(path)\n" : "Workspace file: \(path)\n") + (snippet ?? "")
        }
    }

    private func triggerSideChat() {
        if let onSideChat {
            onSideChat()
        } else {
            Task {
                let ids = Set(store.sideChats.map(\.id))
                await store.createSideChat(topic: String(name.prefix(60)))
                if let id = store.activeSideChatId, !ids.contains(id) {
                    store.sideDraftTextBySession[id] = (zh ? "工作区文件：\(path)\n" : "Workspace file: \(path)\n") + (snippet ?? "")
                }
            }
        }
    }

    var body: some View {
        #if os(iOS)
        let padH: CGFloat = simple ? 0 : 14
        let padV: CGFloat = simple ? 4 : 12
        let radius: CGFloat = 16
        let maxW: CGFloat = .infinity
        let minH: CGFloat = simple ? 34 : 68
        #else
        let padH: CGFloat = simple ? 0 : 15
        let padV: CGFloat = simple ? 4 : 13
        let radius: CGFloat = 15
        let maxW: CGFloat = 347
        let minH: CGFloat = 0
        #endif
        HStack(spacing: 8) {
            Button(action: triggerOpen) {
                HStack(spacing: simple ? 9 : 13) {
                    if simple {
                        Image(systemName: "doc.text").foregroundStyle(store.accent.textColor)
                    } else {
                        ZStack {
                            sheetBack.rotationEffect(.degrees(hovered && !still ? 11 : 8))
                            sheetFront.overlay(alignment: .topTrailing) {
                                Image(systemName: "paperclip").font(.system(size: 11)).foregroundStyle(store.accent.color)
                                    .rotationEffect(.degrees(-34)).offset(x: -3, y: -3)
                            }
                            .rotationEffect(.degrees(hovered && !still ? -13 : -6)).offset(x: -3)
                        }.frame(width: 42, height: 46)
                    }
                    VStack(alignment: .leading, spacing: 5) {
                        #if os(iOS)
                        Text(name).font(.system(size: 15, weight: .medium)).lineLimit(1).truncationMode(.middle)
                        #else
                        Text(name).font(.system(size: 13.5, weight: .medium)).lineLimit(1).truncationMode(.middle)
                        #endif
                        if !simple {
                            Text(metaLine).font(.system(size: 12)).lineLimit(1).truncationMode(.middle).foregroundStyle(MoriStyle.quiet)
                        }
                    }
                    Spacer(minLength: 2)
                }.contentShape(Rectangle())
            }.buttonStyle(.plain)

            if hovered && !simple {
                HStack(spacing: 4) {
                    Button(action: triggerQuote) {
                        Image(systemName: "quote.opening").font(.system(size: 11)).foregroundStyle(MoriStyle.secondary)
                            .frame(width: 24, height: 24).contentShape(Rectangle())
                    }.buttonStyle(MoriRowStyle()).help(zh ? "引用到输入框" : "Quote")
                    Button(action: triggerSideChat) {
                        Image(systemName: "arrow.triangle.branch").font(.system(size: 11)).foregroundStyle(MoriStyle.secondary)
                            .frame(width: 24, height: 24).contentShape(Rectangle())
                    }.buttonStyle(MoriRowStyle()).disabled(store.isCreatingSideChat).help(zh ? "发起旁聊" : "Side chat")
                }
            } else {
                Image(systemName: "arrow.up.right").font(.system(size: 11)).foregroundStyle(MoriStyle.secondary)
            }
        }
        .padding(.horizontal, padH).padding(.vertical, padV)
        .frame(maxWidth: maxW, minHeight: minH, alignment: .leading)
        .background(simple ? Color.clear : MoriStyle.surface, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
        .help(path)
        .onHover { hovered = $0 }
        .animation(still ? nil : .easeOut(duration: 0.18), value: hovered)
    }

    private var sheetBack: some View {
        RoundedRectangle(cornerRadius: 4, style: .continuous).fill(MoriStyle.fold).frame(width: 31, height: 40)
            .overlay(RoundedRectangle(cornerRadius: 4, style: .continuous).strokeBorder(MoriStyle.line, lineWidth: 0.7))
            .shadow(color: .black.opacity(0.035), radius: 2, y: 1.5)
    }

    private var sheetFront: some View {
        RoundedRectangle(cornerRadius: 4, style: .continuous).fill(MoriStyle.leaf).frame(width: 31, height: 40)
            .overlay(RoundedRectangle(cornerRadius: 4, style: .continuous).strokeBorder(MoriStyle.line, lineWidth: 0.7))
            .overlay(alignment: .topLeading) {
                if let snippet, !snippet.isEmpty {
                    Text(snippet)
                        .font(.system(size: 4.5, weight: .regular))
                        .lineSpacing(1.2)
                        .foregroundStyle(MoriStyle.quiet)
                        .lineLimit(5)
                        .padding(.horizontal, 4).padding(.top, 7)
                } else {
                    Text(ext.isEmpty ? "TXT" : String(ext.prefix(4)))
                        .font(.system(size: 7, weight: .semibold, design: .monospaced))
                        .foregroundStyle(MoriStyle.quiet)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .shadow(color: .black.opacity(0.045), radius: 2, y: 2)
    }
}

// MARK: - Workspace Models & Pulse

enum MoriWorkFilter: Int, CaseIterable {
    case all, waiting, running, history

    func title(_ zh: Bool) -> String {
        (zh ? ["全部", "待确认", "进行中", "历史"] : ["All", "Review", "Ongoing", "History"])[rawValue]
    }
}

struct MoriWorkBoard {
    enum Key: Hashable { case approval(String), task(String) }
    var filter = MoriWorkFilter.all
    var selection: Key?
    var drafts: [String: String] = [:]
}

extension SessionDTO {
    var decodedWorkSpec: WorkTaskSpecDTO? {
        guard kind == "work", dataClass != "restricted" else { return nil }
        return MoriJSONCache.decodeTaskSpec(taskSpecJson)
    }

    var waitingForDeviceNodeId: String? {
        guard status == "paused",
              let raw = decodedWorkSpec?.waitingForNodeId?.trimmingCharacters(in: .whitespacesAndNewlines),
              !raw.isEmpty else { return nil }
        return raw
    }

    var isWaitingForDevice: Bool { waitingForDeviceNodeId != nil }

    func waitingDeviceStatusLabel(_ zh: Bool) -> String? {
        guard let node = waitingForDeviceNodeId else { return nil }
        if node == "any_online" {
            return zh ? "等待设备上线" : "Waiting for device"
        }
        return zh ? "等待 \(node) 上线" : "Waiting for \(node)"
    }
}

enum MoriWorkItem: Identifiable {
    case approval(ApprovalDTO), task(SessionDTO)

    var id: MoriWorkBoard.Key {
        switch self {
        case .approval(let item): return .approval(item.id)
        case .task(let task): return .task(task.id)
        }
    }
    var timestamp: String? {
        switch self {
        case .approval(let item): return item.createdAt
        case .task(let task): return task.updatedAt ?? task.createdAt
        }
    }
    var phase: MoriWorkFilter {
        switch self {
        case .approval(let item): return item.status == "pending" ? .waiting : .history
        case .task(let task):
            switch task.status {
            case "active", "running", "paused", "planned", "pending": return .running
            case "awaiting_approval", "unknown": return .waiting
            default: return .history
            }
        }
    }
    var paused: Bool {
        if case .task(let task) = self { return task.status == "paused" }
        return false
    }
    var waitingForDeviceNodeId: String? {
        if case .task(let task) = self { return task.waitingForDeviceNodeId }
        return nil
    }
    var isWaitingForDevice: Bool { waitingForDeviceNodeId != nil }
    var title: String {
        switch self {
        case .approval(let item): return item.reminderDraft == nil ? item.title : item.summary
        case .task(let task): return task.title
        }
    }
    var symbol: String {
        switch self {
        case .approval(let item):
            if item.reminderDraft != nil { return "bell" }
            if item.isSelfEvolutionMerge { return "arrow.triangle.merge" }
            if item.isIdentityProposal { return "doc.text" }
            return item.isUnknownSideEffect ? "questionmark.circle" : "hand.raised"
        case .task(let task):
            if task.isWaitingForDevice { return "wifi.slash" }
            switch task.status {
            case "active", "running": return "circle.dotted"
            case "paused": return "pause.circle"
            case "completed": return "checkmark.circle"
            case "cancelled": return "minus.circle"
            default: return "exclamationmark.circle"
            }
        }
    }
    func status(_ zh: Bool) -> String {
        switch self {
        case .task(let task):
            if let wait = task.waitingDeviceStatusLabel(zh) { return wait }
            return workStatus(task.status, zh)
        case .approval(let item):
            if item.details?["cancelled"]?.boolValue == true { return zh ? "已取消" : "Cancelled" }
            if item.status == "pending" { return item.isUnknownSideEffect ? (zh ? "待核实" : "Verify") : (zh ? "待确认" : "Review") }
            if item.reminderDraft != nil, let status = item.details?["executionStatus"]?.stringValue {
                if status == "completed" { return zh ? "已确认" : "Confirmed" }
                return workStatus(status, zh)
            }
            switch item.status {
            case "rejected": return item.reminderDraft == nil ? (zh ? "已拒绝" : "Rejected") : (zh ? "已跳过" : "Skipped")
            case "approved_failed": return zh ? "执行失败" : "Failed"
            case "approved_unknown": return zh ? "待核实" : "Verify"
            case "resolved": return zh ? "已核实" : "Verified"
            case "expired": return zh ? "已过期" : "Expired"
            default: return workStatus(item.status, zh)
            }
        }
    }
}

struct MoriWorkList {
    struct Section: Identifiable {
        let id: String
        let rows: [MoriWorkItem]
    }
    let sections: [Section]
    let visible: [MoriWorkItem]
    let current: MoriWorkItem?

    init(approvals: [ApprovalDTO], tasks: [SessionDTO], board: MoriWorkBoard, zh: Bool) {
        let items = (approvals.map(MoriWorkItem.approval) + tasks.map(MoriWorkItem.task))
            .sorted { ($0.timestamp ?? "") > ($1.timestamp ?? "") }
        let history = items.filter { $0.phase == .history }
        if board.filter == .history {
            let days = Dictionary(grouping: history) { item -> Date in
                guard let date = LocalTimestampFormatter.parse(item.timestamp) else { return .distantPast }
                return Calendar.current.startOfDay(for: date)
            }
            sections = days.keys.sorted(by: >).map { day in
                let label: String
                if Calendar.current.isDateInToday(day) { label = zh ? "今天" : "Today" }
                else if Calendar.current.isDateInYesterday(day) { label = zh ? "昨天" : "Yesterday" }
                else if day == .distantPast { label = zh ? "更早" : "Earlier" }
                else { label = day.formatted(.dateTime.year().month().day()) }
                return Section(id: label, rows: days[day] ?? [])
            }
        } else {
            var groups: [Section] = []
            for filter in [MoriWorkFilter.waiting, .running] where board.filter == .all || board.filter == filter {
                var rows = items.filter { $0.phase == filter }
                if filter == .running { rows = rows.filter { !$0.paused } + rows.filter(\.paused) }
                if !rows.isEmpty { groups.append(Section(id: filter.title(zh), rows: rows)) }
            }
            if board.filter == .all && !history.isEmpty {
                let recent = Array(history.prefix(3))
                let finished = recent.allSatisfy { item in
                    switch item {
                    case .task(let task): return task.status == "completed"
                    case .approval(let a): return a.status == "resolved" || (a.status == "approved" && a.reminderDraft == nil)
                        || (a.details?["executionStatus"]?.stringValue == "completed" && a.details?["cancelled"]?.boolValue != true)
                    }
                }
                groups.append(Section(id: zh ? (finished ? "最近完成" : "最近处理") : "Recent history", rows: recent))
            }
            sections = groups
        }
        visible = sections.flatMap(\.rows)
        // Keep an open result visible even after it moves out of the current filter.
        current = items.first { $0.id == board.selection } ?? visible.first
    }
}

struct MoriPulse: View {
    private static let dotCounts = [1, 1, 2, 3, 4, 3, 2, 1, 2, 1]

    let accent: Color
    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @AppStorage("mori.reduceMotion") private var appReduce = false
    @Environment(\.scenePhase) private var phase
    @Environment(\.moriSurfaceVisible) private var surfaceVisible
    private var still: Bool { sysReduce || appReduce }
    private var paused: Bool { still || phase != .active || !surfaceVisible }
    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 16, paused: paused)) { timeline in
            Canvas { context, _ in
                let t = paused ? 0 : timeline.date.timeIntervalSinceReferenceDate * 4
                for i in 0..<Self.dotCounts.count {
                    let n = Self.dotCounts[i]
                    let opacity = 0.54 + 0.34 * sin(t - Double(i) * 0.65)
                    for j in 0..<n {
                        let y = 9 + Double(j) * 4 - Double(n - 1) * 2
                        context.fill(Path(ellipseIn: CGRect(x: Double(i * 4), y: y, width: 2, height: 2)), with: .color(accent.opacity(opacity)))
                    }
                }
            }
        }.frame(width: 38, height: 20).accessibilityHidden(true)
    }
}

// MARK: - Profile, Library & Editing Models

enum MoriProfile: String, CaseIterable, Identifiable, Hashable {
    case user = "USER.md", soul = "SOUL.md", style = "STYLE.md", rules = "AGENTS.md"
    var id: String { rawValue }
    func title(_ zh: Bool) -> String {
        switch self {
        case .user: return zh ? "关于你" : "About you"
        case .soul: return zh ? "关于 Alcor" : "About Alcor"
        case .style: return zh ? "表达习惯" : "Expression"
        case .rules: return zh ? "协作原则" : "Collaboration"
        }
    }
}

struct MoriLibraryState {
    var profile: MoriProfile? = .user
    var vaultMode = false
    var vaultFilter = "all"
    var activeConflict: CognitiveConflictDTO?
    var category = 0
    var folder = ""
    var sort = 0
    var grid = false
    var searching = false
    var query = ""
    var selection: String?
    var expanded = false
    var editing = false
    var draftDirty = false
    var confirmDiscard = false
    var showingChanges = false
    var multiple = false
    var checked: Set<String> = []

    mutating func clearSelection() {
        selection = nil; expanded = false; editing = false; draftDirty = false; confirmDiscard = false
        showingChanges = false; multiple = false; checked.removeAll()
    }
    mutating func closeSearch() {
        query = ""; searching = false
    }
    mutating func requestExitEdit() {
        if draftDirty { confirmDiscard = true }
        else { editing = false }
    }
    mutating func back() -> Bool {
        if showingChanges { showingChanges = false }
        else if editing { requestExitEdit() }
        else if expanded { expanded = false }
        else if multiple { multiple = false; checked.removeAll() }
        else if !query.isEmpty { query = "" }
        else if searching { closeSearch() }
        else if !folder.isEmpty { folder = (folder as NSString).deletingLastPathComponent }
        else { return false }
        return true
    }
}

extension WorkspaceFileItemDTO {
    var suffix: String { (basename as NSString).pathExtension.lowercased() }
    var category: Int {
        if isImage { return 3 }
        if ["md", "markdown", "mdx"].contains(suffix) { return 2 }
        if isText && !["", "txt", "rtf", "csv", "tsv", "log"].contains(suffix) { return 4 }
        return 1
    }
    var symbol: String { ["doc", "doc.text", "list.bullet", "photo", "chevron.left.forwardslash.chevron.right"][category] }
}

struct MoriShelf {
    let files: Bool
    let profile: MoriProfile?
    let vaultMode: Bool
    var items: [WorkspaceFileItemDTO] = []
    var folders: [String] = []
    var memories: [MemoryDTO] = []
    var cognitiveDocs: [CognitiveDocDTO] = []
    var mixed = false
    let ids: [String]
    let selected: String?
    var current: Int? { selected.flatMap { ids.firstIndex(of: $0) } }
    var file: WorkspaceFileItemDTO? { items.first { $0.path == selected } }
    var memory: MemoryDTO? { memories.first { $0.id == selected } }
    var cognitiveDoc: CognitiveDocDTO? { cognitiveDocs.first { $0.id == selected } }

    @MainActor init(store: CompanionStore, state: MoriLibraryState, files: Bool) {
        self.files = files
        profile = files ? nil : state.profile
        vaultMode = !files && state.profile == nil && state.vaultMode
        let q = state.query.trimmingCharacters(in: .whitespacesAndNewlines)
        if files {
            let prefix = state.folder.isEmpty ? "" : state.folder + "/"
            let group = q.isEmpty && state.category == 0
            mixed = group && !state.grid && state.sort == 0
            var dirs: Set<String> = []
            for f in store.workspaceFiles where f.path.hasPrefix(prefix) {
                if group, let slash = f.path.dropFirst(prefix.count).firstIndex(of: "/") {
                    dirs.insert(String(f.path[..<slash])); continue
                }
                guard state.category == 0 || state.category == f.category,
                      q.isEmpty || f.path.localizedCaseInsensitiveContains(q) else { continue }
                items.append(f)
            }
            folders = dirs.sorted { $0.localizedStandardCompare($1) == .orderedAscending }
            items.sort { a, b in
                switch state.sort {
                case 0 where a.updatedAt != b.updatedAt: return a.updatedAt > b.updatedAt
                case 1 where a.updatedAt != b.updatedAt: return a.updatedAt < b.updatedAt
                case 3 where a.suffix != b.suffix: return a.suffix < b.suffix
                default: return a.path.localizedStandardCompare(b.path) == .orderedAscending
                }
            }
            ids = items.map(\.path)
        } else if vaultMode {
            cognitiveDocs = store.cognitiveDocs.filter { doc in
                let kindOk = state.vaultFilter == "all" || doc.kind == state.vaultFilter
                let qOk = q.isEmpty
                    || doc.title.localizedCaseInsensitiveContains(q)
                    || doc.body.localizedCaseInsensitiveContains(q)
                    || doc.relPath.localizedCaseInsensitiveContains(q)
                    || (doc.key?.localizedCaseInsensitiveContains(q) == true)
                return kindOk && qOk
            }
            ids = cognitiveDocs.map(\.id)
        } else {
            memories = store.memories.filter { q.isEmpty || $0.content.localizedCaseInsensitiveContains(q) || $0.kind?.localizedCaseInsensitiveContains(q) == true }
                .sorted { ($0.createdAt ?? "") > ($1.createdAt ?? "") }
            ids = memories.map(\.id)
        }
        if let id = state.selection, state.expanded || ids.contains(id) { selected = id } else { selected = ids.first }
    }
}

enum MoriEditTarget: Hashable {
    case profile(MoriProfile)
    case memory(MemoryDTO)
    case file(WorkspaceFileItemDTO)
    case cognitiveDoc(CognitiveDocDTO)
    case newMemory

    var stableIdentity: String {
        switch self {
        case .profile(let doc): return "profile:\(doc.rawValue)"
        case .memory(let memory): return "memory:\(memory.id)"
        case .file(let file): return "file:\(file.path)"
        case .cognitiveDoc(let doc): return "cognitive:\(doc.id)"
        case .newMemory: return "newMemory"
        }
    }

    static func == (lhs: MoriEditTarget, rhs: MoriEditTarget) -> Bool {
        lhs.stableIdentity == rhs.stableIdentity
    }

    func hash(into hasher: inout Hasher) {
        hasher.combine(stableIdentity)
    }

    @MainActor func immediateText(in store: CompanionStore) -> String? {
        switch self {
        case .profile(let doc): return store.identityDocs.first { $0.id == doc.id }?.content
        case .memory(let memory): return store.memories.first { $0.id == memory.id }?.content
        case .cognitiveDoc(let doc): return store.cognitiveDocs.first { $0.id == doc.id }?.body ?? doc.body
        case .file: return nil
        case .newMemory: return ""
        }
    }
    @MainActor func immediateHash(in store: CompanionStore) -> String? {
        switch self {
        case .profile(let doc): return store.identityDocs.first { $0.id == doc.id }?.contentHash
        case .cognitiveDoc(let doc): return store.cognitiveDocs.first { $0.id == doc.id }?.contentHash ?? doc.contentHash
        case .file(let file): return file.contentHash
        case .memory, .newMemory: return nil
        }
    }
    func displayTitle(_ zh: Bool) -> String {
        switch self {
        case .profile(let doc): return doc.title(zh)
        case .memory: return zh ? "长期记忆" : "Memory"
        case .file(let file): return file.basename
        case .cognitiveDoc(let doc): return doc.title
        case .newMemory: return zh ? "新建记忆" : "New memory"
        }
    }
}

// MARK: - Durable Recent Ordering & Paper Thumbnail Snippet

struct MoriRecentOrder: Equatable {
    var pinnedObjectIds: [String] = []
    var hiddenObjectIds: Set<String> = []
    var visits: [MoriVisit] = []

    mutating func visit(_ key: MoriVisit) {
        visits.removeAll { $0 == key }
        visits.insert(key, at: 0)
        visits = Array(visits.prefix(64))
    }

    func isPinned(_ objectId: String) -> Bool { pinnedObjectIds.contains(objectId) }
    func isHidden(_ objectId: String) -> Bool { hiddenObjectIds.contains(objectId) }

    mutating func togglePin(_ objectId: String) -> Bool {
        if pinnedObjectIds.contains(objectId) {
            pinnedObjectIds.removeAll { $0 == objectId }
            return false
        } else {
            hiddenObjectIds.remove(objectId)
            pinnedObjectIds.insert(objectId, at: 0)
            return true
        }
    }

    mutating func toggleHidden(_ objectId: String) -> Bool {
        if hiddenObjectIds.contains(objectId) {
            hiddenObjectIds.remove(objectId)
            return false
        } else {
            hiddenObjectIds.insert(objectId)
            return true
        }
    }

    mutating func syncFromBackend(prefs: [RailUserPrefDTO]) {
        pinnedObjectIds = prefs.filter(\.pinned)
            .sorted { a, b in a.pinOrder != b.pinOrder ? a.pinOrder < b.pinOrder : a.updatedAt > b.updatedAt }
            .map(\.objectId)
        hiddenObjectIds = Set(prefs.filter { $0.hidden && !$0.pinned }.map(\.objectId))
    }
}

struct MoriPaperText: View {
    let store: CompanionStore
    let file: WorkspaceFileItemDTO
    let ext: String
    @State private var snippet: String

    init(store: CompanionStore, file: WorkspaceFileItemDTO, ext: String) {
        self.store = store
        self.file = file
        self.ext = ext
        self._snippet = State(initialValue: MoriFileSnippetCache.get(
            baseURL: store.serverURL,
            path: file.path,
            updatedAt: file.updatedAt
        ) ?? "")
    }

    var body: some View {
        Group {
            if snippet.isEmpty {
                Spacer(minLength: 0)
                Text(ext.isEmpty ? "FILE" : ext.uppercased()).font(.system(size: 8, weight: .medium)).foregroundStyle(MoriStyle.secondary).lineLimit(1)
                Text(ByteFormatHelper.format(file.sizeBytes)).font(.system(size: 7)).foregroundStyle(MoriStyle.quiet).lineLimit(1)
            } else {
                Text(snippet).font(.system(size: 5.5)).lineSpacing(1.5).lineLimit(5).foregroundStyle(MoriStyle.quiet)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading).accessibilityHidden(true)
            }
        }
        .task(id: "\(store.serverURL)|\(file.path)|\(file.updatedAt)") {
            let base = store.serverURL
            if let cached = MoriFileSnippetCache.get(baseURL: base, path: file.path, updatedAt: file.updatedAt) {
                snippet = cached
                return
            }
            guard file.isText, file.sizeBytes < 64000 else { return }
            let detail = try? await store.api.getWorkspaceFile(baseURL: base, path: file.path)
            guard !Task.isCancelled, let body = detail?.content else { return }
            let preview = MessageDTO.previewText(body, filename: file.basename) ?? ""
            MoriFileSnippetCache.set(preview, baseURL: base, path: file.path, updatedAt: file.updatedAt)
            snippet = preview
        }
    }
}

// MARK: - Side-Chat Takeaway (Explicit Bring-Back, Never Auto-Writes Memory)

struct MoriTakeaway: View {
    @ObservedObject var store: CompanionStore
    let id: String
    var onCancel: (() -> Void)? = nil
    var onBroughtBack: (() -> Void)? = nil
    @State private var busy = false
    @State private var error: String?
    private var zh: Bool { store.language == .zh }
    private var draft: String { store.takeawayDrafts[id] ?? "" }
    private var canSubmit: Bool {
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        return !trimmed.isEmpty && trimmed.count <= 5000 && !busy && !store.isDistillingActiveSide && !store.isSendingSide
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(zh ? "仅带回下面的内容，不写入长期记忆。" : "Only this text is shared, not saved to memory.").font(.caption).foregroundStyle(MoriStyle.quiet)
            TextField(zh ? "写下结论，或先生成摘要…" : "Type or generate a summary…", text: Binding(get: { draft }, set: { store.takeawayDrafts[id] = $0 }), axis: .vertical)
                .lineLimit(2...6).textFieldStyle(.plain).font(.system(size: 13.5)).disabled(busy)
                .padding(.horizontal, 12).padding(.vertical, 9)
                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            if let error { Text(error).font(.caption).foregroundStyle(MoriStyle.danger) }
            HStack(spacing: 12) {
                Button(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? (zh ? "生成摘要" : "Summarize") : (zh ? "重新生成" : "Regenerate")) {
                    ChromaticHaptics.light()
                    submit(preview: true)
                }
                if busy { ProgressView().controlSize(.mini) }
                Spacer()
                Button(zh ? "取消" : "Cancel") {
                    if let onCancel { onCancel() } else { store.isDistillOpen = false }
                }
                Button {
                    ChromaticHaptics.light()
                    submit(preview: false)
                } label: {
                    Text(zh ? "确认带回" : "Confirm")
                        .padding(.horizontal, 13).frame(height: 27)
                        .foregroundStyle(canSubmit ? MoriStyle.canvas : MoriStyle.quiet)
                        .background(canSubmit ? MoriStyle.ink : MoriStyle.bubble, in: Capsule())
                }
                .disabled(!canSubmit)
            }.foregroundStyle(MoriStyle.secondary).disabled(busy || store.isDistillingActiveSide || store.isSendingSide).buttonStyle(.plain).font(.system(size: 12))
        }.padding(.horizontal, 16).padding(.bottom, 14)
    }
    private func submit(preview: Bool) {
        let base = store.serverURL, text = draft
        busy = true; error = nil
        store.distillingSideSessionIds.insert(id)
        Task {
            defer { busy = false; store.distillingSideSessionIds.remove(id) }
            do {
                if preview {
                    let value = try await store.api.previewTakeaway(baseURL: base, sessionId: id)
                    if store.serverURL == base { store.takeawayDrafts[id] = value }
                } else {
                    let result = try await store.api.bringBack(baseURL: base, sessionId: id, text: text)
                    guard store.serverURL == base else { return }
                    if let index = store.sideChats.firstIndex(where: { $0.id == id }) { store.sideChats[index] = result }
                    store.takeawayDrafts[id] = nil
                    if store.activeSideChatId == id { store.isDistillOpen = false; store.isHubOpen = false }
                    onBroughtBack?()
                }
            } catch { self.error = error.localizedDescription }
        }
    }
}

import Foundation
import SwiftUI

public enum ConnectionState: Equatable {
    case connecting
    case connected
    case offline(String)

    public var isConnected: Bool {
        if case .connected = self { return true }
        return false
    }
}

public enum HubSection: String, CaseIterable, Identifiable {
    case spaces
    case evolution
    case profile
    case settings

    public var id: String { rawValue }
}

public enum SpacesSubTab: String, CaseIterable {
    case spaces
    case moments
}

public enum EvolutionSubTab: String, CaseIterable {
    case approvals
    case lab
}

public enum ActiveModal: Equatable, Identifiable {
    case newSideChat(anchorMessageId: String?, anchorQuote: String?)
    case newSpace
    case newBot

    public var id: String {
        switch self {
        case .newSideChat: return "newSideChat"
        case .newSpace: return "newSpace"
        case .newBot: return "newBot"
        }
    }
}

@MainActor
public final class CompanionStore: ObservableObject {
    // MARK: - Persistent Preferences
    @Published public var serverURL: String {
        didSet { UserDefaults.standard.set(serverURL, forKey: "pa.beta.serverURL") }
    }
    @Published public var accent: ChromaticAccent {
        didSet { UserDefaults.standard.set(accent.rawValue, forKey: "pa.beta.accent") }
    }
    @Published public var language: AppLanguage {
        didSet { UserDefaults.standard.set(language.rawValue, forKey: "pa.beta.lang") }
    }

    // MARK: - Live Connection & Status
    @Published public var connectionState: ConnectionState = .connecting
    @Published public var status: StatusResponseDTO?
    @Published public var isSendingMain = false
    @Published public var isSendingSide = false
    @Published public var toastMessage: String?

    // MARK: - Telemetry & Execution Observability
    public let telemetry = TelemetryTracker()
    @Published public var telemetrySummary: TelemetrySummaryDTO?
    @Published public var telemetryTraces: [TelemetryTraceDTO] = []
    private var diffViewedApprovalIds: Set<String> = []

    // MARK: - Multi-Bot Physical Isolation
    @Published public var bots: [BotSlot] = [
        BotSlot(id: "primary", name: "汐", bio: "诚实、克制、长期陪伴的个人助理", colorKey: "terracotta", status: "active", isDefault: true)
    ]
    @Published public var activeBotId: String = "primary" {
        didSet { UserDefaults.standard.set(activeBotId, forKey: "pa.beta.activeBotId") }
    }
    @Published public var isSwitchingBot: Bool = false

    // MARK: - Live Backend Data
    @Published public var mainSession: SessionDTO?
    @Published public var mainMessages: [MessageDTO] = []
    @Published public var sideChats: [SideChatDTO] = []
    @Published public var activeSideChatId: String?
    @Published public var sideMessagesBySession: [String: [MessageDTO]] = [:]
    @Published public var spaces: [SpaceDTO] = []
    @Published public var moments: [MomentDTO] = []
    @Published public var approvals: [ApprovalDTO] = []
    @Published public var identityDocs: [IdentityDocDTO] = []
    @Published public var selectedIdentityDocKey: String = "SOUL.md"
    @Published public var memories: [MemoryDTO] = []
    @Published public var skills: [SkillDTO] = []
    @Published public var autonomyPreset: String = "balanced"
    @Published public var autonomySettings: AutonomySettingsDTO?
    @Published public var primaryModelName: String = "未连接"
    @Published public var modelSlots: [String: ModelSlotInfoDTO] = [:]
    @Published public var companionReasoningEffort: String = "off"
    @Published public var workerReasoningEffort: String = "off"
    @Published public var backgroundPaused: Bool = false
    @Published public var labOverview: LabOverviewDTO?
    @Published public var sandboxDeliveries: [SandboxDeliveryDTO] = []
    @Published public var fastPathStats: FastPathStatsDTO?

    // MARK: - Live Tool Activity, Thinking Stream, Inline Approvals & Attachments
    @Published public var liveActivitiesByMessage: [String: [LiveToolActivityItem]] = [:]
    @Published public var liveReasoningByMessage: [String: String] = [:]
    @Published public var liveApprovalsByMessage: [String: [ApprovalDTO]] = [:]
    @Published public var pendingSteerCountBySession: [String: Int] = [:]
    @Published public var resolvedApprovalStatusById: [String: String] = [:]
    @Published public var busyApprovalIds: Set<String> = []
    @Published public var pendingMainAttachments: [ImportedWorkspaceFileDTO] = []
    @Published public var pendingSideAttachments: [ImportedWorkspaceFileDTO] = []
    @Published public var pendingMainImages: [MessageImageAttachmentDTO] = []
    @Published public var pendingSideImages: [MessageImageAttachmentDTO] = []
    @Published public var isImportingFile: Bool = false

    // MARK: - UI State
    @Published public var isHubOpen = false
    @Published public var hubSection: HubSection = .spaces
    @Published public var spacesSubTab: SpacesSubTab = .spaces
    @Published public var evolutionSubTab: EvolutionSubTab = .approvals
    @Published public var isSideChatOpen = false
    @Published public var isDistillOpen = false
    @Published public var activeModal: ActiveModal?
    @Published public var approvalLayers: [String: ApprovalLayer] = [:]

    private let api = AssistantAPIClient()
    private let ws = AssistantWebSocketClient()
    private var toastTask: Task<Void, Never>?
    private var reconnectTask: Task<Void, Never>?
    private var botScopeGeneration: Int = 0
    private var reconnectAttempt: Int = 0

    public init() {
        let savedURL = UserDefaults.standard.string(forKey: "pa.beta.serverURL")
        self.serverURL = (savedURL?.isEmpty == false) ? savedURL! : "http://127.0.0.1:3789"
        let savedAccent = UserDefaults.standard.string(forKey: "pa.beta.accent").flatMap(ChromaticAccent.init(rawValue:))
        self.accent = savedAccent ?? .terracotta
        let savedLang = UserDefaults.standard.string(forKey: "pa.beta.lang").flatMap(AppLanguage.init(rawValue:))
        self.language = savedLang ?? .zh
        let savedBotId = UserDefaults.standard.string(forKey: "pa.beta.activeBotId")
        self.activeBotId = (savedBotId?.isEmpty == false) ? savedBotId! : "primary"

        self.telemetry.configure { [weak self] in
            self?.serverURL ?? "http://127.0.0.1:3789"
        }
        self.telemetry.track(
            "app.launch",
            category: "lifecycle",
            surface: "system",
            properties: [
                "accent": .string(self.accent.rawValue),
                "language": .string(self.language.rawValue),
            ]
        )
    }

    public var activeBot: BotSlot {
        bots.first(where: { $0.id == activeBotId }) ?? bots[0]
    }

    public var activeSideChatCount: Int {
        sideChats.filter { !$0.isDistilled }.count
    }

    public var pendingApprovalsCount: Int {
        approvals.filter { $0.status == "pending" }.count
            + sandboxDeliveries.filter { $0.status == "pending" }.count
    }

    public var readOnlyKnowledgeDirs: [String] {
        autonomySettings?.readOnlyKnowledgeDirs ?? []
    }

    public var allowReadBoundSpaces: Bool {
        autonomySettings?.allowReadBoundSpaces ?? true
    }

    public var workerHarnessMode: String {
        autonomySettings?.workerHarnessMode ?? "balanced_sandbox"
    }

    public var sandboxMeterEnabled: Bool {
        autonomySettings?.sandboxMeterEnabled ?? true
    }

    public var companionToolSlimming: Bool {
        autonomySettings?.companionToolSlimming ?? true
    }

    public var liveWorkMapEnabled: Bool {
        autonomySettings?.liveWorkMapEnabled ?? true
    }

    public var hasUnreadNotice: Bool {
        pendingApprovalsCount > 0 || moments.contains(where: { $0.reaction == "none" })
    }

    public var activeSideChat: SideChatDTO? {
        if let id = activeSideChatId, let found = sideChats.first(where: { $0.sessionId == id }) {
            return found
        }
        return sideChats.first
    }

    public var activeSideMessages: [MessageDTO] {
        guard let sid = activeSideChat?.sessionId else { return [] }
        return sideMessagesBySession[sid] ?? []
    }

    // MARK: - Lifecycle & Sync

    public func bootstrapAndConnect() async {
        let connectStart = Date()
        botScopeGeneration &+= 1
        let myGen = botScopeGeneration
        reconnectTask?.cancel()
        reconnectTask = nil
        connectionState = .connecting
        ws.disconnect()
        do {
            if let remoteBots = try? await api.listBots(baseURL: serverURL), !remoteBots.isEmpty {
                guard myGen == botScopeGeneration else { return }
                self.bots = remoteBots
                if !remoteBots.contains(where: { $0.id == self.activeBotId }) {
                    self.activeBotId = remoteBots.first(where: { $0.isDefault })?.id ?? remoteBots[0].id
                }
            }
            let currentBotId = self.activeBotId

            async let autonomyReq = api.getAutonomy(baseURL: serverURL)
            async let modelsReq = api.getModelSettings(baseURL: serverURL)
            async let labReq = api.getLabOverview(baseURL: serverURL)
            async let fastPathReq = api.getFastPathStatus(baseURL: serverURL)

            try await loadBotScopeData(botId: currentBotId, expectedGeneration: myGen)
            guard myGen == botScopeGeneration else { return }

            if let auto = try? await autonomyReq {
                self.autonomySettings = auto
                self.autonomyPreset = auto.preset
            }
            if let models = try? await modelsReq {
                self.applyModelSettings(models, fallbackStatus: self.status)
            } else if let st = self.status {
                self.primaryModelName = st.provider?.model ?? st.provider?.name ?? "mock"
            }
            self.labOverview = (try? await labReq) ?? nil
            self.fastPathStats = (try? await fastPathReq) ?? nil

            reconnectAttempt = 0
            connectionState = .connected
            startWebSocket()

            let connectMs = Int(Date().timeIntervalSince(connectStart) * 1000)
            telemetry.track(
                "connection.result",
                category: "performance",
                surface: "system",
                durationMs: connectMs,
                properties: [
                    "ok": .bool(true),
                    "botId": .string(currentBotId),
                    "botsCount": .number(Double(self.bots.count)),
                    "mainMessages": .number(Double(self.mainMessages.count)),
                    "sideChats": .number(Double(self.sideChats.count)),
                    "spaces": .number(Double(self.spaces.count)),
                ]
            )
            await telemetry.flush()
            await refreshTelemetry()
        } catch {
            guard myGen == botScopeGeneration else { return }
            connectionState = .offline(error.localizedDescription)
            scheduleReconnect()
            telemetry.track(
                "connection.result",
                category: "performance",
                surface: "system",
                durationMs: Int(Date().timeIntervalSince(connectStart) * 1000),
                properties: ["ok": .bool(false)]
            )
        }
    }

    private func loadBotScopeData(botId: String, expectedGeneration: Int? = nil) async throws {
        async let statusReq = api.getStatus(baseURL: serverURL, botId: botId)
        async let mainReq = api.getMainChat(baseURL: serverURL, botId: botId)
        async let sideReq = api.listSideChats(baseURL: serverURL, botId: botId)
        async let spacesReq = api.listSpaces(baseURL: serverURL, botId: botId)
        async let momentsReq = api.listMoments(baseURL: serverURL, botId: botId)
        async let inboxReq = api.listInbox(baseURL: serverURL, botId: botId)
        async let identityReq = api.listIdentity(baseURL: serverURL, botId: botId)
        async let memoriesReq = api.listMemories(baseURL: serverURL, botId: botId)
        async let skillsReq = api.listSkills(baseURL: serverURL, botId: botId)
        async let deliveriesReq = api.listSandboxDeliveries(baseURL: serverURL, status: "pending", botId: botId)

        let st = try await statusReq
        let main = try await mainReq
        if let expectedGeneration, expectedGeneration != botScopeGeneration { return }
        guard activeBotId == botId else { return }
        self.status = st
        self.mainSession = main.session
        self.mainMessages = main.messages
        self.applyActiveTurnSnapshot(sessionId: main.session.id, active: main.active, snapshot: main.activeTurn)
        self.backgroundPaused = st.pauseAllBackground ?? false
        self.sideChats = (try? await sideReq) ?? []
        if let activeId = self.activeSideChatId, !self.sideChats.contains(where: { $0.sessionId == activeId }) {
            self.activeSideChatId = nil
        }
        if self.activeSideChatId == nil {
            self.activeSideChatId = self.sideChats.first?.sessionId
        }
        self.spaces = (try? await spacesReq) ?? []
        self.moments = (try? await momentsReq) ?? []
        self.approvals = (try? await inboxReq) ?? []
        self.identityDocs = (try? await identityReq) ?? []
        self.memories = (try? await memoriesReq) ?? []
        self.skills = (try? await skillsReq) ?? []
        self.sandboxDeliveries = (try? await deliveriesReq) ?? []

        if botId == "primary" {
            hydratePrimaryBotProfile(status: st, docs: self.identityDocs)
        }
        if let activeSideId = self.activeSideChat?.sessionId {
            await loadSideChatMessages(sessionId: activeSideId)
        }
    }

    public func refreshBotsList() async {
        if let remoteBots = try? await api.listBots(baseURL: serverURL), !remoteBots.isEmpty {
            self.bots = remoteBots
        }
    }

    public func switchBot(to botId: String) async {
        guard botId != activeBotId, bots.contains(where: { $0.id == botId }) else { return }
        botScopeGeneration &+= 1
        let myGen = botScopeGeneration
        isSwitchingBot = true
        defer {
            if myGen == botScopeGeneration {
                isSwitchingBot = false
            }
        }

        ws.disconnect()
        activeBotId = botId
        pendingMainAttachments = []
        pendingSideAttachments = []
        pendingMainImages = []
        pendingSideImages = []
        activeSideChatId = nil
        sideMessagesBySession = [:]
        isSideChatOpen = false
        isDistillOpen = false
        liveActivitiesByMessage = [:]
        liveReasoningByMessage = [:]
        liveApprovalsByMessage = [:]
        isSendingMain = false
        isSendingSide = false

        telemetry.track(
            "hub.bot_switch",
            category: "navigation",
            surface: "hub",
            target: botId
        )
        do {
            try await loadBotScopeData(botId: botId, expectedGeneration: myGen)
            guard myGen == botScopeGeneration else { return }
            await refreshBotsList()
            startWebSocket()
            showToast(language == .zh ? "已切换至「\(activeBot.name)」隔离空间" : "Switched to “\(activeBot.name)”")
        } catch {
            if myGen == botScopeGeneration {
                showToast(error.localizedDescription)
            }
        }
    }

    public func refreshTelemetry(hours: Int = 168) async {
        await telemetry.flush()
        async let summaryReq = api.getTelemetrySummary(baseURL: serverURL, hours: hours)
        async let tracesReq = api.getTelemetryTraces(baseURL: serverURL, limit: 15)
        async let fastPathReq = api.getFastPathStatus(baseURL: serverURL)
        async let deliveriesReq = api.listSandboxDeliveries(baseURL: serverURL, status: "pending", botId: activeBotId)
        self.telemetrySummary = (try? await summaryReq) ?? self.telemetrySummary
        if let traces = try? await tracesReq {
            self.telemetryTraces = traces
        }
        if let fp = try? await fastPathReq {
            self.fastPathStats = fp
        }
        if let deliveries = try? await deliveriesReq {
            self.sandboxDeliveries = deliveries
        }
    }

    private func hydratePrimaryBotProfile(status: StatusResponseDTO, docs: [IdentityDocDTO]) {
        let name = status.activePersona?.name?.trimmingCharacters(in: .whitespacesAndNewlines)
        var bio = "诚实、克制、长期陪伴的个人助理"
        if let soul = docs.first(where: { $0.docKey == "SOUL.md" })?.content {
            let cleanLines = soul
                .components(separatedBy: .newlines)
                .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                .filter { !$0.isEmpty && !$0.hasPrefix("#") }
            if let first = cleanLines.first {
                let firstSentence = first
                    .components(separatedBy: CharacterSet(charactersIn: "。；.!"))
                    .first?
                    .trimmingCharacters(in: .whitespacesAndNewlines) ?? first
                bio = firstSentence.count <= 36 ? firstSentence : String(firstSentence.prefix(34)) + "…"
            }
        }
        if let idx = bots.firstIndex(where: { $0.id == "primary" }) {
            // Preserve any custom name/bio saved on the Bot record; only fill blanks from Persona/SOUL.md.
            if bots[idx].name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
               let name, !name.isEmpty {
                bots[idx].name = name
            }
            if bots[idx].bio.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                bots[idx].bio = bio
            }
        }
    }

    private func startWebSocket() {
        let currentURL = serverURL
        let currentBotId = activeBotId
        ws.connect(
            baseURL: currentURL,
            botId: currentBotId,
            onEvent: { [weak self] event in
                Task { @MainActor in
                    self?.handleStreamEvent(event)
                }
            },
            onDisconnect: { [weak self] in
                Task { @MainActor in
                    guard let self else { return }
                    if self.connectionState.isConnected {
                        self.scheduleReconnect()
                    }
                }
            }
        )
    }

    private func scheduleReconnect() {
        reconnectTask?.cancel()
        reconnectAttempt = min(reconnectAttempt + 1, 5)
        let delaySeconds = min(30.0, 3.0 * pow(2.0, Double(max(0, reconnectAttempt - 1))))
        reconnectTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(delaySeconds * 1_000_000_000))
            guard !Task.isCancelled else { return }
            await self?.bootstrapAndConnect()
        }
    }

    private func handleStreamEvent(_ event: RuntimeStreamEvent) {
        switch event {
        case .toolStarted(let sid, let mid, let cid, let toolName, let summary):
            ensureStreamingPlaceholder(sessionId: sid, messageId: mid)
            var items = liveActivitiesByMessage[mid] ?? []
            if let idx = items.firstIndex(where: { $0.callId == cid }) {
                items[idx].summary = summary
                items[idx].status = "running"
            } else {
                items.append(LiveToolActivityItem(
                    callId: cid,
                    toolName: toolName,
                    summary: summary,
                    status: "running",
                    detail: nil,
                    approval: nil
                ))
            }
            liveActivitiesByMessage[mid] = items
        case .toolCompleted(let sid, let mid, let cid, let toolName, let status, let detail, let approval):
            ensureStreamingPlaceholder(sessionId: sid, messageId: mid)
            var items = liveActivitiesByMessage[mid] ?? []
            if let idx = items.firstIndex(where: { $0.callId == cid }) {
                items[idx].status = status
                if let detail, !detail.isEmpty { items[idx].detail = detail }
                if let approval { items[idx].approval = approval }
            } else {
                items.append(LiveToolActivityItem(
                    callId: cid,
                    toolName: toolName,
                    summary: ToolDisplayHelper.friendlyTitle(for: toolName),
                    status: status,
                    detail: detail,
                    approval: approval
                ))
            }
            liveActivitiesByMessage[mid] = items
            if let approval {
                var liveApps = liveApprovalsByMessage[mid] ?? []
                if let idx = liveApps.firstIndex(where: { $0.id == approval.id }) {
                    liveApps[idx] = approval
                } else {
                    liveApps.append(approval)
                }
                liveApprovalsByMessage[mid] = liveApps
                if let idx = approvals.firstIndex(where: { $0.id == approval.id }) {
                    approvals[idx] = approval
                } else {
                    approvals.insert(approval, at: 0)
                }
            }
        case .fastPathRouted:
            Task {
                if let fp = try? await api.getFastPathStatus(baseURL: serverURL) {
                    self.fastPathStats = fp
                }
            }
        case .messageCreated(let sid, let msg):
            upsertMessage(sessionId: sid, message: msg)
            if msg.role == "assistant" && msg.status == "streaming" {
                if sid == mainSession?.id { isSendingMain = true }
                if sid == activeSideChat?.sessionId { isSendingSide = true }
            }
        case .messageDelta(let sid, let mid, let delta):
            appendDelta(sessionId: sid, messageId: mid, delta: delta)
        case .messageReasoningDelta(let sid, let mid, let delta):
            ensureStreamingPlaceholder(sessionId: sid, messageId: mid)
            liveReasoningByMessage[mid, default: ""] += delta
            if sid == mainSession?.id { isSendingMain = true }
            if sid == activeSideChat?.sessionId { isSendingSide = true }
        case .turnSteered(let sid, let msg):
            upsertMessage(sessionId: sid, message: msg)
            pendingSteerCountBySession[sid, default: 0] += 1
        case .turnSteerApplied(let sid, _, let steerIds):
            let current = pendingSteerCountBySession[sid] ?? 0
            pendingSteerCountBySession[sid] = max(0, current - max(1, steerIds.count))
        case .messageCompleted(let sid, let msg), .messageInterrupted(let sid, let msg):
            upsertMessage(sessionId: sid, message: msg)
            liveActivitiesByMessage.removeValue(forKey: msg.id)
            liveReasoningByMessage.removeValue(forKey: msg.id)
            liveApprovalsByMessage.removeValue(forKey: msg.id)
            pendingSteerCountBySession[sid] = 0
            if sid == mainSession?.id { isSendingMain = false }
            if sid == activeSideChat?.sessionId { isSendingSide = false }
        case .messageError(let sid, let msg, _):
            upsertMessage(sessionId: sid, message: msg)
            liveActivitiesByMessage.removeValue(forKey: msg.id)
            liveReasoningByMessage.removeValue(forKey: msg.id)
            liveApprovalsByMessage.removeValue(forKey: msg.id)
            pendingSteerCountBySession[sid] = 0
            if sid == mainSession?.id { isSendingMain = false }
            if sid == activeSideChat?.sessionId { isSendingSide = false }
            let viewingSession = (sid == mainSession?.id && !isHubOpen) || (sid == activeSideChat?.sessionId && isSideChatOpen)
            if !viewingSession {
                showToast(language == .zh ? "系统报错：请求未能完成" : "System error: request failed")
            }
        case .botUpdated(let bot):
            if bot.status == "archived" {
                bots.removeAll { $0.id == bot.id }
                if activeBotId == bot.id {
                    Task { await switchBot(to: "primary") }
                }
            } else if let idx = bots.firstIndex(where: { $0.id == bot.id }) {
                bots[idx] = bot
            } else {
                bots.append(bot)
            }
        case .sideChatUpdated(let sc):
            guard sc.parentSessionId == mainSession?.id || sideChats.contains(where: { $0.sessionId == sc.sessionId }) else { return }
            if let idx = sideChats.firstIndex(where: { $0.sessionId == sc.sessionId }) {
                sideChats[idx] = sc
            } else {
                sideChats.insert(sc, at: 0)
            }
        case .spaceUpdated(let sp):
            guard (sp.botId ?? activeBotId) == activeBotId else {
                Task { await refreshBotsList() }
                return
            }
            if let idx = spaces.firstIndex(where: { $0.id == sp.id }) {
                spaces[idx] = sp
            } else {
                spaces.insert(sp, at: 0)
            }
        case .momentUpdated(let m):
            guard (m.botId ?? activeBotId) == activeBotId else { return }
            if let idx = moments.firstIndex(where: { $0.id == m.id }) {
                moments[idx] = m
            } else {
                moments.insert(m, at: 0)
            }
        case .identityUpdated(_, let eventBotId):
            guard (eventBotId ?? activeBotId) == activeBotId else { return }
            let targetBotId = activeBotId
            Task {
                if let docs = try? await api.listIdentity(baseURL: serverURL, botId: targetBotId), self.activeBotId == targetBotId {
                    self.identityDocs = docs
                }
            }
        case .inboxUpdated(_, let eventBotId):
            let targetBotId = activeBotId
            Task {
                if (eventBotId ?? targetBotId) == targetBotId,
                   let list = try? await api.listInbox(baseURL: serverURL, botId: targetBotId),
                   self.activeBotId == targetBotId {
                    self.approvals = list
                }
                await refreshBotsList()
            }
        case .workUpdated:
            let targetBotId = activeBotId
            Task {
                if let deliveries = try? await api.listSandboxDeliveries(baseURL: serverURL, status: "pending", botId: targetBotId),
                   self.activeBotId == targetBotId {
                    self.sandboxDeliveries = deliveries
                }
            }
        case .wakeCompleted(let eventBotId):
            let targetBotId = activeBotId
            guard (eventBotId ?? targetBotId) == targetBotId else { return }
            Task {
                if let list = try? await api.listMoments(baseURL: serverURL, botId: targetBotId),
                   self.activeBotId == targetBotId {
                    self.moments = list
                }
            }
        case .personaUpdated, .systemStatus:
            let targetBotId = activeBotId
            Task {
                if let st = try? await api.getStatus(baseURL: serverURL, botId: targetBotId),
                   self.activeBotId == targetBotId {
                    self.status = st
                    self.backgroundPaused = st.pauseAllBackground ?? self.backgroundPaused
                    if let model = st.provider?.model, !model.isEmpty {
                        self.primaryModelName = model
                    }
                }
            }
        }
    }

    private func ensureStreamingPlaceholder(sessionId: String, messageId: String) {
        if sessionId == mainSession?.id {
            if !mainMessages.contains(where: { $0.id == messageId }) {
                mainMessages.append(MessageDTO(
                    id: messageId,
                    sessionId: sessionId,
                    role: "assistant",
                    content: "",
                    status: "streaming",
                    dataClass: "personal",
                    metadata: nil,
                    createdAt: ISO8601DateFormatter().string(from: Date()),
                    updatedAt: nil
                ))
            }
        } else if isTrackedSideSession(sessionId) {
            var arr = sideMessagesBySession[sessionId] ?? []
            if !arr.contains(where: { $0.id == messageId }) {
                arr.append(MessageDTO(
                    id: messageId,
                    sessionId: sessionId,
                    role: "assistant",
                    content: "",
                    status: "streaming",
                    dataClass: "personal",
                    metadata: nil,
                    createdAt: ISO8601DateFormatter().string(from: Date()),
                    updatedAt: nil
                ))
                sideMessagesBySession[sessionId] = arr
            }
        }
    }

    // MARK: - Live Trace, Reasoning Summary & Inline Approval View Models

    public func effectiveReasoningSummary(for message: MessageDTO) -> (text: String, isLive: Bool) {
        if let live = liveReasoningByMessage[message.id]?.trimmingCharacters(in: .whitespacesAndNewlines), !live.isEmpty {
            return (live, message.status == "streaming")
        }
        if let saved = message.reasoningSummary, !saved.isEmpty {
            return (saved, false)
        }
        return ("", false)
    }

    private func applyModelSettings(_ models: ModelSettingsInnerDTO, fallbackStatus: StatusResponseDTO? = nil) {
        self.modelSlots = models.slots ?? [:]
        if let comp = models.slots?["companion"] {
            self.primaryModelName = comp.model ?? comp.name ?? (fallbackStatus?.provider?.model ?? "local")
            self.companionReasoningEffort = comp.reasoningEffort ?? "off"
        } else if let st = fallbackStatus {
            self.primaryModelName = st.provider?.model ?? st.provider?.name ?? "mock"
        }
        if let worker = models.slots?["worker"] {
            self.workerReasoningEffort = worker.reasoningEffort ?? "off"
        }
    }

    private func applyActiveTurnSnapshot(sessionId: String, active: Bool?, snapshot: ActiveTurnSnapshotDTO?) {
        let isRunning = (active == true) || (snapshot != nil)
        if sessionId == mainSession?.id {
            isSendingMain = isRunning
        }
        if sessionId == activeSideChat?.sessionId {
            isSendingSide = isRunning
        }
        guard let snapshot else {
            if !isRunning {
                pendingSteerCountBySession[sessionId] = 0
            }
            return
        }
        ensureStreamingPlaceholder(sessionId: sessionId, messageId: snapshot.messageId)
        if !snapshot.tools.isEmpty {
            liveActivitiesByMessage[snapshot.messageId] = snapshot.tools.map { tool in
                LiveToolActivityItem(
                    callId: tool.callId,
                    toolName: tool.toolName,
                    summary: tool.summary,
                    status: tool.status,
                    detail: tool.detail,
                    approval: tool.approval
                )
            }
            let toolApprovals = snapshot.tools.compactMap(\.approval)
            if !toolApprovals.isEmpty {
                liveApprovalsByMessage[snapshot.messageId] = toolApprovals
            }
        }
        if let rs = snapshot.reasoningSummary, !rs.isEmpty {
            liveReasoningByMessage[snapshot.messageId] = rs
        }
        pendingSteerCountBySession[sessionId] = snapshot.pendingSteerCount ?? 0
    }

    public func effectiveTraceSteps(for message: MessageDTO) -> (steps: [TraceStepItem], isLive: Bool) {
        if let live = liveActivitiesByMessage[message.id], !live.isEmpty {
            let runningItems = live.filter { $0.stepStatus == .running }
            let awaitingCount = live.filter { $0.stepStatus == .awaitingApproval }.count
            let failedCount = live.filter { $0.stepStatus == .failed }.count
            let isLive = !runningItems.isEmpty || message.status == "streaming"

            let summaryTitle: String
            let summarySub: String
            let summaryStatus: TraceStepStatus
            if let active = runningItems.last {
                summaryTitle = active.summary
                summarySub = language == .zh
                    ? "正在执行第 \(live.count) 步 · 同步回传进展"
                    : "Running step \(live.count) live"
                summaryStatus = .running
            } else if awaitingCount > 0 {
                summaryTitle = language == .zh
                    ? "已执行 \(live.count) 步 · 等待你的授权"
                    : "\(live.count) steps · awaiting approval"
                summarySub = language == .zh ? "请在下方提权卡片确认后继续" : "Approve inline below to continue"
                summaryStatus = .awaitingApproval
            } else if failedCount > 0 {
                summaryTitle = language == .zh
                    ? "已执行 \(live.count) 步 · \(failedCount) 项异常"
                    : "\(live.count) steps · \(failedCount) failed"
                summarySub = language == .zh ? "正在整理回复…" : "Composing reply…"
                summaryStatus = .failed
            } else {
                summaryTitle = language == .zh
                    ? "已完成 \(live.count) 步工具调用"
                    : "Completed \(live.count) tool steps"
                summarySub = isLive
                    ? (language == .zh ? "正在结合结果生成回复…" : "Synthesizing reply…")
                    : (language == .zh ? "\(live.count) 项核查已完成" : "\(live.count) steps completed")
                summaryStatus = isLive ? .running : .completed
            }

            var steps: [TraceStepItem] = [
                TraceStepItem(
                    id: "\(message.id)-live-summary",
                    title: summaryTitle,
                    subtitle: summarySub,
                    meta: "\(live.count) 步",
                    isSummary: true,
                    status: summaryStatus
                )
            ]
            for item in live {
                steps.append(TraceStepItem(
                    id: "\(message.id)-live-\(item.callId)",
                    title: item.summary,
                    subtitle: item.detail ?? ToolDisplayHelper.friendlyTitle(for: item.toolName),
                    meta: TraceStepStatus.shortLabel(item.status),
                    isSummary: false,
                    status: item.stepStatus
                ))
            }
            return (steps, isLive)
        }
        return (message.traceSteps, false)
    }

    public func inlineApprovals(for message: MessageDTO) -> [ApprovalDTO] {
        var merged: [ApprovalDTO] = []
        var seen: Set<String> = []
        for candidate in (message.inlineApprovals + (liveApprovalsByMessage[message.id] ?? [])) {
            guard !seen.contains(candidate.id) else { continue }
            seen.insert(candidate.id)
            var resolved = candidate
            if let liveMatch = approvals.first(where: { $0.id == candidate.id }) {
                resolved.status = liveMatch.status
            } else if let localStatus = resolvedApprovalStatusById[candidate.id] {
                resolved.status = localStatus
            } else if resolved.status == "pending" && !approvals.contains(where: { $0.id == candidate.id }) && connectionState.isConnected {
                // Pending list only contains currently pending items; if a historical message had an approval that's no longer pending, mark resolved.
                if message.status != "streaming" && liveApprovalsByMessage[message.id] == nil {
                    resolved.status = "resolved"
                }
            }
            merged.append(resolved)
        }
        return merged
    }

    public func unanchoredPendingApprovals(in messages: [MessageDTO]) -> [ApprovalDTO] {
        var anchoredIds: Set<String> = []
        for msg in messages {
            for app in msg.inlineApprovals { anchoredIds.insert(app.id) }
            for app in (liveApprovalsByMessage[msg.id] ?? []) { anchoredIds.insert(app.id) }
        }
        return approvals.filter { $0.status == "pending" && !anchoredIds.contains($0.id) }
    }

    private func isTrackedSideSession(_ sessionId: String) -> Bool {
        sessionId == activeSideChatId || sideChats.contains(where: { $0.sessionId == sessionId })
    }

    private func upsertMessage(sessionId: String, message: MessageDTO) {
        if sessionId == mainSession?.id {
            if let idx = mainMessages.firstIndex(where: { $0.id == message.id }) {
                mainMessages[idx] = message
            } else {
                mainMessages.append(message)
            }
        } else if isTrackedSideSession(sessionId) {
            var arr = sideMessagesBySession[sessionId] ?? []
            if let idx = arr.firstIndex(where: { $0.id == message.id }) {
                arr[idx] = message
            } else {
                arr.append(message)
            }
            sideMessagesBySession[sessionId] = arr
        }
    }

    private func appendDelta(sessionId: String, messageId: String, delta: String) {
        if sessionId == mainSession?.id {
            if let idx = mainMessages.firstIndex(where: { $0.id == messageId }) {
                mainMessages[idx].content += delta
            } else {
                mainMessages.append(MessageDTO(
                    id: messageId,
                    sessionId: sessionId,
                    role: "assistant",
                    content: delta,
                    status: "streaming",
                    dataClass: "personal",
                    metadata: nil,
                    createdAt: ISO8601DateFormatter().string(from: Date()),
                    updatedAt: nil
                ))
            }
        } else if isTrackedSideSession(sessionId) {
            var arr = sideMessagesBySession[sessionId] ?? []
            if let idx = arr.firstIndex(where: { $0.id == messageId }) {
                arr[idx].content += delta
            } else {
                arr.append(MessageDTO(
                    id: messageId,
                    sessionId: sessionId,
                    role: "assistant",
                    content: delta,
                    status: "streaming",
                    dataClass: "personal",
                    metadata: nil,
                    createdAt: ISO8601DateFormatter().string(from: Date()),
                    updatedAt: nil
                ))
            }
            sideMessagesBySession[sessionId] = arr
        }
    }

    // MARK: - Actions: Dialogue, File Attachments & Side Chats

    public static func detectLocalHostPath(in raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }

        // 1. Single-quoted or double-quoted absolute macOS/Unix path (handles spaces & Unicode cleanly)
        let quotedPatterns = [
            #"'(\/(?:Users|Volumes|tmp|opt|Applications)\/[^'\r\n]+)'"#,
            #"\"(\/(?:Users|Volumes|tmp|opt|Applications)\/[^\"\r\n]+)\""#,
        ]
        for pattern in quotedPatterns {
            if let regex = try? NSRegularExpression(pattern: pattern),
               let match = regex.firstMatch(in: trimmed, range: NSRange(trimmed.startIndex..., in: trimmed)),
               match.numberOfRanges > 1,
               let range = Range(match.range(at: 1), in: trimmed) {
                let candidate = String(trimmed[range]).trimmingCharacters(in: .whitespacesAndNewlines)
                if candidate.count > 4 { return candidate }
            }
        }

        // 2. Unquoted absolute path (with optional backslash-escaped spaces from Finder/Terminal drag)
        let unquotedPattern = #"(\/(?:Users|Volumes|tmp|opt)\/(?:\\ |[^\s'\"<>|])+)"#
        if let regex = try? NSRegularExpression(pattern: unquotedPattern),
           let match = regex.firstMatch(in: trimmed, range: NSRange(trimmed.startIndex..., in: trimmed)),
           match.numberOfRanges > 1,
           let range = Range(match.range(at: 1), in: trimmed) {
            let candidate = String(trimmed[range])
                .replacingOccurrences(of: "\\ ", with: " ")
                .trimmingCharacters(in: CharacterSet(charactersIn: ".,;:)）】」"))
            if candidate.count > 4 { return candidate }
        }
        return nil
    }

    public func importFileURL(_ url: URL, forSideChat: Bool = false) async {
        isImportingFile = true
        defer { isImportingFile = false }
        let didAccess = url.startAccessingSecurityScopedResource()
        defer { if didAccess { url.stopAccessingSecurityScopedResource() } }

        do {
            let data = try Data(contentsOf: url)
            let ext = url.pathExtension.lowercased()
            let imageExts: Set<String> = ["png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "tiff", "tif", "bmp"]
            if NativeImageCodec.isSupportedWireImage(data) || imageExts.contains(ext) {
                await importImageDataInternal(data, filename: url.lastPathComponent, forSideChat: forSideChat, source: "file_importer")
                return
            }
            if data.count > 512_000 {
                showToast(language == .zh ? "文本文件超过 512 KB 上限，请先裁剪或授权所在目录" : "File exceeds 512 KB text limit")
                return
            }
            guard let text = String(data: data, encoding: .utf8), !text.contains("\0") else {
                showToast(language == .zh ? "支持图片或 UTF-8 文本/Markdown/代码文件" : "Supports images or UTF-8 text/Markdown/code files")
                return
            }
            let imported = try await api.importUpload(baseURL: serverURL, filename: url.lastPathComponent, content: text, botId: activeBotId)
            appendPendingAttachment(imported, forSideChat: forSideChat)
            telemetry.track(
                "attachment.file_upload",
                category: "funnel",
                surface: forSideChat ? "side_chat" : "dialogue",
                target: "file_importer",
                properties: ["sizeBytes": .number(Double(imported.sizeBytes))]
            )
            showToast(language == .zh ? "已附带「\(imported.basename)」" : "Attached “\(imported.basename)”")
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func importImageData(_ data: Data, filename: String, forSideChat: Bool = false, source: String = "image_picker") async {
        isImportingFile = true
        defer { isImportingFile = false }
        await importImageDataInternal(data, filename: filename, forSideChat: forSideChat, source: source)
    }

    private func importImageDataInternal(_ data: Data, filename: String, forSideChat: Bool, source: String) async {
        guard let normalized = NativeImageCodec.normalizeForUpload(data, filename: filename) else {
            showToast(language == .zh ? "图片格式不受支持或超过 8 MB 限制" : "Unsupported image or exceeds 8 MB limit")
            return
        }
        do {
            let uploaded = try await api.importImage(
                baseURL: serverURL,
                filename: normalized.filename,
                dataBase64: normalized.data.base64EncodedString(),
                botId: activeBotId
            )
            WorkspaceImageCache.shared.store(data: normalized.data, baseURL: serverURL, workspacePath: uploaded.workspacePath)
            appendPendingImage(uploaded, forSideChat: forSideChat)
            telemetry.track(
                "attachment.image_upload",
                category: "funnel",
                surface: forSideChat ? "side_chat" : "dialogue",
                target: source,
                properties: ["sizeBytes": .number(Double(uploaded.sizeBytes))]
            )
            showToast(language == .zh ? "已附带图片「\(uploaded.basename)」" : "Attached image “\(uploaded.basename)”")
        } catch {
            showToast(error.localizedDescription)
        }
    }

    @discardableResult
    public func pasteClipboardImage(forSideChat: Bool = false) async -> Bool {
        guard let pasted = NativeClipboard.readImageData() else {
            showToast(language == .zh ? "剪贴板中暂无图片，可先截图或拖入图片文件" : "No image on clipboard")
            return false
        }
        await importImageData(pasted.data, filename: pasted.filename, forSideChat: forSideChat, source: "clipboard_image")
        return true
    }

    private func appendPendingImage(_ image: MessageImageAttachmentDTO, forSideChat: Bool) {
        if forSideChat {
            if !pendingSideImages.contains(where: { $0.workspacePath == image.workspacePath }) {
                pendingSideImages.append(image)
            }
        } else {
            if !pendingMainImages.contains(where: { $0.workspacePath == image.workspacePath }) {
                pendingMainImages.append(image)
            }
        }
    }

    public func removePendingImage(_ workspacePath: String, forSideChat: Bool = false) {
        if forSideChat {
            pendingSideImages.removeAll { $0.workspacePath == workspacePath }
        } else {
            pendingMainImages.removeAll { $0.workspacePath == workspacePath }
        }
    }

    public func importLocalPath(_ hostPath: String, forSideChat: Bool = false) async -> Bool {
        let cleaned = hostPath.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleaned.isEmpty else { return false }
        isImportingFile = true
        defer { isImportingFile = false }
        do {
            let imported = try await api.importLocalPath(baseURL: serverURL, hostPath: cleaned, botId: activeBotId)
            appendPendingAttachment(imported, forSideChat: forSideChat)
            telemetry.track(
                "attachment.local_path_import",
                category: "funnel",
                surface: forSideChat ? "side_chat" : "dialogue",
                target: "local_path_pill",
                properties: ["sizeBytes": .number(Double(imported.sizeBytes))]
            )
            showToast(language == .zh ? "已读取并附带「\(imported.basename)」" : "Imported “\(imported.basename)”")
            return true
        } catch {
            showToast(error.localizedDescription)
            return false
        }
    }

    private func appendPendingAttachment(_ file: ImportedWorkspaceFileDTO, forSideChat: Bool) {
        if forSideChat {
            if !pendingSideAttachments.contains(where: { $0.workspacePath == file.workspacePath }) {
                pendingSideAttachments.append(file)
            }
        } else {
            if !pendingMainAttachments.contains(where: { $0.workspacePath == file.workspacePath }) {
                pendingMainAttachments.append(file)
            }
        }
    }

    public func removePendingAttachment(_ workspacePath: String, forSideChat: Bool = false) {
        if forSideChat {
            pendingSideAttachments.removeAll { $0.workspacePath == workspacePath }
        } else {
            pendingMainAttachments.removeAll { $0.workspacePath == workspacePath }
        }
    }

    private func composeContentWithAttachments(_ rawText: String, attachments: [ImportedWorkspaceFileDTO]) -> String {
        let prompt = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !attachments.isEmpty else { return prompt }
        let lead = prompt.isEmpty
            ? (language == .zh ? "请阅读并结合我主动附带的文件回答。" : "Please read the attached file(s) and help me analyze them.")
            : prompt
        let blocks = attachments.map { file -> String in
            let body = file.fullIncluded ? (file.content ?? file.preview) : file.preview
            let note = file.fullIncluded
                ? "（完整文本已随消息提供）"
                : "（仅展示前段预览；如需完整阅读请使用 workspace_read 读取工作区路径）"
            return """
            [用户主动附带文件：\(file.basename)]
            工作区路径：\(file.workspacePath)
            大小：\(file.formattedSize) \(note)
            ---
            \(body)
            ---
            """
        }
        return ([lead] + blocks).joined(separator: "\n\n")
    }

    public func sendMainMessage(_ raw: String) async {
        if isSendingMain {
            await steerMainMessage(raw)
            return
        }
        let attachments = pendingMainAttachments
        let images = pendingMainImages
        let text = composeContentWithAttachments(raw, attachments: attachments)
        guard !text.isEmpty || !images.isEmpty else { return }
        guard let sessionId = mainSession?.id else {
            showToast(language == .zh ? "未连接到本地服务，请先启动后端或在主页设置地址" : "Not connected to local server")
            return
        }
        pendingMainAttachments = []
        pendingMainImages = []
        telemetry.track(
            "dialogue.send_click",
            category: "ui_click",
            surface: "dialogue",
            target: "main_composer_send",
            sessionId: sessionId,
            properties: [
                "charBucket": .string(charLengthBucket(text.count)),
                "attachmentCount": .number(Double(attachments.count)),
                "imageCount": .number(Double(images.count)),
            ]
        )
        isSendingMain = true
        do {
            let res = try await api.sendMessage(baseURL: serverURL, sessionId: sessionId, content: text, images: images, botId: activeBotId)
            if let userMsg = res.userMessage {
                upsertMessage(sessionId: sessionId, message: userMsg)
            }
        } catch {
            pendingMainAttachments = attachments
            pendingMainImages = images
            isSendingMain = false
            appendLocalSystemError(sessionId: sessionId, detail: error.localizedDescription)
        }
    }

    public func steerMainMessage(_ raw: String) async {
        let attachments = pendingMainAttachments
        let images = pendingMainImages
        let text = composeContentWithAttachments(raw, attachments: attachments)
        guard !text.isEmpty || !images.isEmpty else { return }
        guard let sessionId = mainSession?.id else { return }
        pendingMainAttachments = []
        pendingMainImages = []
        telemetry.track(
            "dialogue.steer_click",
            category: "funnel",
            surface: "dialogue",
            target: "main_composer_steer",
            sessionId: sessionId,
            properties: [
                "charBucket": .string(charLengthBucket(text.count)),
                "imageCount": .number(Double(images.count)),
            ]
        )
        do {
            let res = try await api.steerSession(baseURL: serverURL, sessionId: sessionId, content: text, images: images, botId: activeBotId)
            if let userMsg = res.userMessage {
                upsertMessage(sessionId: sessionId, message: userMsg)
            }
            if res.mode == "steered" {
                showToast(language == .zh ? "已插话排队，当前步骤完成后立即切入" : "Steer queued for next step")
            } else {
                isSendingMain = true
            }
        } catch {
            pendingMainAttachments = attachments
            pendingMainImages = images
            appendLocalSystemError(sessionId: sessionId, detail: error.localizedDescription)
        }
    }

    private func appendLocalSystemError(sessionId: String, detail: String) {
        let errMsg = MessageDTO(
            id: "sys_err_\(UUID().uuidString)",
            sessionId: sessionId,
            role: "system",
            content: detail,
            status: "error",
            dataClass: "personal",
            metadata: [
                "systemError": .bool(true),
                "errorCode": .string("CLIENT_ERROR"),
                "errorMessage": .string(detail),
            ],
            createdAt: ISO8601DateFormatter().string(from: Date()),
            updatedAt: nil
        )
        upsertMessage(sessionId: sessionId, message: errMsg)
    }

    public func abortMainStream() async {
        guard let sid = mainSession?.id else { return }
        telemetry.track("dialogue.abort_click", category: "funnel", surface: "dialogue", target: "composer_abort", sessionId: sid)
        try? await api.abortSession(baseURL: serverURL, sessionId: sid, botId: activeBotId)
        isSendingMain = false
        pendingSteerCountBySession[sid] = 0
    }

    public func abortSideStream() async {
        guard let sid = activeSideChat?.sessionId else { return }
        telemetry.track("side_chat.abort_click", category: "funnel", surface: "side_chat", target: "side_composer_abort", sessionId: sid)
        try? await api.abortSession(baseURL: serverURL, sessionId: sid, botId: activeBotId)
        isSendingSide = false
        pendingSteerCountBySession[sid] = 0
    }

    public func openSideChat(id: String? = nil, source: String = "top_right_pill") {
        if let id { activeSideChatId = id }
        isSideChatOpen = true
        telemetry.track(
            "side_chat.open",
            category: "navigation",
            surface: "dialogue",
            target: source,
            sessionId: activeSideChat?.sessionId ?? mainSession?.id,
            properties: ["activeCount": .number(Double(activeSideChatCount))]
        )
        if let targetId = activeSideChat?.sessionId {
            Task { await loadSideChatMessages(sessionId: targetId) }
        }
    }

    public func selectSideChat(_ sessionId: String) {
        activeSideChatId = sessionId
        isDistillOpen = false
        telemetry.track("side_chat.tab_switch", category: "ui_click", surface: "side_chat", target: "side_tab", sessionId: sessionId)
        Task { await loadSideChatMessages(sessionId: sessionId) }
    }

    public func loadSideChatMessages(sessionId: String) async {
        do {
            let res = try await api.getSessionMessages(baseURL: serverURL, sessionId: sessionId, botId: activeBotId)
            sideMessagesBySession[sessionId] = res.messages
            applyActiveTurnSnapshot(sessionId: sessionId, active: res.active, snapshot: res.activeTurn)
        } catch {
            // keep existing cached messages
        }
    }

    public func createSideChat(topic rawTopic: String, anchorMessageId: String?, spaceId: String? = nil) async {
        let topic = rawTopic.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !topic.isEmpty else { return }
        do {
            let sc = try await api.createSideChat(
                baseURL: serverURL,
                parentSessionId: mainSession?.id,
                topic: topic,
                anchorMessageId: anchorMessageId,
                spaceId: spaceId,
                botId: activeBotId
            )
            if !sideChats.contains(where: { $0.sessionId == sc.sessionId }) {
                sideChats.insert(sc, at: 0)
            }
            activeSideChatId = sc.sessionId
            isHubOpen = false
            isSideChatOpen = true
            isDistillOpen = false
            telemetry.track(
                "side_chat.create_submit",
                category: "funnel",
                surface: "modal",
                target: "new_side_confirm",
                sessionId: sc.sessionId,
                properties: ["hasAnchor": .bool(anchorMessageId != nil)]
            )
            await loadSideChatMessages(sessionId: sc.sessionId)
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func sendSideMessage(_ raw: String) async {
        if isSendingSide {
            await steerSideMessage(raw)
            return
        }
        let attachments = pendingSideAttachments
        let images = pendingSideImages
        let text = composeContentWithAttachments(raw, attachments: attachments)
        guard (!text.isEmpty || !images.isEmpty), let sid = activeSideChat?.sessionId else { return }
        pendingSideAttachments = []
        pendingSideImages = []
        telemetry.track(
            "side_chat.send_click",
            category: "ui_click",
            surface: "side_chat",
            target: "side_composer_send",
            sessionId: sid,
            properties: [
                "charBucket": .string(charLengthBucket(text.count)),
                "attachmentCount": .number(Double(attachments.count)),
                "imageCount": .number(Double(images.count)),
            ]
        )
        isSendingSide = true
        do {
            let res = try await api.sendMessage(baseURL: serverURL, sessionId: sid, content: text, images: images, botId: activeBotId)
            if let userMsg = res.userMessage {
                upsertMessage(sessionId: sid, message: userMsg)
            }
        } catch {
            pendingSideAttachments = attachments
            pendingSideImages = images
            isSendingSide = false
            appendLocalSystemError(sessionId: sid, detail: error.localizedDescription)
        }
    }

    public func steerSideMessage(_ raw: String) async {
        let attachments = pendingSideAttachments
        let images = pendingSideImages
        let text = composeContentWithAttachments(raw, attachments: attachments)
        guard (!text.isEmpty || !images.isEmpty), let sid = activeSideChat?.sessionId else { return }
        pendingSideAttachments = []
        pendingSideImages = []
        do {
            let res = try await api.steerSession(baseURL: serverURL, sessionId: sid, content: text, images: images, botId: activeBotId)
            if let userMsg = res.userMessage {
                upsertMessage(sessionId: sid, message: userMsg)
            }
            if res.mode == "steered" {
                showToast(language == .zh ? "旁聊插话已排队" : "Side steer queued")
            } else {
                isSendingSide = true
            }
        } catch {
            pendingSideAttachments = attachments
            pendingSideImages = images
            appendLocalSystemError(sessionId: sid, detail: error.localizedDescription)
        }
    }

    public func distillActiveSideChat(summary rawSummary: String, toMemory: Bool) async {
        let summary = rawSummary.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let sid = activeSideChat?.sessionId else { return }
        do {
            let updated = try await api.distillSideChat(baseURL: serverURL, sessionId: sid, summary: summary, toMemory: toMemory, botId: activeBotId)
            if let idx = sideChats.firstIndex(where: { $0.sessionId == updated.sessionId }) {
                sideChats[idx] = updated
            }
            isDistillOpen = false
            telemetry.track(
                "side_chat.distill_submit",
                category: "funnel",
                surface: "side_chat",
                target: "distill_confirm",
                sessionId: sid,
                properties: ["toMemory": .bool(toMemory)]
            )
            if toMemory, let mems = try? await api.listMemories(baseURL: serverURL, botId: activeBotId) {
                memories = mems
            }
            showToast(language == .zh ? "已将旁聊结论沉淀回主对话" : "Distilled back into main dialogue")
        } catch {
            showToast(error.localizedDescription)
        }
    }

    // MARK: - Actions: Hub (Spaces, Moments, Approvals, Profile, Settings)

    public func openHub(section: HubSection? = nil, source: String = "avatar_anchor") {
        if let section { hubSection = section }
        isHubOpen = true
        telemetry.track(
            "hub.open",
            category: "navigation",
            surface: "dialogue",
            target: source,
            properties: ["section": .string(hubSection.rawValue)]
        )
        Task { await refreshTelemetry() }
    }

    public func presentNewSideChat(anchorMessageId: String?, anchorQuote: String?, source: String = "composer_branch") {
        activeModal = .newSideChat(anchorMessageId: anchorMessageId, anchorQuote: anchorQuote)
        telemetry.track(
            "side_chat.create_open",
            category: "ui_click",
            surface: "dialogue",
            target: source,
            properties: ["hasAnchor": .bool(anchorMessageId != nil)]
        )
    }

    public func createSpace(title rawTitle: String, brief rawBrief: String) async {
        let title = rawTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty else { return }
        let brief = rawBrief.trimmingCharacters(in: .whitespacesAndNewlines)
        let fallback = language == .zh ? "由当前 Bot 隔离维护的项目简报与行动清单。" : "Project brief and checklist."
        do {
            let space = try await api.createSpace(baseURL: serverURL, title: title, briefMarkdown: brief.isEmpty ? fallback : brief, botId: activeBotId)
            if !spaces.contains(where: { $0.id == space.id }) {
                spaces.insert(space, at: 0)
            }
            telemetry.track(
                "space.create_submit",
                category: "funnel",
                surface: "hub_spaces",
                target: "new_space_confirm",
                properties: ["customBrief": .bool(!brief.isEmpty)]
            )
            showToast(language == .zh ? "已创建空间「\(title)」" : "Created space “\(title)”")
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func toggleSpaceChecklist(spaceId: String, itemId: String) async {
        guard let spIdx = spaces.firstIndex(where: { $0.id == spaceId }),
              let itemIdx = spaces[spIdx].checklist.firstIndex(where: { $0.id == itemId })
        else { return }
        spaces[spIdx].checklist[itemIdx].done.toggle()
        let nextDone = spaces[spIdx].checklist[itemIdx].done
        telemetry.track(
            "space.checklist_toggle",
            category: "ui_click",
            surface: "hub_spaces",
            target: "checklist_circle",
            properties: ["done": .bool(nextDone)]
        )
        let updatedList = spaces[spIdx].checklist
        do {
            let updated = try await api.updateSpaceChecklist(baseURL: serverURL, spaceId: spaceId, checklist: updatedList, botId: activeBotId)
            spaces[spIdx] = updated
        } catch {
            spaces[spIdx].checklist[itemIdx].done.toggle()
            showToast(error.localizedDescription)
        }
    }

    public func triggerQuietWake() async {
        telemetry.track("moment.wake_click", category: "ui_click", surface: "hub_moments", target: "trigger_wake")
        do {
            try await api.triggerWake(baseURL: serverURL, botId: activeBotId)
            if let list = try? await api.listMoments(baseURL: serverURL, botId: activeBotId) {
                moments = list
            }
            showToast(language == .zh ? "已完成一次自主巡检，无新发现时保持静默" : "Quiet check complete")
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func reactToMoment(_ moment: MomentDTO, reaction: String) async {
        telemetry.track(
            "moment.react_click",
            category: "ui_click",
            surface: "hub_moments",
            target: reaction,
            properties: ["category": .string(moment.category)]
        )
        do {
            let updated = try await api.reactMoment(baseURL: serverURL, id: moment.id, reaction: reaction, botId: activeBotId)
            if let idx = moments.firstIndex(where: { $0.id == updated.id }) {
                moments[idx] = updated
            }
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func openMomentInSideChat(_ moment: MomentDTO) async {
        guard let parentId = mainSession?.id else { return }
        telemetry.track("moment.to_side_chat", category: "funnel", surface: "hub_moments", target: "moment_side_chat")
        do {
            let sc = try await api.momentToSideChat(baseURL: serverURL, id: moment.id, parentSessionId: parentId, botId: activeBotId)
            if !sideChats.contains(where: { $0.sessionId == sc.sessionId }) {
                sideChats.insert(sc, at: 0)
            }
            activeSideChatId = sc.sessionId
            isHubOpen = false
            isSideChatOpen = true
            await loadSideChatMessages(sessionId: sc.sessionId)
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func promoteMomentToSpace(_ moment: MomentDTO) async {
        telemetry.track("moment.to_space", category: "funnel", surface: "hub_moments", target: "moment_to_space")
        do {
            try await api.momentToSpace(baseURL: serverURL, id: moment.id, botId: activeBotId)
            if let list = try? await api.listSpaces(baseURL: serverURL, botId: activeBotId) {
                spaces = list
            }
            spacesSubTab = .spaces
            showToast(language == .zh ? "已转入项目空间" : "Moved into Spaces")
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func resolveApproval(
        _ approval: ApprovalDTO,
        approve: Bool,
        continueInChat: Bool = false,
        surface: String = "dialogue"
    ) async {
        guard !busyApprovalIds.contains(approval.id) else { return }
        busyApprovalIds.insert(approval.id)
        defer { busyApprovalIds.remove(approval.id) }

        let viewedDiff = diffViewedApprovalIds.contains(approval.id)
        telemetry.track(
            approve ? "approval.approve_click" : "approval.reject_click",
            category: "funnel",
            surface: surface,
            target: approve ? (continueInChat ? "approve_and_continue_btn" : "approve_btn") : "reject_btn",
            sessionId: approval.sessionId,
            properties: [
                "kind": .string(approval.kind),
                "viewedDiff": .bool(viewedDiff),
                "isIdentity": .bool(approval.isIdentityProposal),
                "continueInChat": .bool(continueInChat),
            ]
        )
        do {
            let res = try await api.resolveApproval(
                baseURL: serverURL,
                approval: approval,
                approve: approve,
                continueInChat: continueInChat,
                botId: activeBotId
            )
            let nextStatus = approve ? "approved" : "rejected"
            resolvedApprovalStatusById[approval.id] = nextStatus
            if let idx = approvals.firstIndex(where: { $0.id == approval.id }) {
                approvals[idx].status = nextStatus
            }
            if let continuedSid = res?.continuedSessionId {
                if continuedSid == mainSession?.id { isSendingMain = true }
                if continuedSid == activeSideChat?.sessionId { isSendingSide = true }
                showToast(language == .zh ? "已批准执行，正在继续回复…" : "Approved, continuing reply…")
            } else if let contErr = res?.continuationError, !contErr.isEmpty {
                showToast(contErr)
            } else {
                showToast(approve ? (language == .zh ? "已批准并生效" : "Approved") : (language == .zh ? "已拒绝并归档" : "Rejected"))
            }
        } catch {
            showToast(error.localizedDescription)
        }
    }

    // MARK: - Actions: Authorized Knowledge Dirs, Harness & Sandbox Diff Gate

    public func addKnowledgeDir(_ rawPath: String) async -> Bool {
        let cleaned = rawPath.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleaned.isEmpty else { return false }
        var next = readOnlyKnowledgeDirs
        if !next.contains(cleaned) {
            next.append(cleaned)
        }
        return await patchAutonomy(["readOnlyKnowledgeDirs": next], successToast: language == .zh ? "已添加授权只读目录" : "Added read-only directory")
    }

    public func removeKnowledgeDir(_ dir: String) async {
        let next = readOnlyKnowledgeDirs.filter { $0 != dir }
        _ = await patchAutonomy(["readOnlyKnowledgeDirs": next], successToast: language == .zh ? "已移除只读目录授权" : "Removed directory")
    }

    public func toggleAllowReadBoundSpaces() async {
        _ = await patchAutonomy(["allowReadBoundSpaces": !allowReadBoundSpaces], successToast: nil)
    }

    public func setWorkerHarnessMode(_ mode: String) async {
        _ = await patchAutonomy(["workerHarnessMode": mode], successToast: nil)
    }

    public func toggleSandboxMeter() async {
        _ = await patchAutonomy(["sandboxMeterEnabled": !sandboxMeterEnabled], successToast: nil)
    }

    public func toggleCompanionToolSlimming() async {
        _ = await patchAutonomy(["companionToolSlimming": !companionToolSlimming], successToast: nil)
    }

    public func toggleLiveWorkMap() async {
        _ = await patchAutonomy(["liveWorkMapEnabled": !liveWorkMapEnabled], successToast: nil)
    }

    public func setReasoningEffort(_ effort: String, forSlot slot: String = "companion") async {
        let previous = slot == "worker" ? workerReasoningEffort : companionReasoningEffort
        if slot == "worker" {
            workerReasoningEffort = effort
        } else {
            companionReasoningEffort = effort
        }
        telemetry.track(
            "settings.reasoning_effort_change",
            category: "ui_click",
            surface: "hub_settings",
            target: "\(slot)_\(effort)"
        )
        let slotPatch: [String: Any] = [
            "slotReasoning": [
                slot: [
                    "reasoningEffort": effort,
                    "reasoningSummary": effort != "off",
                ] as [String: Any],
            ] as [String: Any],
        ]
        do {
            if let updated = try await api.updateModelSettings(baseURL: serverURL, patch: slotPatch) {
                applyModelSettings(updated, fallbackStatus: status)
            }
        } catch {
            if slot == "worker" {
                workerReasoningEffort = previous
            } else {
                companionReasoningEffort = previous
            }
            showToast(error.localizedDescription)
        }
    }

    public func saveModelSlotConfig(
        slot: String,
        protocolName: String,
        vendor: String?,
        model: String,
        baseUrl: String,
        secretName: String,
        apiKey: String,
        inheritCompanion: Bool
    ) async -> Bool {
        do {
            let trimmedKey = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
            if !inheritCompanion && protocolName != "mock" && !trimmedKey.isEmpty {
                try await api.saveModelSecret(baseURL: serverURL, key: secretName, value: trimmedKey)
            }

            let patch: [String: Any]
            if inheritCompanion && slot != "companion" {
                patch = [slot: NSNull()]
            } else {
                let existing = modelSlots[slot]
                var cfg: [String: Any] = [
                    "protocol": protocolName,
                    "model": model.trimmingCharacters(in: .whitespacesAndNewlines),
                    "secretName": secretName,
                ]
                let cleanURL = baseUrl.trimmingCharacters(in: .whitespacesAndNewlines)
                if !cleanURL.isEmpty {
                    cfg["baseUrl"] = cleanURL
                }
                if let vendor, !vendor.isEmpty, protocolName != "anthropic", protocolName != "mock" {
                    cfg["vendor"] = vendor
                }
                if let effort = existing?.reasoningEffort {
                    cfg["reasoningEffort"] = effort
                }
                if let summary = existing?.reasoningSummary {
                    cfg["reasoningSummary"] = summary
                }
                if let scope = existing?.channelDataScope {
                    cfg["channelDataScope"] = scope
                }
                if let allowCross = existing?.allowCrossProviderRestricted {
                    cfg["allowCrossProviderRestricted"] = allowCross
                }
                patch = [slot: cfg]
            }

            if let updated = try await api.updateModelSettings(baseURL: serverURL, patch: patch) {
                applyModelSettings(updated, fallbackStatus: status)
            }
            if let st = try? await api.getStatus(baseURL: serverURL, botId: activeBotId) {
                self.status = st
            }
            telemetry.track(
                "settings.model_slot_save",
                category: "funnel",
                surface: "hub_settings",
                target: slot,
                properties: [
                    "protocol": .string(protocolName),
                    "updatedSecret": .bool(!trimmedKey.isEmpty),
                    "inherited": .bool(inheritCompanion && slot != "companion"),
                ]
            )
            showToast(language == .zh ? "模型与凭证配置已生效" : "Model & credentials saved")
            return true
        } catch {
            showToast(error.localizedDescription)
            return false
        }
    }

    public func clearModelSecret(key: String) async {
        do {
            try await api.deleteModelSecret(baseURL: serverURL, key: key)
            if let updated = try? await api.getModelSettings(baseURL: serverURL) {
                applyModelSettings(updated, fallbackStatus: status)
            }
            showToast(language == .zh ? "已清除钥匙串凭证 \(key)" : "Cleared secret \(key)")
        } catch {
            showToast(error.localizedDescription)
        }
    }

    private func patchAutonomy(_ patch: [String: Any], successToast: String?) async -> Bool {
        do {
            if let updated = try await api.updateAutonomySettings(baseURL: serverURL, patch: patch) {
                self.autonomySettings = updated
                self.autonomyPreset = updated.preset
            }
            if let successToast {
                showToast(successToast)
            }
            return true
        } catch {
            showToast(error.localizedDescription)
            return false
        }
    }

    public func applySandboxDelivery(_ delivery: SandboxDeliveryDTO) async {
        do {
            let updated = try await api.applySandboxDelivery(baseURL: serverURL, id: delivery.id, botId: activeBotId)
            if let idx = sandboxDeliveries.firstIndex(where: { $0.id == updated.id }) {
                sandboxDeliveries[idx] = updated
            }
            showToast(language == .zh ? "已合并沙箱改动到主目录" : "Applied sandbox diff")
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func discardSandboxDelivery(_ delivery: SandboxDeliveryDTO) async {
        do {
            let updated = try await api.discardSandboxDelivery(baseURL: serverURL, id: delivery.id, botId: activeBotId)
            if let idx = sandboxDeliveries.firstIndex(where: { $0.id == updated.id }) {
                sandboxDeliveries[idx] = updated
            }
            showToast(language == .zh ? "已丢弃沙箱改动" : "Discarded sandbox diff")
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func saveIdentityDoc(docKey: String, content: String) async {
        telemetry.track(
            "identity.save_click",
            category: "ui_click",
            surface: "hub_profile",
            target: "save_md",
            properties: ["docKey": .string(docKey), "charCount": .number(Double(content.count))]
        )
        do {
            try await api.updateIdentityDoc(baseURL: serverURL, docKey: docKey, content: content, botId: activeBotId)
            if let idx = identityDocs.firstIndex(where: { $0.docKey == docKey }) {
                identityDocs[idx].content = content
            }
            if docKey == "SOUL.md", activeBotId == "primary", let st = status {
                hydratePrimaryBotProfile(status: st, docs: identityDocs)
            }
            showToast(language == .zh ? "已保存 \(docKey)" : "Saved \(docKey)")
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func toggleSkill(_ skill: SkillDTO) async {
        let nextEnabled = !skill.isEnabled
        telemetry.track(
            "skill.toggle_click",
            category: "ui_click",
            surface: "hub_profile",
            target: skill.slug,
            properties: ["enabled": .bool(nextEnabled)]
        )
        do {
            try await api.setSkillStatus(baseURL: serverURL, slug: skill.slug, enabled: nextEnabled, botId: activeBotId)
            if let idx = skills.firstIndex(where: { $0.slug == skill.slug }) {
                skills[idx].status = nextEnabled ? "active" : "dormant"
            }
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func setAutonomyPreset(_ preset: String) async {
        guard preset != autonomyPreset else { return }
        let previous = autonomyPreset
        autonomyPreset = preset
        telemetry.track(
            "autonomy.preset_select",
            category: "ui_click",
            surface: "hub_settings",
            target: preset,
            properties: ["from": .string(previous), "to": .string(preset)]
        )
        do {
            if let updated = try await api.updateAutonomyPreset(baseURL: serverURL, preset: preset) {
                autonomySettings = updated
                autonomyPreset = updated.preset
            }
        } catch {
            autonomyPreset = previous
            showToast(error.localizedDescription)
        }
    }

    public func cycleAutonomyPreset() async {
        let order = ["guarded", "balanced", "research"]
        let previous = autonomyPreset
        let curIdx = order.firstIndex(of: autonomyPreset) ?? 1
        let next = order[(curIdx + 1) % order.count]
        autonomyPreset = next
        telemetry.track(
            "autonomy.cycle_click",
            category: "ui_click",
            surface: "hub_settings",
            target: "autonomy_pill",
            properties: ["from": .string(previous), "to": .string(next)]
        )
        do {
            if let updated = try await api.updateAutonomyPreset(baseURL: serverURL, preset: next) {
                autonomySettings = updated
                autonomyPreset = updated.preset
            }
        } catch {
            autonomyPreset = previous
            showToast(error.localizedDescription)
        }
    }

    public func toggleBackgroundPause() async {
        let next = !backgroundPaused
        backgroundPaused = next
        telemetry.track(
            "settings.bg_pause_toggle",
            category: "ui_click",
            surface: "hub_settings",
            target: "bg_pause_btn",
            properties: ["paused": .bool(next)]
        )
        do {
            try await api.setBackgroundPause(baseURL: serverURL, paused: next)
        } catch {
            backgroundPaused = !next
            showToast(error.localizedDescription)
        }
    }

    public func createBot(name: String, bio: String, colorKey: String) async {
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedName.isEmpty else { return }
        let trimmedBio = bio.trimmingCharacters(in: .whitespacesAndNewlines)
        telemetry.track(
            "hub.new_bot_submit",
            category: "funnel",
            surface: "modal",
            target: "new_bot_confirm",
            properties: ["colorKey": .string(colorKey)]
        )
        do {
            let res = try await api.createBot(baseURL: serverURL, name: trimmedName, bio: trimmedBio, colorKey: colorKey)
            if !bots.contains(where: { $0.id == res.bot.id }) {
                bots.append(res.bot)
            }
            await switchBot(to: res.bot.id)
            showToast(language == .zh ? "已创建独立隔离 Bot「\(res.bot.name)」" : "Created isolated bot “\(res.bot.name)”")
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func archiveBot(_ bot: BotSlot) async {
        guard !bot.isDefault && bot.id != "primary" else {
            showToast(language == .zh ? "默认主 Bot 不可归档" : "Default primary bot cannot be archived")
            return
        }
        do {
            _ = try await api.archiveBot(baseURL: serverURL, botId: bot.id)
            bots.removeAll { $0.id == bot.id }
            if activeBotId == bot.id {
                await switchBot(to: "primary")
            }
            showToast(language == .zh ? "已归档 Bot「\(bot.name)」" : "Archived “\(bot.name)”")
        } catch {
            showToast(error.localizedDescription)
        }
    }

    public func setApprovalLayer(_ layer: ApprovalLayer, for id: String, surface: String = "dialogue") {
        approvalLayers[id] = layer
        if layer == .diff {
            diffViewedApprovalIds.insert(id)
        }
        telemetry.track(
            "approval.layer_toggle",
            category: "ui_click",
            surface: surface,
            target: layer == .diff ? "diff_tab" : "summary_tab",
            properties: ["layer": .string(layer.rawValue)]
        )
    }

    private func charLengthBucket(_ count: Int) -> String {
        switch count {
        case ..<20: return "xs_1_19"
        case 20..<80: return "s_20_79"
        case 80..<240: return "m_80_239"
        default: return "l_240_plus"
        }
    }

    public func showToast(_ text: String) {
        toastTask?.cancel()
        withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) {
            toastMessage = text
        }
        toastTask = Task {
            try? await Task.sleep(nanoseconds: 2_600_000_000)
            guard !Task.isCancelled else { return }
            withAnimation(.easeOut(duration: 0.2)) {
                toastMessage = nil
            }
        }
    }

    public func toggleTelemetryEnabled() {
        objectWillChange.send()
        telemetry.isEnabled.toggle()
    }

    public func approvalLayer(for id: String) -> ApprovalLayer {
        approvalLayers[id] ?? .summary
    }
}

public enum ApprovalLayer: String, CaseIterable {
    case summary
    case diff
}

public enum AppLanguage: String, CaseIterable {
    case zh
    case en
}

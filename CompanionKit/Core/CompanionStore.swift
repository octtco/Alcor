import Foundation
import SwiftUI
#if os(macOS)
import AppKit
import UserNotifications
#elseif os(iOS)
import UIKit
#endif

public enum ConnectionState: Equatable {
    case connecting, connected, offline(String)
    public var isConnected: Bool { if case .connected = self { return true }; return false }
}

public enum HubSection: String, CaseIterable, Identifiable {
    case inbox, files, cognitive, settings
    public var id: String { rawValue }
}

public enum ActiveModal: Equatable, Identifiable {
    case newSideChat(anchorMessageId: String?, anchorQuote: String?)
    public var id: String { "newSideChat" }
}

public enum ApprovalLayer: String, CaseIterable { case summary, diff }
public enum AppLanguage: String, CaseIterable { case zh, en }

public struct QueuedFollowUpItem: Identifiable, Equatable, Sendable {
    public let id: String
    public var content: String
    public let createdAt: Date

    public init(id: String = UUID().uuidString, content: String, createdAt: Date = Date()) {
        self.id = id
        self.content = content
        self.createdAt = createdAt
    }
}

public enum SaveEditOutcome: Sendable {
    case saved
    case conflict(ConflictPayloadDTO)
    case failed(String)
}

public enum WorkingStateSaveResult: Equatable, Sendable {
    case saved
    case staleServer
    case failed(String)
}

/// Lightweight no-op shim keeping frozen iOS CompanionApp source-compatible after telemetry retirement.
@MainActor
public final class TelemetryTracker {
    public init() {}
    public func track(_ eventName: String, category: String = "ui_click", surface: String = "dialogue", target: String? = nil, sessionId: String? = nil, traceId: String? = nil, durationMs: Int? = nil, properties: [String: JSONValue] = [:]) {}
    public func flush() async {}
}

@MainActor
public final class CompanionStore: ObservableObject {
    // MARK: - Persistent Preferences
    @Published public var serverURL: String {
        didSet {
            let clean = serverURL.trimmingCharacters(in: .whitespacesAndNewlines)
            if !clean.isEmpty {
                ConnectionConfigStore.saveServerURL(clean)
            }
            if serverURL != oldValue {
                reminderDates.removeAll()
                conversationOptions.removeAll(); quotedText = nil; inspectorPath = nil; takeawayDrafts.removeAll()
                sideHistoryVisible = false; sideSearchTarget = nil; inspectorMemory = nil; inspectorTask = nil; waitingStyles.removeAll()
                resolvedApprovalStatusById = [:]; hasLoadedInbox = false
                browserSettingsSeq &+= 1
                browserStatus = nil; browserReadPolicy = nil; browserActPolicy = nil
                isUpdatingBrowserPolicy = false
                barkSettings = nil; routines = []; unseenWorkNoticeIds.removeAll()
                workspaceRoot = nil; workspaceFiles = []; searchResults = []
                cognitiveDocs = []; cognitiveConflicts = []; railPrefs = []; registeredObjects = []; syncStatus = nil
                executorSettings = nil; acpExecutorStatus = nil; acpStatuses = [:]; acpPresets = []; acpRoster = nil
                traceDegraded = false; traceHealth = nil; manifestBackups = []
                evolutionProposalsById.removeAll()
                evolutionProposals = []
                autoEvolutionSettings = nil
                isLoadingEvolutionProposals = false
                isSavingAutoEvolutionSettings = false
                busyEvolutionProposalIds.removeAll()
                evolutionRefreshSeq &+= 1
                hasLoadedEvolutionPanel = false
                nodesSnapshot = nil; contextOutlineBySession.removeAll(); workingStateBySession.removeAll()
                isLoadingContextBySession.removeAll(); isRefreshingAcpRoster = false; probingAcpAgentIds.removeAll()
                deviceUpdatedDebounceTask?.cancel(); deviceUpdatedDebounceTask = nil
                nodesRefreshSeq &+= 1; rosterRefreshSeq &+= 1
                isLoadingNodes = false
                queuedFollowUpsBySession.removeAll()
                ws.resetCursor()
                workspaceSeq &+= 1; searchSeq &+= 1; historySeq &+= 1
                isLoadingWorkspaceFiles = false; isSearchingMessages = false
            }
        }
    }
    @Published public var apiToken: String {
        didSet {
            let clean = apiToken.trimmingCharacters(in: .whitespacesAndNewlines)
            KeychainTokenStore.save(clean)
            api.setApiToken(clean)
            WorkspaceImageCache.shared.setApiToken(clean)
        }
    }
    @Published public var accent: ChromaticAccent { didSet { UserDefaults.standard.set(accent.rawValue, forKey: "pa.beta.accent") } }
    @Published public var language: AppLanguage { didSet { UserDefaults.standard.set(language.rawValue, forKey: "pa.beta.lang") } }

    // MARK: - Live Connection & Companion Identity
    @Published public var connectionState: ConnectionState = .connecting
    @Published public var status: StatusResponseDTO?
    @Published public var companionName: String = "Alcor"
    @Published public var companionBio: String = "诚实、克制、长期陪伴的个人助理"
    @Published public var isSendingMain = false
    @Published public var sendingSideSessionIds: Set<String> = []
    @Published public var toastMessage: String?
    public let telemetry = TelemetryTracker()

    // MARK: - Golden Core Runtime Data
    @Published public var mainSession: SessionDTO?
    @Published public var mainMessages: [MessageDTO] = []
    @Published public var mainHasMoreMessages = false
    @Published public var mainOldestMessageId: String?
    @Published public var isLoadingOlderMessages = false
    @Published public var highlightedMessageId: String?
    @Published public var scrollToMessageRequest: (id: String, nonce: Int)?
    @Published var reminderDates: [String: Date] = [:]
    @Published var conversationOptions: [String: [String: String]] = [:]
    @Published var sideSearchTarget: String?
    @Published var quotedText: String?
    @Published var inspectorPath: String?
    @Published var inspectorTask: SessionDTO?
    @Published var inspectorMemory: String?
    @Published var sideHistoryVisible = false
    @Published var takeawayDrafts: [String: String] = [:]
    @Published var pendingComposerRestore: String?
    @Published var showReminderPrompt = false
    private var previousInk: Int?
    private var waitingStyles: [String: Int] = [:]

    func inkStyle(for messageID: String) -> Int {
        if let current = waitingStyles[messageID] { return current }
        let next = previousInk.map { ($0 + Int.random(in: 1...2)) % 3 } ?? Int.random(in: 0...2)
        previousInk = next
        waitingStyles[messageID] = next
        return next
    }
    @Published public var isSearchOpen = false
    @Published public var searchResults: [MessageSearchHitDTO] = []
    @Published public var isSearchingMessages = false
    var historySeq = 0
    var searchSeq = 0

    @Published public var workspaceRoot: String?
    @Published public var workspaceFiles: [WorkspaceFileItemDTO] = []
    @Published public var isLoadingWorkspaceFiles = false
    @Published public var busyWorkspacePaths: Set<String> = []
    var workspaceSeq = 0
    var workspaceQuery: String?
    public var isLocalBackend: Bool {
        guard let host = URL(string: serverURL)?.host?.lowercased() else { return false }
        return ["localhost", "127.0.0.1", "::1", "[::1]"].contains(host)
    }

    @Published public var sideChats: [SideChatDTO] = []
    @Published public var activeSideChatId: String?
    @Published public var sideDraftTextBySession: [String: String] = [:]
    struct FailedSend {
        let prompt: String
        let content: String
        let images: [MessageImageAttachmentDTO]
        let filePaths: Set<String>
        let idempotencyKey: String
    }
    var failedSends: [String: FailedSend] = [:]
    @Published public var sideMessagesBySession: [String: [MessageDTO]] = [:]
    @Published public var approvals: [ApprovalDTO] = []
    @Published public var workSessions: [SessionDTO] = []
    @Published public var activeWorkDetail: WorkSessionDetailDTO?
    @Published public var presentedArtifact: WorkArtifactDTO?
    var openWorkSessionId: String?
    var workDetailSeq = 0
    var workListSeq = 0
    @Published public var workArtifacts: [WorkArtifactDTO] = []
    @Published public var identityDocs: [IdentityDocDTO] = []
    @Published public var selectedIdentityDocKey: String = "SOUL.md"
    @Published public var memories: [MemoryDTO] = []
    @Published public var memoryCorrections: [MemoryCorrectionDTO] = []
    // MARK: - Phase 1.5 1C Cognitive Vault, Learning Switch, Durable Rail Prefs & Sync Status
    @Published public var cognitiveDocs: [CognitiveDocDTO] = []
    @Published public var cognitiveConflicts: [CognitiveConflictDTO] = []
    @Published public var isLoadingCognitiveVault = false
    @Published public var autoLearningEnabled: Bool = true
    @Published public var learningOutboxPending: Int = 0
    @Published public var isSavingLearningSettings = false
    @Published public var railPrefs: [RailUserPrefDTO] = []
    @Published public var registeredObjects: [ObjectRegistryEntryDTO] = []
    @Published public var syncStatus: SyncStatusDTO?
    @Published public var executorSettings: ExternalExecutorSettingsDTO?
    @Published public var acpExecutorStatus: AcpAgentStatusDTO?
    @Published public var acpStatuses: [String: AcpAgentStatusDTO] = [:]
    @Published public var acpPresets: [AcpAgentPresetDTO] = []
    @Published public var acpRoster: AcpRosterSnapshotDTO?
    @Published public var isSavingExecutorSettings = false
    @Published public var isRefreshingAcpRoster = false
    @Published public var probingAcpAgentIds: Set<String> = []

    // MARK: - Observability, T6 Manifest Backups, Self-Evolution, Device Nodes & Context
    @Published public var traceDegraded: Bool = false
    @Published public var traceHealth: TraceHealthSnapshotDTO?
    @Published public var manifestBackups: [ManifestBackupSnapshotDTO] = []
    @Published public var evolutionProposalsById: [String: SelfEvolutionProposalDTO] = [:]
    @Published public var evolutionProposals: [SelfEvolutionProposalDTO] = []
    @Published public var autoEvolutionSettings: AutoEvolutionSettingsDTO?
    @Published public var isLoadingEvolutionProposals = false
    @Published public var isSavingAutoEvolutionSettings = false
    @Published public var busyEvolutionProposalIds: Set<String> = []
    @Published public var nodesSnapshot: NodesListResponseDTO?
    @Published public var isLoadingNodes = false
    @Published public var isMutatingNodes = false
    @Published public var contextOutlineBySession: [String: ContextOutlineSnapshotDTO] = [:]
    @Published public var workingStateBySession: [String: ContextWorkingStateDTO] = [:]
    @Published public var isLoadingContextBySession: Set<String> = []
    @Published public var isSavingWorkingState = false
    @Published public var queuedFollowUpsBySession: [String: [QueuedFollowUpItem]] = [:]
    @Published public var primaryModelName: String = "未连接"
    @Published public var modelSlots: [String: ModelSlotInfoDTO] = [:]
    @Published public var providerSecrets: [String: ProviderSecretStatusDTO] = [:]
    @Published public var companionReasoningEffort: String = "off"
    @Published public var workerReasoningEffort: String = "off"
    @Published public var researchDailyBudgetUsd: Double = 2.0
    @Published public var proactiveOutreachEnabled: Bool = false
    @Published public var proactiveDailyCap: Int = 2
    @Published public var webUtilityDistillationEnabled: Bool = false
    @Published public var isSavingModelPreferences: Bool = false
    @Published public var backgroundPaused: Bool = false
    @Published public var restorePaused: Bool = false
    @Published public var restorePausedReason: String?

    // MARK: - Notifications & Routines
    #if os(macOS)
    @Published public var macNotificationsEnabled = UserDefaults.standard.object(forKey: "pa.beta.macNotifications") as? Bool ?? true {
        didSet { UserDefaults.standard.set(macNotificationsEnabled, forKey: "pa.beta.macNotifications") }
    }
    @Published public var macNotifyApprovals = UserDefaults.standard.object(forKey: "mori.notifyApprovals") as? Bool ?? true {
        didSet { UserDefaults.standard.set(macNotifyApprovals, forKey: "mori.notifyApprovals") }
    }
    @Published public var macNotifyWorkEvents = UserDefaults.standard.object(forKey: "mori.notifyWorkEvents") as? Bool ?? true {
        didSet { UserDefaults.standard.set(macNotifyWorkEvents, forKey: "mori.notifyWorkEvents") }
    }
    @Published public var macNotifyShowPreview = UserDefaults.standard.object(forKey: "mori.notifyShowPreview") as? Bool ?? true {
        didSet { UserDefaults.standard.set(macNotifyShowPreview, forKey: "mori.notifyShowPreview") }
    }
    @Published public var macQuietHoursEnabled = UserDefaults.standard.object(forKey: "mori.quietHoursEnabled") as? Bool ?? false {
        didSet { UserDefaults.standard.set(macQuietHoursEnabled, forKey: "mori.quietHoursEnabled") }
    }
    @Published public var macQuietHoursStart = UserDefaults.standard.string(forKey: "mori.quietHoursStart") ?? "22:30" {
        didSet { UserDefaults.standard.set(macQuietHoursStart, forKey: "mori.quietHoursStart") }
    }
    @Published public var macQuietHoursEnd = UserDefaults.standard.string(forKey: "mori.quietHoursEnd") ?? "08:00" {
        didSet { UserDefaults.standard.set(macQuietHoursEnd, forKey: "mori.quietHoursEnd") }
    }
    @Published public var macNotificationHysteresisSeconds: Double = UserDefaults.standard.object(forKey: "mori.notifyHysteresisSeconds") as? Double ?? 6.0 {
        didSet { UserDefaults.standard.set(macNotificationHysteresisSeconds, forKey: "mori.notifyHysteresisSeconds") }
    }
    private var notifiedIds: Set<String> = []
    private var pendingMacNotifications: [String: Task<Void, Never>] = [:]
    #endif
    @Published public var unseenWorkNoticeIds: Set<String> = []
    @Published public var browserStatus: BrowserStatusDTO?
    @Published public var browserReadPolicy: ToolDescriptorSummaryDTO?
    @Published public var browserActPolicy: ToolDescriptorSummaryDTO?
    @Published public var allToolPolicies: [ToolDescriptorSummaryDTO] = []
    @Published public var isUpdatingBrowserPolicy = false
    @Published public var busyToolPolicyNames: Set<String> = []
    @Published public var permissionPolicy: PermissionPolicySnapshotDTO?
    @Published public var isUpdatingPermissionProfile = false
    @Published public var busyPermissionRuleIds: Set<String> = []
    var browserSettingsSeq = 0
    @Published public var traceSettings: TraceSettingsResponseDTO?
    @Published public var recentTraceErrors: [TraceSpanRowDTO] = []
    @Published public var latestBudget: BudgetSummaryDTO?
    @Published public var isRefreshingDiagnostics = false
    @Published public var isRunningTraceGc = false
    @Published public var backups: [BackupInfoDTO] = []
    @Published public var isManagingBackups = false
    @Published public var barkSettings: BarkSettingsDTO?
    @Published public var isSavingNotifications = false
    @Published public var isTestingBark = false
    @Published public var routines: [RoutineDTO] = []
    @Published public var busyRoutineIds: Set<String> = []
    @Published public var isSavingRoutine = false
    var routineRefreshBase: String?
    var routineRevision = 0

    // MARK: - Streaming, Inline Approvals & Pending Attachments
    public let streamingTurn = StreamingTurnStore()
    public var liveActivitiesByMessage: [String: [LiveToolActivityItem]] {
        get { streamingTurn.liveActivitiesByMessage }
        set {
            for (k, v) in newValue { streamingTurn.setActivities(v, for: k) }
            for k in streamingTurn.liveActivitiesByMessage.keys where newValue[k] == nil {
                streamingTurn.setActivities([], for: k)
            }
        }
    }
    public var liveReasoningByMessage: [String: String] {
        get { streamingTurn.liveReasoningByMessage }
        set { streamingTurn.liveReasoningByMessage = newValue }
    }
    public var liveApprovalsByMessage: [String: [ApprovalDTO]] {
        get { streamingTurn.liveApprovalsByMessage }
        set {
            for (k, v) in newValue { streamingTurn.setApprovals(v, for: k) }
            for k in streamingTurn.liveApprovalsByMessage.keys where newValue[k] == nil {
                streamingTurn.setApprovals([], for: k)
            }
        }
    }
    @Published public var pendingSteerCountBySession: [String: Int] = [:]
    @Published public var resolvedApprovalStatusById: [String: String] = [:]
    @Published public var busyApprovalIds: Set<String> = []
    @Published public var distillingSideSessionIds: Set<String> = []
    @Published public var isCreatingSideChat: Bool = false
    @Published public var busyWorkSessionIds: Set<String> = []
    @Published public var busyMemoryIds: Set<String> = []
    @Published public var isSavingIdentityDoc: Bool = false
    @Published public var isUpdatingSystemState: Bool = false
    @Published public var pendingMainAttachments: [ImportedWorkspaceFileDTO] = []
    @Published public var pendingSideAttachmentsBySession: [String: [ImportedWorkspaceFileDTO]] = [:]
    @Published public var pendingMainImages: [MessageImageAttachmentDTO] = []
    @Published public var pendingSideImagesBySession: [String: [MessageImageAttachmentDTO]] = [:]
    @Published public var isImportingFile: Bool = false

    // MARK: - UI Navigation State
    @Published public var isHubOpen = false
    @Published public var hubSection: HubSection = .inbox {
        didSet { if hubSection == .inbox { unseenWorkNoticeIds.removeAll() } }
    }
    @Published public var isSideChatOpen = false
    @Published public var isDistillOpen = false
    @Published public var activeModal: ActiveModal?
    @Published public var approvalLayers: [String: ApprovalLayer] = [:]
    @Published public var focusComposerNonce: Int = 0

    public func requestComposerFocus() { focusComposerNonce &+= 1 }

    let api = AssistantAPIClient()
    private let ws = AssistantWebSocketClient()
    private var toastTask: Task<Void, Never>?
    private var reconnectTask: Task<Void, Never>?
    private var deviceUpdatedDebounceTask: Task<Void, Never>?
    private var isSuspendedForBackground: Bool = false
    nonisolated(unsafe) private var defaultCenterObservers: [NSObjectProtocol] = []
    #if os(macOS)
    nonisolated(unsafe) private var workspaceCenterObservers: [NSObjectProtocol] = []
    private var wakeReconnectTask: Task<Void, Never>?
    #endif
    private var scopeGeneration: Int = 0
    private var reconnectAttempt: Int = 0
    private var wsResumeAttempts: Int = 0
    private var hasBootstrappedOnce: Bool = false
    private var lastStatusFetchAt: Date = .distantPast
    var cardValueSaveTasks: [String: Task<Void, Never>] = [:]
    var cardValueSaveSeq: [String: Int] = [:]
    var latestCardVersionByKey: [String: Int] = [:]
    var nodesRefreshSeq: Int = 0
    var rosterRefreshSeq: Int = 0
    var evolutionRefreshSeq: Int = 0
    var hasLoadedEvolutionPanel: Bool = false
    private var pendingTextDeltas: [String: (sessionId: String, messageId: String, text: String)] = [:]
    private var pendingReasoningDeltas: [String: (sessionId: String, messageId: String, text: String)] = [:]
    private var deltaFlushTask: Task<Void, Never>?
    var hasLoadedInbox: Bool = false
    var inboxRefreshSeq: Int = 0
    var turnFinishSeqBySession: [String: Int] = [:]
    var pendingDeepLinkMessageId: String?

    public init() {
        self.serverURL = AssistantAPIClient.savedServerURL
        let savedToken = KeychainTokenStore.load()
        self.apiToken = savedToken
        self.accent = .saved
        self.language = UserDefaults.standard.string(forKey: "pa.beta.lang").flatMap(AppLanguage.init(rawValue:)) ?? .zh
        self.api.setApiToken(savedToken)
        WorkspaceImageCache.shared.setApiToken(savedToken)
        installLifecycleObservers()
    }

    deinit {
        for token in defaultCenterObservers {
            NotificationCenter.default.removeObserver(token)
        }
        #if os(macOS)
        for token in workspaceCenterObservers {
            NSWorkspace.shared.notificationCenter.removeObserver(token)
        }
        #endif
    }

    public var activeSideChatCount: Int { sideChats.filter { !$0.isDistilled }.count }
    public var pendingApprovalsCount: Int { approvals.filter { $0.status == "pending" }.count }
    public var inboxBadgeCount: Int { pendingApprovalsCount + unseenWorkNoticeIds.count }
    public var hasUnreadNotice: Bool { inboxBadgeCount > 0 || restorePaused || !evolutionInterventionProposals.isEmpty }
    public var evolutionInterventionProposals: [SelfEvolutionProposalDTO] {
        evolutionProposalsById.values
            .filter(\.needsManualIntervention)
            .sorted { ($0.updatedAt ?? "") > ($1.updatedAt ?? "") }
    }
    public var mainContextOutline: ContextOutlineSnapshotDTO? {
        mainSession.flatMap { contextOutlineBySession[$0.id] }
    }
    public var mainWorkingState: ContextWorkingStateDTO? {
        mainSession.flatMap { workingStateBySession[$0.id] }
    }
    public var activeSideChat: SideChatDTO? {
        if let id = activeSideChatId, let found = sideChats.first(where: { $0.sessionId == id }) { return found }
        return sideChats.first
    }
    public var activeSideMessages: [MessageDTO] { activeSideChat.flatMap { sideMessagesBySession[$0.sessionId] } ?? [] }
    public var isSendingSide: Bool { activeSideChat.map { sendingSideSessionIds.contains($0.sessionId) } ?? false }
    public var isDistillingActiveSide: Bool { activeSideChat.map { distillingSideSessionIds.contains($0.sessionId) } ?? false }
    public var pendingSideAttachments: [ImportedWorkspaceFileDTO] { activeSideChat.flatMap { pendingSideAttachmentsBySession[$0.sessionId] } ?? [] }
    public var pendingSideImages: [MessageImageAttachmentDTO] { activeSideChat.flatMap { pendingSideImagesBySession[$0.sessionId] } ?? [] }

    func setIfChanged<T: Equatable>(_ kp: ReferenceWritableKeyPath<CompanionStore, T>, _ value: T) {
        if self[keyPath: kp] != value { self[keyPath: kp] = value }
    }

    func setSendingSide(_ sending: Bool, for sessionId: String) {
        if sending {
            if !sendingSideSessionIds.contains(sessionId) { sendingSideSessionIds.insert(sessionId) }
        } else {
            if sendingSideSessionIds.contains(sessionId) { sendingSideSessionIds.remove(sessionId) }
        }
    }

    // MARK: - Lifecycle & Sync

    public func bootstrapAndConnect() async {
        isSuspendedForBackground = false
        scopeGeneration &+= 1
        let myGen = scopeGeneration, base = serverURL, token = apiToken
        api.setApiToken(token)
        WorkspaceImageCache.shared.setApiToken(token)
        reconnectTask?.cancel(); reconnectTask = nil
        #if os(macOS)
        wakeReconnectTask?.cancel(); wakeReconnectTask = nil
        #endif
        deviceUpdatedDebounceTask?.cancel(); deviceUpdatedDebounceTask = nil
        deltaFlushTask?.cancel(); deltaFlushTask = nil
        pendingTextDeltas.removeAll(); pendingReasoningDeltas.removeAll()
        historySeq &+= 1
        workListSeq &+= 1
        workDetailSeq &+= 1
        nodesRefreshSeq &+= 1
        rosterRefreshSeq &+= 1
        connectionState = .connecting
        ws.disconnect(closeCode: .normalClosure)
        do {
            async let statusReq = api.getStatus(baseURL: base)
            async let sideReq = api.listSideChats(baseURL: base)
            inboxRefreshSeq &+= 1
            let inboxSeq = inboxRefreshSeq
            async let inboxReq = api.listInbox(baseURL: base)
            async let workReq = api.listWorkSessions(baseURL: base)
            async let idReq = api.listIdentity(baseURL: base)
            async let memReq = api.listMemoryBundle(baseURL: base)
            async let modelsReq = api.getModelSettings(baseURL: base)

            let st = try await statusReq
            let loadedSides = (try? await sideReq) ?? []
            let loadedInbox = try? await inboxReq
            let loadedWork = try? await workReq
            let loadedDocs = (try? await idReq) ?? []
            let loadedMemBundle = try? await memReq
            let loadedMems = loadedMemBundle?.memories ?? []
            let loadedCorrections = loadedMemBundle?.corrections ?? []
            let loadedModels = try? await modelsReq
            // Fetch main chat snapshot last so the gap to WebSocket attach stays sub-millisecond on localhost.
            let main = try await api.getMainChat(baseURL: base, limit: 50)
            guard myGen == scopeGeneration else { return }

            applyStatus(st)
            setIfChanged(\.mainSession, main.session)
            for message in mainMessages where message.systemErrorCode == "CLIENT_ERROR" { failedSends[message.id] = nil }
            applyMainPage(main)
            var activeStreamingIds = Set(main.messages.filter { $0.status == "streaming" }.map(\.id))
            if let activeId = main.activeTurn?.messageId { activeStreamingIds.insert(activeId) }
            // Wipe ALL stale live maps (content, activities, reasoning, approvals) from before
            // reconnect before rebuilding from the authoritative snapshot.
            streamingTurn.clearStaleMessages(keepingActiveIds: activeStreamingIds)
            applyActiveTurnSnapshot(sessionId: main.session.id, active: main.active, snapshot: main.activeTurn)
            for m in main.messages where m.status == "streaming" {
                streamingTurn.setContent(m.content, for: m.id, sessionId: main.session.id, isMain: true)
            }
            if let deepLinkMessageId = pendingDeepLinkMessageId {
                pendingDeepLinkMessageId = nil
                Task { await jumpToMainMessage(id: deepLinkMessageId) }
            }
            setIfChanged(\.sideChats, loadedSides)
            if let cur = activeSideChatId, !sideChats.contains(where: { $0.sessionId == cur }) { activeSideChatId = nil }
            if activeSideChatId == nil, let firstSideId = sideChats.first?.sessionId { activeSideChatId = firstSideId }
            if let list = loadedInbox, inboxSeq == inboxRefreshSeq {
                hasLoadedInbox = true
                setIfChanged(\.approvals, applyLocalApprovalOutcomes(list))
            }
            if let work = loadedWork {
                setIfChanged(\.workSessions, work.sessions)
                setIfChanged(\.workArtifacts, work.artifacts ?? [])
            }
            setIfChanged(\.identityDocs, loadedDocs)
            setIfChanged(\.memories, loadedMems)
            setIfChanged(\.memoryCorrections, loadedCorrections)
            hydrateCompanionProfile(from: identityDocs)
            if let models = loadedModels { applyModelSettings(models, fallbackStatus: st) }
            else { setIfChanged(\.primaryModelName, st.provider?.model ?? st.provider?.name ?? "mock") }

            reconnectAttempt = 0
            wsResumeAttempts = 0
            hasBootstrappedOnce = true
            setIfChanged(\.connectionState, .connected)
            // Seed WS cursor from `/api/chat/main`'s `latestEventSeq` when available so events
            // emitted between the HTTP snapshot and WS handshake replay cleanly with zero gap
            // and zero mid-stream text duplication. Fall back to `resetCursor()` on older servers.
            if let snapshotSeq = main.latestEventSeq, snapshotSeq > 0 {
                ws.setCursor(snapshotSeq)
            } else {
                ws.resetCursor()
            }
            startWebSocket(generation: myGen, baseURL: base, apiToken: token)
            #if os(macOS)
            ws.sendPresence(focused: NSApp?.isActive == true, activeSessionId: main.session.id)
            #elseif os(iOS)
            ws.sendPresence(focused: UIApplication.shared.applicationState == .active, activeSessionId: main.session.id)
            #endif
            Task { await refreshRoutines() }
            Task { await refreshRailPrefs() }
            Task { await refreshExecutorSettings() }
            Task { await refreshExecutorRoster() }
            Task { await refreshNodes(sessionId: main.session.id) }
            Task { await refreshEvolutionAlerts() }
            Task { await refreshSessionContext(sessionId: main.session.id) }
            Task { await refreshPermissionPolicy() }
            Task {
                let previous = barkSettings
                if let settings = try? await api.getNotificationSettings(baseURL: base),
                   myGen == scopeGeneration, base == serverURL, !isSavingNotifications, previous == barkSettings {
                    setIfChanged(\.barkSettings, settings)
                }
            }
            if let activeSideId = activeSideChat?.sessionId { await loadSideChatMessages(sessionId: activeSideId) }
        } catch {
            guard myGen == scopeGeneration else { return }
            connectionState = .offline(error.localizedDescription)
            scheduleReconnect()
        }
    }

    func applyMainPage(_ page: MainChatResponseDTO) {
        historySeq &+= 1
        setIfChanged(\.mainMessages, page.messages)
        setIfChanged(\.mainHasMoreMessages, page.hasMore ?? false)
        setIfChanged(\.mainOldestMessageId, page.oldestMessageId ?? page.messages.first?.id)
    }

    func applyStatus(_ st: StatusResponseDTO) {
        lastStatusFetchAt = Date()
        setIfChanged(\.status, st)
        if let budget = st.budget { setIfChanged(\.latestBudget, budget) }
        setIfChanged(\.backgroundPaused, st.pauseAllBackground ?? false)
        setIfChanged(\.restorePaused, st.restorePaused ?? false)
        setIfChanged(\.restorePausedReason, st.restorePausedReason)
        setIfChanged(\.traceDegraded, st.traceDegraded ?? st.traceHealth?.degraded ?? false)
        setIfChanged(\.traceHealth, st.traceHealth)
        if let model = st.provider?.model, !model.isEmpty { setIfChanged(\.primaryModelName, model) }
    }

    func reasoningCapability(forSlot slot: String) -> MoriReasoningCapability {
        if let info = modelSlots[slot] {
            return MoriEffortCatalog.capability(for: info)
        }
        if slot != "companion", let comp = modelSlots["companion"] {
            return MoriEffortCatalog.capability(for: comp)
        }
        if primaryModelName.lowercased() == "mock" {
            return .none
        }
        return .defaultFour
    }

    func applyModelSettings(_ models: ModelSettingsInnerDTO, fallbackStatus: StatusResponseDTO? = nil) {
        setIfChanged(\.modelSlots, models.slots ?? [:])
        if let sec = models.secrets { setIfChanged(\.providerSecrets, sec) }
        if let comp = models.slots?["companion"] {
            setIfChanged(\.primaryModelName, comp.model ?? comp.name ?? (fallbackStatus?.provider?.model ?? "local"))
            let compCap = MoriEffortCatalog.capability(for: comp)
            let rawComp = comp.reasoningEffort ?? compCap.defaultEffort
            setIfChanged(\.companionReasoningEffort, compCap.isSupported ? MoriEffortCatalog.clampedEffort(rawComp, in: compCap) : "off")
        } else if let st = fallbackStatus {
            setIfChanged(\.primaryModelName, st.provider?.model ?? st.provider?.name ?? "mock")
        }
        if let worker = models.slots?["worker"] {
            let workerCap = MoriEffortCatalog.capability(for: worker)
            let rawWorker = worker.reasoningEffort ?? workerCap.defaultEffort
            setIfChanged(\.workerReasoningEffort, workerCap.isSupported ? MoriEffortCatalog.clampedEffort(rawWorker, in: workerCap) : "off")
        }
        for (sid, opts) in conversationOptions {
            guard let effort = opts["effort"] else { continue }
            let slot = opts["slot"] ?? "companion"
            let cap = reasoningCapability(forSlot: slot)
            let slotDefault = slot == "worker" ? workerReasoningEffort : companionReasoningEffort
            var updated = opts
            if !cap.isSupported {
                updated["effort"] = nil
            } else {
                let clamped = MoriEffortCatalog.clampedEffort(effort, in: cap)
                updated["effort"] = clamped == slotDefault ? nil : clamped
            }
            let nextOpts: [String: String]? = updated.isEmpty ? nil : updated
            if conversationOptions[sid] != nextOpts { conversationOptions[sid] = nextOpts }
        }
        if let budget = models.researchDailyBudgetUsd { setIfChanged(\.researchDailyBudgetUsd, budget) }
        if let outreach = models.proactiveOutreachEnabled { setIfChanged(\.proactiveOutreachEnabled, outreach) }
        if let cap = models.proactiveDailyCap { setIfChanged(\.proactiveDailyCap, cap) }
        if let distill = models.webUtilityDistillationEnabled { setIfChanged(\.webUtilityDistillationEnabled, distill) }
    }

    func hydrateCompanionProfile(from docs: [IdentityDocDTO]) {
        guard let soul = docs.first(where: { $0.docKey == "SOUL.md" })?.content else { return }
        let lines = soul.components(separatedBy: .newlines).map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        if let heading = lines.first(where: { $0.hasPrefix("#") }) {
            let clean = heading.trimmingCharacters(in: CharacterSet(charactersIn: "# ")).components(separatedBy: "·").first?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if !clean.isEmpty && clean.count <= 16 { setIfChanged(\.companionName, clean) }
        }
        if let body = lines.first(where: { !$0.hasPrefix("#") }) {
            let sentence = body.components(separatedBy: CharacterSet(charactersIn: "。；.!")).first?.trimmingCharacters(in: .whitespacesAndNewlines) ?? body
            setIfChanged(\.companionBio, sentence.count <= 36 ? sentence : String(sentence.prefix(34)) + "…")
        }
    }

    private func startWebSocket(generation: Int, baseURL: String, apiToken: String) {
        ws.connect(
            baseURL: baseURL,
            apiToken: apiToken,
            onEvent: { [weak self] event in
                Task { @MainActor in
                    guard let self, self.scopeGeneration == generation else { return }
                    if !self.connectionState.isConnected {
                        self.reconnectAttempt = 0
                        self.wsResumeAttempts = 0
                        self.setIfChanged(\.connectionState, .connected)
                    }
                    self.handleStreamEvent(event)
                }
            },
            onDisconnect: { [weak self] in
                Task { @MainActor in
                    guard let self, self.scopeGeneration == generation, !self.isSuspendedForBackground else { return }
                    guard self.connectionState.isConnected || self.connectionState == .connecting else { return }
                    self.api.reportClientDiagnosticThrottled(
                        baseURL: baseURL,
                        errorKind: "ws_disconnect",
                        summary: "WebSocket stream disconnected; scheduling reconnect",
                        websocketState: "reconnecting",
                        networkState: "online"
                    )
                    self.connectionState = .connecting
                    let canResumeCursor = self.hasBootstrappedOnce && self.ws.currentEventSeq > 0 && self.wsResumeAttempts < 2
                    self.scheduleReconnect(lightweightResume: canResumeCursor)
                }
            }
        )
    }

    private func scheduleReconnect(lightweightResume: Bool = false) {
        reconnectTask?.cancel()
        reconnectAttempt = min(reconnectAttempt + 1, 5)
        let delay = lightweightResume
            ? min(6.0, 1.2 * Double(max(1, wsResumeAttempts + 1)))
            : min(30.0, 3.0 * pow(2.0, Double(max(0, reconnectAttempt - 1))))
        let gen = scopeGeneration
        let base = serverURL
        let token = apiToken
        reconnectTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
            guard let self, !Task.isCancelled, self.scopeGeneration == gen, !self.isSuspendedForBackground else { return }
            if lightweightResume, self.hasBootstrappedOnce, self.ws.currentEventSeq > 0, self.wsResumeAttempts < 2 {
                self.wsResumeAttempts += 1
                self.startWebSocket(generation: gen, baseURL: base, apiToken: token)
                #if os(macOS)
                self.ws.sendPresence(focused: NSApp?.isActive == true, activeSessionId: self.mainSession?.id)
                #elseif os(iOS)
                self.ws.sendPresence(focused: UIApplication.shared.applicationState == .active, activeSessionId: self.mainSession?.id)
                #endif
            } else {
                self.wsResumeAttempts = 0
                await self.bootstrapAndConnect()
            }
        }
    }

    private enum MacNotificationKind { case approval, work }

    #if os(macOS)
    private func isInsideMacQuietHours(now: Date = Date()) -> Bool {
        guard macQuietHoursEnabled else { return false }
        func parseMinutes(_ hhmm: String) -> Int? {
            let parts = hhmm.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: ":")
            guard parts.count == 2, let h = Int(parts[0]), let m = Int(parts[1]), (0...23).contains(h), (0...59).contains(m) else { return nil }
            return h * 60 + m
        }
        guard let start = parseMinutes(macQuietHoursStart), let end = parseMinutes(macQuietHoursEnd), start != end else { return false }
        let comps = Calendar.current.dateComponents([.hour, .minute], from: now)
        let cur = (comps.hour ?? 0) * 60 + (comps.minute ?? 0)
        return start < end ? (cur >= start && cur < end) : (cur >= start || cur < end)
    }
    #endif

    private func installLifecycleObservers() {
        #if os(iOS)
        let bgToken = NotificationCenter.default.addObserver(
            forName: UIApplication.didEnterBackgroundNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.suspendWebSocketForBackground()
            }
        }
        let termToken = NotificationCenter.default.addObserver(
            forName: UIApplication.willTerminateNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.suspendWebSocketForBackground()
            }
        }
        defaultCenterObservers.append(contentsOf: [bgToken, termToken])
        #elseif os(macOS)
        let termToken = NotificationCenter.default.addObserver(
            forName: NSApplication.willTerminateNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.suspendWebSocketForBackground()
            }
        }
        defaultCenterObservers.append(termToken)

        let sleepToken = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.willSleepNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.suspendWebSocketForBackground()
            }
        }
        let wakeToken = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didWakeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.scheduleWakeReconnect()
            }
        }
        workspaceCenterObservers.append(contentsOf: [sleepToken, wakeToken])
        #endif
    }

    #if os(macOS)
    private func scheduleWakeReconnect() {
        wakeReconnectTask?.cancel()
        wakeReconnectTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 500_000_000)
            guard let self, !Task.isCancelled else { return }
            guard self.isSuspendedForBackground || !self.connectionState.isConnected else { return }
            await self.bootstrapAndConnect()
        }
    }
    #endif

    public func suspendWebSocketForBackground() {
        let wasAlreadySuspended = isSuspendedForBackground
        isSuspendedForBackground = true
        if !wasAlreadySuspended {
            scopeGeneration &+= 1
        }
        reconnectTask?.cancel()
        reconnectTask = nil
        #if os(macOS)
        wakeReconnectTask?.cancel()
        wakeReconnectTask = nil
        #endif
        ws.disconnect(closeCode: .goingAway)
        if connectionState.isConnected {
            connectionState = .connecting
        }
    }

    public func handleAppFocusChanged(isFocused: Bool) {
        #if os(iOS)
        if isFocused {
            isSuspendedForBackground = false
            ws.sendPresence(focused: true, activeSessionId: mainSession?.id)
        } else {
            // iOS transitions to .background right before process suspension; send a clean
            // RFC 6455 1001 (goingAway) close so the backend never records a 1006 abnormal close.
            suspendWebSocketForBackground()
        }
        #else
        // On macOS, losing window focus still keeps the app alive in the background for live
        // streaming and local notifications, so only presence changes here; termination and
        // system sleep perform the clean 1001 close via lifecycle observers.
        ws.sendPresence(focused: isFocused, activeSessionId: mainSession?.id)
        #if os(macOS)
        if isFocused {
            for task in pendingMacNotifications.values { task.cancel() }
            pendingMacNotifications.removeAll()
        }
        #endif
        #endif
    }

    private func postMacNotificationIfNeeded(id: String, title: String, body: String, isRestricted: Bool, kind: MacNotificationKind) {
        #if os(macOS)
        guard macNotificationsEnabled, Bundle.main.bundleURL.pathExtension == "app", Bundle.main.bundleIdentifier != nil,
              !isInsideMacQuietHours(), notifiedIds.insert(id).inserted else { return }
        if kind == .approval && !macNotifyApprovals { return }
        if kind == .work && !macNotifyWorkEvents { return }
        // Immediate suppression when user is actively looking at Mori; otherwise apply 6s focus hysteresis
        // (V1.3 Phase 1.5) so quick switches or approvals handled on another device never cause redundant alerts.
        if NSApp?.isActive == true { return }
        let delaySeconds = max(0, macNotificationHysteresisSeconds)
        let hideBody = isRestricted || !macNotifyShowPreview
        pendingMacNotifications[id]?.cancel()
        pendingMacNotifications[id] = Task { [weak self] in
            if delaySeconds > 0 {
                try? await Task.sleep(nanoseconds: UInt64(delaySeconds * 1_000_000_000))
            }
            guard let self, !Task.isCancelled else { return }
            defer { self.pendingMacNotifications.removeValue(forKey: id) }
            guard self.macNotificationsEnabled, NSApp?.isActive != true, !self.isInsideMacQuietHours() else { return }
            if kind == .approval, let current = self.approvals.first(where: { $0.id == id }), current.status != "pending" { return }
            if kind == .work, !self.unseenWorkNoticeIds.contains(id) { return }
            let center = UNUserNotificationCenter.current()
            guard (try? await center.requestAuthorization(options: [.alert, .sound])) == true,
                  self.macNotificationsEnabled, NSApp?.isActive != true else { return }
            let content = UNMutableNotificationContent()
            content.title = title
            content.body = hideBody ? (self.language == .zh ? "请在 Alcor 内查看详情。" : "Open Alcor to view details.") : String(body.prefix(180))
            content.sound = .default
            try? await center.add(UNNotificationRequest(identifier: id, content: content, trigger: nil))
        }
        #endif
    }

    private func handleStreamEvent(_ event: RuntimeStreamEvent) {
        switch event {
        case .toolStarted(let sid, let mid, let cid, let tn, let summary):
            flushPendingDeltas()
            ensureStreamingPlaceholder(sessionId: sid, messageId: mid)
            var items = streamingTurn.liveActivitiesByMessage[mid] ?? []
            if let i = items.firstIndex(where: { $0.callId == cid }) { items[i].summary = summary; items[i].status = "running" }
            else { items.append(LiveToolActivityItem(callId: cid, toolName: tn, summary: summary, status: "running", detail: nil, approval: nil)) }
            streamingTurn.setActivities(items, for: mid, sessionId: sid, isMain: sid == mainSession?.id)
        case .toolCompleted(let sid, let mid, let cid, let tn, let status, let detail, let approval):
            flushPendingDeltas()
            ensureStreamingPlaceholder(sessionId: sid, messageId: mid)
            var items = streamingTurn.liveActivitiesByMessage[mid] ?? []
            if let i = items.firstIndex(where: { $0.callId == cid }) {
                items[i].status = status
                if let detail, !detail.isEmpty { items[i].detail = detail }
                if let approval { items[i].approval = approval }
            } else {
                items.append(LiveToolActivityItem(callId: cid, toolName: tn, summary: ToolDisplayHelper.friendlyTitle(for: tn), status: status, detail: detail, approval: approval))
            }
            streamingTurn.setActivities(items, for: mid, sessionId: sid, isMain: sid == mainSession?.id)
            if let approval {
                if approval.status == "pending" {
                    let restricted = approval.details?["contextDataClass"]?.stringValue == "restricted"
                        || approval.details?["dataClass"]?.stringValue == "restricted"
                        || workSessions.contains { $0.id == sid && $0.dataClass == "restricted" }
                        || (sid == mainSession?.id && mainSession?.dataClass == "restricted")
                    postMacNotificationIfNeeded(id: approval.id, title: language == .zh ? "需要你审批受控操作" : "Approval required", body: approval.title, isRestricted: restricted, kind: .approval)
                }
                var liveApps = streamingTurn.liveApprovalsByMessage[mid] ?? []
                if let i = liveApps.firstIndex(where: { $0.id == approval.id }) { liveApps[i] = approval } else { liveApps.append(approval) }
                streamingTurn.setApprovals(liveApps, for: mid, sessionId: sid, isMain: sid == mainSession?.id)
                if let i = approvals.firstIndex(where: { $0.id == approval.id }) { approvals[i] = approval } else { approvals.insert(approval, at: 0) }
            }
        case .messagesSuperseded(let sid, let ids):
            removeMessages(sessionId: sid, ids: ids)
            if pendingSteerCountBySession[sid] != nil { pendingSteerCountBySession[sid] = nil }
        case .messageCreated(let sid, let msg):
            flushPendingDeltas()
            upsertMessage(sessionId: sid, message: msg)
            if msg.workClarificationSessionId != nil || msg.isWorkerDigest {
                if !(isHubOpen && hubSection == .inbox) { unseenWorkNoticeIds.insert(msg.id) }
                #if os(macOS)
                let taskID = msg.workClarificationSessionId ?? msg.workerDigestSessionId
                let work = workSessions.first { $0.id == taskID }
                let restricted = msg.dataClass == "restricted" || work?.dataClass == "restricted"
                let zh = language == .zh
                let title: String
                if msg.workClarificationSessionId != nil { title = zh ? "有个问题需要你确认" : "A task needs your input" }
                else if msg.workerDigestStatus == "completed" { title = zh ? "任务已完成" : "Task completed" }
                else if msg.workerDigestStatus == "paused" { title = zh ? "任务已暂停" : "Task paused" }
                else { title = zh ? "任务有新进展" : "Task updated" }
                let detail = msg.workClarificationQuestion ?? work?.title ?? msg.content
                postMacNotificationIfNeeded(id: msg.id, title: title, body: detail, isRestricted: restricted, kind: .work)
                #endif
            }
            if msg.role == "assistant" && msg.status == "streaming" {
                if sid == mainSession?.id { setIfChanged(\.isSendingMain, true) }
                else if isTrackedSide(sid) { setSendingSide(true, for: sid) }
            }
        case .messageUpdated(let sid, let msg):
            upsertMessage(sessionId: sid, message: msg)
        case .messageDelta(let sid, let mid, let delta):
            enqueueTextDelta(sessionId: sid, messageId: mid, delta: delta)
        case .messageReasoningDelta(let sid, let mid, let delta):
            enqueueReasoningDelta(sessionId: sid, messageId: mid, delta: delta)
        case .turnSteered(let sid, let msg):
            upsertMessage(sessionId: sid, message: msg)
            pendingSteerCountBySession[sid, default: 0] += 1
        case .turnSteerApplied(let sid, _, let ids):
            let nextSteer = max(0, (pendingSteerCountBySession[sid] ?? 0) - max(1, ids.count))
            if (pendingSteerCountBySession[sid] ?? 0) != nextSteer { pendingSteerCountBySession[sid] = nextSteer }
        case .messageCompleted(let sid, let msg), .messageInterrupted(let sid, let msg):
            flushPendingDeltas()
            finishTurnMessage(sessionId: sid, message: msg)
        case .messageError(let sid, let msg, _):
            flushPendingDeltas()
            finishTurnMessage(sessionId: sid, message: msg)
            if !((sid == mainSession?.id && !isHubOpen) || (sid == activeSideChat?.sessionId && isSideChatOpen)) {
                showToast(language == .zh ? "系统报错：请求未能完成" : "System error: request failed")
            }
        case .sideChatUpdated(let sc):
            guard sc.parentSessionId == mainSession?.id || sideChats.contains(where: { $0.sessionId == sc.sessionId }) else { return }
            if let i = sideChats.firstIndex(where: { $0.sessionId == sc.sessionId }) {
                if sideChats[i] != sc { sideChats[i] = sc }
            } else {
                sideChats.insert(sc, at: 0)
            }
        case .identityUpdated:
            Task {
                if let docs = try? await api.listIdentity(baseURL: serverURL) {
                    setIfChanged(\.identityDocs, docs)
                    hydrateCompanionProfile(from: docs)
                }
            }
        case .inboxUpdated:
            Task {
                await self.refreshInbox()
                await self.refreshEvolutionProposals(silent: true)
            }
        case .workUpdated(let id, _):
            Task { await refreshWork(id) }
        case .deviceUpdated(let nodeId, let online, let label, _, _):
            scheduleDeviceUpdatedRefresh()
            if nodeId != "local" {
                let display = (label?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false) ? label! : nodeId
                showToast(
                    online
                        ? (language == .zh ? "设备「\(display)」已上线" : "Device “\(display)” online")
                        : (language == .zh ? "设备「\(display)」已离线" : "Device “\(display)” offline")
                )
            }
        case .syncResyncRequired(let reason, let oldest, let latest):
            api.reportClientDiagnosticThrottled(
                baseURL: serverURL,
                errorKind: "ws_gap",
                summary: "WS cursor resync required (\(reason), seq \(oldest)..\(latest))",
                websocketState: "resyncing",
                networkState: "online"
            )
            ws.resetCursor()
            Task { await bootstrapAndConnect() }
        case .systemStatus:
            if isHubOpen && hubSection == .inbox { Task { await refreshRoutines() } }
            if Date().timeIntervalSince(lastStatusFetchAt) >= 2.5 {
                Task { if let st = try? await api.getStatus(baseURL: serverURL) { applyStatus(st) } }
            }
        }
    }

    private func scheduleDeviceUpdatedRefresh() {
        deviceUpdatedDebounceTask?.cancel()
        let gen = scopeGeneration
        let base = serverURL
        deviceUpdatedDebounceTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(250))
            guard let self, !Task.isCancelled, self.scopeGeneration == gen, self.serverURL == base else { return }
            async let n: Void = self.refreshNodes()
            async let r: Void = self.refreshExecutorRoster()
            async let w: Void = self.refreshWork()
            _ = await (n, r, w)
        }
    }

    private func finishTurnMessage(sessionId: String, message: MessageDTO) {
        upsertMessage(sessionId: sessionId, message: message)
        if waitingStyles[message.id] != nil { waitingStyles.removeValue(forKey: message.id) }
        streamingTurn.clear(messageId: message.id)
        if (pendingSteerCountBySession[sessionId] ?? 0) != 0 { pendingSteerCountBySession[sessionId] = 0 }
        turnFinishSeqBySession[sessionId, default: 0] &+= 1
        if sessionId == mainSession?.id {
            setIfChanged(\.isSendingMain, false)
            Task { await refreshSessionContext(sessionId: sessionId) }
        } else {
            setSendingSide(false, for: sessionId)
        }

        // Auto-dispatch next queued Follow-Up item cleanly when a turn completes normally (not on error).
        if message.status != "error", var queue = queuedFollowUpsBySession[sessionId], !queue.isEmpty {
            let next = queue.removeFirst()
            queuedFollowUpsBySession[sessionId] = queue.isEmpty ? nil : queue
            Task {
                if sessionId == self.mainSession?.id { _ = await self.sendMainMessage(next.content) }
                else { _ = await self.sendSideMessage(next.content, sessionId: sessionId) }
            }
        }
    }

    func refreshInbox() async {
        inboxRefreshSeq &+= 1
        let seq = inboxRefreshSeq, gen = scopeGeneration, base = serverURL
        guard let list = try? await api.listInbox(baseURL: base), seq == inboxRefreshSeq, gen == scopeGeneration else { return }
        hasLoadedInbox = true
        setIfChanged(\.approvals, applyLocalApprovalOutcomes(list))
        if list.contains(where: \.isSelfEvolutionMerge) {
            Task { await self.refreshEvolutionAlerts() }
        }
    }

    func applyLocalApprovalOutcomes(_ list: [ApprovalDTO]) -> [ApprovalDTO] {
        list.map { item in
            var copy = item
            if let local = resolvedApprovalStatusById[item.id] {
                if item.status == "pending" || (item.status == "approved" && local.hasPrefix("approved_")) { copy.status = local }
            }
            return copy
        }
    }

    // MARK: - Live Trace, Reasoning & Inline Approval View Models

    public func effectiveContent(for message: MessageDTO) -> String {
        streamingTurn.effectiveContent(for: message)
    }

    public func effectiveReasoningSummary(for message: MessageDTO) -> (text: String, isLive: Bool) {
        if let live = streamingTurn.liveReasoningByMessage[message.id]?.trimmingCharacters(in: .whitespacesAndNewlines), !live.isEmpty {
            return (live, message.status == "streaming")
        }
        if let saved = message.reasoningSummary, !saved.isEmpty { return (saved, false) }
        return ("", false)
    }

    func applyActiveTurnSnapshot(sessionId: String, active: Bool?, snapshot: ActiveTurnSnapshotDTO?) {
        let running = (active == true) || (snapshot != nil)
        let isMain = sessionId == mainSession?.id
        if isMain { setIfChanged(\.isSendingMain, running) }
        else if isTrackedSide(sessionId) { setSendingSide(running, for: sessionId) }
        let sessionMessages = isMain ? mainMessages : (sideMessagesBySession[sessionId] ?? [])
        let sessionMessageIds = Set(sessionMessages.map(\.id))
        guard let snapshot else {
            if !running {
                if (pendingSteerCountBySession[sessionId] ?? 0) != 0 { pendingSteerCountBySession[sessionId] = 0 }
                let stillStreaming = Set(sessionMessages.filter { $0.status == "streaming" }.map(\.id))
                streamingTurn.clearStaleMessages(keepingActiveIds: stillStreaming, scopedToMessageIds: sessionMessageIds)
            }
            return
        }
        streamingTurn.clearStaleMessages(keepingActiveIds: [snapshot.messageId], scopedToMessageIds: sessionMessageIds)
        ensureStreamingPlaceholder(sessionId: sessionId, messageId: snapshot.messageId)
        if !snapshot.tools.isEmpty {
            let nextTools = snapshot.tools.map {
                LiveToolActivityItem(callId: $0.callId, toolName: $0.toolName, summary: $0.summary, status: $0.status, detail: $0.detail, approval: $0.approval)
            }
            streamingTurn.setActivities(nextTools, for: snapshot.messageId, sessionId: sessionId, isMain: isMain)
            let apps = snapshot.tools.compactMap(\.approval)
            streamingTurn.setApprovals(apps, for: snapshot.messageId, sessionId: sessionId, isMain: isMain)
        } else {
            streamingTurn.setActivities([], for: snapshot.messageId, sessionId: sessionId, isMain: isMain)
            streamingTurn.setApprovals([], for: snapshot.messageId, sessionId: sessionId, isMain: isMain)
        }
        if let rs = snapshot.reasoningSummary, !rs.isEmpty {
            streamingTurn.setReasoning(rs, for: snapshot.messageId)
        } else {
            streamingTurn.liveReasoningByMessage.removeValue(forKey: snapshot.messageId)
        }
        let nextSteer = snapshot.pendingSteerCount ?? 0
        if (pendingSteerCountBySession[sessionId] ?? 0) != nextSteer {
            pendingSteerCountBySession[sessionId] = nextSteer
        }
    }

    public func effectiveTraceSteps(for message: MessageDTO) -> (steps: [TraceStepItem], isLive: Bool) {
        guard let live = liveActivitiesByMessage[message.id], !live.isEmpty else { return (message.traceSteps, false) }
        let running = live.filter { $0.stepStatus == .running }, awaitCnt = live.filter { $0.stepStatus == .awaitingApproval }.count
        let failCnt = live.filter { $0.stepStatus == .failed }.count, unkCnt = live.filter { $0.stepStatus == .unknown }.count
        let isLive = !running.isEmpty || message.status == "streaming"
        let (title, sub, st): (String, String, TraceStepStatus) =
            if let cur = running.last { (cur.summary, language == .zh ? "正在执行第 \(live.count) 步" : "Running step \(live.count)", .running) }
            else if awaitCnt > 0 { (language == .zh ? "已执行 \(live.count) 步 · 等待授权" : "\(live.count) steps · awaiting approval", language == .zh ? "请在下方确认后继续" : "Approve below", .awaitingApproval) }
            else if unkCnt > 0 { (language == .zh ? "已执行 \(live.count) 步 · \(unkCnt) 项待核实" : "\(live.count) steps · \(unkCnt) unknown", language == .zh ? "请核实外部执行结果" : "Verify external outcome", .unknown) }
            else if live.contains(where: { $0.stepStatus == .paused }) { (language == .zh ? "已暂停" : "Paused", language == .zh ? "进度已保留" : "Progress saved", .paused) }
            else if failCnt > 0 { (language == .zh ? "已执行 \(live.count) 步 · \(failCnt) 项异常" : "\(live.count) steps · \(failCnt) failed", language == .zh ? "正在整理回复…" : "Composing…", .failed) }
            else { (language == .zh ? "已完成 \(live.count) 步工具调用" : "Completed \(live.count) steps", isLive ? (language == .zh ? "正在生成回复…" : "Synthesizing…") : (language == .zh ? "\(live.count) 项已完成" : "\(live.count) completed"), isLive ? .running : .completed) }
        var steps = [TraceStepItem(id: "\(message.id)-live-summary", title: title, subtitle: sub, meta: "\(live.count) 步", isSummary: true, status: st)]
        steps += live.map { TraceStepItem(id: "\(message.id)-live-\($0.callId)", title: $0.summary, subtitle: $0.detail ?? ToolDisplayHelper.friendlyTitle(for: $0.toolName), meta: TraceStepStatus.shortLabel($0.status), isSummary: false, status: $0.stepStatus) }
        return (steps, isLive)
    }

    public func inlineApprovals(for message: MessageDTO) -> [ApprovalDTO] {
        var merged: [ApprovalDTO] = [], seen: Set<String> = []
        for candidate in (message.inlineApprovals + (liveApprovalsByMessage[message.id] ?? [])) where seen.insert(candidate.id).inserted {
            var resolved = candidate
            if let liveMatch = approvals.first(where: { $0.id == candidate.id }) {
                if candidate.reminderDraft != nil { resolved = liveMatch }
                if let local = resolvedApprovalStatusById[candidate.id], liveMatch.status == "pending" || (liveMatch.status == "approved" && local.hasPrefix("approved_")) {
                    resolved.status = local
                } else {
                    resolved.status = liveMatch.status
                }
            } else if let local = resolvedApprovalStatusById[candidate.id] { resolved.status = local }
            else if resolved.status == "pending" && hasLoadedInbox && connectionState.isConnected && message.status != "streaming" && liveApprovalsByMessage[message.id] == nil {
                resolved.status = "resolved"
            }
            merged.append(resolved)
        }
        return merged
    }

    public func unanchoredPendingApprovals(in messages: [MessageDTO]) -> [ApprovalDTO] {
        var anchored: Set<String> = []
        for m in messages {
            for a in m.inlineApprovals { anchored.insert(a.id) }
            for a in (liveApprovalsByMessage[m.id] ?? []) { anchored.insert(a.id) }
        }
        return approvals.filter { $0.status == "pending" && !anchored.contains($0.id) }
    }

    // MARK: - Message Array Helpers & UI Helpers

    private func isTrackedSide(_ sessionId: String) -> Bool { sessionId == activeSideChatId || sideChats.contains(where: { $0.sessionId == sessionId }) }

    private func ensureStreamingPlaceholder(sessionId: String, messageId: String) {
        if sessionId == mainSession?.id {
            guard !mainMessages.contains(where: { $0.id == messageId }) else { return }
            mainMessages.append(MessageDTO(id: messageId, sessionId: sessionId, role: "assistant", content: "", status: "streaming", dataClass: "personal", metadata: nil, createdAt: LocalTimestampFormatter.isoString(from: Date()), updatedAt: nil))
        } else if isTrackedSide(sessionId) {
            var arr = sideMessagesBySession[sessionId] ?? []
            guard !arr.contains(where: { $0.id == messageId }) else { return }
            arr.append(MessageDTO(id: messageId, sessionId: sessionId, role: "assistant", content: "", status: "streaming", dataClass: "personal", metadata: nil, createdAt: LocalTimestampFormatter.isoString(from: Date()), updatedAt: nil))
            sideMessagesBySession[sessionId] = arr
        }
    }

    func removeMessages(sessionId: String, ids: [String]) {
        guard !ids.isEmpty else { return }
        let removed = Set(ids)
        if sessionId == mainSession?.id {
            historySeq &+= 1
            mainMessages.removeAll { removed.contains($0.id) }
        } else { sideMessagesBySession[sessionId]?.removeAll { removed.contains($0.id) } }
        for id in removed {
            pendingTextDeltas["\(sessionId)|\(id)"] = nil
            pendingReasoningDeltas[id] = nil
            streamingTurn.clear(messageId: id)
            failedSends[id] = nil
        }
    }

    func upsertMessage(sessionId: String, message: MessageDTO) {
        let isMain = sessionId == mainSession?.id
        if isMain {
            if let i = mainMessages.firstIndex(where: { $0.id == message.id }) { mainMessages[i] = message } else { mainMessages.append(message) }
        } else if isTrackedSide(sessionId) {
            var arr = sideMessagesBySession[sessionId] ?? []
            if let i = arr.firstIndex(where: { $0.id == message.id }) { arr[i] = message } else { arr.append(message) }
            sideMessagesBySession[sessionId] = arr
        }
        if message.status == "streaming" {
            if !message.content.isEmpty {
                streamingTurn.setContent(message.content, for: message.id, sessionId: sessionId, isMain: isMain)
            }
        } else {
            streamingTurn.clear(messageId: message.id)
        }
    }

    private func enqueueTextDelta(sessionId: String, messageId: String, delta: String) {
        guard !delta.isEmpty else { return }
        let key = "\(sessionId)|\(messageId)"
        if var existing = pendingTextDeltas[key] {
            existing.text += delta
            pendingTextDeltas[key] = existing
        } else {
            pendingTextDeltas[key] = (sessionId, messageId, delta)
        }
        scheduleDeltaFlush()
    }

    private func enqueueReasoningDelta(sessionId: String, messageId: String, delta: String) {
        guard !delta.isEmpty else { return }
        if var existing = pendingReasoningDeltas[messageId] {
            existing.text += delta
            pendingReasoningDeltas[messageId] = existing
        } else {
            pendingReasoningDeltas[messageId] = (sessionId, messageId, delta)
        }
        scheduleDeltaFlush()
    }

    private func scheduleDeltaFlush() {
        guard deltaFlushTask == nil else { return }
        deltaFlushTask = Task { @MainActor [weak self] in
            // Short 12ms coalesce window feeds the 60Hz VSync reveal pacer with minimal latency.
            try? await Task.sleep(nanoseconds: 12_000_000)
            guard !Task.isCancelled else { return }
            self?.flushPendingDeltas()
        }
    }

    private func flushPendingDeltas() {
        deltaFlushTask?.cancel()
        deltaFlushTask = nil
        if !pendingTextDeltas.isEmpty {
            let batch = pendingTextDeltas
            pendingTextDeltas.removeAll(keepingCapacity: true)
            for entry in batch.values {
                appendDelta(sessionId: entry.sessionId, messageId: entry.messageId, delta: entry.text)
            }
        }
        if !pendingReasoningDeltas.isEmpty {
            let batch = pendingReasoningDeltas
            pendingReasoningDeltas.removeAll(keepingCapacity: true)
            for entry in batch.values {
                ensureStreamingPlaceholder(sessionId: entry.sessionId, messageId: entry.messageId)
                let isMain = entry.sessionId == mainSession?.id
                streamingTurn.appendReasoning(entry.text, for: entry.messageId, sessionId: entry.sessionId, isMain: isMain)
                if isMain { if !isSendingMain { isSendingMain = true } }
                else if isTrackedSide(entry.sessionId) { setSendingSide(true, for: entry.sessionId) }
            }
        }
    }

    private func appendDelta(sessionId: String, messageId: String, delta: String) {
        ensureStreamingPlaceholder(sessionId: sessionId, messageId: messageId)
        if sessionId == mainSession?.id, let existing = mainMessages.first(where: { $0.id == messageId }) {
            streamingTurn.appendDelta(delta, for: messageId, baseContent: existing.content, sessionId: sessionId, isMain: true)
        } else if isTrackedSide(sessionId), let existing = sideMessagesBySession[sessionId]?.first(where: { $0.id == messageId }) {
            streamingTurn.appendDelta(delta, for: messageId, baseContent: existing.content, sessionId: sessionId, isMain: false)
        }
    }

    public func setApprovalLayer(_ layer: ApprovalLayer, for id: String, surface: String = "dialogue") { approvalLayers[id] = layer }
    public func approvalLayer(for id: String) -> ApprovalLayer { approvalLayers[id] ?? .summary }

    public func showToast(_ text: String) {
        toastTask?.cancel()
        withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) { toastMessage = text }
        toastTask = Task {
            try? await Task.sleep(nanoseconds: 2_800_000_000)
            guard !Task.isCancelled else { return }
            withAnimation(.easeOut(duration: 0.2)) { toastMessage = nil }
        }
    }
}

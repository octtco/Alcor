import Foundation

// MARK: - Resilient JSON Value for Dynamic Backend Metadata

public enum JSONValue: Codable, Equatable, Sendable {
    case string(String), number(Double), bool(Bool), object([String: JSONValue]), array([JSONValue]), null

    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else if let a = try? c.decode([JSONValue].self) { self = .array(a) }
        else if let o = try? c.decode([String: JSONValue].self) { self = .object(o) }
        else { self = .null }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .string(let s): try c.encode(s)
        case .number(let n): try c.encode(n)
        case .bool(let b): try c.encode(b)
        case .object(let o): try c.encode(o)
        case .array(let a): try c.encode(a)
        case .null: try c.encodeNil()
        }
    }

    public var stringValue: String? { if case .string(let s) = self { return s }; return nil }
    public var boolValue: Bool? { if case .bool(let b) = self { return b }; return nil }
    public var numberValue: Double? { if case .number(let n) = self { return n }; return nil }
    public var objectValue: [String: JSONValue]? { if case .object(let o) = self { return o }; return nil }
    public var arrayValue: [JSONValue]? { if case .array(let a) = self { return a }; return nil }
}

// MARK: - System Status & Budget

public struct ProviderInfoDTO: Codable, Equatable, Sendable {
    public let name: String?
    public let model: String?
    public let isMock: Bool?
}

public struct BudgetSummaryDTO: Codable, Equatable, Sendable {
    public let dayUtc: String?
    public let dailyLimitUsd: Double?
    public let settledUsd: Double?
    public let remainingUsd: Double?
    public let promptCacheHitRate: Double?
}

public struct TraceHealthSnapshotDTO: Codable, Equatable, Sendable {
    public let ok: Bool?
    public let degraded: Bool?
    public let reason: String?
    public let lastDegradedAt: String?
    public let lastDegradedReason: String?
    public let queuedOps: Int?
    public let droppedOps: Int?
    public let spoolFiles: Int?
    public let fingerprintId: String?
    public let debugWireCapture: String?
    public let sidecarPath: String?
}

public struct ClientDiagnosticsResponseDTO: Codable, Equatable, Sendable {
    public let ok: Bool
    public let traceId: String?
}

public struct StatusResponseDTO: Codable, Equatable, Sendable {
    public let online: Bool?
    public let slice: String?
    public let startedAt: String?
    public let provider: ProviderInfoDTO?
    public let budget: BudgetSummaryDTO?
    public let pauseAllBackground: Bool?
    public let restorePaused: Bool?
    public let restorePausedReason: String?
    public let pendingInboxCount: Int?
    public let chatControls: Bool?
    public let lastBackupAt: String?
    public let device: LocalDeviceIdentityDTO?
    public let latestEventSeq: Int?
    public let connectedDevices: [ConnectedDeviceDTO]?
    public let traceDegraded: Bool?
    public let traceHealth: TraceHealthSnapshotDTO?
}

public struct LocalDeviceIdentityDTO: Codable, Equatable, Sendable {
    public let deviceId: String
    public let label: String
    public let platform: String
    public let createdAt: String?
}

public struct DeviceContextDTO: Codable, Equatable, Sendable {
    public let deviceId: String
    public let platform: String
    public let label: String?
    public let clientVersion: String?
}

public struct ConnectedDeviceDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { connectionId }
    public let connectionId: String
    public let device: DeviceContextDTO
    public let connectedAt: String
    public let lastSeenAt: String
    public let focused: Bool
    public let activeSessionId: String?
}

public struct SyncStatusDTO: Codable, Equatable, Sendable {
    public let device: LocalDeviceIdentityDTO
    public let latestSyncClock: String?
    public let latestEventSeq: Int
    public let connectedDevices: [ConnectedDeviceDTO]
    public let transport: String?
}

public struct ConflictPayloadDTO: Codable, Equatable, Sendable {
    public let conflict: Bool?
    public let error: String?
    public let expectedHash: String?
    public let diskHash: String?
    public let diskContent: String?
    public let conflictPath: String?
}

public struct LearningSettingsDTO: Codable, Equatable, Sendable {
    public let autoLearningEnabled: Bool
    public let outboxPending: Int?
}

public struct CognitiveVisibilityDTO: Codable, Equatable, Sendable {
    public let kind: String
    public let id: String?
}

public struct CognitiveDocDTO: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let version: Int
    public let kind: String
    public let key: String?
    public let entityKey: String?
    public let title: String
    public let body: String
    public let state: String
    public let currentStatus: String?
    public let scope: [String: String]?
    public let visibility: CognitiveVisibilityDTO?
    public let authority: String?
    public let sourceRefs: [String]?
    public let contentHash: String
    public let relPath: String
    public let originDeviceId: String?
    public let syncClock: String?
    public let createdAt: String?
    public let updatedAt: String
    public let diagnostic: String?
}

public struct CognitiveConflictDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { relPath }
    public let relPath: String
    public let baseRelPath: String
    public let itemId: String?
    public let title: String
    public let conflictBody: String
    public let localBody: String
    public let localHash: String
    public let conflictHash: String
    public let updatedAt: String
}

public struct CognitiveVaultBundleDTO: Codable, Equatable, Sendable {
    public let docs: [CognitiveDocDTO]
    public let conflicts: [CognitiveConflictDTO]
}

public struct CognitiveDocUpdateResponseDTO: Codable, Sendable {
    public let document: CognitiveDocDTO
}

public struct ObjectRegistryEntryDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { objectId }
    public let objectId: String
    public let kind: String
    public let stableKey: String
    public let currentPath: String?
    public let contentHash: String?
    public let title: String
    public let updatedAt: String
}

public struct RailUserPrefDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { objectId }
    public let objectId: String
    public let pinned: Bool
    public let pinOrder: Int
    public let hidden: Bool
    public let lastVisitedAt: String?
    public let updatedAt: String
}

public struct RailPrefsBundleDTO: Codable, Equatable, Sendable {
    public let prefs: [RailUserPrefDTO]
    public let objects: [ObjectRegistryEntryDTO]
}

public struct ManifestBackupSnapshotDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { name ?? snapshotDir }
    public let name: String?
    public let snapshotDir: String
    public let manifestPath: String?
    public let reason: String?
    public let fileCount: Int
    public let createdAt: String

    public var displayName: String {
        if let name, !name.isEmpty { return name }
        return (snapshotDir as NSString).lastPathComponent
    }
}

public struct ManifestBackupResponseDTO: Codable, Sendable {
    public let snapshot: ManifestBackupSnapshotDTO
}

public struct ManifestBackupsListResponseDTO: Codable, Sendable {
    public let snapshots: [ManifestBackupSnapshotDTO]
}

public struct ManifestRestoreResultDTO: Codable, Equatable, Sendable {
    public let ok: Bool
    public let restoredFrom: String?
    public let restorePaused: Bool?
    public let missingFiles: [String]?
    public let corruptedFiles: [String]?
    public let scrubbedRevokedFiles: Int?
    public let scrubbedRevokedSnapshots: Int?
    public let rebuiltIndexCount: Int?
    public let scrubbedAuditEvents: Int?
    public let mergedTraceTombstones: Int?
    public let tombstonedTraceBlobs: Int?
    public let orphanedTracesAfterRestore: Int?
    public let error: String?
}

public struct ManifestRestoreResponseDTO: Codable, Equatable, Sendable {
    public let result: ManifestRestoreResultDTO
    public let snapshots: [ManifestBackupSnapshotDTO]?
}

public struct AcpAgentProfileDTO: Codable, Equatable, Sendable {
    public let agentId: String
    public let enabled: Bool?
    public let nodeId: String?
    public let roleTag: String?
    public let binaryPath: String?
    public let customArgs: String?
    public let mode: String?
    public let model: String?
    public let effort: String?
    public let sandbox: Bool?
    public let worktreeIsolation: Bool?
    public let timeoutSec: Int?
}

public struct ExternalExecutorSettingsDTO: Codable, Equatable, Sendable {
    public let codingExecutor: String
    public let acpAgentId: String
    public let acpBinaryPath: String
    public let acpCustomArgs: String
    public let acpMode: String
    public let acpModel: String
    public let acpEffort: String
    public let acpSandbox: Bool
    public let acpWorktreeIsolation: Bool
    public let acpTimeoutSec: Int
    public let acpIdleTtlSec: Int
    public let acpProfiles: [String: AcpAgentProfileDTO]?
}

public struct AcpAgentPresetDTO: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let displayName: String
    public let protocolName: String?
    public let installCommand: String
    public let description: String

    enum CodingKeys: String, CodingKey {
        case id, displayName, installCommand, description
        case protocolName = "protocol"
    }
}

public struct AcpAgentStatusDTO: Codable, Equatable, Sendable {
    public let agentId: String
    public let displayName: String
    public let protocolName: String?
    public let available: Bool
    public let authenticated: Bool
    public let version: String?
    public let binaryPath: String?
    public let commandPreview: String?
    public let installCommand: String
    public let detail: String

    enum CodingKeys: String, CodingKey {
        case agentId, displayName, available, authenticated, version, binaryPath, commandPreview, installCommand, detail
        case protocolName = "protocol"
    }
}

public struct ExecutorSettingsSnapshotDTO: Codable, Equatable, Sendable {
    public let settings: ExternalExecutorSettingsDTO
    public let acpStatus: AcpAgentStatusDTO
    public let acpStatuses: [String: AcpAgentStatusDTO]?
    public let acpPresets: [AcpAgentPresetDTO]?
}

public struct AcpProbeResponseDTO: Codable, Sendable {
    public let acpStatus: AcpAgentStatusDTO
}

public struct AcpTaskKindStatsDTO: Codable, Equatable, Sendable {
    public let totalRuns: Int
    public let completedRuns: Int
    public let failedRuns: Int
    public let pausedRuns: Int
    public let reworkCount: Int
    public let avgDurationMs: Double
}

public struct AcpEmpiricalStatsDTO: Codable, Equatable, Sendable {
    public let totalRuns: Int
    public let completedRuns: Int
    public let failedRuns: Int
    public let pausedRuns: Int
    public let reworkCount: Int
    public let avgDurationMs: Double
    public let byTaskKind: [String: AcpTaskKindStatsDTO]?
    public let lastRunAt: String?
}

public struct AcpRosterEntryDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { "\(nodeId)::\(agentId)" }
    public let nodeId: String
    public let agentId: String
    public let displayName: String
    public let enabled: Bool
    public let roleTag: String?
    public let model: String?
    public let mode: String?
    public let effort: String?
    public let sandbox: Bool?
    public let worktreeIsolation: Bool?
    public let available: Bool
    public let authenticated: Bool
    public let ready: Bool
    public let version: String?
    public let previousVersion: String?
    public let binaryPath: String?
    public let commandPreview: String?
    public let detail: String?
    public let needsResearch: Bool?
    public let versionChangedAt: String?
    public let lastProbedAt: String?
    public let stats: AcpEmpiricalStatsDTO?
}

public struct AcpRosterSnapshotDTO: Codable, Equatable, Sendable {
    public let generatedAt: String
    public let defaultNodeId: String
    public let defaultAgentId: String
    public let codingExecutor: String
    public let entries: [AcpRosterEntryDTO]
    public let readyCount: Int
    public let needsResearchAgents: [String]?
}

// MARK: - Phase 3 Multi-Device Thin Nodes (alcor-node) & Offline Waiting Queue

public struct DeviceHubInfoDTO: Codable, Equatable, Sendable {
    public let deviceId: String
    public let label: String
    public let platform: String
    public let mode: String
}

public struct DeviceNodeAcpCapabilityDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { agentId }
    public let agentId: String
    public let available: Bool
    public let authenticated: Bool
    public let version: String?
    public let binaryPath: String?
    public let detail: String?
}

public struct DeviceNodeCapabilitiesDTO: Codable, Equatable, Sendable {
    public let acpAgents: [DeviceNodeAcpCapabilityDTO]
    public let pim: Bool
    public let worktree: Bool
    public let workspaceRoot: String?
}

public struct DeviceNodeDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { nodeId }
    public let nodeId: String
    public let label: String
    public let platform: String
    public let isLocal: Bool
    public let online: Bool
    public let enabled: Bool
    public let revoked: Bool
    public let capabilities: DeviceNodeCapabilitiesDTO
    public let activeTaskCount: Int
    public let lastSeenAt: String?
    public let connectedAt: String?
    public let tokenMasked: String?
    public let hostname: String?
    public let nodeVersion: String?
}

public struct WaitingWorkSessionDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { workSessionId }
    public let workSessionId: String
    public let title: String
    public let waitingForNodeId: String
    public let nodePolicy: String
    public let since: String?
    public let reason: String?
    public let agentId: String?
    public let dataClass: String?
}

public struct NodesListResponseDTO: Codable, Equatable, Sendable {
    public let hub: DeviceHubInfoDTO
    public let nodes: [DeviceNodeDTO]
    public let waitingWorkSessions: [WaitingWorkSessionDTO]
}

public struct NodePairResponseDTO: Codable, Equatable, Sendable {
    public let nodeId: String
    public let label: String
    public let token: String
    public let tokenMasked: String
    public let issuedAt: String
    public let connectHint: String

    public var fullConnectCommand: String {
        connectHint.replacingOccurrences(of: "<NODE_TOKEN>", with: token)
    }
}

public struct NodeRevokeResponseDTO: Codable, Equatable, Sendable {
    public let ok: Bool
    public let nodeId: String
    public let revoked: Bool
    public let disconnected: Bool
}

public struct NodeDrainResponseDTO: Codable, Equatable, Sendable {
    public let nodeId: String
    public let resumedWorkSessionIds: [String]
}

// MARK: - Phase 2A Controlled Self-Evolution Proposals

public struct SelfEvolutionPathFenceViolationDTO: Codable, Equatable, Sendable {
    public let rawPath: String
    public let normalizedPath: String
    public let code: String
    public let reason: String
}

public struct SelfEvolutionVerifySummaryDTO: Codable, Equatable, Sendable {
    public let ok: Bool
    public let exitCode: Int?
    public let durationMs: Double?
    public let outputPreview: String?
    public let artifactPath: String?
    public let ranAt: String?
}

public struct SelfEvolutionCrossReviewDTO: Codable, Equatable, Sendable {
    public let reviewerAgentId: String
    public let verdict: String
    public let summary: String
    public let findings: [String]?
    public let workSessionId: String?
    public let allowSameAgentFallback: Bool?
    public let reviewedAt: String?
}

public struct SelfEvolutionProposalDTO: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let summary: String
    public let rationale: String?
    public let category: String?
    public let status: String
    public let evidenceRefs: [String]?
    public let implementerAgentId: String?
    public let reviewerAgentId: String?
    public let targetFiles: [String]?
    public let sessionId: String?
    public let baseCommitSha: String?
    public let headSha: String?
    public let patchSha256: String?
    public let branchName: String?
    public let worktreePath: String?
    public let changedFiles: [String]?
    public let pathFencePassed: Bool?
    public let pathFenceViolations: [SelfEvolutionPathFenceViolationDTO]?
    public let verifyPassed: Bool?
    public let verifySummary: SelfEvolutionVerifySummaryDTO?
    public let crossReview: SelfEvolutionCrossReviewDTO?
    public let approvalId: String?
    public let preMergeHeadSha: String?
    public let mergedCommitSha: String?
    public let rollbackReason: String?
    public let rollbackBlockedReason: String?
    public let requiresManualIntervention: Bool?
    public let rejectionReason: String?
    public let failureReason: String?
    public let createdAt: String?
    public let updatedAt: String?

    public var needsManualIntervention: Bool {
        status == "rollback_failed" || requiresManualIntervention == true
    }
}

public struct SelfEvolutionProposalEnvelopeDTO: Codable, Sendable {
    public let proposal: SelfEvolutionProposalDTO
}

public struct SelfEvolutionProposalsListResponseDTO: Codable, Sendable {
    public let proposals: [SelfEvolutionProposalDTO]
}

public struct SelfEvolutionRetryResponseDTO: Codable, Equatable, Sendable {
    public let started: Bool
    public let proposal: SelfEvolutionProposalDTO?
    public let message: String?
    public let error: String?
    public let skippedReason: String?

    public init(
        started: Bool,
        proposal: SelfEvolutionProposalDTO? = nil,
        message: String? = nil,
        error: String? = nil,
        skippedReason: String? = nil
    ) {
        self.started = started
        self.proposal = proposal
        self.message = message
        self.error = error
        self.skippedReason = skippedReason
    }
}

public struct AutoEvolutionSettingsDTO: Codable, Equatable, Sendable {
    public let enabled: Bool
    public let maxProposalsPerDay: Int
    public let todayCount: Int?
    public let inFlight: Bool?
    public let lastRunAt: String?
    public let lastSummary: String?

    public init(
        enabled: Bool,
        maxProposalsPerDay: Int,
        todayCount: Int? = nil,
        inFlight: Bool? = nil,
        lastRunAt: String? = nil,
        lastSummary: String? = nil
    ) {
        self.enabled = enabled
        self.maxProposalsPerDay = maxProposalsPerDay
        self.todayCount = todayCount
        self.inFlight = inFlight
        self.lastRunAt = lastRunAt
        self.lastSummary = lastSummary
    }
}

// MARK: - Phase 2B Segmented Context Compression & Working State

public struct ContextOutlineEntryDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { ref }
    public let kind: String
    public let ref: String
    public let blockId: String?
    public let messageId: String?
    public let range: String?
    public let startRef: String?
    public let endRef: String?
    public let role: String
    public let topic: String?
    public let coveredCount: Int?
    public let createdAt: String
    public let dataClass: String
    public let preview: String
    public let estimatedTokens: Int
    public let compressible: Bool
}

public struct ContextOutlineSnapshotDTO: Codable, Equatable, Sendable {
    public let sessionId: String
    public let generatedAt: String
    public let totalMessages: Int
    public let activeBlockCount: Int
    public let uncompressedCount: Int
    public let compressedMessageCount: Int
    public let protectedTailStartRef: String?
    public let contextWindowTokens: Int
    public let estimatedRawTokens: Int
    public let estimatedProjectedTokens: Int
    public let savedTokens: Int
    public let occupancyRatio: Double
    public let truncated: Bool
    public let entries: [ContextOutlineEntryDTO]
}

public struct ContextWorkingTodoDTO: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public var text: String
    public var status: String

    public init(id: String = "t_" + String(UUID().uuidString.prefix(8)).lowercased(), text: String, status: String = "pending") {
        self.id = id
        self.text = text
        self.status = status
    }
}

public struct ContextWorkingStateDTO: Codable, Equatable, Sendable {
    public let sessionId: String
    public var goal: String
    public var notes: [String]
    public var todos: [ContextWorkingTodoDTO]
    public let dataClass: String?
    public let sourceMessageIds: [String]?
    public let updatedAt: String
}

public struct ContextWorkingStateEnvelopeDTO: Codable, Equatable, Sendable {
    public let workingState: ContextWorkingStateDTO
}

public struct ContextReadRangeItemDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { "\(ref):\(messageId)" }
    public let ref: String
    public let messageId: String
    public let role: String
    public let createdAt: String
    public let dataClass: String
    public let content: String
}

public struct ContextReadRangeResultDTO: Codable, Equatable, Sendable {
    public let sessionId: String
    public let rangeLabel: String
    public let totalMatched: Int
    public let truncated: Bool
    public let items: [ContextReadRangeItemDTO]
}

// MARK: - Core Wire DTOs (Guarded 1-field-per-line by arch_guard.test.ts)

public struct SessionDTO: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let botId: String?
    public let kind: String
    public let title: String
    public let status: String
    public let channel: String?
    public let dataClass: String?
    public let isPrimary: Bool?
    let taskSpecJson: String?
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
    public var canRegenerate: Bool {
        isAssistant && metadata?["manualReminder"] == nil && status != "streaming" && !isSystemError && !isDistilled && !isWorkerDigest
            && metadata?["workClarification"] == nil && metadata?["workSessionCard"] == nil
    }
    public var isProactive: Bool { metadata?["proactive"]?.boolValue == true }
    public var isWorkerDigest: Bool { metadata?["workerDigest"] != nil }

    /// Serialized JSON dictionary of `metadata["cardRecords"]` keyed by card digest for offline `simple-intelligent-ui` host.
    public var cardRecordsJSONString: String? {
        guard let val = metadata?["cardRecords"] else { return nil }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        guard let data = try? encoder.encode(val),
              let str = String(data: data, encoding: .utf8) else {
            return nil
        }
        return str
    }

    public var workClarificationSessionId: String? { metadata?["workClarification"]?.objectValue?["workSessionId"]?.stringValue }
    public var workerDigestSessionId: String? { metadata?["workerDigest"]?.objectValue?["workSessionId"]?.stringValue }
    public var workerDigestStatus: String? {
        metadata?["workerDigest"]?.objectValue?["finalStatus"]?.stringValue ?? metadata?["factCard"]?.objectValue?["status"]?.stringValue
    }
    public var workerDigestArtifactId: String? {
        metadata?["workerDigest"]?.objectValue?["artifactId"]?.stringValue
            ?? metadata?["factCard"]?.objectValue?["artifacts"]?.arrayValue?.first?.objectValue?["id"]?.stringValue
    }

    public var workClarificationQuestion: String? {
        guard let q = metadata?["workClarification"]?.objectValue?["question"]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines),
              !q.isEmpty else { return nil }
        return q
    }

    public var isSystemContinuation: Bool {
        guard isUser else { return false }
        if metadata?["systemContinuation"]?.boolValue == true { return true }
        if metadata?["userAuthored"]?.boolValue == true { return false }
        let t = content.trimmingCharacters(in: .whitespacesAndNewlines)
        return t.hasPrefix("[系统通知：用户已批准") || t.hasPrefix("[系统通知：用户已在对话提权卡片中批准")
    }

    public var systemContinuationToolName: String? {
        guard isSystemContinuation else { return nil }
        let t = content.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let end = t.firstIndex(of: "]") else { return nil }
        let header = String(t[..<end])
        return header.components(separatedBy: " ").last?.components(separatedBy: "（").first
    }

    public var systemContinuationStatus: String {
        let header = content.prefix { $0 != "\n" }
        if header.contains("（状态：failed）") || header.contains("（状态：rejected）") { return "failed" }
        if header.contains("（状态：unknown）") { return "unknown" }
        return "completed"
    }

    public var parsedUserAttachments: (prompt: String, attachments: [ParsedMessageAttachment]) {
        guard isUser, content.contains("[用户主动附带文件") else { return (content, []) }
        let sections = content.components(separatedBy: "\n\n[用户主动附带文件")
        let lead = sections.first?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let rawBlocks = sections.count > 1 ? Array(sections.dropFirst()).map { "[用户主动附带文件" + $0 } : [content]
        let attachments: [ParsedMessageAttachment] = rawBlocks.compactMap { block in
            let lines = block.components(separatedBy: .newlines)
            guard let header = lines.first, header.hasPrefix("[用户主动附带文件") else { return nil }
            var name = "附带文件", wp = ""
            if let colon = header.firstIndex(of: ":") ?? header.firstIndex(of: "：") {
                var tail = String(header[header.index(after: colon)...]).trimmingCharacters(in: .whitespacesAndNewlines)
                if tail.hasSuffix("]") { tail.removeLast() }
                if !tail.isEmpty { name = tail }
            }
            for line in lines.dropFirst().prefix(4) where line.hasPrefix("工作区路径") {
                wp = line.replacingOccurrences(of: "工作区路径：", with: "").replacingOccurrences(of: "工作区路径:", with: "").trimmingCharacters(in: .whitespacesAndNewlines)
                break
            }
            return ParsedMessageAttachment(name: name, workspacePath: wp)
        }
        return (lead.hasPrefix("[用户主动附带文件") ? "" : lead, attachments)
    }

    public var attachedImages: [MessageImageAttachmentDTO] {
        guard let arr = metadata?["images"]?.arrayValue, !arr.isEmpty else { return [] }
        return arr.compactMap(MessageImageAttachmentDTO.from(jsonValue:))
    }
    public var inlineApprovals: [ApprovalDTO] {
        guard let arr = metadata?["inlineApprovals"]?.arrayValue, !arr.isEmpty else { return [] }
        return arr.compactMap(ApprovalDTO.from(jsonValue:))
    }
    public var reasoningSummary: String? {
        let s = metadata?["reasoningSummary"]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return s.isEmpty ? nil : s
    }
    public var isSteered: Bool { metadata?["steered"]?.boolValue == true }
    public var isTruncated: Bool { metadata?["truncated"]?.boolValue == true }
    public var isSystemError: Bool {
        status == "error" || metadata?["systemError"]?.boolValue == true || metadata?["errorCode"] != nil
            || metadata?["errorMessage"] != nil || content.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("[错误]")
    }
    public var systemErrorCode: String? { metadata?["errorCode"]?.stringValue }
    public var systemErrorDetail: String {
        if let exp = metadata?["errorMessage"]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines), !exp.isEmpty { return exp }
        let t = content.trimmingCharacters(in: .whitespacesAndNewlines)
        if let range = t.range(of: "\n\n[错误]") { return String(t[range.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines) }
        return t.hasPrefix("[错误]") ? String(t.dropFirst("[错误]".count)).trimmingCharacters(in: .whitespacesAndNewlines) : t
    }
    public var partialAssistantContent: String {
        guard isSystemError else { return content }
        if let exp = metadata?["partialContent"]?.stringValue { return exp.trimmingCharacters(in: .whitespacesAndNewlines) }
        let t = content.trimmingCharacters(in: .whitespacesAndNewlines)
        if let range = t.range(of: "\n\n[错误]") { return String(t[..<range.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines) }
        return ""
    }
    public var errorProviderModel: String? {
        let parts = [metadata?["provider"]?.stringValue, metadata?["model"]?.stringValue]
            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
    public var distilledSessionId: String? { metadata?["sideChatDistillation"]?.objectValue?["sessionId"]?.stringValue }
    public var traceId: String? { metadata?["traceId"]?.stringValue }
    public var displayTime: String { LocalTimestampFormatter.timeOnly(from: createdAt) }
    public func displayDateHeader(isZh: Bool) -> String { LocalTimestampFormatter.dialogueHeader(from: createdAt, isZh: isZh) }

    public var traceSteps: [TraceStepItem] {
        if let card = metadata?["factCard"]?.objectValue, let items = card["items"]?.arrayValue, !items.isEmpty {
            let status = TraceStepStatus.fromBackend(card["status"]?.stringValue ?? "completed")
            var steps = [TraceStepItem(id: "\(id)-summary", title: card["title"]?.stringValue ?? "已完成 \(items.count) 项核查", subtitle: TraceStepStatus.summarySubtitle(status: status, count: items.count), meta: "\(items.count) 项", isSummary: true, status: status)]
            for (idx, item) in items.enumerated() {
                let obj = item.objectValue ?? [:], rawStatus = obj["status"]?.stringValue ?? "completed"
                steps.append(TraceStepItem(id: "\(id)-step-\(idx)", title: ToolDisplayHelper.friendlyTitle(for: obj["label"]?.stringValue ?? "步骤 \(idx + 1)"), subtitle: obj["detail"]?.stringValue ?? rawStatus, meta: TraceStepStatus.shortLabel(rawStatus), isSummary: false, status: TraceStepStatus.fromBackend(rawStatus)))
            }
            return steps
        }
        guard let arr = metadata?["toolTrace"]?.arrayValue, !arr.isEmpty else { return [] }
        let awaitCnt = arr.filter { $0.objectValue?["status"]?.stringValue == "awaiting_approval" }.count
        let failCnt = arr.filter { ["failed", "rejected"].contains($0.objectValue?["status"]?.stringValue ?? "") }.count
        let unkCnt = arr.filter { $0.objectValue?["status"]?.stringValue == "unknown" }.count
        let doneCnt = arr.filter { $0.objectValue?["status"]?.stringValue == "completed" }.count
        let st: TraceStepStatus
        if unkCnt > 0 { st = .unknown }
        else if awaitCnt > 0 { st = .awaitingApproval }
        else if arr.contains(where: { $0.objectValue?["status"]?.stringValue == "paused" }) { st = .paused }
        else { st = failCnt > 0 && doneCnt == 0 ? .failed : .completed }
        let title = awaitCnt > 0 ? "已执行 \(arr.count) 步 · \(awaitCnt) 项待授权"
            : (unkCnt > 0 ? "已执行 \(arr.count) 步 · \(unkCnt) 项待核实"
            : (failCnt > 0 ? "已执行 \(arr.count) 步 · \(failCnt) 项异常" : "已执行 \(arr.count) 步工具核查"))
        var steps = [TraceStepItem(id: "\(id)-trace-summary", title: title, subtitle: TraceStepStatus.summarySubtitle(status: st, count: arr.count), meta: "\(arr.count) 步", isSummary: true, status: st)]
        for (idx, item) in arr.enumerated() {
            let obj = item.objectValue ?? [:], rawStatus = obj["status"]?.stringValue ?? "completed"
            let detail = obj["errorText"]?.stringValue ?? obj["argsPreview"]?.stringValue ?? obj["outputPreview"]?.stringValue ?? ""
            steps.append(TraceStepItem(id: "\(id)-trace-\(obj["callId"]?.stringValue ?? "\(idx)")", title: ToolDisplayHelper.friendlyTitle(for: obj["toolName"]?.stringValue ?? "tool"), subtitle: detail, meta: TraceStepStatus.shortLabel(rawStatus), isSummary: false, status: TraceStepStatus.fromBackend(rawStatus)))
        }
        return steps
    }
}

public struct MessageImageAttachmentDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { workspacePath }
    public let workspacePath: String
    public let basename: String
    public let mimeType: String
    public let sizeBytes: Int

    public init(workspacePath: String, basename: String, mimeType: String, sizeBytes: Int) {
        self.workspacePath = workspacePath; self.basename = basename; self.mimeType = mimeType; self.sizeBytes = sizeBytes
    }

    public static func from(jsonValue: JSONValue) -> MessageImageAttachmentDTO? {
        guard let obj = jsonValue.objectValue,
              let workspacePath = obj["workspacePath"]?.stringValue,
              let basename = obj["basename"]?.stringValue,
              let mimeType = obj["mimeType"]?.stringValue,
              let sizeNum = obj["sizeBytes"]?.numberValue,
              let sizeBytes = Int(exactly: sizeNum) else {
            return nil
        }
        return MessageImageAttachmentDTO(
            workspacePath: workspacePath,
            basename: basename,
            mimeType: mimeType,
            sizeBytes: sizeBytes
        )
    }

    public var formattedSize: String { ByteFormatHelper.format(sizeBytes) }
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

    public static func from(jsonValue: JSONValue) -> ApprovalDTO? {
        guard let obj = jsonValue.objectValue,
              let id = obj["id"]?.stringValue,
              let kind = obj["kind"]?.stringValue,
              let title = obj["title"]?.stringValue,
              let summary = obj["summary"]?.stringValue,
              let status = obj["status"]?.stringValue else {
            return nil
        }
        let sessionId: String?
        if let v = obj["sessionId"], v != .null {
            guard let s = v.stringValue else { return nil }
            sessionId = s
        } else {
            sessionId = nil
        }
        let toolExecutionId: String?
        if let v = obj["toolExecutionId"], v != .null {
            guard let s = v.stringValue else { return nil }
            toolExecutionId = s
        } else {
            toolExecutionId = nil
        }
        let details: [String: JSONValue]?
        if let v = obj["details"], v != .null {
            guard let d = v.objectValue else { return nil }
            details = d
        } else {
            details = nil
        }
        let createdAt: String?
        if let v = obj["createdAt"], v != .null {
            guard let s = v.stringValue else { return nil }
            createdAt = s
        } else {
            createdAt = nil
        }
        return ApprovalDTO(
            id: id,
            kind: kind,
            sessionId: sessionId,
            toolExecutionId: toolExecutionId,
            title: title,
            summary: summary,
            details: details,
            status: status,
            createdAt: createdAt
        )
    }

    public var reminderDraft: [String: JSONValue]? { details?["reminderDraft"]?.objectValue }
    public var isAcpPermission: Bool { details?["acpPermission"] != nil }
    public var isSelfEvolutionMerge: Bool {
        kind == "self_evolution_merge"
            || details?["approvalKind"]?.stringValue == "self_evolution_merge"
            || details?["selfEvolutionMerge"]?.boolValue == true
    }
    public var isIdentityProposal: Bool {
        !isSelfEvolutionMerge && (details?["docKey"] != nil || details?["proposalId"] != nil)
    }
    public var isUnknownSideEffect: Bool { kind == "unknown_side_effect" }
    public var supportsContinueInChat: Bool {
        !isIdentityProposal && !isSelfEvolutionMerge && !isUnknownSideEffect && toolExecutionId != nil
    }
    public var proposalId: String? { details?["revisionId"]?.stringValue ?? details?["proposalId"]?.stringValue }
    public var evolutionProposalId: String? { isSelfEvolutionMerge ? details?["proposalId"]?.stringValue : nil }
    public var evolutionBranchName: String? { details?["branchName"]?.stringValue }
    public var evolutionPatchSha256: String? { details?["patchSha256"]?.stringValue }
    public var evolutionChangedFiles: [String] {
        details?["changedFiles"]?.arrayValue?.compactMap(\.stringValue) ?? []
    }
    public var evolutionVerifyPassed: Bool { details?["verifyPassed"]?.boolValue == true }
    public var evolutionImplementerAgentId: String? { details?["implementerAgentId"]?.stringValue }
    public var evolutionReviewerAgentId: String? { details?["reviewerAgentId"]?.stringValue }
    public var evolutionReviewSummary: String? { details?["reviewSummary"]?.stringValue }
    public var evolutionReviewVerdict: String? { details?["reviewVerdict"]?.stringValue }

    public var browserActionSummary: String? {
        guard let tool = details?["toolName"]?.stringValue, ["browser_act", "browser_read"].contains(tool),
              let args = details?["args"]?.objectValue, let action = args["action"]?.stringValue else { return nil }
        let page = args["pageLabel"]?.stringValue.map { " · \($0)" } ?? ""
        var lines = [action + page]
        for key in ["url", "selector", "selectBy", "value", "scrollDeltaY", "waitForSelector", "waitForUrl", "keepPages"] {
            guard let value = args[key] else { continue }
            let text = value.arrayValue?.compactMap(\.stringValue).joined(separator: ", ") ?? Self.fmt(value)
            let preview = text.isEmpty ? "\"\"" : String(text.prefix(140)) + (text.count > 140 ? "…" : "")
            lines.append("\(key): \(preview)")
        }
        return lines.joined(separator: "\n")
    }

    public var diffText: String {
        if let diff = details?["diff"]?.stringValue ?? details?["diffText"]?.stringValue, !diff.isEmpty { return diff }
        guard let details, !details.isEmpty else { return summary }
        return details.sorted(by: { $0.key < $1.key }).map { k, v in
            if case .object(let nested) = v, !nested.isEmpty {
                return ([ "\(k):" ] + nested.sorted(by: { $0.key < $1.key }).map { "  \($0.key): \(Self.fmt($0.value))" }).joined(separator: "\n")
            }
            return "\(k): \(Self.fmt(v))"
        }.joined(separator: "\n")
    }

    public var kindLabel: String {
        if isSelfEvolutionMerge { return "自进化合入审批" }
        if isIdentityProposal { return "人设与档案修订" }
        switch kind {
        case "tool_approval": return "受控动作提权"
        case "unknown_side_effect": return "外部结果核实"
        default: return "待拍板确认"
        }
    }

    public var scopeHintZh: String {
        if isSelfEvolutionMerge { return "受控自进化补丁 · SHA-256 绑定与独立审查" }
        if isUnknownSideEffect { return "系统未盲目重试 · 请核实外部结果后标记" }
        if isIdentityProposal { return "核心认知文档修订 · 哈希绑定" }
        return "仅针对本次调用生效"
    }

    public var scopeHintEn: String {
        if isSelfEvolutionMerge { return "Controlled self-evolution patch · SHA-256 bound" }
        if isUnknownSideEffect { return "Not retried automatically · verify external outcome" }
        if isIdentityProposal { return "Core identity revision · hash bound" }
        return "Applies to this single action"
    }

    private static func fmt(_ v: JSONValue) -> String {
        switch v {
        case .string(let s): return s
        case .number(let n): return String(n)
        case .bool(let b): return b ? "true" : "false"
        case .null: return "null"
        case .array(let a): return "[\(a.count) items]"
        case .object(let o): return "{\(o.count) fields}"
        }
    }
}

// MARK: - Approvals, Chat, Work, Identity, Memory & Model Settings Envelopes

public struct ToolExecutionOutcomeDTO: Codable, Equatable, Sendable {
    public let id: String?
    public let toolName: String?
    public let status: String
    public let errorText: String?
}

public struct ApproveOutcomeDTO: Codable, Equatable, Sendable {
    public let execution: ToolExecutionOutcomeDTO?
    public let approval: ApprovalDTO?
    public let outputText: String?
}

public struct ApproveInboxResponseDTO: Codable, Sendable {
    public let outcome: ApproveOutcomeDTO?
    public let approval: ApprovalDTO?
    public let continuedSessionId: String?
    public let continuedMessageId: String?
    public let continuationError: String?
    public let resumedWork: Bool?
    public let proposal: SelfEvolutionProposalDTO?
    public let applied: Bool?
    public let evolutionProposalId: String?
    public let applyPath: String?
    public let error: String?
}

public struct RejectInboxResponseDTO: Codable, Sendable {
    public let approval: ApprovalDTO?
    public let proposal: SelfEvolutionProposalDTO?
}

public struct MainChatResponseDTO: Codable, Sendable {
    public let session: SessionDTO
    public let messages: [MessageDTO]
    public let hasMore: Bool?
    public let oldestMessageId: String?
    public let totalCount: Int?
    public let active: Bool?
    public let activeTurn: ActiveTurnSnapshotDTO?
    public let latestEventSeq: Int?
}

public struct MessageSearchResponseDTO: Codable, Sendable {
    public let query: String?
    public let results: [MessageSearchHitDTO]
}

public struct MessageSearchHitDTO: Codable, Identifiable, Sendable {
    public var id: String { message.id }
    public let message: MessageDTO
    public let sessionId: String
    public let sessionTitle: String?
    public let isSideChat: Bool?
    public let snippet: String?
}

public struct WorkspaceFileListResponseDTO: Codable, Sendable {
    public let workspaceRoot: String?
    public let files: [WorkspaceFileItemDTO]
}

public struct WorkspaceFileItemDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { path }
    public let path: String
    public let basename: String
    public let sizeBytes: Int
    public let updatedAt: String
    public let mimeType: String
    public let isText: Bool
    public let isImage: Bool
    public let snapshotsCount: Int
    public let objectId: String?
    public let contentHash: String?
}

public struct WorkspaceFileDetailDTO: Codable, Sendable {
    public let path: String
    public let basename: String
    public let sizeBytes: Int
    public let updatedAt: String
    public let mimeType: String
    public let isText: Bool
    public let isImage: Bool
    public let content: String?
    public let truncated: Bool?
    public let snapshotsCount: Int?
    public let objectId: String?
    public let contentHash: String?
}

public struct SendMessageResponseDTO: Codable, Sendable {
    public let mode: String?
    public let session: SessionDTO?
    public let userMessage: MessageDTO?
    public let supersededIds: [String]?
    public let accepted: Bool?
    public let needsRestrictedConfirm: Bool?
    public let summary: String?
    public let error: String?
}

public struct AbortSessionResponseDTO: Codable, Sendable { public let aborted: Bool? }
public struct SideChatsResponseDTO: Codable, Sendable { public let sideChats: [SideChatDTO] }
public struct SideChatEnvelopeDTO: Codable, Sendable { public let sideChat: SideChatDTO }
public struct InboxResponseDTO: Codable, Sendable { public let approvals: [ApprovalDTO] }
public struct ImportedImageResponseDTO: Codable, Sendable { public let image: MessageImageAttachmentDTO; public let url: String? }

public struct ImportedWorkspaceFileDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { workspacePath }
    public let workspacePath: String
    public let basename: String
    public let sizeBytes: Int
    public let preview: String
    public let fullIncluded: Bool
    public let content: String?
    public var formattedSize: String { ByteFormatHelper.format(sizeBytes) }
}

public struct WorkArtifactDTO: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let sessionId: String
    public let title: String
    public let kind: String
    public let content: String?
    public let version: Int
    public let updatedAt: String?
}

public struct BrowserStatusDTO: Codable, Equatable, Sendable {
    public let adapter: String
    public let available: Bool
    public let version: String?
    public let detail: String?
}

public struct BrowserStatusResponseDTO: Codable, Sendable { public let browser: BrowserStatusDTO }

public struct ToolDescriptorSummaryDTO: Codable, Identifiable, Equatable, Sendable {
    public let name: String
    public let description: String
    public let defaultPermission: String
    public let effectiveMode: String
    public let enabled: Bool
    public let sideEffect: Bool
    public var id: String { name }
}

public struct ToolsListResponseDTO: Codable, Sendable { public let tools: [ToolDescriptorSummaryDTO] }
public struct UpdateToolPolicyRequestDTO: Codable, Sendable { public let mode: String; public let enabled: Bool }
public struct UpdateToolPolicyResponseDTO: Codable, Sendable { public let tools: [ToolDescriptorSummaryDTO] }

public struct NotificationSettingsEnvelopeDTO: Codable, Sendable { public let bark: BarkSettingsDTO }
public struct TestPushResponseDTO: Codable, Sendable { public let ok: Bool }
public struct BarkSettingsDTO: Codable, Equatable, Sendable {
    public var enabled: Bool
    public var serverUrl: String
    public var group: String
    public var notifyOnWorkCompleted: Bool
    public var notifyOnWorkPaused: Bool
    public var notifyOnApprovalRequired: Bool
    public var notifyOnClarification: Bool
    public var quietHoursStart: String?
    public var quietHoursEnd: String?
    public let deviceKeyPresent: Bool
    public let deviceKeySource: String
    public let deviceKeyMasked: String?
}

public struct RoutinesListResponseDTO: Codable, Sendable { public let routines: [RoutineDTO] }
public struct RoutineEnvelopeDTO: Codable, Sendable { public let routine: RoutineDTO }
public struct RoutineRunResponseDTO: Codable, Sendable {
    public let routine: RoutineDTO
    public let workSession: SessionDTO
}
public struct RoutineScheduleDTO: Codable, Equatable, Sendable {
    public let kind: String
    public let time: String?
    public let weekday: Int?
    public let everyMinutes: Int?
}
public struct RoutineDTO: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let goal: String
    public let enabled: Bool
    public let schedule: RoutineScheduleDTO
    public let dataClass: String
    public let lastRunKey: String?
    public let lastRunAt: String?
    public let lastWorkSessionId: String?
    public let lastStatus: String
    public let lastError: String?
    public let createdAt: String
    public let updatedAt: String
}

public struct WorkListResponseDTO: Codable, Sendable {
    public let sessions: [SessionDTO]
    public let artifacts: [WorkArtifactDTO]?
}

public struct WorkSessionDetailEnvelopeDTO: Codable, Sendable { public let detail: WorkSessionDetailDTO }
public struct WorkSessionDetailDTO: Codable, Sendable {
    public let session: SessionDTO
    public let spec: WorkTaskSpecDTO?
    public let messages: [MessageDTO]?
    public let artifacts: [WorkArtifactDTO]?
    public let executions: [WorkExecutionDTO]?
    public let factCard: WorkFactCardDTO?
}

public struct WorkHandoffContextDTO: Codable, Equatable, Sendable {
    public let sourceWorkSessionId: String
    public let sourceTitle: String
    public let sourceExecutor: String?
    public let sourceAgentId: String?
    public let sourceStatus: String?
    public let worktreePath: String?
    public let branch: String?
    public let changedFiles: [String]?
    public let diffSummary: String?
    public let artifactSummary: String?
    public let deliverySummary: String?
}

public struct WorkTaskSpecDTO: Codable, Equatable, Sendable {
    public let goal: String?
    public let parentSessionId: String?
    public let profile: String?
    public let confirmedNotes: [String]?
    public let pendingUpdates: [WorkPendingUpdateDTO]?
    public let pendingClarification: WorkPendingClarificationDTO?
    public let clarificationCount: Int?
    public let pauseReason: String?
    public let executor: String?
    public let acpAgentId: String?
    public let worktreePath: String?
    public let worktreeBranch: String?
    public let changedFiles: [String]?
    public let diffSummary: String?
    public let handoffFromWorkSessionId: String?
    public let handoffContext: WorkHandoffContextDTO?
    public let nodeId: String?
    public let nodePolicy: String?
    public let waitingForNodeId: String?
    public let waitingForDeviceSince: String?
    public let waitingForDeviceReason: String?

    public init(
        goal: String? = nil,
        parentSessionId: String? = nil,
        profile: String? = nil,
        confirmedNotes: [String]? = nil,
        pendingUpdates: [WorkPendingUpdateDTO]? = nil,
        pendingClarification: WorkPendingClarificationDTO? = nil,
        clarificationCount: Int? = nil,
        pauseReason: String? = nil,
        executor: String? = nil,
        acpAgentId: String? = nil,
        worktreePath: String? = nil,
        worktreeBranch: String? = nil,
        changedFiles: [String]? = nil,
        diffSummary: String? = nil,
        handoffFromWorkSessionId: String? = nil,
        handoffContext: WorkHandoffContextDTO? = nil,
        nodeId: String? = nil,
        nodePolicy: String? = nil,
        waitingForNodeId: String? = nil,
        waitingForDeviceSince: String? = nil,
        waitingForDeviceReason: String? = nil
    ) {
        self.goal = goal
        self.parentSessionId = parentSessionId
        self.profile = profile
        self.confirmedNotes = confirmedNotes
        self.pendingUpdates = pendingUpdates
        self.pendingClarification = pendingClarification
        self.clarificationCount = clarificationCount
        self.pauseReason = pauseReason
        self.executor = executor
        self.acpAgentId = acpAgentId
        self.worktreePath = worktreePath
        self.worktreeBranch = worktreeBranch
        self.changedFiles = changedFiles
        self.diffSummary = diffSummary
        self.handoffFromWorkSessionId = handoffFromWorkSessionId
        self.handoffContext = handoffContext
        self.nodeId = nodeId
        self.nodePolicy = nodePolicy
        self.waitingForNodeId = waitingForNodeId
        self.waitingForDeviceSince = waitingForDeviceSince
        self.waitingForDeviceReason = waitingForDeviceReason
    }

    public var isWaitingForDevice: Bool {
        guard let target = waitingForNodeId?.trimmingCharacters(in: .whitespacesAndNewlines) else { return false }
        return !target.isEmpty
    }

    public func waitingDeviceLabel(zh: Bool) -> String? {
        guard let raw = waitingForNodeId?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else { return nil }
        if raw == "any_online" {
            return zh ? "等待可用设备上线" : "Waiting for an online device"
        }
        return zh ? "等待设备 \(raw) 上线" : "Waiting for \(raw)"
    }
}

public struct WorkPendingUpdateDTO: Codable, Equatable, Sendable {
    public let text: String?
    public let createdAt: String?
}

public struct WorkPendingClarificationDTO: Codable, Equatable, Sendable {
    public let question: String?
    public let requestedAt: String?
}

public struct WorkExecutionDTO: Codable, Identifiable, Sendable {
    public let args: [String: JSONValue]?
    public let id: String
    public let toolName: String?
    public let status: String?
    public let result: JSONValue?
    public let errorText: String?
    public let sideEffect: Bool?
    public let createdAt: String?
    public let updatedAt: String?

    public init(
        id: String,
        toolName: String? = nil,
        status: String? = nil,
        args: [String: JSONValue]? = nil,
        result: JSONValue? = nil,
        errorText: String? = nil,
        sideEffect: Bool? = nil,
        createdAt: String? = nil,
        updatedAt: String? = nil
    ) {
        self.id = id
        self.toolName = toolName
        self.status = status
        self.args = args
        self.result = result
        self.errorText = errorText
        self.sideEffect = sideEffect
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }
}

public struct WorkFactCardDTO: Codable, Sendable {
    public let title: String?
    public let status: String?
    public let succeededCount: Int?
    public let failedCount: Int?
    public let pendingCount: Int?
    public let unknownCount: Int?
}

public struct WorkControlEnvelopeDTO: Codable, Sendable { public let result: WorkControlResultDTO? }
public struct WorkControlResultDTO: Codable, Sendable {
    public let session: SessionDTO?
    public let effectTiming: String?
    public let disclosedSideEffects: [WorkDisclosedSideEffectDTO]?

    public var disclosure: String {
        ([effectTiming].compactMap { $0 } + (disclosedSideEffects ?? []).map { effect in
            "\(effect.toolName ?? "—") · \(TraceStepStatus.shortLabel(effect.status ?? "unknown"))"
        }).joined(separator: "\n")
    }
}

public struct WorkDisclosedSideEffectDTO: Codable, Sendable {
    public let id: String?
    public let toolName: String?
    public let status: String?
}

public struct IdentityDocDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { docKey }
    public let docKey: String
    public var content: String
    public var contentHash: String?
}
public struct IdentityListResponseDTO: Codable, Sendable { public let documents: [IdentityDocDTO] }

public struct MemoryDTO: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let kind: String?
    public let content: String
    public let scope: String?
    public let status: String?
    public let dataClass: String?
    public let sourceRefs: [String]?
    public let createdAt: String?
    public let updatedAt: String?
}

public struct MemoryCorrectionDTO: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let memoryId: String?
    public let rejectedClaim: String
    public let correctedTruth: String?
    public let createdAt: String
}

public struct MemoriesResponseDTO: Codable, Sendable {
    public let memories: [MemoryDTO]
    public let corrections: [MemoryCorrectionDTO]?
}

public struct AuditEventDTO: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let eventType: String
    public let actor: String?
    public let sessionId: String?
    public let dataClass: String?
    public let payload: [String: JSONValue]?
    public let createdAt: String

    enum CodingKeys: String, CodingKey {
        case id, eventType, actor, sessionId, dataClass, payload, createdAt
    }

    public init(
        id: String,
        eventType: String,
        actor: String? = nil,
        sessionId: String? = nil,
        dataClass: String? = nil,
        payload: [String: JSONValue]? = nil,
        createdAt: String
    ) {
        self.id = id
        self.eventType = eventType
        self.actor = actor
        self.sessionId = sessionId
        self.dataClass = dataClass
        self.payload = payload
        self.createdAt = createdAt
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        if let stringId = try? container.decode(String.self, forKey: .id) {
            self.id = stringId
        } else if let intId = try? container.decode(Int64.self, forKey: .id) {
            self.id = String(intId)
        } else {
            self.id = try container.decode(String.self, forKey: .id)
        }
        self.eventType = try container.decode(String.self, forKey: .eventType)
        self.actor = try container.decodeIfPresent(String.self, forKey: .actor)
        self.sessionId = try container.decodeIfPresent(String.self, forKey: .sessionId)
        self.dataClass = try container.decodeIfPresent(String.self, forKey: .dataClass)
        self.payload = try container.decodeIfPresent([String: JSONValue].self, forKey: .payload)
        self.createdAt = try container.decode(String.self, forKey: .createdAt)
    }
}

public struct AuditEventsResponseDTO: Codable, Sendable {
    public let events: [AuditEventDTO]
}

public struct ReasoningCapabilityDTO: Codable, Equatable, Sendable {
    public let mode: String
    public let supported: [String]
    public let defaultEffort: String?
    public let source: String?

    public init(mode: String, supported: [String], defaultEffort: String? = nil, source: String? = nil) {
        self.mode = mode
        self.supported = supported
        self.defaultEffort = defaultEffort
        self.source = source
    }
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
    public let reasoningCapability: ReasoningCapabilityDTO?
    public let reasoningSupportedEfforts: [String]?

    enum CodingKeys: String, CodingKey {
        case protocolName = "protocol"
        case model, name, isMock, inherited, secretPresent, baseUrl, vendor, secretName
        case allowCrossProviderRestricted, channelDataScope, reasoningEffort, reasoningSummary
        case reasoningCapability, reasoningSupportedEfforts
    }
}

public struct ProviderSecretStatusDTO: Codable, Equatable, Sendable {
    public let present: Bool
    public let source: String?
    public let maskedPreview: String?
}

public struct ModelSettingsInnerDTO: Codable, Equatable, Sendable {
    public let slots: [String: ModelSlotInfoDTO]?
    public let secrets: [String: ProviderSecretStatusDTO]?
    public let researchDailyBudgetUsd: Double?
    public let proactiveOutreachEnabled: Bool?
    public let proactiveDailyCap: Int?
    public let webUtilityDistillationEnabled: Bool?
}
public struct ModelSettingsEnvelopeDTO: Codable, Sendable { public let settings: ModelSettingsInnerDTO? }

public struct DiscoveredModelDTO: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let displayName: String?
    public let ownedBy: String?
    public let createdAt: Int?
    public let reasoningCapability: ReasoningCapabilityDTO?
}

public struct DiscoverModelsResponseDTO: Codable, Equatable, Sendable {
    public let endpoint: String
    public let protocolName: String?
    public let models: [DiscoveredModelDTO]

    enum CodingKeys: String, CodingKey {
        case endpoint
        case protocolName = "protocol"
        case models
    }
}

public struct BackupInfoDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { filename }
    public let filename: String
    public let sizeBytes: Int
    public let createdAt: String
    public let reason: String?
}

public struct BackupsListResponseDTO: Codable, Sendable {
    public let backups: [BackupInfoDTO]
}

public struct BackupVerificationDTO: Codable, Equatable, Sendable {
    public let ok: Bool
    public let integrity: String?
    public let error: String?
}

public struct BackupVerifyResponseDTO: Codable, Sendable {
    public let filename: String
    public let verification: BackupVerificationDTO
}

public struct IdentityVersionDTO: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let version: Int
    public let actor: String?
    public let rationale: String?
    public let status: String?
    public let createdAt: String?
}

public struct IdentityDocDetailDTO: Codable, Sendable {
    public let docKey: String
    public let content: String
    public let versions: [IdentityVersionDTO]?
}

// MARK: - Shared Helpers & Live Trace Types

public enum ByteFormatHelper {
    public static func format(_ bytes: Int) -> String {
        if bytes >= 1024 * 1024 { return String(format: "%.1f MB", Double(bytes) / (1024 * 1024)) }
        if bytes >= 1024 { return String(format: "%.1f KB", Double(bytes) / 1024) }
        return "\(bytes) B"
    }
}

public enum LocalTimestampFormatter {
    private final class CachedDate: NSObject {
        let date: Date?
        init(_ date: Date?) { self.date = date }
    }

    private static let lock = NSLock()
    private static let isoFrac: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    private static let isoStd: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f
    }()
    private static let timeFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "HH:mm"
        return f
    }()
    private static let zhSameYearFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_CN")
        f.dateFormat = "M月d日 HH:mm"
        return f
    }()
    private static let zhFullFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_CN")
        f.dateFormat = "yyyy年M月d日 HH:mm"
        return f
    }()
    private static let enSameYearFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US")
        f.dateFormat = "MMM d, HH:mm"
        return f
    }()
    private static let enFullFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US")
        f.dateFormat = "yyyy-MM-dd HH:mm"
        return f
    }()

    private static let parseCache: NSCache<NSString, CachedDate> = {
        let c = NSCache<NSString, CachedDate>()
        c.countLimit = 1024
        return c
    }()
    private static let timeCache: NSCache<NSString, NSString> = {
        let c = NSCache<NSString, NSString>()
        c.countLimit = 1024
        return c
    }()
    private static let headerCache: NSCache<NSString, NSString> = {
        let c = NSCache<NSString, NSString>()
        c.countLimit = 1024
        return c
    }()

    public static func parse(_ raw: String?) -> Date? {
        guard let raw = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else { return nil }
        let key = raw as NSString
        if let cached = parseCache.object(forKey: key) { return cached.date }
        lock.lock()
        let parsed = isoFrac.date(from: raw) ?? isoStd.date(from: raw)
        lock.unlock()
        parseCache.setObject(CachedDate(parsed), forKey: key)
        return parsed
    }

    public static func isoString(from date: Date) -> String {
        lock.lock()
        let formatted = isoStd.string(from: date)
        lock.unlock()
        return formatted
    }

    public static func clockHHMM(from date: Date) -> String {
        let tz = TimeZone.current
        lock.lock()
        if timeFormatter.timeZone != tz { timeFormatter.timeZone = tz }
        let formatted = timeFormatter.string(from: date)
        lock.unlock()
        return formatted
    }

    public static func timeOnly(from raw: String?) -> String {
        guard let raw = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else { return "" }
        let tz = TimeZone.current
        let key = "\(raw)|\(tz.identifier)" as NSString
        if let cached = timeCache.object(forKey: key) { return cached as String }
        guard let d = parse(raw) else { return "" }
        let formatted = clockHHMM(from: d)
        timeCache.setObject(formatted as NSString, forKey: key)
        return formatted
    }

    public static func dialogueHeader(from raw: String?, isZh: Bool) -> String {
        guard let raw = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else { return "" }
        let cal = Calendar.current
        let now = Date()
        let dayEpoch = Int(cal.startOfDay(for: now).timeIntervalSince1970)
        let tz = TimeZone.current
        let key = "\(raw)|\(dayEpoch)|\(isZh ? 1 : 0)|\(tz.identifier)" as NSString
        if let cached = headerCache.object(forKey: key) { return cached as String }
        guard let d = parse(raw) else { return "" }
        let formatted: String
        if cal.isDateInToday(d) {
            formatted = "\(isZh ? "今天" : "Today") \(clockHHMM(from: d))"
        } else if cal.isDateInYesterday(d) {
            formatted = "\(isZh ? "昨天" : "Yesterday") \(clockHHMM(from: d))"
        } else {
            let sameYear = cal.component(.year, from: d) == cal.component(.year, from: now)
            lock.lock()
            let f: DateFormatter
            if isZh {
                f = sameYear ? zhSameYearFormatter : zhFullFormatter
            } else {
                f = sameYear ? enSameYearFormatter : enFullFormatter
            }
            if f.timeZone != tz { f.timeZone = tz }
            formatted = f.string(from: d)
            lock.unlock()
        }
        headerCache.setObject(formatted as NSString, forKey: key)
        return formatted
    }
}

public struct ParsedMessageAttachment: Identifiable, Equatable, Sendable {
    public var id: String { workspacePath.isEmpty ? name : workspacePath }
    public let name: String
    public let workspacePath: String
}

public enum TraceStepStatus: String, Equatable, Sendable {
    case running, completed, awaitingApproval, paused, failed, unknown

    public static func fromBackend(_ raw: String) -> TraceStepStatus {
        switch raw.lowercased() {
        case "running", "in_progress", "pending": return .running
        case "completed", "done", "succeeded": return .completed
        case "awaiting_approval": return .awaitingApproval
        case "paused": return .paused
        case "failed", "error", "rejected", "cancelled", "partial": return .failed
        default: return .unknown
        }
    }

    public static func shortLabel(_ raw: String) -> String {
        switch raw.lowercased() {
        case "running", "in_progress": return "执行中"
        case "completed", "done", "succeeded": return "完成"
        case "awaiting_approval": return "待授权"
        case "paused": return "已暂停"
        case "partial": return "部分完成"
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
        case .paused: return "执行已暂停，进度已保留"
        case .failed: return "部分步骤未能完成，已如实记录"
        case .unknown: return "包含结果未知待核实的操作（共 \(count) 项）"
        }
    }
}

public enum ToolDisplayHelper {
    public static func friendlyTitle(for toolName: String) -> String {
        switch toolName {
        case "browser_read": return "浏览器读取"
        case "browser_act": return "网页交互"
        case "web_fetch": return "抓取网页内容"
        case "web_search": return "搜索公开网页"
        case "workspace_read", "workspace_list": return "读取工作区文件"
        case "workspace_write", "workspace_delete", "workspace_undo": return "修改工作区文件"
        case "memory_search": return "检索长期记忆"
        case "memory_write", "memory_record": return "沉淀长期记忆"
        case "work_session", "work_session_spawn", "work_session_control": return "管理后台事务"
        case "work_request_clarification": return "请求澄清确认"
        case "calendar_list_events": return "查看日历日程"
        case "calendar_create_event": return "创建日历日程"
        case "reminder_agent_inbox": return "管理提醒收件箱"
        case "identity_write": return "修订认知档案"
        case "runtime_audit_inspect": return "查看运行与调度日志"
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

    public init(id: String, title: String, subtitle: String, meta: String, isSummary: Bool, status: TraceStepStatus = .completed) {
        self.id = id; self.title = title; self.subtitle = subtitle; self.meta = meta; self.isSummary = isSummary; self.status = status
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
    public var stepStatus: TraceStepStatus { TraceStepStatus.fromBackend(status) }
}

public struct CardValuesUpdateResponseDTO: Codable, Sendable {
    public let record: JSONValue?
    public let message: MessageDTO?
    public let conflict: Bool?
    public let conflictRecord: JSONValue?
    public let error: String?
}

public struct CardActionSubmitResponseDTO: Codable, Sendable {
    public let record: JSONValue?
    public let message: MessageDTO?
    public let userMessage: MessageDTO?
    public let answerText: String?
    public let traceId: String?
    public let conflict: Bool?
    public let conflictRecord: JSONValue?
    public let error: String?
}

// MARK: - Core WebSocket Runtime Stream Events

public enum RuntimeStreamEvent: Sendable {
    case toolStarted(sessionId: String, messageId: String, callId: String, toolName: String, summary: String)
    case toolCompleted(sessionId: String, messageId: String, callId: String, toolName: String, status: String, detail: String?, approval: ApprovalDTO?)
    case messagesSuperseded(sessionId: String, messageIds: [String])
    case messageCreated(sessionId: String, message: MessageDTO)
    case messageUpdated(sessionId: String, message: MessageDTO)
    case messageDelta(sessionId: String, messageId: String, delta: String)
    case messageReasoningDelta(sessionId: String, messageId: String, delta: String)
    case messageCompleted(sessionId: String, message: MessageDTO)
    case messageInterrupted(sessionId: String, message: MessageDTO)
    case messageError(sessionId: String, message: MessageDTO, error: String)
    case turnSteered(sessionId: String, message: MessageDTO)
    case turnSteerApplied(sessionId: String, messageId: String, steerMessageIds: [String])
    case sideChatUpdated(SideChatDTO)
    case identityUpdated(docKey: String)
    case inboxUpdated(approvalId: String)
    case workUpdated(sessionId: String, status: String)
    case deviceUpdated(nodeId: String, online: Bool, label: String?, platform: String?, reason: String?)
    case syncResyncRequired(reason: String, oldestEventSeq: Int, latestEventSeq: Int)
    case systemStatus
}

// MARK: - Permission Policy v2 (Additive DTOs)

public struct PermissionPolicyRuleDTO: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let decision: String
    public let pattern: String
    public let note: String?
    public let source: String
    public let createdAt: String
}

public struct PermissionPolicySnapshotDTO: Codable, Equatable, Sendable {
    public let schemaVersion: Int
    public let profile: String
    public let rules: [PermissionPolicyRuleDTO]
    public let updatedAt: String?
    public let hardRedLines: [String]
}

public struct PermissionPolicyResponseDTO: Codable, Sendable {
    public let policy: PermissionPolicySnapshotDTO
    public let tools: [ToolDescriptorSummaryDTO]?
}

public struct PermissionRuleCreateResponseDTO: Codable, Sendable {
    public let rule: PermissionPolicyRuleDTO
    public let policy: PermissionPolicySnapshotDTO
}

public struct PermissionRuleDeleteResponseDTO: Codable, Sendable {
    public let deleted: Bool
    public let policy: PermissionPolicySnapshotDTO
}

// MARK: - Full-Chain Traceability & Diagnostics (Additive DTOs)

public struct TraceRunRowDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { traceId }
    public let traceId: String
    public let fingerprintId: String?
    public let rootKind: String
    public let rootAt: String
    public let lastAt: String
    public let status: String
    public let clientRequestId: String?
    public let sessionId: String?
    public let messageId: String?
    public let taskId: String?
    public let spanCount: Int?
    public let errorCount: Int?
    public let lastErrorCode: String?
}

public struct TraceSpanRowDTO: Codable, Identifiable, Equatable, Sendable {
    public var id: String { spanId }
    public let spanId: String
    public let traceId: String
    public let parentSpanId: String?
    public let eventSeq: Int?
    public let kind: String
    public let name: String
    public let status: String
    public let startedAt: String
    public let endedAt: String?
    public let durationMs: Double?
    public let sessionId: String?
    public let messageId: String?
    public let taskId: String?
    public let approvalId: String?
    public let errorCode: String?
    public let errorClass: String?
    public let summary: [String: JSONValue]?
    public let rootKind: String?
    public let fingerprintId: String?
}

public struct TraceTimelineResponseDTO: Codable, Equatable, Sendable {
    public let run: TraceRunRowDTO
    public let spans: [TraceSpanRowDTO]
    public let truncatedSpans: Bool?
}

public struct TraceByMessageResponseDTO: Codable, Sendable {
    public let messageId: String
    public let traces: [TraceRunRowDTO]
}

public struct TraceErrorsResponseDTO: Codable, Sendable {
    public let errors: [TraceSpanRowDTO]
}

public struct TraceSettingsResponseDTO: Codable, Equatable, Sendable {
    public let debugWireCapture: String
    public let debugWireCaptureExpiresAt: String?
    public let health: TraceHealthSnapshotDTO?
}

public struct TraceGcReportDTO: Codable, Equatable, Sendable {
    public let dryRun: Bool?
    public let deletedRuns: Int?
    public let deletedSpans: Int?
    public let deletedBlobs: Int?
    public let reclaimedBytes: Int?
}

public struct TraceGcResponseDTO: Codable, Sendable {
    public let report: TraceGcReportDTO?
}

public struct BudgetEnvelopeDTO: Codable, Sendable {
    public let budget: BudgetSummaryDTO
}

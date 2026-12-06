import Foundation

public enum AssistantAPIError: LocalizedError, Sendable {
    case invalidURL(String)
    case httpError(statusCode: Int, message: String)
    case decodingError(String)

    public var errorDescription: String? {
        switch self {
        case .invalidURL(let raw): return "无效服务地址：\(raw)"
        case .httpError(let code, let message): return "服务返回 \(code)：\(message)"
        case .decodingError(let msg): return "数据解析失败：\(msg)"
        }
    }
}

public final class AssistantAPIClient: @unchecked Sendable {
    private let session: URLSession
    private let decoder: JSONDecoder
    private let encoder: JSONEncoder

    public init() {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 20
        config.timeoutIntervalForResource = 60
        config.waitsForConnectivity = false
        config.connectionProxyDictionary = [:]
        self.session = URLSession(configuration: config)
        self.decoder = JSONDecoder()
        self.encoder = JSONEncoder()
    }

    private func normalizedBase(_ raw: String) throws -> URL {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: trimmed), let scheme = url.scheme, (scheme == "http" || scheme == "https") else {
            throw AssistantAPIError.invalidURL(raw)
        }
        return url
    }

    private func request<T: Decodable>(
        baseURL: String,
        path: String,
        method: String = "GET",
        body: [String: Any]? = nil
    ) async throws -> T {
        let root = try normalizedBase(baseURL)
        guard let url = URL(string: path, relativeTo: root) else {
            throw AssistantAPIError.invalidURL("\(baseURL)\(path)")
        }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body, options: [])
        }
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else {
            throw AssistantAPIError.httpError(statusCode: 0, message: "无响应")
        }
        guard (200..<300).contains(http.statusCode) else {
            let msg = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
                ?? String(data: data, encoding: .utf8)
                ?? "HTTP \(http.statusCode)"
            throw AssistantAPIError.httpError(statusCode: http.statusCode, message: msg)
        }
        do {
            return try decoder.decode(T.self, from: data)
        } catch {
            throw AssistantAPIError.decodingError(error.localizedDescription)
        }
    }

    // MARK: - Core Status & Dialogue

    public func getStatus(baseURL: String) async throws -> StatusResponseDTO {
        try await request(baseURL: baseURL, path: "/api/status")
    }

    public func getMainChat(baseURL: String) async throws -> MainChatResponseDTO {
        try await request(baseURL: baseURL, path: "/api/chat/main")
    }

    public func getSessionMessages(baseURL: String, sessionId: String) async throws -> SessionMessagesResponseDTO {
        let encoded = sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sessionId
        return try await request(baseURL: baseURL, path: "/api/sessions/\(encoded)/messages")
    }

    public func sendMessage(
        baseURL: String,
        sessionId: String,
        content: String,
        images: [MessageImageAttachmentDTO] = [],
        steerIfActive: Bool = false
    ) async throws -> SendMessageResponseDTO {
        let encoded = sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sessionId
        var body: [String: Any] = ["content": content]
        if !images.isEmpty {
            body["images"] = images.map { img in
                [
                    "workspacePath": img.workspacePath,
                    "basename": img.basename,
                    "mimeType": img.mimeType,
                    "sizeBytes": img.sizeBytes,
                ] as [String: Any]
            }
        }
        if steerIfActive {
            body["steerIfActive"] = true
        }
        return try await request(
            baseURL: baseURL,
            path: "/api/sessions/\(encoded)/messages",
            method: "POST",
            body: body
        )
    }

    public func steerSession(
        baseURL: String,
        sessionId: String,
        content: String,
        images: [MessageImageAttachmentDTO] = []
    ) async throws -> SteerMessageResponseDTO {
        let encoded = sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sessionId
        var body: [String: Any] = ["content": content]
        if !images.isEmpty {
            body["images"] = images.map { img in
                [
                    "workspacePath": img.workspacePath,
                    "basename": img.basename,
                    "mimeType": img.mimeType,
                    "sizeBytes": img.sizeBytes,
                ] as [String: Any]
            }
        }
        return try await request(
            baseURL: baseURL,
            path: "/api/sessions/\(encoded)/steer",
            method: "POST",
            body: body
        )
    }

    public func abortSession(baseURL: String, sessionId: String) async throws {
        let encoded = sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sessionId
        let _: JSONValue = try await request(baseURL: baseURL, path: "/api/sessions/\(encoded)/abort", method: "POST")
    }

    // MARK: - Side Chats

    public func listSideChats(baseURL: String, parentSessionId: String? = nil) async throws -> [SideChatDTO] {
        var path = "/api/side-chats"
        if let parentSessionId, let q = parentSessionId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) {
            path += "?parentSessionId=\(q)"
        }
        let res: SideChatsResponseDTO = try await request(baseURL: baseURL, path: path)
        return res.sideChats
    }

    public func createSideChat(
        baseURL: String,
        parentSessionId: String?,
        topic: String,
        anchorMessageId: String? = nil,
        spaceId: String? = nil
    ) async throws -> SideChatDTO {
        var body: [String: Any] = ["topic": topic]
        if let parentSessionId { body["parentSessionId"] = parentSessionId }
        if let anchorMessageId { body["anchorMessageId"] = anchorMessageId }
        if let spaceId { body["spaceId"] = spaceId }
        let res: SideChatEnvelopeDTO = try await request(baseURL: baseURL, path: "/api/side-chats", method: "POST", body: body)
        return res.sideChat
    }

    public func distillSideChat(baseURL: String, sessionId: String, summary: String, toMemory: Bool) async throws -> SideChatDTO {
        let encoded = sessionId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sessionId
        let res: SideChatEnvelopeDTO = try await request(
            baseURL: baseURL,
            path: "/api/side-chats/\(encoded)/distill",
            method: "POST",
            body: ["summary": summary, "toMemory": toMemory]
        )
        return res.sideChat
    }

    // MARK: - Spaces & Moments

    public func listSpaces(baseURL: String) async throws -> [SpaceDTO] {
        let res: SpacesResponseDTO = try await request(baseURL: baseURL, path: "/api/spaces")
        return res.spaces
    }

    public func createSpace(baseURL: String, title: String, briefMarkdown: String) async throws -> SpaceDTO {
        let res: SpaceEnvelopeDTO = try await request(
            baseURL: baseURL,
            path: "/api/spaces",
            method: "POST",
            body: [
                "title": title,
                "briefMarkdown": briefMarkdown,
                "checklist": [
                    ["id": "c-\(Int(Date().timeIntervalSince1970))", "label": "梳理第一阶段目标", "done": false]
                ],
            ]
        )
        return res.space
    }

    public func updateSpaceChecklist(baseURL: String, spaceId: String, checklist: [ChecklistItemDTO]) async throws -> SpaceDTO {
        let encoded = spaceId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? spaceId
        let rawItems = checklist.map { ["id": $0.id, "label": $0.label, "done": $0.done] as [String: Any] }
        let res: SpaceEnvelopeDTO = try await request(
            baseURL: baseURL,
            path: "/api/spaces/\(encoded)/checklist",
            method: "POST",
            body: ["checklist": rawItems]
        )
        return res.space
    }

    public func listMoments(baseURL: String) async throws -> [MomentDTO] {
        let res: MomentsResponseDTO = try await request(baseURL: baseURL, path: "/api/moments")
        return res.moments
    }

    public func triggerWake(baseURL: String) async throws {
        let _: JSONValue = try await request(baseURL: baseURL, path: "/api/moments/wake", method: "POST", body: ["kind": "free"])
    }

    public func reactMoment(baseURL: String, id: String, reaction: String) async throws -> MomentDTO {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let res: MomentEnvelopeDTO = try await request(
            baseURL: baseURL,
            path: "/api/moments/\(encoded)/react",
            method: "POST",
            body: ["reaction": reaction]
        )
        return res.moment
    }

    public func momentToSideChat(baseURL: String, id: String, parentSessionId: String) async throws -> SideChatDTO {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let res: SideChatEnvelopeDTO = try await request(
            baseURL: baseURL,
            path: "/api/moments/\(encoded)/side-chat",
            method: "POST",
            body: ["parentSessionId": parentSessionId]
        )
        return res.sideChat
    }

    public func momentToSpace(baseURL: String, id: String) async throws {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let _: JSONValue = try await request(
            baseURL: baseURL,
            path: "/api/moments/\(encoded)/to-space",
            method: "POST",
            body: [:]
        )
    }

    // MARK: - Approvals, Identity, Memories, Skills, Settings

    public func listInbox(baseURL: String) async throws -> [ApprovalDTO] {
        let res: InboxResponseDTO = try await request(baseURL: baseURL, path: "/api/inbox?status=pending")
        return res.approvals
    }

    public func resolveApproval(
        baseURL: String,
        approval: ApprovalDTO,
        approve: Bool,
        continueInChat: Bool = false
    ) async throws -> ApproveInboxResponseDTO? {
        let action = approve ? "approve" : "reject"
        if approval.isIdentityProposal, let propId = approval.proposalId {
            let encoded = propId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? propId
            let _: JSONValue = try await request(
                baseURL: baseURL,
                path: "/api/identity/proposals/\(encoded)/\(action)",
                method: "POST",
                body: [:]
            )
            return nil
        }
        let encoded = approval.id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? approval.id
        var body: [String: Any] = [:]
        if approve && continueInChat {
            body["continueInChat"] = true
        }
        if approve {
            return try await request(
                baseURL: baseURL,
                path: "/api/inbox/\(encoded)/approve",
                method: "POST",
                body: body
            )
        } else {
            let _: JSONValue = try await request(
                baseURL: baseURL,
                path: "/api/inbox/\(encoded)/reject",
                method: "POST",
                body: body
            )
            return nil
        }
    }

    // MARK: - User-Initiated Workspace File Import

    public func importUpload(baseURL: String, filename: String, content: String) async throws -> ImportedWorkspaceFileDTO {
        try await request(
            baseURL: baseURL,
            path: "/api/workspace/import-upload",
            method: "POST",
            body: ["filename": filename, "content": content]
        )
    }

    public func importLocalPath(baseURL: String, hostPath: String) async throws -> ImportedWorkspaceFileDTO {
        try await request(
            baseURL: baseURL,
            path: "/api/workspace/import-local-path",
            method: "POST",
            body: ["hostPath": hostPath]
        )
    }

    public func importImage(baseURL: String, filename: String, dataBase64: String) async throws -> MessageImageAttachmentDTO {
        let res: ImportedImageResponseDTO = try await request(
            baseURL: baseURL,
            path: "/api/workspace/import-image",
            method: "POST",
            body: ["filename": filename, "dataBase64": dataBase64]
        )
        return res.image
    }

    public func imageURL(baseURL: String, workspacePath: String) -> URL? {
        guard let root = try? normalizedBase(baseURL) else { return nil }
        var comps = URLComponents(url: root, resolvingAgainstBaseURL: false)
        comps?.path = "/api/workspace/image"
        comps?.queryItems = [URLQueryItem(name: "path", value: workspacePath)]
        return comps?.url
    }

    public func fetchImageData(baseURL: String, workspacePath: String) async throws -> Data {
        guard let url = imageURL(baseURL: baseURL, workspacePath: workspacePath) else {
            throw AssistantAPIError.invalidURL("\(baseURL)/api/workspace/image")
        }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            throw AssistantAPIError.httpError(statusCode: code, message: "图片加载失败")
        }
        return data
    }

    // MARK: - Sandbox Diff Deliveries & Fast Path

    public func listSandboxDeliveries(baseURL: String, status: String? = "pending") async throws -> [SandboxDeliveryDTO] {
        var path = "/api/sandbox/deliveries"
        if let status, !status.isEmpty {
            path += "?status=\(status)"
        }
        let res: SandboxDeliveriesResponseDTO? = try? await request(baseURL: baseURL, path: path)
        return res?.deliveries ?? []
    }

    public func applySandboxDelivery(baseURL: String, id: String) async throws -> SandboxDeliveryDTO {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let res: SandboxDeliveryEnvelopeDTO = try await request(
            baseURL: baseURL,
            path: "/api/sandbox/deliveries/\(encoded)/apply",
            method: "POST",
            body: [:]
        )
        return res.delivery
    }

    public func discardSandboxDelivery(baseURL: String, id: String, resetSandbox: Bool = false) async throws -> SandboxDeliveryDTO {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let res: SandboxDeliveryEnvelopeDTO = try await request(
            baseURL: baseURL,
            path: "/api/sandbox/deliveries/\(encoded)/discard",
            method: "POST",
            body: ["resetSandbox": resetSandbox]
        )
        return res.delivery
    }

    public func getFastPathStatus(baseURL: String) async throws -> FastPathStatsDTO? {
        let res: FastPathStatusResponseDTO? = try? await request(baseURL: baseURL, path: "/api/fast-path/status")
        return res?.stats
    }

    public func listIdentity(baseURL: String) async throws -> [IdentityDocDTO] {
        let res: IdentityListResponseDTO = try await request(baseURL: baseURL, path: "/api/identity")
        return res.documents
    }

    public func updateIdentityDoc(baseURL: String, docKey: String, content: String) async throws {
        let encoded = docKey.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? docKey
        let _: JSONValue = try await request(
            baseURL: baseURL,
            path: "/api/identity/\(encoded)",
            method: "PUT",
            body: ["content": content, "rationale": "Updated from native companion app"]
        )
    }

    public func listMemories(baseURL: String) async throws -> [MemoryDTO] {
        let res: MemoriesResponseDTO = try await request(baseURL: baseURL, path: "/api/memories")
        return res.memories
    }

    public func listSkills(baseURL: String) async throws -> [SkillDTO] {
        let res: SkillsResponseDTO = try await request(baseURL: baseURL, path: "/api/skills")
        return res.skills
    }

    public func setSkillStatus(baseURL: String, slug: String, enabled: Bool) async throws {
        let encoded = slug.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? slug
        let _: JSONValue = try await request(
            baseURL: baseURL,
            path: "/api/skills/\(encoded)",
            method: "PATCH",
            body: ["status": enabled ? "active" : "dormant"]
        )
    }

    public func getAutonomy(baseURL: String) async throws -> AutonomySettingsDTO? {
        let res: AutonomyEnvelopeDTO = try await request(baseURL: baseURL, path: "/api/settings/autonomy")
        return res.settings
    }

    public func updateAutonomyPreset(baseURL: String, preset: String) async throws -> AutonomySettingsDTO? {
        try await updateAutonomySettings(baseURL: baseURL, patch: ["preset": preset])
    }

    public func updateAutonomySettings(baseURL: String, patch: [String: Any]) async throws -> AutonomySettingsDTO? {
        let res: AutonomyEnvelopeDTO = try await request(
            baseURL: baseURL,
            path: "/api/settings/autonomy",
            method: "PUT",
            body: patch
        )
        return res.settings
    }

    public func getModelSettings(baseURL: String) async throws -> ModelSettingsInnerDTO? {
        let res: ModelSettingsEnvelopeDTO = try await request(baseURL: baseURL, path: "/api/settings/models")
        return res.settings
    }

    public func updateModelSettings(baseURL: String, patch: [String: Any]) async throws -> ModelSettingsInnerDTO? {
        let res: ModelSettingsEnvelopeDTO = try await request(
            baseURL: baseURL,
            path: "/api/settings/models",
            method: "PUT",
            body: patch
        )
        return res.settings
    }

    public func setBackgroundPause(baseURL: String, paused: Bool) async throws {
        let _: JSONValue = try await request(
            baseURL: baseURL,
            path: "/api/system/background-pause",
            method: "POST",
            body: ["paused": paused]
        )
    }

    public func getLabOverview(baseURL: String) async throws -> LabOverviewDTO? {
        try? await request(baseURL: baseURL, path: "/api/lab/overview")
    }

    // MARK: - Local Telemetry Queries

    public func getTelemetrySummary(baseURL: String, hours: Int = 168) async throws -> TelemetrySummaryDTO? {
        let res: TelemetrySummaryEnvelopeDTO? = try? await request(baseURL: baseURL, path: "/api/telemetry/summary?hours=\(hours)")
        return res?.summary
    }

    public func getTelemetryTraces(baseURL: String, limit: Int = 15) async throws -> [TelemetryTraceDTO] {
        let res: TelemetryTracesEnvelopeDTO? = try? await request(baseURL: baseURL, path: "/api/telemetry/traces?limit=\(limit)")
        return res?.traces ?? []
    }
}

// MARK: - Live WebSocket Event Stream

public final class AssistantWebSocketClient: @unchecked Sendable {
    private var task: URLSessionWebSocketTask?
    private let session: URLSession
    private var listenTask: Task<Void, Never>?
    private var isStopped = false

    public init() {
        let config = URLSessionConfiguration.default
        config.connectionProxyDictionary = [:]
        self.session = URLSession(configuration: config)
    }

    public func connect(baseURL: String, onEvent: @escaping @Sendable (RuntimeStreamEvent) -> Void, onDisconnect: @escaping @Sendable () -> Void) {
        disconnect()
        isStopped = false

        let trimmed = baseURL.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let wsString: String
        if trimmed.hasPrefix("https://") {
            wsString = "wss://" + trimmed.dropFirst("https://".count) + "/ws"
        } else if trimmed.hasPrefix("http://") {
            wsString = "ws://" + trimmed.dropFirst("http://".count) + "/ws"
        } else {
            return
        }
        guard let url = URL(string: wsString) else { return }

        let wsTask = session.webSocketTask(with: url)
        self.task = wsTask
        wsTask.resume()

        listenTask = Task { [weak self] in
            let decoder = JSONDecoder()
            while let self, !self.isStopped, !Task.isCancelled {
                do {
                    let message = try await wsTask.receive()
                    let text: String?
                    switch message {
                    case .string(let s): text = s
                    case .data(let d): text = String(data: d, encoding: .utf8)
                    @unknown default: text = nil
                    }
                    if let text, let data = text.data(using: .utf8),
                       let event = Self.parseEvent(data: data, decoder: decoder) {
                        onEvent(event)
                    }
                } catch {
                    if !self.isStopped {
                        onDisconnect()
                    }
                    break
                }
            }
        }
    }

    public func disconnect() {
        isStopped = true
        listenTask?.cancel()
        listenTask = nil
        task?.cancel(with: .normalClosure, reason: nil)
        task = nil
    }

    private static func parseEvent(data: Data, decoder: JSONDecoder) -> RuntimeStreamEvent? {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = root["type"] as? String
        else { return nil }

        func decodeNested<T: Decodable>(_ key: String, as _: T.Type) -> T? {
            guard let obj = root[key], let subData = try? JSONSerialization.data(withJSONObject: obj) else { return nil }
            return try? decoder.decode(T.self, from: subData)
        }

        switch type {
        case "tool.started":
            guard let sid = root["sessionId"] as? String,
                  let mid = root["messageId"] as? String,
                  let cid = root["callId"] as? String,
                  let toolName = root["toolName"] as? String
            else { return nil }
            let summary = (root["summary"] as? String) ?? ToolDisplayHelper.friendlyTitle(for: toolName)
            return .toolStarted(sessionId: sid, messageId: mid, callId: cid, toolName: toolName, summary: summary)
        case "tool.completed":
            guard let sid = root["sessionId"] as? String,
                  let mid = root["messageId"] as? String,
                  let cid = root["callId"] as? String,
                  let toolName = root["toolName"] as? String
            else { return nil }
            let status = (root["status"] as? String) ?? "completed"
            let detail = root["detail"] as? String
            let approval = decodeNested("approval", as: ApprovalDTO.self)
            return .toolCompleted(sessionId: sid, messageId: mid, callId: cid, toolName: toolName, status: status, detail: detail, approval: approval)
        case "fastpath.routed":
            return .fastPathRouted
        case "message.created":
            guard let sid = root["sessionId"] as? String, let msg = decodeNested("message", as: MessageDTO.self) else { return nil }
            return .messageCreated(sessionId: sid, message: msg)
        case "message.delta":
            guard let sid = root["sessionId"] as? String,
                  let mid = root["messageId"] as? String,
                  let delta = root["delta"] as? String
            else { return nil }
            return .messageDelta(sessionId: sid, messageId: mid, delta: delta)
        case "message.reasoning_delta":
            guard let sid = root["sessionId"] as? String,
                  let mid = root["messageId"] as? String,
                  let delta = root["delta"] as? String
            else { return nil }
            return .messageReasoningDelta(sessionId: sid, messageId: mid, delta: delta)
        case "turn.steered":
            guard let sid = root["sessionId"] as? String,
                  let msg = decodeNested("message", as: MessageDTO.self)
            else { return nil }
            return .turnSteered(sessionId: sid, message: msg)
        case "turn.steer_applied":
            guard let sid = root["sessionId"] as? String,
                  let mid = root["messageId"] as? String
            else { return nil }
            let ids = (root["steerMessageIds"] as? [String]) ?? []
            return .turnSteerApplied(sessionId: sid, messageId: mid, steerMessageIds: ids)
        case "message.completed":
            guard let sid = root["sessionId"] as? String, let msg = decodeNested("message", as: MessageDTO.self) else { return nil }
            return .messageCompleted(sessionId: sid, message: msg)
        case "message.interrupted":
            guard let sid = root["sessionId"] as? String, let msg = decodeNested("message", as: MessageDTO.self) else { return nil }
            return .messageInterrupted(sessionId: sid, message: msg)
        case "message.error":
            guard let sid = root["sessionId"] as? String, let msg = decodeNested("message", as: MessageDTO.self) else { return nil }
            return .messageError(sessionId: sid, message: msg, error: (root["error"] as? String) ?? "模型响应异常")
        case "side_chat.updated":
            guard let sc = decodeNested("sideChat", as: SideChatDTO.self) else { return nil }
            return .sideChatUpdated(sc)
        case "space.updated":
            guard let sp = decodeNested("space", as: SpaceDTO.self) else { return nil }
            return .spaceUpdated(sp)
        case "moment.updated":
            guard let m = decodeNested("moment", as: MomentDTO.self) else { return nil }
            return .momentUpdated(m)
        case "identity.updated":
            return .identityUpdated(docKey: (root["docKey"] as? String) ?? "SOUL.md")
        case "inbox.updated":
            return .inboxUpdated(approvalId: (root["approvalId"] as? String) ?? "")
        case "work.updated":
            return .workUpdated(sessionId: (root["sessionId"] as? String) ?? "", status: (root["status"] as? String) ?? "")
        case "system.status":
            return .systemStatus
        default:
            return nil
        }
    }
}

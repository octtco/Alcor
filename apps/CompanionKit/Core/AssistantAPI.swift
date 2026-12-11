import Foundation

public enum AssistantAPIError: LocalizedError, Sendable {
    case invalidURL(String)
    case httpError(statusCode: Int, message: String)
    case decodingError(String)

    public var errorDescription: String? {
        switch self {
        case .invalidURL(let raw): return "无效服务地址：\(raw)"
        case .httpError(let code, let msg): return "服务返回 \(code)：\(msg)"
        case .decodingError(let msg): return "数据解析失败：\(msg)"
        }
    }
}

public final class AssistantAPIClient: @unchecked Sendable {
    private let session: URLSession
    private let decoder = JSONDecoder()

    public init() {
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 65
        cfg.timeoutIntervalForResource = 90
        cfg.waitsForConnectivity = false
        // Bypass system proxy so localhost / LAN / Tailscale backend connects directly.
        cfg.connectionProxyDictionary = [:]
        self.session = URLSession(configuration: cfg)
    }

    private func normalizedBase(_ raw: String) throws -> URL {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: trimmed), let scheme = url.scheme, scheme == "http" || scheme == "https" else {
            throw AssistantAPIError.invalidURL(raw)
        }
        return url
    }

    private func encodePath(_ s: String) -> String { s.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? s }

    private func request<T: Decodable>(baseURL: String, path: String, method: String = "GET", body: [String: Any]? = nil) async throws -> T {
        let root = try normalizedBase(baseURL)
        guard let url = URL(string: path, relativeTo: root) else { throw AssistantAPIError.invalidURL("\(baseURL)\(path)") }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body, options: [])
        }
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else { throw AssistantAPIError.httpError(statusCode: 0, message: "无响应") }
        guard (200..<300).contains(http.statusCode) else {
            let msg = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
                ?? String(data: data, encoding: .utf8) ?? "HTTP \(http.statusCode)"
            throw AssistantAPIError.httpError(statusCode: http.statusCode, message: msg)
        }
        do { return try decoder.decode(T.self, from: data) }
        catch { throw AssistantAPIError.decodingError(error.localizedDescription) }
    }

    private func imageBody(_ images: [MessageImageAttachmentDTO]) -> [[String: Any]] {
        images.map { ["workspacePath": $0.workspacePath, "basename": $0.basename, "mimeType": $0.mimeType, "sizeBytes": $0.sizeBytes] }
    }

    // MARK: - Core Status & Dialogue

    public func getStatus(baseURL: String) async throws -> StatusResponseDTO { try await request(baseURL: baseURL, path: "/api/status") }
    public func getMainChat(baseURL: String) async throws -> MainChatResponseDTO { try await request(baseURL: baseURL, path: "/api/chat/main") }
    public func getSessionMessages(baseURL: String, sessionId: String) async throws -> MainChatResponseDTO {
        try await request(baseURL: baseURL, path: "/api/sessions/\(encodePath(sessionId))/messages")
    }

    public func sendMessage(baseURL: String, sessionId: String, content: String, images: [MessageImageAttachmentDTO] = [], steerIfActive: Bool = false) async throws -> SendMessageResponseDTO {
        var body: [String: Any] = ["content": content]
        if !images.isEmpty { body["images"] = imageBody(images) }
        if steerIfActive { body["steerIfActive"] = true }
        return try await request(baseURL: baseURL, path: "/api/sessions/\(encodePath(sessionId))/messages", method: "POST", body: body)
    }

    public func steerSession(baseURL: String, sessionId: String, content: String, images: [MessageImageAttachmentDTO] = []) async throws -> SendMessageResponseDTO {
        var body: [String: Any] = ["content": content]
        if !images.isEmpty { body["images"] = imageBody(images) }
        return try await request(baseURL: baseURL, path: "/api/sessions/\(encodePath(sessionId))/steer", method: "POST", body: body)
    }

    public func abortSession(baseURL: String, sessionId: String) async throws -> Bool {
        let res: AbortSessionResponseDTO = try await request(baseURL: baseURL, path: "/api/sessions/\(encodePath(sessionId))/abort", method: "POST")
        return res.aborted == true
    }

    // MARK: - Side Chats

    public func listSideChats(baseURL: String, parentSessionId: String? = nil) async throws -> [SideChatDTO] {
        var path = "/api/side-chats"
        if let parentSessionId, let q = parentSessionId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) { path += "?parentSessionId=\(q)" }
        return (try await request(baseURL: baseURL, path: path) as SideChatsResponseDTO).sideChats
    }

    public func createSideChat(baseURL: String, parentSessionId: String?, topic: String, anchorMessageId: String? = nil) async throws -> SideChatDTO {
        var body: [String: Any] = ["topic": topic]
        if let parentSessionId { body["parentSessionId"] = parentSessionId }
        if let anchorMessageId { body["anchorMessageId"] = anchorMessageId }
        return (try await request(baseURL: baseURL, path: "/api/side-chats", method: "POST", body: body) as SideChatEnvelopeDTO).sideChat
    }

    public func distillSideChat(baseURL: String, sessionId: String, summary: String, toMemory: Bool) async throws -> SideChatDTO {
        let res: SideChatEnvelopeDTO = try await request(
            baseURL: baseURL, path: "/api/side-chats/\(encodePath(sessionId))/distill", method: "POST",
            body: ["summary": summary, "toMemory": toMemory]
        )
        return res.sideChat
    }

    // MARK: - Approvals, Unknown Side Effects & Work Sessions

    public func listInbox(baseURL: String) async throws -> [ApprovalDTO] {
        (try await request(baseURL: baseURL, path: "/api/inbox") as InboxResponseDTO).approvals
    }

    public func resolveApproval(baseURL: String, approval: ApprovalDTO, approve: Bool, continueInChat: Bool = false) async throws -> ApproveInboxResponseDTO? {
        let action = approve ? "approve" : "reject"
        if approval.isIdentityProposal, let propId = approval.proposalId {
            let _: JSONValue = try await request(baseURL: baseURL, path: "/api/identity/proposals/\(encodePath(propId))/\(action)", method: "POST", body: [:])
            return nil
        }
        let body: [String: Any] = (approve && continueInChat) ? ["continueInChat": true] : [:]
        if approve {
            return try await request(baseURL: baseURL, path: "/api/inbox/\(encodePath(approval.id))/approve", method: "POST", body: body)
        }
        let _: JSONValue = try await request(baseURL: baseURL, path: "/api/inbox/\(encodePath(approval.id))/reject", method: "POST", body: body)
        return nil
    }

    public func resolveUnknownApproval(baseURL: String, approvalId: String, outcome: String, note: String? = nil) async throws {
        var body: [String: Any] = ["outcome": outcome]
        if let note, !note.isEmpty { body["note"] = note }
        let _: JSONValue = try await request(baseURL: baseURL, path: "/api/inbox/\(encodePath(approvalId))/resolve-unknown", method: "POST", body: body)
    }

    public func listWorkSessions(baseURL: String) async throws -> WorkListResponseDTO {
        try await request(baseURL: baseURL, path: "/api/work")
    }

    public func controlWorkSession(baseURL: String, id: String, action: String, note: String? = nil) async throws {
        var body: [String: Any] = ["action": action]
        if let note, !note.isEmpty { body["note"] = note }
        let _: JSONValue = try await request(baseURL: baseURL, path: "/api/work/\(encodePath(id))/control", method: "POST", body: body)
    }

    // MARK: - Workspace Uploads & Images

    public func importUpload(baseURL: String, filename: String, content: String) async throws -> ImportedWorkspaceFileDTO {
        try await request(baseURL: baseURL, path: "/api/workspace/import-upload", method: "POST", body: ["filename": filename, "content": content])
    }

    public func importImage(baseURL: String, filename: String, dataBase64: String) async throws -> MessageImageAttachmentDTO {
        (try await request(baseURL: baseURL, path: "/api/workspace/import-image", method: "POST", body: ["filename": filename, "dataBase64": dataBase64]) as ImportedImageResponseDTO).image
    }

    public func fetchImageData(baseURL: String, workspacePath: String) async throws -> Data {
        let root = try normalizedBase(baseURL)
        var comps = URLComponents(url: root, resolvingAgainstBaseURL: false)
        comps?.path = "/api/workspace/image"
        comps?.queryItems = [URLQueryItem(name: "path", value: workspacePath)]
        guard let url = comps?.url else { throw AssistantAPIError.invalidURL("\(baseURL)/api/workspace/image") }
        let (data, resp) = try await session.data(from: url)
        guard let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw AssistantAPIError.httpError(statusCode: (resp as? HTTPURLResponse)?.statusCode ?? 0, message: "图片加载失败")
        }
        return data
    }

    // MARK: - Identity, FileMemory, Models & System Controls

    public func listIdentity(baseURL: String) async throws -> [IdentityDocDTO] {
        (try await request(baseURL: baseURL, path: "/api/identity") as IdentityListResponseDTO).documents
    }

    public func updateIdentityDoc(baseURL: String, docKey: String, content: String) async throws {
        let _: JSONValue = try await request(baseURL: baseURL, path: "/api/identity/\(encodePath(docKey))", method: "PUT", body: ["content": content, "rationale": "Updated from native app"])
    }

    public func listMemories(baseURL: String) async throws -> [MemoryDTO] {
        (try await request(baseURL: baseURL, path: "/api/memories") as MemoriesResponseDTO).memories
    }

    public func correctMemory(baseURL: String, id: String, correctedTruth: String?) async throws {
        var body: [String: Any] = [:]
        if let t = correctedTruth?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty { body["correctedTruth"] = t }
        let _: JSONValue = try await request(baseURL: baseURL, path: "/api/memories/\(encodePath(id))/correct", method: "POST", body: body)
    }

    public func purgeMemory(baseURL: String, id: String) async throws {
        let _: JSONValue = try await request(baseURL: baseURL, path: "/api/memories/\(encodePath(id))/privacy-purge", method: "DELETE")
    }

    public func getModelSettings(baseURL: String) async throws -> ModelSettingsInnerDTO? {
        (try await request(baseURL: baseURL, path: "/api/settings/models") as ModelSettingsEnvelopeDTO).settings
    }

    public func updateModelSettings(baseURL: String, patch: [String: Any]) async throws -> ModelSettingsInnerDTO? {
        (try await request(baseURL: baseURL, path: "/api/settings/models", method: "PUT", body: patch) as ModelSettingsEnvelopeDTO).settings
    }

    public func saveModelSecret(baseURL: String, key: String, value: String) async throws {
        let _: JSONValue = try await request(baseURL: baseURL, path: "/api/settings/secrets", method: "POST", body: ["key": key, "value": value])
    }

    public func deleteModelSecret(baseURL: String, key: String) async throws {
        let _: JSONValue = try await request(baseURL: baseURL, path: "/api/settings/secrets/\(encodePath(key))", method: "DELETE")
    }

    public func setBackgroundPause(baseURL: String, paused: Bool) async throws {
        let _: JSONValue = try await request(baseURL: baseURL, path: "/api/system/background-pause", method: "POST", body: ["paused": paused])
    }

    public func clearRestorePause(baseURL: String) async throws {
        let _: JSONValue = try await request(baseURL: baseURL, path: "/api/system/clear-restore-pause", method: "POST", body: [:])
    }
}

// MARK: - Live WebSocket Event Stream

public final class AssistantWebSocketClient: @unchecked Sendable {
    private let lock = NSLock()
    private var task: URLSessionWebSocketTask?
    private let session: URLSession
    private var listenTask: Task<Void, Never>?
    private var activeConnectionId: UInt64 = 0

    public init() {
        let cfg = URLSessionConfiguration.default
        cfg.connectionProxyDictionary = [:]
        self.session = URLSession(configuration: cfg)
    }

    private func isCurrent(_ id: UInt64) -> Bool { lock.lock(); defer { lock.unlock() }; return activeConnectionId == id }

    public func connect(baseURL: String, onEvent: @escaping @Sendable (RuntimeStreamEvent) -> Void, onDisconnect: @escaping @Sendable () -> Void) {
        let trimmed = baseURL.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let wsBase: String
        if trimmed.hasPrefix("https://") { wsBase = "wss://" + trimmed.dropFirst(8) }
        else if trimmed.hasPrefix("http://") { wsBase = "ws://" + trimmed.dropFirst(7) }
        else { disconnect(); return }
        guard let url = URL(string: "\(wsBase)/ws") else { disconnect(); return }

        lock.lock()
        activeConnectionId &+= 1
        let myId = activeConnectionId
        let oldListen = listenTask, oldTask = task
        let wsTask = session.webSocketTask(with: URLRequest(url: url))
        self.task = wsTask
        self.listenTask = Task { [weak self] in
            let decoder = JSONDecoder()
            while let self, self.isCurrent(myId), !Task.isCancelled {
                do {
                    let message = try await wsTask.receive()
                    guard self.isCurrent(myId) else { break }
                    let text: String? = switch message { case .string(let s): s; case .data(let d): String(data: d, encoding: .utf8); @unknown default: nil }
                    if let data = text?.data(using: .utf8), let event = Self.parseEvent(data: data, decoder: decoder) { onEvent(event) }
                } catch {
                    if self.isCurrent(myId) { onDisconnect() }
                    break
                }
            }
        }
        lock.unlock()
        oldListen?.cancel()
        oldTask?.cancel(with: .normalClosure, reason: nil)
        wsTask.resume()
    }

    public func disconnect() {
        lock.lock()
        activeConnectionId &+= 1
        let oldListen = listenTask, oldTask = task
        listenTask = nil; task = nil
        lock.unlock()
        oldListen?.cancel()
        oldTask?.cancel(with: .normalClosure, reason: nil)
    }

    private static func parseEvent(data: Data, decoder: JSONDecoder) -> RuntimeStreamEvent? {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let type = root["type"] as? String else { return nil }
        func decode<T: Decodable>(_ key: String, as _: T.Type) -> T? {
            guard let obj = root[key], let sub = try? JSONSerialization.data(withJSONObject: obj) else { return nil }
            return try? decoder.decode(T.self, from: sub)
        }
        switch type {
        case "tool.started":
            guard let sid = root["sessionId"] as? String, let mid = root["messageId"] as? String, let cid = root["callId"] as? String, let tn = root["toolName"] as? String else { return nil }
            return .toolStarted(sessionId: sid, messageId: mid, callId: cid, toolName: tn, summary: (root["summary"] as? String) ?? ToolDisplayHelper.friendlyTitle(for: tn))
        case "tool.completed":
            guard let sid = root["sessionId"] as? String, let mid = root["messageId"] as? String, let cid = root["callId"] as? String, let tn = root["toolName"] as? String else { return nil }
            return .toolCompleted(sessionId: sid, messageId: mid, callId: cid, toolName: tn, status: (root["status"] as? String) ?? "completed", detail: root["detail"] as? String, approval: decode("approval", as: ApprovalDTO.self))
        case "message.created":
            guard let sid = root["sessionId"] as? String, let msg = decode("message", as: MessageDTO.self) else { return nil }
            return .messageCreated(sessionId: sid, message: msg)
        case "message.delta":
            guard let sid = root["sessionId"] as? String, let mid = root["messageId"] as? String, let d = root["delta"] as? String else { return nil }
            return .messageDelta(sessionId: sid, messageId: mid, delta: d)
        case "message.reasoning_delta":
            guard let sid = root["sessionId"] as? String, let mid = root["messageId"] as? String, let d = root["delta"] as? String else { return nil }
            return .messageReasoningDelta(sessionId: sid, messageId: mid, delta: d)
        case "turn.steered":
            guard let sid = root["sessionId"] as? String, let msg = decode("message", as: MessageDTO.self) else { return nil }
            return .turnSteered(sessionId: sid, message: msg)
        case "turn.steer_applied":
            guard let sid = root["sessionId"] as? String, let mid = root["messageId"] as? String else { return nil }
            return .turnSteerApplied(sessionId: sid, messageId: mid, steerMessageIds: (root["steerMessageIds"] as? [String]) ?? [])
        case "message.completed":
            guard let sid = root["sessionId"] as? String, let msg = decode("message", as: MessageDTO.self) else { return nil }
            return .messageCompleted(sessionId: sid, message: msg)
        case "message.interrupted":
            guard let sid = root["sessionId"] as? String, let msg = decode("message", as: MessageDTO.self) else { return nil }
            return .messageInterrupted(sessionId: sid, message: msg)
        case "message.error":
            guard let sid = root["sessionId"] as? String, let msg = decode("message", as: MessageDTO.self) else { return nil }
            return .messageError(sessionId: sid, message: msg, error: (root["error"] as? String) ?? "模型响应异常")
        case "side_chat.updated":
            guard let sc = decode("sideChat", as: SideChatDTO.self) else { return nil }
            return .sideChatUpdated(sc)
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

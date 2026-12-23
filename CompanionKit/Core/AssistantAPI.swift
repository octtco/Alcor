import Foundation
import Security

/// Stores the optional backend Bearer token in the OS Keychain instead of plaintext UserDefaults.
public enum KeychainTokenStore {
    private static let service = "com.local.personalagent.companion"
    private static let account = "backend_api_token"

    public static func load() -> String {
        loadString(account: account) ?? ""
    }

    public static func save(_ raw: String) {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            delete(account: account)
            return
        }
        saveString(trimmed, account: account)
    }

    fileprivate static func loadString(account: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data,
              let value = String(data: data, encoding: .utf8) else { return nil }
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    fileprivate static func saveString(_ value: String, account: String) {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let base: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        let data = Data(trimmed.utf8)
        let updateStatus = SecItemUpdate(base as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if updateStatus == errSecItemNotFound {
            var addQuery = base
            addQuery[kSecValueData as String] = data
            addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            SecItemAdd(addQuery as CFDictionary, nil)
        }
    }

    fileprivate static func delete(account: String) {
        let base: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(base as CFDictionary)
    }
}

/// Persists the backend server URL across app updates and iOS reinstalls without ever
/// overwriting a previously saved configuration with the localhost fallback.
/// - iOS: mirrored into OS Keychain (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`),
///   which survives app deletion & reinstallation under the same Bundle ID.
/// - macOS: mirrored into `~/Library/Application Support/Alcor/connection.json` (zero Keychain prompts)
///   with one-time read-only migration from the legacy `com.local.personalagent.mac` domain.
public enum ConnectionConfigStore {
    public static let defaultServerURL = "http://127.0.0.1:3789"
    private static let defaultsKey = "pa.beta.serverURL"
    private static let syncLock = NSLock()
    private static var didVerifyDurableBackup = false
    #if os(iOS)
    private static let keychainURLAccount = "backend_server_url"
    #endif

    private struct BackupPayload: Codable {
        let serverURL: String
    }

    public static func loadServerURL() -> String {
        if let raw = UserDefaults.standard.string(forKey: defaultsKey) {
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                // Ensure existing installs gain a durable backup once per launch without repeated Keychain queries.
                let needsCheck: Bool = {
                    syncLock.lock()
                    defer { syncLock.unlock() }
                    if didVerifyDurableBackup { return false }
                    didVerifyDurableBackup = true
                    return true
                }()
                if needsCheck && loadDurableBackup() == nil {
                    saveDurableBackup(trimmed)
                }
                return trimmed
            }
        }

        if let restored = loadDurableBackup() {
            UserDefaults.standard.set(restored, forKey: defaultsKey)
            syncLock.lock()
            didVerifyDurableBackup = true
            syncLock.unlock()
            return restored
        }

        return defaultServerURL
    }

    public static func saveServerURL(_ raw: String) {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        UserDefaults.standard.set(trimmed, forKey: defaultsKey)
        saveDurableBackup(trimmed)
        syncLock.lock()
        didVerifyDurableBackup = true
        syncLock.unlock()
    }

    private static func loadDurableBackup() -> String? {
        #if os(iOS)
        return KeychainTokenStore.loadString(account: keychainURLAccount)
        #elseif os(macOS)
        if let url = macBackupFileURL(),
           let data = try? Data(contentsOf: url),
           let decoded = try? JSONDecoder().decode(BackupPayload.self, from: data) {
            let trimmed = decoded.serverURL.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty { return trimmed }
        }
        // One-time read-only migration if macOS Bundle ID switched from com.local.personalagent.mac.
        if Bundle.main.bundleIdentifier != "com.local.personalagent.mac",
           let legacy = UserDefaults(suiteName: "com.local.personalagent.mac")?.string(forKey: defaultsKey) {
            let trimmed = legacy.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                saveDurableBackup(trimmed)
                return trimmed
            }
        }
        return nil
        #else
        return nil
        #endif
    }

    private static func saveDurableBackup(_ urlString: String) {
        #if os(iOS)
        KeychainTokenStore.saveString(urlString, account: keychainURLAccount)
        #elseif os(macOS)
        guard let url = macBackupFileURL() else { return }
        let dir = url.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        if let data = try? JSONEncoder().encode(BackupPayload(serverURL: urlString)) {
            try? data.write(to: url, options: .atomic)
        }
        #endif
    }

    #if os(macOS)
    private static func macBackupFileURL() -> URL? {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
            .appendingPathComponent("Alcor", isDirectory: true)
            .appendingPathComponent("connection.json")
    }
    #endif
}

public enum ClientDeviceIdentity {
    private static let key = "mori.client.deviceId"
    #if os(iOS)
    private static let keychainAccount = "client_device_id"
    #endif

    public static var deviceId: String {
        if let saved = UserDefaults.standard.string(forKey: key), !saved.isEmpty {
            #if os(iOS)
            if KeychainTokenStore.loadString(account: keychainAccount) == nil {
                KeychainTokenStore.saveString(saved, account: keychainAccount)
            }
            #endif
            return saved
        }
        #if os(iOS)
        if let restored = KeychainTokenStore.loadString(account: keychainAccount) {
            UserDefaults.standard.set(restored, forKey: key)
            return restored
        }
        #endif
        #if os(macOS)
        let prefix = "cli_mac_"
        #elseif os(iOS)
        let prefix = "cli_ios_"
        #else
        let prefix = "cli_"
        #endif
        let generated = prefix + UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(12).lowercased()
        UserDefaults.standard.set(generated, forKey: key)
        #if os(iOS)
        KeychainTokenStore.saveString(generated, account: keychainAccount)
        #endif
        return generated
    }

    public static var platform: String {
        #if os(macOS)
        return "macos"
        #elseif os(iOS)
        return "ios"
        #else
        return "unknown"
        #endif
    }

    public static var deviceName: String {
        #if os(macOS)
        return Host.current().localizedName ?? "Mac"
        #elseif os(iOS)
        return "iPhone"
        #else
        return "Alcor Client"
        #endif
    }

    public static var clientVersion: String {
        (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "0.2.0"
    }
}

public enum AssistantAPIError: LocalizedError, Sendable {
    case invalidURL(String)
    case httpError(statusCode: Int, message: String)
    case conflict(ConflictPayloadDTO)
    case decodingError(String)

    public var errorDescription: String? {
        switch self {
        case .invalidURL(let raw): return "无效服务地址：\(raw)"
        case .httpError(let code, let msg): return "服务返回 \(code)：\(msg)"
        case .conflict(let payload): return payload.error ?? "文件内容已在外部更新，请先对比差异。"
        case .decodingError(let msg): return "数据解析失败：\(msg)"
        }
    }
}

/// Routes local/LAN/Tailscale hosts through a proxy-bypassing session while allowing public HTTPS tunnels to follow system network settings.
enum BackendSessionRouter {
    static func isDirectLocalHost(_ url: URL) -> Bool {
        guard let host = url.host?.lowercased(), !host.isEmpty else { return true }
        if host == "localhost" || host == "127.0.0.1" || host == "::1" || host.hasSuffix(".local") { return true }
        let parts = host.split(separator: ".").compactMap { Int($0) }
        guard parts.count == 4 else { return false }
        let (a, b) = (parts[0], parts[1])
        return a == 127 || a == 10 || (a == 192 && b == 168) || (a == 172 && (16...31).contains(b)) || (a == 100 && (64...127).contains(b))
    }

    static func makeSessions(requestTimeout: TimeInterval, resourceTimeout: TimeInterval) -> (direct: URLSession, remote: URLSession) {
        let directCfg = URLSessionConfiguration.default
        directCfg.timeoutIntervalForRequest = requestTimeout
        directCfg.timeoutIntervalForResource = resourceTimeout
        directCfg.waitsForConnectivity = false
        directCfg.urlCache = nil
        directCfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        directCfg.connectionProxyDictionary = [:]

        let remoteCfg = URLSessionConfiguration.default
        remoteCfg.timeoutIntervalForRequest = requestTimeout
        remoteCfg.timeoutIntervalForResource = resourceTimeout
        remoteCfg.waitsForConnectivity = false
        remoteCfg.urlCache = nil
        remoteCfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        return (URLSession(configuration: directCfg), URLSession(configuration: remoteCfg))
    }
}

public final class AssistantAPIClient: @unchecked Sendable {
    private let directSession: URLSession
    private let remoteSession: URLSession
    private let tokenLock = NSLock()
    private var apiToken: String = ""
    private var lastServerTraceId: String?
    private var lastDiagnosticSentAt: [String: Date] = [:]

    public func setApiToken(_ token: String) {
        tokenLock.lock()
        apiToken = token.trimmingCharacters(in: .whitespacesAndNewlines)
        tokenLock.unlock()
    }

    private func currentToken() -> String {
        tokenLock.lock()
        defer { tokenLock.unlock() }
        return apiToken
    }

    public var latestTraceId: String? {
        tokenLock.lock()
        defer { tokenLock.unlock() }
        return lastServerTraceId
    }

    private func recordServerTraceId(_ traceId: String?) {
        guard let traceId, !traceId.isEmpty else { return }
        tokenLock.lock()
        lastServerTraceId = traceId
        tokenLock.unlock()
    }

    private func shouldSendDiagnostic(key: String, minInterval: TimeInterval = 12) -> Bool {
        let now = Date()
        tokenLock.lock()
        defer { tokenLock.unlock() }
        if let prev = lastDiagnosticSentAt[key], now.timeIntervalSince(prev) < minInterval {
            return false
        }
        lastDiagnosticSentAt[key] = now
        if lastDiagnosticSentAt.count > 64 {
            lastDiagnosticSentAt = lastDiagnosticSentAt.filter { now.timeIntervalSince($0.value) < 120 }
        }
        return true
    }

    public init() {
        let pair = BackendSessionRouter.makeSessions(requestTimeout: 65, resourceTimeout: 180)
        self.directSession = pair.direct
        self.remoteSession = pair.remote
    }

    private func session(for url: URL) -> URLSession {
        BackendSessionRouter.isDirectLocalHost(url) ? directSession : remoteSession
    }

    public static var savedServerURL: String {
        ConnectionConfigStore.loadServerURL()
    }

    private func normalizedBase(_ raw: String) throws -> URL {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: trimmed), let scheme = url.scheme, scheme == "http" || scheme == "https" else {
            throw AssistantAPIError.invalidURL(raw)
        }
        return url
    }

    private func encodePath(_ s: String) -> String { s.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? s }

    private func request<T: Decodable>(
        baseURL: String, path: String, method: String = "GET", body: [String: Any]? = nil, extraHeaders: [String: String] = [:]
    ) async throws -> T {
        let result = try await authorizedRequestWithMeta(baseURL: baseURL, path: path, method: method, body: body, extraHeaders: extraHeaders)
        do { return try JSONDecoder().decode(T.self, from: result.data) }
        catch {
            let targetName = String(describing: T.self)
            let safeSummary = Self.safeDecodingSummary(error)
            if path != "/api/client-diagnostics" {
                let diagKey = "decode_error|\(targetName)"
                if shouldSendDiagnostic(key: diagKey) {
                    Task.detached(priority: .utility) { [weak self] in
                        _ = try? await self?.reportClientDiagnostic(
                            baseURL: baseURL,
                            errorKind: "decode_error",
                            summary: safeSummary,
                            clientRequestId: result.clientRequestId,
                            traceId: result.traceId,
                            decodeTarget: targetName
                        )
                    }
                }
            }
            throw AssistantAPIError.decodingError(error.localizedDescription)
        }
    }

    private static func safeDecodingSummary(_ error: Error) -> String {
        guard let decodingError = error as? DecodingError else {
            return String(describing: type(of: error))
        }
        func pathString(_ path: [CodingKey]) -> String {
            path.isEmpty ? "<root>" : path.map(\.stringValue).joined(separator: ".")
        }
        switch decodingError {
        case .keyNotFound(let key, let ctx):
            let full = (ctx.codingPath + [key]).map(\.stringValue).joined(separator: ".")
            return "KeyNotFound: \(full)"
        case .typeMismatch(let type, let ctx):
            return "TypeMismatch(\(type)): \(pathString(ctx.codingPath))"
        case .valueNotFound(let type, let ctx):
            return "ValueNotFound(\(type)): \(pathString(ctx.codingPath))"
        case .dataCorrupted(let ctx):
            return "DataCorrupted: \(pathString(ctx.codingPath))"
        @unknown default:
            return "DecodingError"
        }
    }

    private func authorizedRequest(
        baseURL: String, path: String, method: String = "GET", body: [String: Any]? = nil,
        accept: String = "application/json", extraHeaders: [String: String] = [:]
    ) async throws -> Data {
        try await authorizedRequestWithMeta(
            baseURL: baseURL, path: path, method: method, body: body, accept: accept, extraHeaders: extraHeaders
        ).data
    }

    private func authorizedRequestWithMeta(
        baseURL: String, path: String, method: String = "GET", body: [String: Any]? = nil,
        accept: String = "application/json", extraHeaders: [String: String] = [:],
        allowNon2xxStatusCodes: Set<Int> = []
    ) async throws -> (data: Data, statusCode: Int, traceId: String?, clientRequestId: String) {
        let root = try normalizedBase(baseURL)
        guard let url = URL(string: path, relativeTo: root) else { throw AssistantAPIError.invalidURL("\(baseURL)\(path)") }
        var req = URLRequest(url: url)
        req.httpMethod = method
        if (path.hasPrefix("/api/inbox/") && path.hasSuffix("/approve"))
            || (path.hasPrefix("/api/evolution/proposals/") && (path.hasSuffix("/apply") || path.hasSuffix("/verify"))) {
            req.timeoutInterval = 150
        } else if path.hasPrefix("/api/executors/capabilities/refresh") {
            req.timeoutInterval = 45
        } else if path == "/api/settings/models/discover" {
            req.timeoutInterval = 35
        }
        let clientRequestId = extraHeaders["X-Client-Request-Id"]
            ?? ("req_" + UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(16).lowercased())
        req.setValue(accept, forHTTPHeaderField: "Accept")
        req.setValue(ClientDeviceIdentity.deviceId, forHTTPHeaderField: "X-Mori-Device-Id")
        req.setValue(ClientDeviceIdentity.platform, forHTTPHeaderField: "X-Mori-Platform")
        req.setValue(ClientDeviceIdentity.deviceName, forHTTPHeaderField: "X-Mori-Device-Name")
        req.setValue(ClientDeviceIdentity.clientVersion, forHTTPHeaderField: "X-Mori-Client-Version")
        req.setValue(clientRequestId, forHTTPHeaderField: "X-Client-Request-Id")
        for (k, v) in extraHeaders where !v.isEmpty { req.setValue(v, forHTTPHeaderField: k) }
        if extraHeaders["Authorization"] == nil {
            let tok = currentToken()
            if !tok.isEmpty { req.setValue("Bearer \(tok)", forHTTPHeaderField: "Authorization") }
        }
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body, options: [])
        }
        let (data, response) = try await session(for: url).data(for: req)
        guard let http = response as? HTTPURLResponse else { throw AssistantAPIError.httpError(statusCode: 0, message: "无响应") }
        let traceId = http.value(forHTTPHeaderField: "X-Trace-Id") ?? http.value(forHTTPHeaderField: "X-Mori-Trace-Id")
        recordServerTraceId(traceId)
        if http.statusCode == 409,
           !allowNon2xxStatusCodes.contains(409),
           let payload = try? JSONDecoder().decode(ConflictPayloadDTO.self, from: data),
           payload.conflict == true {
            throw AssistantAPIError.conflict(payload)
        }
        guard (200..<300).contains(http.statusCode) || allowNon2xxStatusCodes.contains(http.statusCode) else {
            let parsed = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])
            let rawMsg = parsed?["error"] as? String
            let code = parsed?["code"] as? String
            let msg: String
            if let rawMsg, let code, !code.isEmpty, !rawMsg.contains(code) {
                msg = "\(rawMsg) [\(code)]"
            } else {
                msg = rawMsg ?? String(data: data, encoding: .utf8) ?? "HTTP \(http.statusCode)"
            }
            throw AssistantAPIError.httpError(statusCode: http.statusCode, message: msg)
        }
        return (data, http.statusCode, traceId, clientRequestId)
    }

    private func queryString(_ values: [String: String?]) -> String {
        var components = URLComponents()
        components.queryItems = values.compactMap { name, value in value.map { URLQueryItem(name: name, value: $0) } }
        guard let query = components.percentEncodedQuery, !query.isEmpty else { return "" }
        return "?" + query.replacingOccurrences(of: "+", with: "%2B")
    }

    private func imageBody(_ images: [MessageImageAttachmentDTO]) -> [[String: Any]] {
        images.map { ["workspacePath": $0.workspacePath, "basename": $0.basename, "mimeType": $0.mimeType, "sizeBytes": $0.sizeBytes] }
    }

    // MARK: - Core Status & Dialogue

    public func getStatus(baseURL: String) async throws -> StatusResponseDTO { try await request(baseURL: baseURL, path: "/api/status") }

    private func historyQuery(_ limit: Int?, _ beforeId: String?, _ fromId: String?, _ contextBefore: Int?) -> String {
        queryString(["limit": limit.map(String.init), "beforeId": beforeId, "fromId": fromId, "contextBefore": contextBefore.map(String.init)])
    }

    public func getMainChat(baseURL: String, limit: Int? = nil, beforeId: String? = nil, fromId: String? = nil, contextBefore: Int? = nil) async throws -> MainChatResponseDTO {
        try await request(baseURL: baseURL, path: "/api/chat/main" + historyQuery(limit, beforeId, fromId, contextBefore))
    }

    public func getSessionMessages(baseURL: String, sessionId: String, limit: Int? = nil, beforeId: String? = nil, fromId: String? = nil, contextBefore: Int? = nil) async throws -> MainChatResponseDTO {
        try await request(baseURL: baseURL, path: "/api/sessions/\(encodePath(sessionId))/messages" + historyQuery(limit, beforeId, fromId, contextBefore))
    }

    public func searchMessages(baseURL: String, sessionId: String, query: String, limit: Int = 30, includeSideChats: Bool = true, sideOnly: Bool = false) async throws -> [MessageSearchHitDTO] {
        let params = queryString(["q": query, "limit": String(limit), "includeSideChats": String(includeSideChats), "scope": sideOnly ? "side" : nil])
        let response: MessageSearchResponseDTO = try await request(baseURL: baseURL, path: "/api/sessions/\(encodePath(sessionId))/messages/search" + params)
        return response.results
    }

    public func sendMessage(
        baseURL: String, sessionId: String, content: String, images: [MessageImageAttachmentDTO] = [],
        steerIfActive: Bool = false, chat: [String: String]? = nil, idempotencyKey: String? = nil
    ) async throws -> SendMessageResponseDTO {
        var body: [String: Any] = ["content": content]
        if let chat { body["chat"] = chat }
        if !images.isEmpty { body["images"] = imageBody(images) }
        if steerIfActive { body["steerIfActive"] = true }
        var headers: [String: String] = [:]
        if let key = idempotencyKey, !key.isEmpty { headers["Idempotency-Key"] = key }
        return try await request(baseURL: baseURL, path: "/api/sessions/\(encodePath(sessionId))/messages", method: "POST", body: body, extraHeaders: headers)
    }

    public func reviseMessage(baseURL: String, sessionId: String, messageId: String, action: String, content: String? = nil) async throws -> SendMessageResponseDTO {
        var body: [String: Any] = ["action": action]
        if let content { body["content"] = content }
        return try await request(baseURL: baseURL, path: "/api/sessions/\(encodePath(sessionId))/messages/\(encodePath(messageId))/revise", method: "POST", body: body)
    }

    public func steerSession(
        baseURL: String, sessionId: String, content: String, images: [MessageImageAttachmentDTO] = [],
        chat: [String: String]? = nil, idempotencyKey: String? = nil
    ) async throws -> SendMessageResponseDTO {
        var body: [String: Any] = ["content": content]
        if let chat { body["chat"] = chat }
        if !images.isEmpty { body["images"] = imageBody(images) }
        var headers: [String: String] = [:]
        if let key = idempotencyKey, !key.isEmpty { headers["Idempotency-Key"] = key }
        return try await request(baseURL: baseURL, path: "/api/sessions/\(encodePath(sessionId))/steer", method: "POST", body: body, extraHeaders: headers)
    }

    public func abortSession(baseURL: String, sessionId: String) async throws -> Bool {
        let res: AbortSessionResponseDTO = try await request(baseURL: baseURL, path: "/api/sessions/\(encodePath(sessionId))/abort", method: "POST")
        return res.aborted == true
    }

    public func updateCardValues(
        baseURL: String,
        sessionId: String,
        messageId: String,
        digest: String,
        values: [String: Any],
        version: Int? = nil
    ) async throws -> (statusCode: Int, response: CardValuesUpdateResponseDTO) {
        var body: [String: Any] = ["values": values]
        if let version { body["version"] = version }
        let res = try await authorizedRequestWithMeta(
            baseURL: baseURL,
            path: "/api/sessions/\(encodePath(sessionId))/messages/\(encodePath(messageId))/cards/\(encodePath(digest))/values",
            method: "PATCH",
            body: body,
            allowNon2xxStatusCodes: [400, 404, 409]
        )
        let decoded = try JSONDecoder().decode(CardValuesUpdateResponseDTO.self, from: res.data)
        return (res.statusCode, decoded)
    }

    public func submitCardAction(
        baseURL: String,
        sessionId: String,
        messageId: String,
        digest: String,
        actionPayload: [String: Any],
        locale: String
    ) async throws -> (statusCode: Int, response: CardActionSubmitResponseDTO) {
        var body = actionPayload
        body["locale"] = locale
        let res = try await authorizedRequestWithMeta(
            baseURL: baseURL,
            path: "/api/sessions/\(encodePath(sessionId))/messages/\(encodePath(messageId))/cards/\(encodePath(digest))/action",
            method: "POST",
            body: body,
            allowNon2xxStatusCodes: [400, 404, 409]
        )
        let decoded = try JSONDecoder().decode(CardActionSubmitResponseDTO.self, from: res.data)
        return (res.statusCode, decoded)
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

    func previewTakeaway(baseURL: String, sessionId: String) async throws -> String {
        struct Preview: Decodable { let summary: String }
        let preview: Preview = try await request(baseURL: baseURL, path: "/api/side-chats/\(encodePath(sessionId))/preview", method: "POST", body: [:])
        return preview.summary
    }

    func bringBack(baseURL: String, sessionId: String, text: String) async throws -> SideChatDTO {
        let res: SideChatEnvelopeDTO = try await request(baseURL: baseURL, path: "/api/side-chats/\(encodePath(sessionId))/bring-back", method: "POST", body: ["summary": text])
        return res.sideChat
    }

    func cancelReminder(baseURL: String, id: String) async throws -> ApprovalDTO {
        try await request(baseURL: baseURL, path: "/api/inbox/\(encodePath(id))/cancel-reminder", method: "POST", body: [:])
    }

    func proposeReminder(baseURL: String, title: String, date: Date) async throws -> MessageDTO {
        try await request(baseURL: baseURL, path: "/api/chat/reminder-draft", method: "POST",
                          body: ["title": title, "dueIso": LocalTimestampFormatter.isoString(from: date)])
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

    public func resolveApproval(
        baseURL: String,
        approval: ApprovalDTO,
        approve: Bool,
        continueInChat: Bool = false,
        due: Date? = nil,
        allowSimilar: Bool = false,
        remember: Bool = false,
        optionId: String? = nil,
        applyNow: Bool = false,
        note: String? = nil
    ) async throws -> ApproveInboxResponseDTO? {
        let action = approve ? "approve" : "reject"
        if approval.isIdentityProposal, let propId = approval.proposalId {
            let _: JSONValue = try await request(baseURL: baseURL, path: "/api/identity/proposals/\(encodePath(propId))/\(action)", method: "POST", body: [:])
            return nil
        }
        var body: [String: Any] = (approve && continueInChat) ? ["continueInChat": true] : [:]
        if approve && allowSimilar { body["allowSimilar"] = true }
        if remember { body["remember"] = true }
        if approve, let optionId, !optionId.isEmpty { body["optionId"] = optionId }
        if approve && approval.isSelfEvolutionMerge { body["applyNow"] = applyNow }
        if let note = note?.trimmingCharacters(in: .whitespacesAndNewlines), !note.isEmpty { body["note"] = note }
        if let due, approve, approval.reminderDraft != nil { body["dueIso"] = LocalTimestampFormatter.isoString(from: due) }
        if approve {
            if approval.isSelfEvolutionMerge {
                let res = try await authorizedRequestWithMeta(
                    baseURL: baseURL,
                    path: "/api/inbox/\(encodePath(approval.id))/approve",
                    method: "POST",
                    body: body,
                    allowNon2xxStatusCodes: [400]
                )
                if let decoded = try? JSONDecoder().decode(ApproveInboxResponseDTO.self, from: res.data),
                   res.statusCode < 300 || decoded.approval != nil || decoded.evolutionProposalId != nil || decoded.proposal != nil {
                    return decoded
                }
                let msg = (try? JSONSerialization.jsonObject(with: res.data) as? [String: Any])?["error"] as? String
                    ?? String(data: res.data, encoding: .utf8) ?? "HTTP \(res.statusCode)"
                throw AssistantAPIError.httpError(statusCode: res.statusCode, message: msg)
            }
            return try await request(baseURL: baseURL, path: "/api/inbox/\(encodePath(approval.id))/approve", method: "POST", body: body)
        }
        let res: RejectInboxResponseDTO = try await request(baseURL: baseURL, path: "/api/inbox/\(encodePath(approval.id))/reject", method: "POST", body: body)
        return ApproveInboxResponseDTO(
            outcome: nil,
            approval: res.approval,
            continuedSessionId: nil,
            continuedMessageId: nil,
            continuationError: nil,
            resumedWork: nil,
            proposal: res.proposal,
            applied: false,
            evolutionProposalId: res.proposal?.id,
            applyPath: nil,
            error: nil
        )
    }

    public func resolveUnknownApproval(baseURL: String, approvalId: String, outcome: String, note: String? = nil) async throws {
        var body: [String: Any] = ["outcome": outcome]
        if let note, !note.isEmpty { body["note"] = note }
        let _: JSONValue = try await request(baseURL: baseURL, path: "/api/inbox/\(encodePath(approvalId))/resolve-unknown", method: "POST", body: body)
    }

    public func listWorkSessions(baseURL: String) async throws -> WorkListResponseDTO {
        try await request(baseURL: baseURL, path: "/api/work")
    }

    public func getWorkSessionDetail(baseURL: String, id: String) async throws -> WorkSessionDetailDTO {
        (try await request(baseURL: baseURL, path: "/api/work/\(encodePath(id))") as WorkSessionDetailEnvelopeDTO).detail
    }

    public func controlWorkSession(baseURL: String, id: String, action: String, note: String? = nil) async throws -> WorkControlResultDTO? {
        var body: [String: Any] = ["action": action]
        if let note, !note.isEmpty { body["note"] = note }
        return (try await request(baseURL: baseURL, path: "/api/work/\(encodePath(id))/control", method: "POST", body: body) as WorkControlEnvelopeDTO).result
    }

    // MARK: - Browser Control

    public func fetchBrowserStatus(baseURL: String = AssistantAPIClient.savedServerURL) async throws -> BrowserStatusDTO {
        (try await request(baseURL: baseURL, path: "/api/browser/status") as BrowserStatusResponseDTO).browser
    }

    public func fetchTools(baseURL: String = AssistantAPIClient.savedServerURL) async throws -> [ToolDescriptorSummaryDTO] {
        (try await request(baseURL: baseURL, path: "/api/tools") as ToolsListResponseDTO).tools
    }

    public func updateToolPolicy(baseURL: String = AssistantAPIClient.savedServerURL, name: String, mode: String, enabled: Bool) async throws -> [ToolDescriptorSummaryDTO] {
        let allowed = CharacterSet.urlPathAllowed.subtracting(CharacterSet(charactersIn: "/%"))
        guard let encoded = name.addingPercentEncoding(withAllowedCharacters: allowed) else { throw AssistantAPIError.invalidURL(name) }
        let policy = UpdateToolPolicyRequestDTO(mode: mode, enabled: enabled)
        let response: UpdateToolPolicyResponseDTO = try await request(
            baseURL: baseURL, path: "/api/tools/\(encoded)/policy", method: "PUT", body: ["mode": policy.mode, "enabled": policy.enabled]
        )
        return response.tools
    }

    // MARK: - Notifications & Routines

    public func getNotificationSettings(baseURL: String) async throws -> BarkSettingsDTO {
        (try await request(baseURL: baseURL, path: "/api/settings/notifications") as NotificationSettingsEnvelopeDTO).bark
    }

    public func updateNotificationSettings(baseURL: String, patch: [String: Any]) async throws -> BarkSettingsDTO {
        (try await request(baseURL: baseURL, path: "/api/settings/notifications", method: "PUT", body: patch) as NotificationSettingsEnvelopeDTO).bark
    }

    public func sendTestNotification(baseURL: String) async throws -> TestPushResponseDTO {
        try await request(baseURL: baseURL, path: "/api/settings/notifications/test", method: "POST")
    }

    public func listRoutines(baseURL: String) async throws -> [RoutineDTO] {
        (try await request(baseURL: baseURL, path: "/api/routines") as RoutinesListResponseDTO).routines
    }

    public func createRoutine(baseURL: String, input: [String: Any]) async throws -> RoutineDTO {
        (try await request(baseURL: baseURL, path: "/api/routines", method: "POST", body: input) as RoutineEnvelopeDTO).routine
    }

    public func updateRoutine(baseURL: String, id: String, patch: [String: Any]) async throws -> RoutineDTO {
        (try await request(baseURL: baseURL, path: "/api/routines/\(encodePath(id))", method: "PUT", body: patch) as RoutineEnvelopeDTO).routine
    }

    public func deleteRoutine(baseURL: String, id: String) async throws {
        let _: JSONValue = try await request(baseURL: baseURL, path: "/api/routines/\(encodePath(id))", method: "DELETE")
    }

    public func runRoutineNow(baseURL: String, id: String) async throws -> RoutineRunResponseDTO {
        try await request(baseURL: baseURL, path: "/api/routines/\(encodePath(id))/run", method: "POST")
    }

    // MARK: - Workspace Uploads & Images

    public func importUpload(baseURL: String, filename: String, content: String) async throws -> ImportedWorkspaceFileDTO {
        try await request(baseURL: baseURL, path: "/api/workspace/import-upload", method: "POST", body: ["filename": filename, "content": content])
    }

    public func importImage(baseURL: String, filename: String, dataBase64: String) async throws -> MessageImageAttachmentDTO {
        (try await request(baseURL: baseURL, path: "/api/workspace/import-image", method: "POST", body: ["filename": filename, "dataBase64": dataBase64]) as ImportedImageResponseDTO).image
    }

    public func fetchImageData(baseURL: String, workspacePath: String) async throws -> Data {
        try await authorizedRequest(baseURL: baseURL, path: "/api/workspace/image" + queryString(["path": workspacePath]), accept: "image/*")
    }

    public func listWorkspaceFiles(baseURL: String, query: String? = nil) async throws -> WorkspaceFileListResponseDTO {
        try await request(baseURL: baseURL, path: "/api/workspace/files" + queryString(["q": query]))
    }

    public func getWorkspaceFile(baseURL: String, path: String) async throws -> WorkspaceFileDetailDTO {
        try await request(baseURL: baseURL, path: "/api/workspace/file" + queryString(["path": path]))
    }

    public func downloadWorkspaceFile(baseURL: String, path: String) async throws -> Data {
        try await authorizedRequest(baseURL: baseURL, path: "/api/workspace/file/download" + queryString(["path": path]), accept: "*/*")
    }

    public func undoWorkspaceFile(baseURL: String, path: String) async throws {
        let _: JSONValue = try await request(baseURL: baseURL, path: "/api/workspace/file/undo", method: "POST", body: ["path": path])
    }

    public func updateWorkspaceFile(
        baseURL: String, path: String, content: String, expectedHash: String? = nil, force: Bool = false
    ) async throws -> WorkspaceFileDetailDTO {
        var body: [String: Any] = ["path": path, "content": content]
        if let expectedHash, !expectedHash.isEmpty, !force { body["expectedHash"] = expectedHash }
        if force { body["force"] = true }
        var headers: [String: String] = [:]
        if let expectedHash, !expectedHash.isEmpty, !force { headers["If-Match"] = "\"\(expectedHash)\"" }
        return try await request(baseURL: baseURL, path: "/api/workspace/file", method: "PUT", body: body, extraHeaders: headers)
    }

    // MARK: - Identity, FileMemory, Models & System Controls

    public func listIdentity(baseURL: String) async throws -> [IdentityDocDTO] {
        (try await request(baseURL: baseURL, path: "/api/identity") as IdentityListResponseDTO).documents
    }

    public func updateIdentityDoc(
        baseURL: String, docKey: String, content: String, expectedHash: String? = nil, force: Bool = false
    ) async throws {
        var body: [String: Any] = ["content": content, "rationale": "Updated from native app"]
        if let expectedHash, !expectedHash.isEmpty, !force { body["expectedHash"] = expectedHash }
        if force { body["force"] = true }
        var headers: [String: String] = [:]
        if let expectedHash, !expectedHash.isEmpty, !force { headers["If-Match"] = "\"\(expectedHash)\"" }
        let _: JSONValue = try await request(baseURL: baseURL, path: "/api/identity/\(encodePath(docKey))", method: "PUT", body: body, extraHeaders: headers)
    }

    public func getIdentityDocDetail(baseURL: String, docKey: String) async throws -> IdentityDocDetailDTO {
        try await request(baseURL: baseURL, path: "/api/identity/\(encodePath(docKey))")
    }

    public func rollbackIdentityDoc(baseURL: String, docKey: String, targetVersion: Int) async throws {
        let _: JSONValue = try await request(baseURL: baseURL, path: "/api/identity/\(encodePath(docKey))/rollback", method: "POST", body: ["targetVersion": targetVersion])
    }

    public func listBackups(baseURL: String) async throws -> [BackupInfoDTO] {
        (try await request(baseURL: baseURL, path: "/api/backups") as BackupsListResponseDTO).backups
    }

    public func createBackup(baseURL: String, reason: String = "manual") async throws -> [BackupInfoDTO] {
        (try await request(baseURL: baseURL, path: "/api/backups", method: "POST", body: ["reason": reason]) as BackupsListResponseDTO).backups
    }

    public func verifyBackup(baseURL: String, filename: String) async throws -> BackupVerificationDTO {
        (try await request(baseURL: baseURL, path: "/api/backups/verify", method: "POST", body: ["filename": filename]) as BackupVerifyResponseDTO).verification
    }

    public func restoreBackup(baseURL: String, filename: String) async throws {
        let _: JSONValue = try await request(baseURL: baseURL, path: "/api/backups/restore", method: "POST", body: ["filename": filename])
    }

    public func listMemories(baseURL: String) async throws -> [MemoryDTO] {
        (try await request(baseURL: baseURL, path: "/api/memories") as MemoriesResponseDTO).memories
    }

    public func listMemoryBundle(baseURL: String) async throws -> MemoriesResponseDTO {
        try await request(baseURL: baseURL, path: "/api/memories")
    }

    public func listAuditEvents(baseURL: String, limit: Int = 80) async throws -> [AuditEventDTO] {
        (try await request(baseURL: baseURL, path: "/api/audit" + queryString(["limit": "\(limit)"])) as AuditEventsResponseDTO).events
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

    public func discoverModels(
        baseURL: String,
        protocolName: String,
        vendor: String? = nil,
        endpointBaseUrl: String? = nil,
        secretName: String? = nil,
        apiKey: String? = nil,
        slot: String? = nil
    ) async throws -> DiscoverModelsResponseDTO {
        var body: [String: Any] = ["protocol": protocolName]
        if let vendor = vendor?.trimmingCharacters(in: .whitespacesAndNewlines), !vendor.isEmpty {
            body["vendor"] = vendor
        }
        if let endpointBaseUrl = endpointBaseUrl?.trimmingCharacters(in: .whitespacesAndNewlines), !endpointBaseUrl.isEmpty {
            body["baseUrl"] = endpointBaseUrl
        }
        if let secretName = secretName?.trimmingCharacters(in: .whitespacesAndNewlines), !secretName.isEmpty {
            body["secretName"] = secretName
        }
        if let apiKey = apiKey?.trimmingCharacters(in: .whitespacesAndNewlines), !apiKey.isEmpty {
            body["apiKey"] = apiKey
        }
        if let slot = slot?.trimmingCharacters(in: .whitespacesAndNewlines), !slot.isEmpty {
            body["slot"] = slot
        }
        return try await request(baseURL: baseURL, path: "/api/settings/models/discover", method: "POST", body: body)
    }

    public func setBackgroundPause(baseURL: String, paused: Bool) async throws {
        let _: JSONValue = try await request(baseURL: baseURL, path: "/api/system/background-pause", method: "POST", body: ["paused": paused])
    }

    public func clearRestorePause(baseURL: String) async throws {
        let _: JSONValue = try await request(baseURL: baseURL, path: "/api/system/clear-restore-pause", method: "POST", body: [:])
    }

    // MARK: - Phase 1.5 1C Cognitive Vault, Durable Rail Prefs, Learning & Multi-Device Sync

    public func listCognitiveVault(baseURL: String, kind: String? = nil) async throws -> CognitiveVaultBundleDTO {
        let q = kind.flatMap { $0.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) }.map { "?kind=\($0)" } ?? ""
        return try await request(baseURL: baseURL, path: "/api/cognitive/docs\(q)")
    }

    public func updateCognitiveDoc(
        baseURL: String, id: String, title: String? = nil, body content: String, expectedHash: String? = nil, force: Bool = false
    ) async throws -> CognitiveDocDTO {
        var payload: [String: Any] = ["body": content]
        if let title { payload["title"] = title }
        if let expectedHash, !expectedHash.isEmpty, !force { payload["expectedHash"] = expectedHash }
        if force { payload["force"] = true }
        var headers: [String: String] = [:]
        if let expectedHash, !expectedHash.isEmpty, !force { headers["If-Match"] = "\"\(expectedHash)\"" }
        let res: CognitiveDocUpdateResponseDTO = try await request(
            baseURL: baseURL, path: "/api/cognitive/docs/\(encodePath(id))", method: "PUT", body: payload, extraHeaders: headers
        )
        return res.document
    }

    public func resolveCognitiveConflict(
        baseURL: String, conflictRelPath: String, action: String, mergedBody: String? = nil
    ) async throws {
        var payload: [String: Any] = ["conflictRelPath": conflictRelPath, "action": action]
        if let mergedBody { payload["mergedBody"] = mergedBody }
        let _: JSONValue = try await request(baseURL: baseURL, path: "/api/cognitive/conflicts/resolve", method: "POST", body: payload)
    }

    public func getLearningSettings(baseURL: String) async throws -> LearningSettingsDTO {
        try await request(baseURL: baseURL, path: "/api/learning/settings")
    }

    public func updateLearningSettings(baseURL: String, autoLearningEnabled: Bool) async throws -> LearningSettingsDTO {
        try await request(baseURL: baseURL, path: "/api/learning/settings", method: "PUT", body: ["autoLearningEnabled": autoLearningEnabled])
    }

    public func getRailPrefs(baseURL: String) async throws -> RailPrefsBundleDTO {
        try await request(baseURL: baseURL, path: "/api/rail/prefs")
    }

    public func updateRailPref(
        baseURL: String, objectId: String? = nil, kind: String? = nil, stableKey: String? = nil,
        currentPath: String? = nil, title: String? = nil, pinned: Bool? = nil, hidden: Bool? = nil, markVisited: Bool = false
    ) async throws -> RailPrefsBundleDTO {
        var payload: [String: Any] = [:]
        if let objectId { payload["objectId"] = objectId }
        if let kind { payload["kind"] = kind }
        if let stableKey { payload["stableKey"] = stableKey }
        if let currentPath { payload["currentPath"] = currentPath }
        if let title { payload["title"] = title }
        if let pinned { payload["pinned"] = pinned }
        if let hidden { payload["hidden"] = hidden }
        if markVisited { payload["markVisited"] = true }
        return try await request(baseURL: baseURL, path: "/api/rail/prefs", method: "PUT", body: payload)
    }

    public func getSyncStatus(baseURL: String) async throws -> SyncStatusDTO {
        try await request(baseURL: baseURL, path: "/api/sync/status")
    }

    public func listManifestBackups(baseURL: String) async throws -> [ManifestBackupSnapshotDTO] {
        (try await request(baseURL: baseURL, path: "/api/backups/manifest") as ManifestBackupsListResponseDTO).snapshots
    }

    public func createManifestBackup(baseURL: String, reason: String = "manual") async throws -> ManifestBackupSnapshotDTO {
        (try await request(baseURL: baseURL, path: "/api/backups/manifest", method: "POST", body: ["reason": reason]) as ManifestBackupResponseDTO).snapshot
    }

    public func restoreManifestBackup(baseURL: String, name: String? = nil, snapshotDir: String? = nil) async throws -> ManifestRestoreResponseDTO {
        var body: [String: Any] = [:]
        if let snapshotDir, !snapshotDir.isEmpty { body["snapshotDir"] = snapshotDir }
        else if let name, !name.isEmpty { body["name"] = name }
        let res = try await authorizedRequestWithMeta(
            baseURL: baseURL,
            path: "/api/backups/manifest/restore",
            method: "POST",
            body: body,
            allowNon2xxStatusCodes: [400]
        )
        if let decoded = try? JSONDecoder().decode(ManifestRestoreResponseDTO.self, from: res.data) {
            return decoded
        }
        let msg = (try? JSONSerialization.jsonObject(with: res.data) as? [String: Any])?["error"] as? String
            ?? String(data: res.data, encoding: .utf8) ?? "HTTP \(res.statusCode)"
        throw AssistantAPIError.httpError(statusCode: res.statusCode, message: msg)
    }

    // MARK: - Observability Client Diagnostics

    @discardableResult
    public func reportClientDiagnostic(
        baseURL: String,
        errorKind: String,
        summary: String,
        clientRequestId: String? = nil,
        traceId: String? = nil,
        websocketState: String? = nil,
        networkState: String? = nil,
        decodeTarget: String? = nil
    ) async throws -> ClientDiagnosticsResponseDTO {
        var body: [String: Any] = [
            "errorKind": errorKind,
            "summary": String(summary.prefix(480)),
            "clientVersion": ClientDeviceIdentity.clientVersion,
        ]
        if let clientRequestId, !clientRequestId.isEmpty { body["clientRequestId"] = clientRequestId }
        if let traceId, !traceId.isEmpty { body["traceId"] = traceId }
        if let websocketState, !websocketState.isEmpty { body["websocketState"] = websocketState }
        if let networkState, !networkState.isEmpty { body["networkState"] = networkState }
        if let decodeTarget, !decodeTarget.isEmpty { body["decodeTarget"] = decodeTarget }
        return try await request(baseURL: baseURL, path: "/api/client-diagnostics", method: "POST", body: body)
    }

    public func reportClientDiagnosticThrottled(
        baseURL: String,
        errorKind: String,
        summary: String,
        websocketState: String? = nil,
        networkState: String? = nil,
        minInterval: TimeInterval = 30
    ) {
        guard shouldSendDiagnostic(key: "\(errorKind)|\(websocketState ?? "")", minInterval: minInterval) else { return }
        let traceId = latestTraceId
        Task.detached(priority: .utility) { [weak self] in
            _ = try? await self?.reportClientDiagnostic(
                baseURL: baseURL,
                errorKind: errorKind,
                summary: summary,
                traceId: traceId,
                websocketState: websocketState,
                networkState: networkState
            )
        }
    }

    // MARK: - Phase 2A Controlled Self-Evolution Proposals

    public func listEvolutionProposals(baseURL: String, status: String? = nil) async throws -> [SelfEvolutionProposalDTO] {
        (try await request(baseURL: baseURL, path: "/api/evolution/proposals" + queryString(["status": status])) as SelfEvolutionProposalsListResponseDTO).proposals
    }

    public func getEvolutionProposal(baseURL: String, id: String) async throws -> SelfEvolutionProposalDTO {
        (try await request(baseURL: baseURL, path: "/api/evolution/proposals/\(encodePath(id))") as SelfEvolutionProposalEnvelopeDTO).proposal
    }

    public func applyEvolutionProposal(baseURL: String, id: String, approvalId: String? = nil) async throws -> SelfEvolutionProposalDTO {
        var body: [String: Any] = [:]
        if let approvalId, !approvalId.isEmpty { body["approvalId"] = approvalId }
        return (try await request(baseURL: baseURL, path: "/api/evolution/proposals/\(encodePath(id))/apply", method: "POST", body: body) as SelfEvolutionProposalEnvelopeDTO).proposal
    }

    public func rejectEvolutionProposal(baseURL: String, id: String, reason: String? = nil) async throws -> SelfEvolutionProposalDTO {
        var body: [String: Any] = [:]
        if let reason, !reason.isEmpty { body["reason"] = reason }
        return (try await request(baseURL: baseURL, path: "/api/evolution/proposals/\(encodePath(id))/reject", method: "POST", body: body) as SelfEvolutionProposalEnvelopeDTO).proposal
    }

    public func retrySelfEvolutionProposal(
        baseURL: String,
        token: String? = nil,
        id: String,
        implementerAgentId: String? = nil,
        reviewerAgentId: String? = nil
    ) async throws -> SelfEvolutionRetryResponseDTO {
        var body: [String: Any] = [:]
        if let imp = implementerAgentId?.trimmingCharacters(in: .whitespacesAndNewlines), !imp.isEmpty {
            body["implementerAgentId"] = imp
        }
        if let rev = reviewerAgentId?.trimmingCharacters(in: .whitespacesAndNewlines), !rev.isEmpty {
            body["reviewerAgentId"] = rev
        }
        var extraHeaders: [String: String] = [:]
        if let tok = token?.trimmingCharacters(in: .whitespacesAndNewlines), !tok.isEmpty {
            extraHeaders["Authorization"] = "Bearer \(tok)"
        }
        let res = try await authorizedRequestWithMeta(
            baseURL: baseURL,
            path: "/api/evolution/proposals/\(encodePath(id))/retry",
            method: "POST",
            body: body,
            extraHeaders: extraHeaders,
            allowNon2xxStatusCodes: [400, 409]
        )
        if let decoded = try? JSONDecoder().decode(SelfEvolutionRetryResponseDTO.self, from: res.data) {
            return decoded
        }
        let parsed = try? JSONSerialization.jsonObject(with: res.data) as? [String: Any]
        let msg = parsed?["error"] as? String
            ?? parsed?["message"] as? String
            ?? String(data: res.data, encoding: .utf8)
            ?? "HTTP \(res.statusCode)"
        if (200..<300).contains(res.statusCode) {
            throw AssistantAPIError.decodingError(msg)
        }
        return SelfEvolutionRetryResponseDTO(
            started: false,
            proposal: nil,
            message: nil,
            error: msg,
            skippedReason: parsed?["skippedReason"] as? String
        )
    }

    public func getAutoEvolutionSettings(baseURL: String) async throws -> AutoEvolutionSettingsDTO {
        try await request(baseURL: baseURL, path: "/api/evolution/settings")
    }

    public func updateAutoEvolutionSettings(
        baseURL: String,
        enabled: Bool? = nil,
        maxProposalsPerDay: Int? = nil
    ) async throws -> AutoEvolutionSettingsDTO {
        var body: [String: Any] = [:]
        if let enabled { body["enabled"] = enabled }
        if let maxProposalsPerDay { body["maxProposalsPerDay"] = maxProposalsPerDay }
        return try await request(baseURL: baseURL, path: "/api/evolution/settings", method: "PUT", body: body)
    }

    public func approveEvolutionMergeApproval(
        baseURL: String,
        approvalId: String,
        applyNow: Bool = true
    ) async throws -> ApproveInboxResponseDTO {
        let res = try await authorizedRequestWithMeta(
            baseURL: baseURL,
            path: "/api/inbox/\(encodePath(approvalId))/approve",
            method: "POST",
            body: ["applyNow": applyNow],
            allowNon2xxStatusCodes: [400]
        )
        if let decoded = try? JSONDecoder().decode(ApproveInboxResponseDTO.self, from: res.data),
           res.statusCode < 300 || decoded.approval != nil || decoded.evolutionProposalId != nil || decoded.proposal != nil {
            return decoded
        }
        let msg = (try? JSONSerialization.jsonObject(with: res.data) as? [String: Any])?["error"] as? String
            ?? String(data: res.data, encoding: .utf8) ?? "HTTP \(res.statusCode)"
        throw AssistantAPIError.httpError(statusCode: res.statusCode, message: msg)
    }

    // MARK: - Phase 1 & 2 Unified ACP Multi-Agent Pool & Roster

    public func getExecutorSettings(baseURL: String) async throws -> ExecutorSettingsSnapshotDTO {
        try await request(baseURL: baseURL, path: "/api/settings/executors")
    }

    public func updateExecutorSettings(baseURL: String, patch: [String: Any]) async throws -> ExecutorSettingsSnapshotDTO {
        try await request(baseURL: baseURL, path: "/api/settings/executors", method: "PUT", body: patch)
    }

    public func updateAcpAgentProfile(baseURL: String, agentId: String, patch: [String: Any]) async throws -> ExecutorSettingsSnapshotDTO {
        try await request(baseURL: baseURL, path: "/api/settings/executors/profiles/\(encodePath(agentId))", method: "PUT", body: patch)
    }

    public func probeAcpExecutor(baseURL: String, agentId: String? = nil) async throws -> AcpAgentStatusDTO {
        var body: [String: Any] = [:]
        if let agentId, !agentId.isEmpty { body["agentId"] = agentId }
        return (try await request(baseURL: baseURL, path: "/api/settings/executors/acp/probe", method: "POST", body: body) as AcpProbeResponseDTO).acpStatus
    }

    public func getExecutorRoster(baseURL: String) async throws -> AcpRosterSnapshotDTO {
        try await request(baseURL: baseURL, path: "/api/executors/roster")
    }

    public func refreshExecutorCapabilities(baseURL: String, writeWiki: Bool = false) async throws -> AcpRosterSnapshotDTO {
        try await request(baseURL: baseURL, path: "/api/executors/capabilities/refresh", method: "POST", body: ["writeWiki": writeWiki])
    }

    // MARK: - Phase 3 Multi-Device Thin Nodes (alcor-node)

    public func listNodes(baseURL: String, sessionId: String? = nil, allowRestricted: Bool? = nil) async throws -> NodesListResponseDTO {
        let query = queryString([
            "sessionId": sessionId,
            "allowRestricted": allowRestricted.map { $0 ? "true" : "false" },
        ])
        return try await request(baseURL: baseURL, path: "/api/nodes" + query)
    }

    public func pairNode(baseURL: String, nodeId: String, label: String? = nil) async throws -> NodePairResponseDTO {
        var body: [String: Any] = ["nodeId": nodeId]
        if let label = label?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty { body["label"] = label }
        return try await request(baseURL: baseURL, path: "/api/nodes/pair", method: "POST", body: body)
    }

    public func revokeNode(baseURL: String, nodeId: String, reason: String? = nil) async throws -> NodeRevokeResponseDTO {
        var body: [String: Any] = [:]
        if let reason = reason?.trimmingCharacters(in: .whitespacesAndNewlines), !reason.isEmpty { body["reason"] = reason }
        return try await request(baseURL: baseURL, path: "/api/nodes/\(encodePath(nodeId))/revoke", method: "POST", body: body)
    }

    public func drainNode(baseURL: String, nodeId: String) async throws -> NodeDrainResponseDTO {
        try await request(baseURL: baseURL, path: "/api/nodes/\(encodePath(nodeId))/drain", method: "POST", body: [:])
    }

    // MARK: - Phase 2B Segmented Context Outline & Working State

    public func getContextOutline(
        baseURL: String,
        sessionId: String,
        limit: Int = 80,
        allowRestricted: Bool? = nil
    ) async throws -> ContextOutlineSnapshotDTO {
        let query = queryString([
            "limit": "\(max(1, min(200, limit)))",
            "allowRestricted": allowRestricted.map { $0 ? "true" : "false" },
        ])
        return try await request(baseURL: baseURL, path: "/api/sessions/\(encodePath(sessionId))/context/outline" + query)
    }

    public func getContextWorkingState(
        baseURL: String,
        sessionId: String,
        allowRestricted: Bool? = nil
    ) async throws -> ContextWorkingStateDTO {
        let query = queryString([
            "allowRestricted": allowRestricted.map { $0 ? "true" : "false" },
        ])
        return (try await request(baseURL: baseURL, path: "/api/sessions/\(encodePath(sessionId))/context/working-state" + query) as ContextWorkingStateEnvelopeDTO).workingState
    }

    public func updateContextWorkingState(
        baseURL: String,
        sessionId: String,
        goal: String? = nil,
        notes: [String]? = nil,
        todos: [ContextWorkingTodoDTO]? = nil,
        clear: Bool? = nil,
        dataClass: String? = nil,
        allowRestricted: Bool? = nil
    ) async throws -> ContextWorkingStateDTO {
        var body: [String: Any] = [:]
        if let clear { body["clear"] = clear }
        if let goal { body["goal"] = goal }
        if let notes { body["notes"] = notes }
        if let todos {
            body["todos"] = todos.map { ["id": $0.id, "text": $0.text, "status": $0.status] }
        }
        if let dataClass, !dataClass.isEmpty { body["dataClass"] = dataClass }
        if let allowRestricted { body["allowRestricted"] = allowRestricted }
        return (try await request(
            baseURL: baseURL,
            path: "/api/sessions/\(encodePath(sessionId))/context/working-state",
            method: "PUT",
            body: body
        ) as ContextWorkingStateEnvelopeDTO).workingState
    }

    public func readContextRange(
        baseURL: String,
        sessionId: String,
        blockId: String? = nil,
        startRef: String? = nil,
        endRef: String? = nil,
        maxChars: Int = 6000,
        allowRestricted: Bool? = nil
    ) async throws -> ContextReadRangeResultDTO {
        var body: [String: Any] = ["maxChars": max(1, min(12000, maxChars))]
        if let blockId, !blockId.isEmpty {
            body["blockId"] = blockId
        } else if let startRef, !startRef.isEmpty {
            body["startRef"] = startRef
            if let endRef, !endRef.isEmpty { body["endRef"] = endRef }
        }
        if let allowRestricted { body["allowRestricted"] = allowRestricted }
        return try await request(
            baseURL: baseURL,
            path: "/api/sessions/\(encodePath(sessionId))/context/read",
            method: "POST",
            body: body
        )
    }
    // MARK: - Permission Policy v2

    public func fetchPermissionPolicy(baseURL: String = AssistantAPIClient.savedServerURL) async throws -> PermissionPolicyResponseDTO {
        try await request(baseURL: baseURL, path: "/api/permissions/policy")
    }

    public func updatePermissionPolicyProfile(baseURL: String = AssistantAPIClient.savedServerURL, profile: String) async throws -> PermissionPolicyResponseDTO {
        try await request(baseURL: baseURL, path: "/api/permissions/policy", method: "PUT", body: ["profile": profile])
    }

    public func createPermissionRule(
        baseURL: String = AssistantAPIClient.savedServerURL,
        decision: String,
        pattern: String,
        note: String? = nil
    ) async throws -> PermissionRuleCreateResponseDTO {
        var body: [String: Any] = ["decision": decision, "pattern": pattern]
        if let note = note?.trimmingCharacters(in: .whitespacesAndNewlines), !note.isEmpty {
            body["note"] = note
        }
        return try await request(baseURL: baseURL, path: "/api/permissions/rules", method: "POST", body: body)
    }

    public func deletePermissionRule(baseURL: String = AssistantAPIClient.savedServerURL, id: String) async throws -> PermissionRuleDeleteResponseDTO {
        try await request(baseURL: baseURL, path: "/api/permissions/rules/\(encodePath(id))", method: "DELETE")
    }

    // MARK: - Full-Chain Traceability & Budget Diagnostics

    public func fetchBudget(baseURL: String = AssistantAPIClient.savedServerURL) async throws -> BudgetSummaryDTO {
        (try await request(baseURL: baseURL, path: "/api/budget") as BudgetEnvelopeDTO).budget
    }

    public func fetchTraceSettings(baseURL: String = AssistantAPIClient.savedServerURL) async throws -> TraceSettingsResponseDTO {
        try await request(baseURL: baseURL, path: "/api/traces/settings")
    }

    public func updateTraceSettings(baseURL: String = AssistantAPIClient.savedServerURL, debugWireCapture: String) async throws -> TraceSettingsResponseDTO {
        try await request(baseURL: baseURL, path: "/api/traces/settings", method: "PUT", body: ["debugWireCapture": debugWireCapture])
    }

    public func runTraceGc(baseURL: String = AssistantAPIClient.savedServerURL, dryRun: Bool = false) async throws -> TraceGcReportDTO? {
        (try await request(baseURL: baseURL, path: "/api/traces/gc", method: "POST", body: ["dryRun": dryRun]) as TraceGcResponseDTO).report
    }

    public func listRecentTraceErrors(baseURL: String = AssistantAPIClient.savedServerURL, limit: Int = 20) async throws -> [TraceSpanRowDTO] {
        (try await request(baseURL: baseURL, path: "/api/traces/errors?limit=\(max(1, min(100, limit)))") as TraceErrorsResponseDTO).errors
    }

    public func findTracesByMessage(baseURL: String = AssistantAPIClient.savedServerURL, messageId: String, limit: Int = 10) async throws -> [TraceRunRowDTO] {
        (try await request(baseURL: baseURL, path: "/api/traces/by-message/\(encodePath(messageId))?limit=\(max(1, min(50, limit)))") as TraceByMessageResponseDTO).traces
    }

    public func fetchTraceTimeline(baseURL: String = AssistantAPIClient.savedServerURL, traceId: String, depth: Int = 1, maxSpans: Int = 160) async throws -> TraceTimelineResponseDTO {
        try await request(baseURL: baseURL, path: "/api/traces/\(encodePath(traceId))/timeline?depth=\(depth)&maxSpans=\(maxSpans)&includePayloads=false")
    }
}

// MARK: - Live WebSocket Event Stream

public final class AssistantWebSocketClient: @unchecked Sendable {
    private static let keepalivePingIntervalNs: UInt64 = 45_000_000_000
    private let lock = NSLock()
    private var task: URLSessionWebSocketTask?
    private let directSession: URLSession
    private let remoteSession: URLSession
    private var listenTask: Task<Void, Never>?
    private var pingTask: Task<Void, Never>?
    private var activeConnectionId: UInt64 = 0
    private var lastEventSeq: Int = 0

    public init() {
        let directCfg = URLSessionConfiguration.default
        directCfg.connectionProxyDictionary = [:]
        self.directSession = URLSession(configuration: directCfg)
        self.remoteSession = URLSession(configuration: URLSessionConfiguration.default)
    }

    deinit {
        listenTask?.cancel()
        pingTask?.cancel()
        task?.cancel(with: .goingAway, reason: nil)
    }

    private func session(for url: URL) -> URLSession {
        BackendSessionRouter.isDirectLocalHost(url) ? directSession : remoteSession
    }

    private func isCurrent(_ id: UInt64) -> Bool { lock.lock(); defer { lock.unlock() }; return activeConnectionId == id }

    private func cancelPingIfCurrent(_ id: UInt64) {
        lock.lock()
        let oldPing = (activeConnectionId == id) ? pingTask : nil
        if activeConnectionId == id { pingTask = nil }
        lock.unlock()
        oldPing?.cancel()
    }

    private func recordEventSeq(_ seq: Int) {
        lock.lock()
        if seq > lastEventSeq { lastEventSeq = seq }
        lock.unlock()
    }

    public func resetCursor() { lock.lock(); lastEventSeq = 0; lock.unlock() }
    public func setCursor(_ seq: Int) { lock.lock(); lastEventSeq = max(0, seq); lock.unlock() }
    public var currentEventSeq: Int { lock.lock(); defer { lock.unlock() }; return lastEventSeq }

    public func sendPresence(focused: Bool, activeSessionId: String? = nil) {
        lock.lock()
        let activeTask = self.task
        lock.unlock()
        guard let activeTask else { return }
        var payload: [String: Any] = ["type": "client.presence", "focused": focused]
        if let activeSessionId { payload["activeSessionId"] = activeSessionId }
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let text = String(data: data, encoding: .utf8) else { return }
        activeTask.send(.string(text)) { _ in }
    }

    public func connect(baseURL: String, apiToken: String = "", afterEventSeq: Int? = nil, onEvent: @escaping @Sendable (RuntimeStreamEvent) -> Void, onDisconnect: @escaping @Sendable () -> Void) {
        let trimmed = baseURL.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let wsBase: String
        if trimmed.hasPrefix("https://") { wsBase = "wss://" + trimmed.dropFirst(8) }
        else if trimmed.hasPrefix("http://") { wsBase = "ws://" + trimmed.dropFirst(7) }
        else { disconnect(); return }

        lock.lock()
        let cursor = afterEventSeq ?? lastEventSeq
        lock.unlock()

        var comps = URLComponents(string: "\(wsBase)/ws")
        var queryItems = [
            URLQueryItem(name: "deviceId", value: ClientDeviceIdentity.deviceId),
            URLQueryItem(name: "platform", value: ClientDeviceIdentity.platform),
            URLQueryItem(name: "deviceName", value: ClientDeviceIdentity.deviceName),
            URLQueryItem(name: "clientVersion", value: ClientDeviceIdentity.clientVersion),
        ]
        if cursor > 0 { queryItems.append(URLQueryItem(name: "afterEventSeq", value: String(cursor))) }
        comps?.queryItems = queryItems
        guard let url = comps?.url else { disconnect(); return }

        var wsRequest = URLRequest(url: url)
        let cleanToken = apiToken.trimmingCharacters(in: .whitespacesAndNewlines)
        if !cleanToken.isEmpty { wsRequest.setValue("Bearer \(cleanToken)", forHTTPHeaderField: "Authorization") }

        lock.lock()
        activeConnectionId &+= 1
        let myId = activeConnectionId
        let oldListen = listenTask, oldPing = pingTask, oldTask = task
        let wsTask = session(for: url).webSocketTask(with: wsRequest)
        self.task = wsTask
        self.listenTask = Task { [weak self] in
            let decoder = JSONDecoder()
            while let self, self.isCurrent(myId), !Task.isCancelled {
                do {
                    let message = try await wsTask.receive()
                    guard self.isCurrent(myId) else { break }
                    let text: String? = switch message { case .string(let s): s; case .data(let d): String(data: d, encoding: .utf8); @unknown default: nil }
                    if let data = text?.data(using: .utf8), let root = Self.parseRoot(data: data) {
                        if let seq = Self.extractEventSeq(from: root), seq > 0 {
                            self.recordEventSeq(seq)
                        }
                        if let event = Self.parseEvent(root: root, decoder: decoder) { onEvent(event) }
                    }
                } catch {
                    if self.isCurrent(myId) {
                        self.cancelPingIfCurrent(myId)
                        onDisconnect()
                    }
                    break
                }
            }
        }
        self.pingTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: Self.keepalivePingIntervalNs)
                guard let self, self.isCurrent(myId), !Task.isCancelled else { break }
                wsTask.sendPing { [weak self] error in
                    guard error != nil, let self, self.isCurrent(myId) else { return }
                    // Abort transport without sending a clean 1000/1001 close frame so genuine
                    // ping/network failures remain distinguishable from deliberate background close.
                    wsTask.cancel()
                }
            }
        }
        lock.unlock()
        oldListen?.cancel()
        oldPing?.cancel()
        oldTask?.cancel(with: .normalClosure, reason: nil)
        wsTask.resume()
    }

    private static func parseRoot(data: Data) -> [String: Any]? {
        try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    }

    private static func extractEventSeq(from root: [String: Any]) -> Int? {
        // Never advance the replay cursor from `system.status`: the server emits `system.status`
        // carrying `latestEventSeq` *before* replaying buffered `afterEventSeq` events, so advancing
        // on `system.status` would skip unreceived replay events if the socket drops mid-replay.
        if (root["type"] as? String) == "system.status" { return nil }
        if let seq = root["eventSeq"] as? Int { return seq }
        return nil
    }

    public func disconnect(closeCode: URLSessionWebSocketTask.CloseCode = .goingAway) {
        lock.lock()
        activeConnectionId &+= 1
        let oldListen = listenTask, oldPing = pingTask, oldTask = task
        listenTask = nil; pingTask = nil; task = nil
        lock.unlock()
        oldListen?.cancel()
        oldPing?.cancel()
        oldTask?.cancel(with: closeCode, reason: nil)
    }

    private static func parseEvent(root: [String: Any], decoder: JSONDecoder) -> RuntimeStreamEvent? {
        guard let type = root["type"] as? String else { return nil }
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
        case "messages.superseded":
            guard let sid = root["sessionId"] as? String, let ids = root["messageIds"] as? [String] else { return nil }
            return .messagesSuperseded(sessionId: sid, messageIds: ids)
        case "message.created":
            guard let sid = root["sessionId"] as? String, let msg = decode("message", as: MessageDTO.self) else { return nil }
            return .messageCreated(sessionId: sid, message: msg)
        case "message.updated":
            guard let sid = root["sessionId"] as? String, let msg = decode("message", as: MessageDTO.self) else { return nil }
            return .messageUpdated(sessionId: sid, message: msg)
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
        case "device.updated":
            guard let nodeId = root["nodeId"] as? String, let online = root["online"] as? Bool else { return nil }
            return .deviceUpdated(
                nodeId: nodeId,
                online: online,
                label: root["label"] as? String,
                platform: root["platform"] as? String,
                reason: root["reason"] as? String
            )
        case "sync.resync_required":
            return .syncResyncRequired(
                reason: (root["reason"] as? String) ?? "cursor_evicted",
                oldestEventSeq: (root["oldestEventSeq"] as? Int) ?? 0,
                latestEventSeq: (root["latestEventSeq"] as? Int) ?? 0
            )
        case "system.status":
            return .systemStatus
        default:
            return nil
        }
    }
}

import BackgroundTasks
import Foundation
import UIKit

/// Unified background-capable HTTPS uploader powered by `URLSession.background`.
///
/// Key iOS background guarantees:
/// - Uploads are staged to disk and handed off to iOS's system `nsurlsessiond` daemon via
///   `URLSession.background` (`isDiscretionary = false`, `waitsForConnectivity = true`), so
///   uploads complete over Wi-Fi / 4G / 5G even while the iPhone is locked or the app is suspended.
/// - Works seamlessly when woken briefly in the background by `WCSessionDelegate` (Watch file arrival)
///   or `BGTaskScheduler` (`BGAppRefreshTask` / `BGProcessingTask`).
/// - In `.r2Encrypted` mode, HTTP headers contain zero plaintext marker labels, tags, or filenames;
///   audio metadata is sealed with AES-256-GCM into `X-PA-Meta-Encrypted-Base64`.
@MainActor
final class SyncUploader: NSObject, ObservableObject {
    static let shared = SyncUploader()
    private static let bundleIdPrefix = Bundle.main.bundleIdentifier ?? "com.local.personalagent.companion"
    static let backgroundSessionIdentifier = "\(bundleIdPrefix).bgupload"
    static let bgRefreshTaskIdentifier = "\(bundleIdPrefix).refresh"
    static let bgProcessingTaskIdentifier = "\(bundleIdPrefix).sync"

    @Published var config: SyncConfig = SyncConfig.load() {
        didSet { config.save() }
    }
    @Published private(set) var isSyncing: Bool = false
    @Published private(set) var lastSyncMessage: String = "尚未同步"
    @Published private(set) var recentEvents: [String] = []

    private let maxConcurrentUploads = 4
    private var backgroundSession: URLSession!
    private var directSession: URLSession!
    private var inFlightIDs: Set<String> = []
    private var directInFlightIDs: Set<String> = []
    private var responseStatusCodes: [Int: Int] = [:]
    private var backgroundCompletionHandler: (() -> Void)?
    private var pendingBackgroundOps: Int = 0
    private var pendingFinishEvents: Bool = false
    private var isDirectFlushing: Bool = false
    private var consecutiveFailures: Int = 0
    private var retryTask: Task<Void, Never>?

    private override init() {
        super.init()
        let cfg = URLSessionConfiguration.background(withIdentifier: Self.backgroundSessionIdentifier)
        cfg.isDiscretionary = false
        cfg.sessionSendsLaunchEvents = true
        cfg.waitsForConnectivity = true
        cfg.allowsCellularAccess = true
        cfg.allowsExpensiveNetworkAccess = true
        cfg.allowsConstrainedNetworkAccess = true
        cfg.httpMaximumConnectionsPerHost = maxConcurrentUploads
        cfg.timeoutIntervalForRequest = 120
        cfg.timeoutIntervalForResource = 1800
        self.backgroundSession = URLSession(configuration: cfg, delegate: self, delegateQueue: .main)

        // Regular default URLSession for immediate uploads during foreground or ~30s WCSession/BGTask wake windows.
        // Unlike URLSession.background started in background, URLSession.default is NOT forced to isDiscretionary=true.
        let directCfg = URLSessionConfiguration.default
        directCfg.waitsForConnectivity = false
        directCfg.allowsCellularAccess = true
        directCfg.allowsExpensiveNetworkAccess = true
        directCfg.allowsConstrainedNetworkAccess = true
        directCfg.httpMaximumConnectionsPerHost = maxConcurrentUploads
        directCfg.timeoutIntervalForRequest = 20
        directCfg.timeoutIntervalForResource = 25
        self.directSession = URLSession(configuration: directCfg)

        restoreInFlightTasks()
    }

    func handleBackgroundSessionEvents(identifier: String, completionHandler: @escaping () -> Void) {
        guard identifier == Self.backgroundSessionIdentifier else {
            completionHandler()
            return
        }
        backgroundCompletionHandler = completionHandler
        // Touch backgroundSession so iOS reconnects any completed tasks immediately.
        _ = backgroundSession
    }

    func logEvent(_ message: String) {
        let stamp = DateFormatter.localizedString(from: Date(), dateStyle: .none, timeStyle: .medium)
        recentEvents.insert("[\(stamp)] \(message)", at: 0)
        if recentEvents.count > 40 {
            recentEvents.removeLast()
        }
    }

    private func restoreInFlightTasks() {
        backgroundSession.getAllTasks { [weak self] tasks in
            let ids = Set(tasks.compactMap { $0.taskDescription })
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.inFlightIDs.formUnion(ids)
                self.isSyncing = !self.inFlightIDs.isEmpty
            }
        }
    }

    /// Schedules queued Outbox items: tries direct immediate upload first (bypasses Apple's
    /// forced `isDiscretionary=true` delay on background-initiated `URLSession.background`),
    /// then hands any remaining items to `URLSession.background` as durable fallback.
    func flush() {
        retryTask?.cancel()
        retryTask = nil
        Task { await flushImmediateThenFallback(maxDurationSeconds: 22) }
    }

    func flushAsync() async {
        await flushImmediateThenFallback(maxDurationSeconds: 22)
    }

    /// Called when entering background: hands remaining items directly to `URLSession.background`
    /// so `nsurlsessiond` continues without risking direct-session suspension.
    func flushForBackgroundTransition() async {
        await scheduleBackgroundUploads()
        scheduleSystemBackgroundTasks()
    }

    /// Fast-path direct upload for ~1.8 MB Watch chunks inside a ~30s WCSession / BGTask wake window,
    /// falling back to `URLSession.background` only for items that fail or exceed the window.
    func flushImmediateThenFallback(maxDurationSeconds: TimeInterval = 20) async {
        let pruned = OutboxStore.shared.pruneOrphanedItems()
        if pruned > 0 {
            logEvent("已自动清理 \(pruned) 条失效/重复队列记录")
        }

        let base = config.endpointURL.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard !base.isEmpty, URL(string: base) != nil else {
            if !OutboxStore.shared.items.isEmpty {
                lastSyncMessage = "请先填写有效的同步 Endpoint URL"
            }
            return
        }

        if !isDirectFlushing {
            isDirectFlushing = true
            defer { isDirectFlushing = false }
            let deadline = Date().addingTimeInterval(max(4, maxDurationSeconds))
            let activeTasks: [URLSessionTask] = await withCheckedContinuation { continuation in
                backgroundSession.getAllTasks { tasks in
                    continuation.resume(returning: tasks)
                }
            }
            inFlightIDs = Set(activeTasks.compactMap { $0.taskDescription })

            let snapshot = OutboxStore.shared.items
            if !snapshot.isEmpty {
                isSyncing = true
                lastSyncMessage = "直传同步中（待传 \(snapshot.count) 项）"
            }

            var transientFailures = 0
            for item in snapshot {
                if Date() >= deadline { break }
                if inFlightIDs.contains(item.id) || directInFlightIDs.contains(item.id) { continue }
                let localFile = OutboxStore.shared.fileURL(for: item)
                if !FileManager.default.fileExists(atPath: localFile.path) {
                    OutboxStore.shared.markDelivered(id: item.id)
                    OutboxStore.shared.removeStagedUpload(for: item.id)
                    continue
                }
                directInFlightIDs.insert(item.id)
                defer { directInFlightIDs.remove(item.id) }
                do {
                    let tag = "direct_\(UUID().uuidString.prefix(6))"
                    let (request, stagedURL) = try buildUploadRequestAndStageFile(item: item, baseURL: base, stageTag: tag)
                    defer { OutboxStore.shared.removeStagedUpload(at: stagedURL) }
                    let (_, response) = try await directSession.upload(for: request, fromFile: stagedURL)
                    let code = (response as? HTTPURLResponse)?.statusCode ?? -1
                    if (200 ..< 300).contains(code) {
                        consecutiveFailures = 0
                        OutboxStore.shared.markDelivered(id: item.id)
                        logEvent("直传成功: \(item.filename)")
                    } else {
                        // Only permanent 4xx client errors (excluding auth/timeout/rate-limit) count as per-item errors.
                        let isPerItemError = (400 ..< 500).contains(code) && code != 401 && code != 403 && code != 408 && code != 429
                        OutboxStore.shared.recordFailure(id: item.id, error: "HTTP \(code)", moveToBack: isPerItemError)
                        logEvent("直传失败 \(item.filename): HTTP \(code)")
                        if !isPerItemError {
                            transientFailures += 1
                            if transientFailures >= 2 { break } // Server/tunnel likely offline (e.g. Mac asleep)
                        }
                    }
                } catch {
                    OutboxStore.shared.recordFailure(id: item.id, error: error.localizedDescription, moveToBack: false)
                    logEvent("直传受阻 \(item.filename): \(error.localizedDescription)")
                    transientFailures += 1
                    if transientFailures >= 2 { break }
                }
            }
        }

        if OutboxStore.shared.items.isEmpty {
            isSyncing = !inFlightIDs.isEmpty
            if !isSyncing {
                lastSyncMessage = "同步完成"
            }
            scheduleSystemBackgroundTasks()
            return
        }

        // Hand off ALL remaining undelivered items to URLSession.background so nothing is stranded.
        await scheduleBackgroundUploads()
    }

    /// Schedules iOS background refresh & processing tasks so HealthKit and failed retries keep running automatically.
    func scheduleSystemBackgroundTasks() {
        let refresh = BGAppRefreshTaskRequest(identifier: Self.bgRefreshTaskIdentifier)
        refresh.earliestBeginDate = Date(timeIntervalSinceNow: 25 * 60)
        try? BGTaskScheduler.shared.submit(refresh)

        if !OutboxStore.shared.items.isEmpty {
            let processing = BGProcessingTaskRequest(identifier: Self.bgProcessingTaskIdentifier)
            processing.requiresNetworkConnectivity = true
            processing.requiresExternalPower = false
            processing.earliestBeginDate = Date(timeIntervalSinceNow: 5 * 60)
            try? BGTaskScheduler.shared.submit(processing)
        }
    }

    private func scheduleBackgroundUploads() async {
        let pruned = OutboxStore.shared.pruneOrphanedItems()
        if pruned > 0 {
            logEvent("已自动清理 \(pruned) 条失效/重复队列记录")
        }

        let base = config.endpointURL.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard !base.isEmpty, URL(string: base) != nil else {
            if !OutboxStore.shared.items.isEmpty {
                lastSyncMessage = "请先填写有效的同步 Endpoint URL"
            }
            return
        }

        let activeTasks: [URLSessionTask] = await withCheckedContinuation { continuation in
            backgroundSession.getAllTasks { tasks in
                continuation.resume(returning: tasks)
            }
        }
        let activeIDs = Set(activeTasks.compactMap { $0.taskDescription })
        inFlightIDs = activeIDs

        let snapshot = OutboxStore.shared.items
        if snapshot.isEmpty {
            isSyncing = !inFlightIDs.isEmpty
            if !isSyncing {
                lastSyncMessage = "队列为空，无需同步"
            }
            return
        }

        // Enqueue ALL remaining pending items into nsurlsessiond at once (concurrency is bounded
        // cleanly by `httpMaximumConnectionsPerHost = maxConcurrentUploads`) so items #5+ are never stranded.
        var submittedCount = 0
        for item in snapshot {
            if inFlightIDs.contains(item.id) || directInFlightIDs.contains(item.id) { continue }

            let localFile = OutboxStore.shared.fileURL(for: item)
            if !FileManager.default.fileExists(atPath: localFile.path) {
                OutboxStore.shared.markDelivered(id: item.id)
                OutboxStore.shared.removeStagedUpload(for: item.id)
                logEvent("跳过并清理缺失文件: \(item.filename)")
                continue
            }

            do {
                let tag = "bg_\(UUID().uuidString.prefix(6))"
                let (request, stagedURL) = try buildUploadRequestAndStageFile(item: item, baseURL: base, stageTag: tag)
                let task = backgroundSession.uploadTask(with: request, fromFile: stagedURL)
                task.taskDescription = item.id
                inFlightIDs.insert(item.id)
                task.resume()
                submittedCount += 1
            } catch {
                let nsErr = error as NSError
                let isMissingLocalFile =
                    (nsErr.domain == NSCocoaErrorDomain && nsErr.code == NSFileReadNoSuchFileError) ||
                    (nsErr.domain == NSPOSIXErrorDomain && nsErr.code == Int(ENOENT))
                if isMissingLocalFile {
                    OutboxStore.shared.markDelivered(id: item.id)
                    OutboxStore.shared.removeStagedUpload(for: item.id)
                    logEvent("跳过并清理缺失文件: \(item.filename)")
                } else {
                    OutboxStore.shared.recordFailure(id: item.id, error: error.localizedDescription, moveToBack: true)
                    lastSyncMessage = "打包上传失败: \(error.localizedDescription)"
                    logEvent("打包失败 \(item.filename): \(error.localizedDescription)")
                }
            }
        }

        isSyncing = !inFlightIDs.isEmpty
        if submittedCount > 0 {
            lastSyncMessage = "后台上传中（\(inFlightIDs.count) 项进行中）"
        }
        scheduleSystemBackgroundTasks()
    }

    private func scheduleBackoffRetry() {
        retryTask?.cancel()
        let exponent = min(max(consecutiveFailures - 1, 0), 4)
        let delaySeconds = min(60.0, 5.0 * pow(2.0, Double(exponent)))
        retryTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(delaySeconds * 1_000_000_000))
            guard !Task.isCancelled else { return }
            await self?.scheduleBackgroundUploads()
        }
    }

    private func buildUploadRequestAndStageFile(
        item: OutboxItem,
        baseURL: String,
        stageTag: String? = nil
    ) throws -> (URLRequest, URL) {
        let fileURL = OutboxStore.shared.fileURL(for: item)
        let rawData = try Data(contentsOf: fileURL)

        let payloadData: Data
        let isEncrypted: Bool
        switch config.mode {
        case .directHTTP:
            payloadData = rawData
            isEncrypted = false
        case .r2Encrypted:
            payloadData = try CryptoEnvelope.seal(rawData, base64Key: config.encryptionKeyBase64)
            isEncrypted = true
        }

        let stagedURL = OutboxStore.shared.stagedUploadURL(for: item.id, tag: stageTag)
        try payloadData.write(to: stagedURL, options: .atomic)

        let endpointString = "\(baseURL)/ingest/\(item.kind.rawValue)"
        guard let url = URL(string: endpointString) else {
            throw URLError(.badURL)
        }

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue(
            isEncrypted ? "application/octet-stream" : contentType(for: item.kind),
            forHTTPHeaderField: "Content-Type"
        )
        request.setValue(item.id, forHTTPHeaderField: "X-PA-Item-ID")
        request.setValue(item.kind.rawValue, forHTTPHeaderField: "X-PA-Kind")
        request.setValue(
            isEncrypted ? "\(item.id).bin" : item.filename,
            forHTTPHeaderField: "X-PA-Filename"
        )

        if item.kind == .audioChunk {
            if isEncrypted {
                let sealedMeta = try CryptoEnvelope.seal(
                    Data(item.metadataJSON.utf8),
                    base64Key: config.encryptionKeyBase64
                )
                request.setValue(
                    sealedMeta.base64EncodedString(),
                    forHTTPHeaderField: "X-PA-Meta-Encrypted-Base64"
                )
            } else {
                request.setValue(
                    Data(item.metadataJSON.utf8).base64EncodedString(),
                    forHTTPHeaderField: "X-PA-Meta-Base64"
                )
            }
        }

        if isEncrypted {
            request.setValue("aes-256-gcm", forHTTPHeaderField: "X-PA-Encrypted")
        }
        let token = config.bearerToken.trimmingCharacters(in: .whitespacesAndNewlines)
        if !token.isEmpty {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }

        return (request, stagedURL)
    }

    private func handleTaskCompletion(taskIdentifier: Int, itemID: String?, statusCode: Int?, error: Error?) {
        let code = statusCode ?? responseStatusCodes.removeValue(forKey: taskIdentifier)
        responseStatusCodes.removeValue(forKey: taskIdentifier)

        if let itemID {
            inFlightIDs.remove(itemID)
            OutboxStore.shared.removeStagedUpload(for: itemID)
        }

        if let error {
            let desc = error.localizedDescription
            if let itemID {
                OutboxStore.shared.recordFailure(id: itemID, error: desc, moveToBack: false)
            }
            consecutiveFailures += 1
            lastSyncMessage = "后台上传失败: \(desc)"
            logEvent("失败 \(itemID ?? "?"): \(desc)")
            isSyncing = !inFlightIDs.isEmpty
            scheduleSystemBackgroundTasks()
            if UIApplication.shared.applicationState == .active {
                scheduleBackoffRetry()
            }
            return
        }

        if let code, (200 ..< 300).contains(code) {
            consecutiveFailures = 0
            if let itemID {
                let name = OutboxStore.shared.items.first(where: { $0.id == itemID })?.filename ?? itemID
                OutboxStore.shared.markDelivered(id: itemID)
                logEvent("已上传: \(name)")
            }
            isSyncing = !inFlightIDs.isEmpty
            if !OutboxStore.shared.items.isEmpty {
                pendingBackgroundOps += 1
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    await self.scheduleBackgroundUploads()
                    self.completeOneBackgroundOp()
                }
            } else if !isSyncing {
                lastSyncMessage = "后台同步完成"
            }
            return
        }

        let httpCode = code ?? -1
        let errText = "HTTP \(httpCode)"
        let isPerItemError = (400 ..< 500).contains(httpCode) && httpCode != 401 && httpCode != 403 && httpCode != 408 && httpCode != 429
        if let itemID {
            OutboxStore.shared.recordFailure(id: itemID, error: errText, moveToBack: isPerItemError)
        }
        consecutiveFailures += 1
        lastSyncMessage = "上传失败: \(errText)"
        logEvent("失败 \(itemID ?? "?"): \(errText)")
        isSyncing = !inFlightIDs.isEmpty
        scheduleSystemBackgroundTasks()
        let itemRetryCount = itemID.flatMap { id in OutboxStore.shared.items.first(where: { $0.id == id })?.retryCount } ?? 0
        if isPerItemError && itemRetryCount < 5 && !OutboxStore.shared.items.isEmpty {
            pendingBackgroundOps += 1
            Task { @MainActor [weak self] in
                guard let self else { return }
                await self.scheduleBackgroundUploads()
                self.completeOneBackgroundOp()
            }
        } else if UIApplication.shared.applicationState == .active && consecutiveFailures <= 6 {
            scheduleBackoffRetry()
        }
    }

    private func completeOneBackgroundOp() {
        pendingBackgroundOps = max(0, pendingBackgroundOps - 1)
        if pendingFinishEvents && pendingBackgroundOps == 0 {
            pendingFinishEvents = false
            let handler = backgroundCompletionHandler
            backgroundCompletionHandler = nil
            handler?()
        }
    }

    private func contentType(for kind: OutboxItemKind) -> String {
        switch kind {
        case .audioChunk:
            return "audio/mp4"
        case .marker, .healthBatch:
            return "application/json"
        }
    }
}

extension SyncUploader: URLSessionDataDelegate, URLSessionTaskDelegate {
    nonisolated func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        let taskID = dataTask.taskIdentifier
        let status = (response as? HTTPURLResponse)?.statusCode
        Task { @MainActor in
            if let status {
                self.responseStatusCodes[taskID] = status
            }
        }
        completionHandler(.allow)
    }

    nonisolated func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        didCompleteWithError error: Error?
    ) {
        let taskID = task.taskIdentifier
        let itemID = task.taskDescription
        let statusCode = (task.response as? HTTPURLResponse)?.statusCode
        Task { @MainActor in
            self.pendingBackgroundOps += 1
            self.handleTaskCompletion(
                taskIdentifier: taskID,
                itemID: itemID,
                statusCode: statusCode,
                error: error
            )
            self.completeOneBackgroundOp()
        }
    }

    nonisolated func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        Task { @MainActor in
            if self.pendingBackgroundOps > 0 {
                self.pendingFinishEvents = true
                return
            }
            let handler = self.backgroundCompletionHandler
            self.backgroundCompletionHandler = nil
            handler?()
        }
    }
}

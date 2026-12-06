import Foundation

public struct ClientTelemetryEvent: Codable, Sendable {
    public let eventName: String
    public let category: String
    public let surface: String
    public let target: String?
    public let platform: String
    public let appVersion: String
    public let clientSessionId: String
    public let sessionId: String?
    public let traceId: String?
    public let durationMs: Int?
    public let properties: [String: JSONValue]
    public let clientTs: String
}

/// Non-blocking, offline-buffered local telemetry client for macOS & iOS.
/// Batches UI clicks, navigation, and funnel signals directly to the local Personal Agent backend.
@MainActor
public final class TelemetryTracker: ObservableObject {
    @Published public var isEnabled: Bool {
        didSet { UserDefaults.standard.set(isEnabled, forKey: "pa.beta.telemetryEnabled") }
    }

    public let clientSessionId: String = UUID().uuidString.lowercased()
    public let appVersion: String = "0.2.0-beta"

    #if os(macOS)
    public let platformName: String = "macos"
    #else
    public let platformName: String = "ios"
    #endif

    private var queue: [ClientTelemetryEvent] = []
    private var flushTimerTask: Task<Void, Never>?
    private var isFlushing = false
    private let session: URLSession
    private let isoFormatter: ISO8601DateFormatter
    private let queueFileURL: URL?
    private var serverURLProvider: () -> String = { "http://127.0.0.1:3789" }

    public init() {
        if UserDefaults.standard.object(forKey: "pa.beta.telemetryEnabled") == nil {
            self.isEnabled = true
        } else {
            self.isEnabled = UserDefaults.standard.bool(forKey: "pa.beta.telemetryEnabled")
        }

        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 8
        config.connectionProxyDictionary = [:]
        self.session = URLSession(configuration: config)

        let fmt = ISO8601DateFormatter()
        fmt.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        self.isoFormatter = fmt

        if let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first {
            self.queueFileURL = caches.appendingPathComponent("pa_telemetry_queue.json")
        } else {
            self.queueFileURL = nil
        }

        loadPersistedQueue()
    }

    public func configure(serverURL: @escaping () -> String) {
        self.serverURLProvider = serverURL
    }

    public func track(
        _ eventName: String,
        category: String = "ui_click",
        surface: String,
        target: String? = nil,
        sessionId: String? = nil,
        traceId: String? = nil,
        durationMs: Int? = nil,
        properties: [String: JSONValue] = [:]
    ) {
        guard isEnabled else { return }
        let event = ClientTelemetryEvent(
            eventName: eventName,
            category: category,
            surface: surface,
            target: target,
            platform: platformName,
            appVersion: appVersion,
            clientSessionId: clientSessionId,
            sessionId: sessionId,
            traceId: traceId,
            durationMs: durationMs,
            properties: properties,
            clientTs: isoFormatter.string(from: Date())
        )
        queue.append(event)
        if queue.count > 400 {
            queue.removeFirst(queue.count - 400)
        }
        persistQueue()

        if queue.count >= 12 {
            Task { await flush() }
        } else {
            scheduleFlush()
        }
    }

    private func scheduleFlush() {
        guard flushTimerTask == nil else { return }
        flushTimerTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 4_000_000_000)
            guard let self, !Task.isCancelled else { return }
            self.flushTimerTask = nil
            await self.flush()
        }
    }

    public func flush() async {
        flushTimerTask?.cancel()
        flushTimerTask = nil
        guard !isFlushing, !queue.isEmpty else { return }

        let base = serverURLProvider()
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: "\(base)/api/telemetry/events") else { return }

        let batch = Array(queue.prefix(80))
        guard let payloadData = try? JSONEncoder().encode(["events": batch]) else { return }

        isFlushing = true
        defer { isFlushing = false }

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = payloadData

        do {
            let (_, resp) = try await session.data(for: req)
            if let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode) {
                queue.removeFirst(min(batch.count, queue.count))
                persistQueue()
                if !queue.isEmpty {
                    scheduleFlush()
                }
            }
        } catch {
            // Keep events safely buffered on disk for next reconnect
        }
    }

    private func persistQueue() {
        guard let fileURL = queueFileURL else { return }
        if queue.isEmpty {
            try? FileManager.default.removeItem(at: fileURL)
            return
        }
        if let data = try? JSONEncoder().encode(queue) {
            try? data.write(to: fileURL, options: .atomic)
        }
    }

    private func loadPersistedQueue() {
        guard let fileURL = queueFileURL,
              let data = try? Data(contentsOf: fileURL),
              let saved = try? JSONDecoder().decode([ClientTelemetryEvent].self, from: data)
        else { return }
        queue = Array(saved.suffix(400))
    }
}

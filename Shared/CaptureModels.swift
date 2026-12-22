import Foundation
#if os(iOS)
import Security
#endif

/// Shared ISO8601 date formatting utilities across WatchOS and iOS.
public enum ISO8601Helper {
    public static func string(from date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withTimeZone]
        formatter.timeZone = .current
        return formatter.string(from: date)
    }

    public static func fileStamp(from date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = .current
        formatter.dateFormat = "yyyyMMdd'T'HHmmssZ"
        return formatter.string(from: date)
    }
}

/// Metadata attached to every 5-minute watchOS audio chunk.
public struct AudioChunkMeta: Codable, Identifiable, Sendable {
    public let id: String
    public let filename: String
    public let startedAt: String
    public let endedAt: String
    public let durationSeconds: Double
    public let sampleRate: Int
    public let channels: Int
    public let bitRate: Int
    public let interrupted: Bool

    public init(
        id: String = UUID().uuidString,
        filename: String,
        startedAt: Date,
        endedAt: Date,
        sampleRate: Int = 16_000,
        channels: Int = 1,
        bitRate: Int = 24_000,
        interrupted: Bool = false
    ) {
        self.id = id
        self.filename = filename
        self.startedAt = ISO8601Helper.string(from: startedAt)
        self.endedAt = ISO8601Helper.string(from: endedAt)
        self.durationSeconds = max(0, endedAt.timeIntervalSince(startedAt))
        self.sampleRate = sampleRate
        self.channels = channels
        self.bitRate = bitRate
        self.interrupted = interrupted
    }
}

/// One-tap moment marker recorded on Apple Watch without interrupting audio capture.
public struct MarkerEvent: Codable, Identifiable, Sendable {
    public let id: String
    public let timestamp: String
    public let label: String
    public let tags: [String]

    public init(
        id: String = UUID().uuidString,
        timestamp: Date = Date(),
        label: String,
        tags: [String] = []
    ) {
        self.id = id
        self.timestamp = ISO8601Helper.string(from: timestamp)
        self.label = label
        self.tags = tags
    }
}

/// Single objective HealthKit measurement exported by the iOS companion app.
public struct HealthSampleRecord: Codable, Sendable {
    public let metric: String
    public let start: String
    public let end: String
    public let value: Double?
    public let unit: String?
    public let category: String?

    public init(
        metric: String,
        start: Date,
        end: Date,
        value: Double? = nil,
        unit: String? = nil,
        category: String? = nil
    ) {
        self.metric = metric
        self.start = ISO8601Helper.string(from: start)
        self.end = ISO8601Helper.string(from: end)
        self.value = value
        self.unit = unit
        self.category = category
    }
}

/// Batch of Apple Health samples covering a time window.
public struct HealthBatchPayload: Codable, Sendable {
    public let id: String
    public let exportedAt: String
    public let windowStart: String
    public let windowEnd: String
    public let samples: [HealthSampleRecord]

    public init(
        id: String = UUID().uuidString,
        exportedAt: Date = Date(),
        windowStart: Date,
        windowEnd: Date,
        samples: [HealthSampleRecord]
    ) {
        self.id = id
        self.exportedAt = ISO8601Helper.string(from: exportedAt)
        self.windowStart = ISO8601Helper.string(from: windowStart)
        self.windowEnd = ISO8601Helper.string(from: windowEnd)
        self.samples = samples
    }
}

/// Supported real-time off-LAN transport modes (no paid iCloud capability required).
public enum SyncTransportMode: String, Codable, CaseIterable, Identifiable, Sendable {
    case directHTTP = "direct_http"
    case r2Encrypted = "r2_encrypted"

    public var id: String { rawValue }

    public var displayName: String {
        switch self {
        case .directHTTP:
            return "直连 HTTPS (Tailscale / Cloudflare Tunnel)"
        case .r2Encrypted:
            return "端到端加密 HTTPS (Tunnel / R2 通用)"
        }
    }
}

/// User-editable sync configuration stored in UserDefaults on iPhone.
public struct SyncConfig: Codable, Equatable, Sendable {
    public var mode: SyncTransportMode
    public var endpointURL: String
    public var bearerToken: String
    /// Optional 32-byte Base64 AES-256-GCM key used in `.r2Encrypted` mode.
    public var encryptionKeyBase64: String
    public var chunkDurationSeconds: Int

    public init(
        mode: SyncTransportMode = .directHTTP,
        endpointURL: String = "http://100.x.y.z:8765",
        bearerToken: String = "",
        encryptionKeyBase64: String = "",
        chunkDurationSeconds: Int = 300
    ) {
        self.mode = mode
        self.endpointURL = endpointURL
        self.bearerToken = bearerToken
        self.encryptionKeyBase64 = encryptionKeyBase64
        self.chunkDurationSeconds = chunkDurationSeconds
    }

    private static let storageKey = "personal_agent.sync_config.v1"
    #if os(iOS)
    private static let keychainService = "com.local.personalagent.companion"
    private static let keychainAccount = "capture_sync_config_v1"
    #endif

    private var isUnconfiguredPlaceholder: Bool {
        endpointURL.trimmingCharacters(in: .whitespacesAndNewlines) == "http://100.x.y.z:8765"
            && bearerToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && encryptionKeyBase64.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    public static func load() -> SyncConfig {
        if let data = UserDefaults.standard.data(forKey: storageKey),
           let decoded = try? JSONDecoder().decode(SyncConfig.self, from: data) {
            #if os(iOS)
            if !decoded.isUnconfiguredPlaceholder && loadFromKeychain() == nil {
                saveToKeychain(data)
            }
            #endif
            return decoded
        }
        #if os(iOS)
        if let data = loadFromKeychain(),
           let decoded = try? JSONDecoder().decode(SyncConfig.self, from: data) {
            UserDefaults.standard.set(data, forKey: storageKey)
            return decoded
        }
        #endif
        return SyncConfig()
    }

    public func save() {
        guard let data = try? JSONEncoder().encode(self) else { return }
        UserDefaults.standard.set(data, forKey: Self.storageKey)
        #if os(iOS)
        if !isUnconfiguredPlaceholder {
            Self.saveToKeychain(data)
        }
        #endif
    }

    #if os(iOS)
    private static func loadFromKeychain() -> Data? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: keychainAccount,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data, !data.isEmpty else { return nil }
        return data
    }

    private static func saveToKeychain(_ data: Data) {
        let base: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: keychainAccount,
        ]
        let status = SecItemUpdate(base as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if status == errSecItemNotFound {
            var addQuery = base
            addQuery[kSecValueData as String] = data
            addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            SecItemAdd(addQuery as CFDictionary, nil)
        }
    }
    #endif
}

/// Keys used in WatchConnectivity metadata & userInfo dictionaries.
public enum WatchTransferKeys {
    public static let kind = "pa_kind"
    public static let payloadJSON = "pa_payload_json"

    public static let kindAudioChunk = "audio_chunk"
    public static let kindMarker = "marker"
}

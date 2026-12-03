import Foundation

enum OutboxItemKind: String, Codable, Sendable {
    case audioChunk = "audio"
    case marker = "marker"
    case healthBatch = "health"
}

struct OutboxItem: Codable, Identifiable, Sendable {
    let id: String
    let kind: OutboxItemKind
    let filename: String
    let metadataJSON: String
    let createdAt: String
    var retryCount: Int
    var lastError: String?
}

/// Persistent file-backed Outbox queue ensuring zero data loss while offline or when Mac is asleep.
@MainActor
final class OutboxStore: ObservableObject {
    static let shared = OutboxStore()

    @Published private(set) var items: [OutboxItem] = []

    private let baseDir: URL
    private let indexURL: URL

    private init() {
        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        self.baseDir = appSupport.appendingPathComponent("PersonalAgentOutbox", isDirectory: true)
        self.indexURL = baseDir.appendingPathComponent("queue.json")
        try? FileManager.default.createDirectory(at: baseDir, withIntermediateDirectories: true)
        load()
    }

    func fileURL(for item: OutboxItem) -> URL {
        baseDir.appendingPathComponent(item.filename)
    }

    func stagedUploadURL(for itemID: String) -> URL {
        let dir = baseDir.appendingPathComponent("Staged", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("\(itemID).upload")
    }

    func removeStagedUpload(for itemID: String) {
        let url = baseDir.appendingPathComponent("Staged", isDirectory: true)
            .appendingPathComponent("\(itemID).upload")
        try? FileManager.default.removeItem(at: url)
    }

    func enqueueAudioFile(sourceURL: URL, meta: AudioChunkMeta) throws -> OutboxItem {
        let id = meta.id
        let destName = "\(id)_\(meta.filename)"
        let destURL = baseDir.appendingPathComponent(destName)
        if FileManager.default.fileExists(atPath: destURL.path) {
            try FileManager.default.removeItem(at: destURL)
        }
        try FileManager.default.copyItem(at: sourceURL, to: destURL)

        let metaJSON = String(data: try JSONEncoder().encode(meta), encoding: .utf8) ?? "{}"
        if let existingIdx = items.firstIndex(where: { $0.id == id }) {
            // Avoid duplicate queue entries sharing the same physical file when Watch retries a chunk.
            items[existingIdx].lastError = nil
            save()
            return items[existingIdx]
        }
        let item = OutboxItem(
            id: id,
            kind: .audioChunk,
            filename: destName,
            metadataJSON: metaJSON,
            createdAt: ISO8601Helper.string(from: Date()),
            retryCount: 0,
            lastError: nil
        )
        items.append(item)
        save()
        return item
    }

    /// Marker content lives exclusively inside the body file (encrypted when `.r2Encrypted` is active).
    /// Do NOT duplicate sensitive marker labels/tags into `metadataJSON`.
    func enqueueMarker(_ marker: MarkerEvent) throws -> OutboxItem {
        let data = try JSONEncoder().encode(marker)
        let destName = "marker_\(marker.id).json"
        try data.write(to: baseDir.appendingPathComponent(destName), options: .atomic)
        let item = OutboxItem(
            id: marker.id,
            kind: .marker,
            filename: destName,
            metadataJSON: "{}",
            createdAt: marker.timestamp,
            retryCount: 0,
            lastError: nil
        )
        items.append(item)
        save()
        return item
    }

    /// Health sample windows live exclusively inside the body file.
    func enqueueHealthBatch(_ batch: HealthBatchPayload) throws -> OutboxItem {
        let data = try JSONEncoder().encode(batch)
        let destName = "health_\(batch.id).json"
        try data.write(to: baseDir.appendingPathComponent(destName), options: .atomic)
        let item = OutboxItem(
            id: batch.id,
            kind: .healthBatch,
            filename: destName,
            metadataJSON: "{}",
            createdAt: batch.exportedAt,
            retryCount: 0,
            lastError: nil
        )
        items.append(item)
        save()
        return item
    }

    func markDelivered(id: String) {
        let matching = items.filter { $0.id == id }
        guard !matching.isEmpty else { return }
        items.removeAll { $0.id == id }
        for removed in matching {
            try? FileManager.default.removeItem(at: fileURL(for: removed))
        }
        save()
    }

    /// Remove stale queue entries whose backing files were already deleted or lost,
    /// and deduplicate any legacy repeated IDs so they can never head-of-line block the queue.
    @discardableResult
    func pruneOrphanedItems() -> Int {
        var seenIDs = Set<String>()
        var kept: [OutboxItem] = []
        var removedCount = 0

        for item in items {
            let exists = FileManager.default.fileExists(atPath: fileURL(for: item).path)
            if !exists || seenIDs.contains(item.id) {
                removedCount += 1
                continue
            }
            seenIDs.insert(item.id)
            kept.append(item)
        }

        if removedCount > 0 {
            items = kept
            save()
        }
        return removedCount
    }

    func recordFailure(id: String, error: String, moveToBack: Bool = false) {
        guard let idx = items.firstIndex(where: { $0.id == id }) else { return }
        items[idx].retryCount += 1
        items[idx].lastError = error
        if moveToBack && items.count > 1 {
            let failed = items.remove(at: idx)
            items.append(failed)
        }
        save()
    }

    private func load() {
        guard let data = try? Data(contentsOf: indexURL),
              let decoded = try? JSONDecoder().decode([OutboxItem].self, from: data) else {
            items = []
            return
        }
        items = decoded
        _ = pruneOrphanedItems()
    }

    private func save() {
        if let data = try? JSONEncoder().encode(items) {
            try? data.write(to: indexURL, options: .atomic)
        }
    }
}

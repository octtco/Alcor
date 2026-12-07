import Foundation
import WatchConnectivity
import WatchKit

/// Handles reliable, battery-aware background transfer of audio chunks and moment markers from Watch to iPhone.
///
/// Battery & reliability guarantees:
/// - Every finalized `.m4a` chunk persists a sidecar `<filename>.meta.json` in `PendingChunks/` immediately.
/// - Instead of waking Watch Bluetooth/Wi-Fi radio after every individual audio clip, chunks are batched
///   and transmitted together in one burst every 15 minutes (or once 4 chunks accumulate, when charging,
///   when stopping recording, or when the user opens the app / taps Sync Now).
/// - On `didFinish` success, both `.m4a` and `.meta.json` are deleted.
@MainActor
final class WatchConnectivityManager: NSObject, ObservableObject {
    static let shared = WatchConnectivityManager()

    @Published private(set) var isActivated: Bool = false
    @Published private(set) var pendingFileCount: Int = 0
    @Published private(set) var lastTransferStatus: String = "等待传输"

    /// Supplied by `WatchAudioRecorder` so scans never touch the live open recording file.
    var activeRecordingFilenameProvider: (() -> String?)?

    // Batch radio wakeups to cut Bluetooth/Wi-Fi tail energy on Apple Watch.
    private let batchIntervalSeconds: TimeInterval = 900  // 15 minutes
    private let maxBatchedChunks: Int = 4
    private var lastBatchFlushDate: Date = .distantPast

    private override init() {
        super.init()
        WKInterfaceDevice.current().isBatteryMonitoringEnabled = true
        activate()
    }

    nonisolated static func chunksDirectory() -> URL {
        let base = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let dir = base.appendingPathComponent("PendingChunks", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    nonisolated static func activeRecordingDirectory() -> URL {
        let base = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let dir = base.appendingPathComponent("ActiveRecording", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    nonisolated static func pendingMarkersDirectory() -> URL {
        let base = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let dir = base.appendingPathComponent("PendingMarkers", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    nonisolated static func sidecarMetaURL(for audioFileURL: URL) -> URL {
        audioFileURL.appendingPathExtension("meta.json")
    }

    func activate() {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        session.delegate = self
        session.activate()
    }

    /// Persists sidecar metadata and either batches the chunk locally or flushes if batch criteria are met.
    func enqueueAudioChunk(fileURL: URL, meta: AudioChunkMeta) {
        guard let metaData = try? JSONEncoder().encode(meta) else {
            return
        }
        // Always persist sidecar meta immediately so crashes/reboots never lose the chunk.
        try? metaData.write(to: Self.sidecarMetaURL(for: fileURL), options: .atomic)
        refreshPendingCount()

        let localQueued = countLocalUnscheduledChunks()
        let elapsed = Date().timeIntervalSince(lastBatchFlushDate)
        let isCharging = isWatchCharging()

        if isCharging || localQueued >= maxBatchedChunks || elapsed >= batchIntervalSeconds {
            flushPendingChunks(force: true)
        } else {
            lastTransferStatus = "已本地暂存(\(localQueued)片，省电批量传)"
        }
    }

    /// Legacy entry point kept for compatibility; routes through batched enqueue.
    func transferAudioChunk(fileURL: URL, meta: AudioChunkMeta) {
        enqueueAudioChunk(fileURL: fileURL, meta: meta)
    }

    /// Scans `PendingChunks/` for finalized chunks not currently in-flight and submits them.
    func flushPendingChunks(force: Bool) {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        if session.activationState != .activated {
            session.activate()
            return
        }

        if !force {
            let localQueued = countLocalUnscheduledChunks()
            let elapsed = Date().timeIntervalSince(lastBatchFlushDate)
            guard isWatchCharging() || localQueued >= maxBatchedChunks || elapsed >= batchIntervalSeconds else {
                refreshPendingCount()
                return
            }
        }

        let dir = Self.chunksDirectory()
        guard let entries = try? FileManager.default.contentsOfDirectory(
            at: dir,
            includingPropertiesForKeys: [.fileSizeKey],
            options: [.skipsHiddenFiles]
        ) else {
            return
        }

        let inFlightNames = Set(session.outstandingFileTransfers.map { $0.file.fileURL.lastPathComponent })
        let activeName = activeRecordingFilenameProvider?()
        var submitted = 0

        for url in entries.sorted(by: { $0.lastPathComponent < $1.lastPathComponent })
        where url.pathExtension.lowercased() == "m4a" {
            let name = url.lastPathComponent
            if name == activeName || inFlightNames.contains(name) {
                continue
            }

            let fileSize = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
            guard fileSize > 0 else {
                try? FileManager.default.removeItem(at: url)
                try? FileManager.default.removeItem(at: Self.sidecarMetaURL(for: url))
                continue
            }

            let metaURL = Self.sidecarMetaURL(for: url)
            let metaJSON: String
            if let sidecarData = try? Data(contentsOf: metaURL),
               let sidecarStr = String(data: sidecarData, encoding: .utf8) {
                metaJSON = sidecarStr
            } else {
                let fallback = AudioChunkMeta(filename: name, startedAt: Date(), endedAt: Date())
                guard let encoded = try? JSONEncoder().encode(fallback),
                      let str = String(data: encoded, encoding: .utf8) else {
                    continue
                }
                try? encoded.write(to: metaURL, options: .atomic)
                metaJSON = str
            }

            submitFileTransfer(session: session, fileURL: url, metaJSON: metaJSON)
            submitted += 1
        }

        if submitted > 0 {
            lastBatchFlushDate = Date()
            lastTransferStatus = "已批量发送 \(submitted) 片至手机"
        }
        refreshPendingCount()
    }

    /// Scans `PendingChunks/` on app activation / foreground and flushes orphaned or ready chunks.
    func retryOrphanedChunks() {
        flushPendingChunks(force: true)
    }

    private func isWatchCharging() -> Bool {
        let state = WKInterfaceDevice.current().batteryState
        return state == .charging || state == .full
    }

    private func countLocalUnscheduledChunks() -> Int {
        let dir = Self.chunksDirectory()
        guard let entries = try? FileManager.default.contentsOfDirectory(
            at: dir,
            includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]
        ) else {
            return 0
        }
        let inFlightNames: Set<String>
        if WCSession.isSupported() && WCSession.default.activationState == .activated {
            inFlightNames = Set(WCSession.default.outstandingFileTransfers.map { $0.file.fileURL.lastPathComponent })
        } else {
            inFlightNames = []
        }
        let activeName = activeRecordingFilenameProvider?()
        return entries.filter { url in
            url.pathExtension.lowercased() == "m4a"
                && url.lastPathComponent != activeName
                && !inFlightNames.contains(url.lastPathComponent)
        }.count
    }

    private func submitFileTransfer(
        session: WCSession,
        fileURL: URL,
        metaJSON: String
    ) {
        let metadata: [String: Any] = [
            WatchTransferKeys.kind: WatchTransferKeys.kindAudioChunk,
            WatchTransferKeys.payloadJSON: metaJSON,
        ]
        session.transferFile(fileURL, metadata: metadata)
    }

    /// Reliably delivers a moment marker to iPhone even while the phone is locked or WCSession is still activating.
    func sendMarker(_ marker: MarkerEvent) {
        guard let data = try? JSONEncoder().encode(marker) else {
            return
        }
        let markerURL = Self.pendingMarkersDirectory().appendingPathComponent("\(marker.id).json")
        try? data.write(to: markerURL, options: .atomic)
        lastTransferStatus = "已打点: \(marker.label)"
        flushPendingMarkers()
    }

    func flushPendingMarkers() {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        if session.activationState != .activated {
            session.activate()
            return
        }
        let dir = Self.pendingMarkersDirectory()
        guard let entries = try? FileManager.default.contentsOfDirectory(
            at: dir,
            includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]
        ) else {
            return
        }
        for url in entries.sorted(by: { $0.lastPathComponent < $1.lastPathComponent })
        where url.pathExtension.lowercased() == "json" {
            guard let data = try? Data(contentsOf: url),
                  let json = String(data: data, encoding: .utf8) else {
                try? FileManager.default.removeItem(at: url)
                continue
            }
            session.transferUserInfo([
                WatchTransferKeys.kind: WatchTransferKeys.kindMarker,
                WatchTransferKeys.payloadJSON: json,
            ])
            try? FileManager.default.removeItem(at: url)
        }
    }

    func refreshPendingCount() {
        let inFlight = (WCSession.isSupported() && WCSession.default.activationState == .activated)
            ? WCSession.default.outstandingFileTransfers.count
            : 0
        pendingFileCount = inFlight + countLocalUnscheduledChunks()
    }
}

extension WatchConnectivityManager: WCSessionDelegate {
    nonisolated func session(
        _ session: WCSession,
        activationDidCompleteWith activationState: WCSessionActivationState,
        error: Error?
    ) {
        Task { @MainActor in
            self.isActivated = (activationState == .activated)
            if let error {
                self.lastTransferStatus = "连接异常: \(error.localizedDescription)"
            } else if activationState == .activated {
                self.flushPendingMarkers()
                self.flushPendingChunks(force: false)
            }
            self.refreshPendingCount()
        }
    }

    nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
        let reachable = session.isReachable
        Task { @MainActor in
            if reachable {
                self.flushPendingMarkers()
                self.flushPendingChunks(force: true)
            }
        }
    }

    nonisolated func session(
        _ session: WCSession,
        didFinish fileTransfer: WCSessionFileTransfer,
        error: Error?
    ) {
        let fileURL = fileTransfer.file.fileURL
        Task { @MainActor in
            if let error {
                // Keep both .m4a and sidecar .meta.json intact for automatic retry.
                self.lastTransferStatus = "传输失败(待补传): \(error.localizedDescription)"
            } else {
                // Delete local watch copy and sidecar meta after iPhone receives it.
                try? FileManager.default.removeItem(at: fileURL)
                try? FileManager.default.removeItem(at: Self.sidecarMetaURL(for: fileURL))
                self.lastTransferStatus = "已传至手机: \(fileURL.lastPathComponent)"
            }
            self.refreshPendingCount()
        }
    }
}

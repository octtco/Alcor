import Foundation
import UIKit
import WatchConnectivity

/// Receives audio chunks and moment markers from Apple Watch and enqueues them into OutboxStore.
@MainActor
final class PhoneConnectivityManager: NSObject, ObservableObject {
    static let shared = PhoneConnectivityManager()

    @Published private(set) var isPaired: Bool = false
    @Published private(set) var isWatchAppInstalled: Bool = false
    @Published private(set) var isReachable: Bool = false

    private override init() {
        super.init()
        activate()
    }

    func activate() {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        session.delegate = self
        session.activate()
    }

    private func refreshState(_ session: WCSession) {
        isPaired = session.isPaired
        isWatchAppInstalled = session.isWatchAppInstalled
        isReachable = session.isReachable
    }
}

extension PhoneConnectivityManager: WCSessionDelegate {
    nonisolated func session(
        _ session: WCSession,
        activationDidCompleteWith activationState: WCSessionActivationState,
        error: Error?
    ) {
        Task { @MainActor in
            self.refreshState(session)
        }
    }

    nonisolated func sessionDidBecomeInactive(_ session: WCSession) {}

    nonisolated func sessionDidDeactivate(_ session: WCSession) {
        session.activate()
    }

    /// Important: `file.fileURL` is only guaranteed to exist until this method returns,
    /// so we synchronously copy it into a durable temp URL before hopping to MainActor.
    nonisolated func session(_ session: WCSession, didReceive file: WCSessionFile) {
        let metaJSON = file.metadata?[WatchTransferKeys.payloadJSON] as? String
        let tempCopy = FileManager.default.temporaryDirectory
            .appendingPathComponent("pa_incoming_\(UUID().uuidString)_\(file.fileURL.lastPathComponent)")
        do {
            try FileManager.default.copyItem(at: file.fileURL, to: tempCopy)
        } catch {
            return
        }

        Task { @MainActor in
            // Protect background copy + URLSession.background handoff from immediate suspension.
            var bgTaskID: UIBackgroundTaskIdentifier = .invalid
            bgTaskID = UIApplication.shared.beginBackgroundTask(withName: "PAWatchFileIngest") {
                if bgTaskID != .invalid {
                    UIApplication.shared.endBackgroundTask(bgTaskID)
                    bgTaskID = .invalid
                }
            }
            defer {
                try? FileManager.default.removeItem(at: tempCopy)
                if bgTaskID != .invalid {
                    UIApplication.shared.endBackgroundTask(bgTaskID)
                    bgTaskID = .invalid
                }
            }
            let meta: AudioChunkMeta
            if let metaJSON,
               let data = metaJSON.data(using: .utf8),
               let decoded = try? JSONDecoder().decode(AudioChunkMeta.self, from: data) {
                meta = decoded
            } else {
                let now = Date()
                meta = AudioChunkMeta(
                    filename: file.fileURL.lastPathComponent,
                    startedAt: now,
                    endedAt: now
                )
            }
            if (try? OutboxStore.shared.enqueueAudioFile(sourceURL: tempCopy, meta: meta)) != nil {
                SyncUploader.shared.logEvent("收到手表音频切片: \(meta.filename)")
                // Piggyback incremental HealthKit export when iPhone is unlocked (zero extra wakeup).
                await HealthKitManager.shared.exportAutomaticallyIfDue(minIntervalHours: 1.5)
                await SyncUploader.shared.flushImmediateThenFallback(maxDurationSeconds: 20)
            }
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any]) {
        guard let kind = userInfo[WatchTransferKeys.kind] as? String,
              kind == WatchTransferKeys.kindMarker,
              let json = userInfo[WatchTransferKeys.payloadJSON] as? String,
              let data = json.data(using: .utf8),
              let marker = try? JSONDecoder().decode(MarkerEvent.self, from: data) else {
            return
        }

        Task { @MainActor in
            var bgTaskID: UIBackgroundTaskIdentifier = .invalid
            bgTaskID = UIApplication.shared.beginBackgroundTask(withName: "PAWatchMarkerIngest") {
                if bgTaskID != .invalid {
                    UIApplication.shared.endBackgroundTask(bgTaskID)
                    bgTaskID = .invalid
                }
            }
            defer {
                if bgTaskID != .invalid {
                    UIApplication.shared.endBackgroundTask(bgTaskID)
                    bgTaskID = .invalid
                }
            }
            if (try? OutboxStore.shared.enqueueMarker(marker)) != nil {
                SyncUploader.shared.logEvent("收到手表打点: ★ \(marker.label)")
                await SyncUploader.shared.flushImmediateThenFallback(maxDurationSeconds: 18)
            }
        }
    }
}

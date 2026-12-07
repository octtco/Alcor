import BackgroundTasks
import SwiftUI
import UIKit

final class CompanionAppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        registerBackgroundTasks()
        NotificationCenter.default.addObserver(
            forName: UIApplication.protectedDataDidBecomeAvailableNotification,
            object: nil,
            queue: .main
        ) { _ in
            Task { @MainActor in
                await HealthKitManager.shared.exportAutomaticallyIfDue(minIntervalHours: 1.5)
            }
        }
        Task { @MainActor in
            _ = PhoneConnectivityManager.shared
            _ = OutboxStore.shared
            _ = SyncUploader.shared
            SyncUploader.shared.scheduleSystemBackgroundTasks()
        }
        return true
    }

    func application(
        _ application: UIApplication,
        handleEventsForBackgroundURLSession identifier: String,
        completionHandler: @escaping () -> Void
    ) {
        Task { @MainActor in
            SyncUploader.shared.handleBackgroundSessionEvents(
                identifier: identifier,
                completionHandler: completionHandler
            )
        }
    }

    private func registerBackgroundTasks() {
        BGTaskScheduler.shared.register(
            forTaskWithIdentifier: SyncUploader.bgRefreshTaskIdentifier,
            using: nil
        ) { task in
            guard let refreshTask = task as? BGAppRefreshTask else {
                task.setTaskCompleted(success: false)
                return
            }
            self.handleAppRefresh(task: refreshTask)
        }

        BGTaskScheduler.shared.register(
            forTaskWithIdentifier: SyncUploader.bgProcessingTaskIdentifier,
            using: nil
        ) { task in
            guard let processingTask = task as? BGProcessingTask else {
                task.setTaskCompleted(success: false)
                return
            }
            self.handleProcessing(task: processingTask)
        }
    }

    private func completeOnce(_ task: BGTask, flag: LockedFlag, success: Bool) {
        if flag.claim() {
            task.setTaskCompleted(success: success)
        }
    }

    private func handleAppRefresh(task: BGAppRefreshTask) {
        let completed = LockedFlag()
        let work = Task { @MainActor in
            SyncUploader.shared.scheduleSystemBackgroundTasks()
            await HealthKitManager.shared.exportInBackgroundIfDue(hours: 6, minIntervalHours: 2.0)
            await SyncUploader.shared.flushAsync()
            self.completeOnce(task, flag: completed, success: true)
        }
        task.expirationHandler = {
            work.cancel()
            self.completeOnce(task, flag: completed, success: false)
        }
    }

    private func handleProcessing(task: BGProcessingTask) {
        let completed = LockedFlag()
        let work = Task { @MainActor in
            SyncUploader.shared.scheduleSystemBackgroundTasks()
            await SyncUploader.shared.flushAsync()
            self.completeOnce(task, flag: completed, success: true)
        }
        task.expirationHandler = {
            work.cancel()
            self.completeOnce(task, flag: completed, success: false)
        }
    }
}

private final class LockedFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var done = false

    func claim() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if done { return false }
        done = true
        return true
    }
}

@main
struct PersonalAgentCompanionApp: App {
    @UIApplicationDelegateAdaptor(CompanionAppDelegate.self) private var appDelegate
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var store = CompanionStore()

    var body: some Scene {
        WindowGroup {
            CompanionRootView(store: store) {
                IOSCaptureBridgeCard(accent: store.accent)
            }
            .preferredColorScheme(.light)
            .onChange(of: scenePhase) { _, newPhase in
                switch newPhase {
                case .active:
                    SyncUploader.shared.flush()
                    store.telemetry.track("app.foreground", category: "lifecycle", surface: "system")
                    Task {
                        await HealthKitManager.shared.exportAutomaticallyIfDue(minIntervalHours: 1.5)
                        await store.bootstrapAndConnect()
                    }
                case .background:
                    Task { @MainActor in
                        var bgTaskID: UIBackgroundTaskIdentifier = .invalid
                        bgTaskID = UIApplication.shared.beginBackgroundTask(withName: "PABackgroundHandoff") {
                            Task { @MainActor in
                                if bgTaskID != .invalid {
                                    UIApplication.shared.endBackgroundTask(bgTaskID)
                                    bgTaskID = .invalid
                                }
                            }
                        }
                        defer {
                            if bgTaskID != .invalid {
                                UIApplication.shared.endBackgroundTask(bgTaskID)
                                bgTaskID = .invalid
                            }
                        }
                        await SyncUploader.shared.flushForBackgroundTransition()
                        await store.telemetry.flush()
                    }
                default:
                    break
                }
            }
        }
    }
}

private struct IOSCaptureBridgeCard: View {
    let accent: ChromaticAccent

    @ObservedObject private var outbox = OutboxStore.shared
    @ObservedObject private var uploader = SyncUploader.shared
    @ObservedObject private var connectivity = PhoneConnectivityManager.shared
    @State private var showCaptureSheet = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Apple Watch 与健康采集同步")
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundStyle(ChromaticPalette.fgMuted)
                .padding(.top, 4)

            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(connectivity.isPaired ? "手表已配对 · 待传 \(outbox.items.count) 项" : "健康与手表采集通道")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(ChromaticPalette.fgPrimary)
                    Text(uploader.lastSyncMessage)
                        .font(.system(size: 11.5))
                        .foregroundStyle(ChromaticPalette.fgMuted)
                        .lineLimit(1)
                }
                Spacer()
                Button {
                    showCaptureSheet = true
                } label: {
                    Text("管理采集")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(ChromaticPalette.fgSecondary)
                        .padding(.horizontal, 11)
                        .frame(height: 27)
                        .background(Capsule().fill(ChromaticPalette.bgWell))
                }
                .buttonStyle(.plain)
            }
            .padding(12)
            .background(
                RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous)
                    .fill(ChromaticPalette.bgCanvas)
            )
        }
        .sheet(isPresented: $showCaptureSheet) {
            CompanionContentView()
                .presentationDragIndicator(.visible)
        }
    }
}

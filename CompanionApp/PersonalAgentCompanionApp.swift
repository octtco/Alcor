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
    @AppStorage("mori.appearance") private var appearance = "system"

    private var preferredScheme: ColorScheme? {
        appearance == "dark" ? .dark : appearance == "light" ? .light : nil
    }

    var body: some Scene {
        WindowGroup {
            CompanionRootView(store: store) {
                IOSCaptureBridgeCard(accent: store.accent)
            }
            .preferredColorScheme(preferredScheme)
            .onChange(of: scenePhase) { _, newPhase in
                switch newPhase {
                case .active:
                    store.handleAppFocusChanged(isFocused: true)
                    SyncUploader.shared.flush()
                    store.telemetry.track("app.foreground", category: "lifecycle", surface: "system")
                    Task {
                        await HealthKitManager.shared.exportAutomaticallyIfDue(minIntervalHours: 1.5)
                        await store.bootstrapAndConnect()
                    }
                case .background:
                    store.handleAppFocusChanged(isFocused: false)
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
        Button {
            ChromaticHaptics.light()
            showCaptureSheet = true
        } label: {
            HStack(spacing: 13) {
                Image(systemName: "applewatch.radiowaves.left.and.right")
                    .font(.system(size: 18, weight: .light))
                    .foregroundStyle(connectivity.isPaired ? accent.color : MoriStyle.secondary)
                    .frame(width: 24)
                VStack(alignment: .leading, spacing: 3) {
                    Text(connectivity.isPaired ? "手表已配对 · 待传 \(outbox.items.count) 项" : "健康与手表采集通道")
                        .font(.system(size: 15, weight: .medium))
                        .foregroundStyle(MoriStyle.ink)
                    Text(uploader.lastSyncMessage)
                        .font(.system(size: 12.5))
                        .foregroundStyle(MoriStyle.quiet)
                        .lineLimit(1)
                }
                Spacer(minLength: 8)
                Text("管理采集")
                    .font(.system(size: 12.5))
                    .foregroundStyle(MoriStyle.secondary)
                Image(systemName: "chevron.right")
                    .font(.system(size: 12, weight: .light))
                    .foregroundStyle(MoriStyle.quiet)
            }
            .frame(minHeight: 54)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 15, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .sheet(isPresented: $showCaptureSheet) {
            CompanionContentView()
                .presentationDragIndicator(.visible)
        }
    }
}

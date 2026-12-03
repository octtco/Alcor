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

    private func handleAppRefresh(task: BGAppRefreshTask) {
        let work = Task { @MainActor in
            SyncUploader.shared.scheduleSystemBackgroundTasks()
            await HealthKitManager.shared.exportInBackgroundIfDue(hours: 6, minIntervalHours: 2.0)
            await SyncUploader.shared.flushAsync()
            task.setTaskCompleted(success: true)
        }
        task.expirationHandler = {
            work.cancel()
            task.setTaskCompleted(success: false)
        }
    }

    private func handleProcessing(task: BGProcessingTask) {
        let work = Task { @MainActor in
            SyncUploader.shared.scheduleSystemBackgroundTasks()
            await SyncUploader.shared.flushAsync()
            task.setTaskCompleted(success: true)
        }
        task.expirationHandler = {
            work.cancel()
            task.setTaskCompleted(success: false)
        }
    }
}

@main
struct PersonalAgentCompanionApp: App {
    @UIApplicationDelegateAdaptor(CompanionAppDelegate.self) private var appDelegate
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            CompanionContentView()
                .onChange(of: scenePhase) { _, newPhase in
                    switch newPhase {
                    case .active:
                        SyncUploader.shared.flush()
                        Task {
                            await HealthKitManager.shared.exportAutomaticallyIfDue(minIntervalHours: 1.5)
                        }
                    case .background:
                        SyncUploader.shared.flush()
                        SyncUploader.shared.scheduleSystemBackgroundTasks()
                    default:
                        break
                    }
                }
        }
    }
}

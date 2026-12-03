import SwiftUI

@main
struct PersonalAgentWatchApp: App {
    @Environment(\.scenePhase) private var scenePhase

    init() {
        _ = WatchConnectivityManager.shared
    }

    var body: some Scene {
        WindowGroup {
            WatchContentView()
                .onChange(of: scenePhase) { _, newPhase in
                    if newPhase == .active {
                        WatchConnectivityManager.shared.retryOrphanedChunks()
                    }
                }
        }
    }
}

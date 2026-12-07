import AppKit
import SwiftUI

@main
struct PersonalAgentMacApp: App {
    @StateObject private var store = CompanionStore()

    var body: some Scene {
        WindowGroup {
            CompanionRootView(store: store, captureSection: { EmptyView() })
                .frame(minWidth: 680, minHeight: 560)
                .preferredColorScheme(.light)
                .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
                    if !store.connectionState.isConnected {
                        Task { await store.bootstrapAndConnect() }
                    }
                }
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1280, height: 840)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("开启新旁聊") {
                    store.presentNewSideChat(anchorMessageId: nil, anchorQuote: nil)
                }
                .keyboardShortcut("b", modifiers: [.command])

                Button("打开伴侣主页") {
                    store.openHub()
                }
                .keyboardShortcut("k", modifiers: [.command])

                Button("重新连接本地服务") {
                    Task { await store.bootstrapAndConnect() }
                }
                .keyboardShortcut("r", modifiers: [.command])
            }
        }
    }
}

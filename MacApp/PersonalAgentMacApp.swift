import AppKit
import SwiftUI

@main
struct PersonalAgentMacApp: App {
    @StateObject private var store = CompanionStore()

    @AppStorage("mori.appearance") private var appearance = "system"
    private var scheme: ColorScheme? { appearance == "dark" ? .dark : appearance == "light" ? .light : nil }

    var body: some Scene {
        WindowGroup {
            CompanionRootView(store: store, captureSection: { EmptyView() })
                .preferredColorScheme(scheme)
                .frame(minWidth: 680, minHeight: 560)
                .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
                    store.handleAppFocusChanged(isFocused: true)
                    if !store.connectionState.isConnected {
                        Task { await store.bootstrapAndConnect() }
                    }
                }
                .onReceive(NotificationCenter.default.publisher(for: NSApplication.didResignActiveNotification)) { _ in
                    store.handleAppFocusChanged(isFocused: false)
                }
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1280, height: 840)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button(store.language == .zh ? "聚焦输入框" : "Focus Composer") {
                    store.isHubOpen = false
                    store.requestComposerFocus()
                }
                .keyboardShortcut("l", modifiers: [.command])

                Button(store.language == .zh ? "停止生成" : "Stop Generation") {
                    Task {
                        if store.isSideChatOpen && store.isSendingSide {
                            await store.abortSideStream()
                        } else if store.isSendingMain {
                            await store.abortMainStream()
                        }
                    }
                }
                .keyboardShortcut(".", modifiers: [.command])
                .disabled(!store.isSendingMain && !store.isSendingSide)

                Divider()

                Button(store.language == .zh ? "旁聊历史" : "Side Chats") { store.openSideChat() }
                    .keyboardShortcut("b", modifiers: [.command])
                Button(store.language == .zh ? "搜索对话" : "Search Chats") { store.isSearchOpen = true }
                    .keyboardShortcut("k", modifiers: [.command])
                    .disabled(store.mainSession == nil)

                Button(store.language == .zh ? "新提醒" : "New Reminder") { store.showReminderPrompt = true }
                    .keyboardShortcut("r", modifiers: [.command, .shift])
                    .disabled(store.status?.chatControls != true || !store.connectionState.isConnected)
                Button(store.language == .zh ? "重新连接本地服务" : "Reconnect Local Server") {
                    Task { await store.bootstrapAndConnect() }
                }
                .keyboardShortcut("r", modifiers: [.command])
            }
        }

        Settings {
            MoriSettings(store: store).preferredColorScheme(scheme)
        }
    }
}

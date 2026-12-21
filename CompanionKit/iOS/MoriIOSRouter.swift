#if os(iOS)
import Foundation
import SwiftUI

// MARK: - iPhone 05 Primary Navigation Destinations (4 Real Tabs)

enum MoriIOSPage: Int, CaseIterable, Hashable, Identifiable {
    case chat = 0
    case workspace = 1
    case files = 2
    case memory = 3

    var id: Int { rawValue }

    func title(_ zh: Bool) -> String {
        switch self {
        case .chat: return zh ? "主对话" : "Chat"
        case .workspace: return zh ? "工作区" : "Workspace"
        case .files: return zh ? "文件" : "Files"
        case .memory: return zh ? "记忆" : "Memory"
        }
    }

    var symbol: String {
        switch self {
        case .chat: return "bubble.left"
        case .workspace: return "square.grid.2x2"
        case .files: return "folder"
        case .memory: return "fanblades"
        }
    }
}

// MARK: - Settings Categories (7 Real Categories in iPhone 05 Order)

enum MoriIOSSettingsCategory: String, CaseIterable, Hashable, Identifiable {
    case models
    case memory
    case appearance
    case general
    case notifications
    case devices
    case privacy

    var id: String { rawValue }

    func title(_ zh: Bool) -> String {
        switch self {
        case .models: return zh ? "模型" : "Models"
        case .memory: return zh ? "人格与记忆" : "Persona & Memory"
        case .appearance: return zh ? "外观" : "Appearance"
        case .general: return zh ? "通用" : "General"
        case .notifications: return zh ? "通知" : "Notifications"
        case .devices: return zh ? "设备与同步" : "Devices & Sync"
        case .privacy: return zh ? "隐私与权限" : "Privacy & Permissions"
        }
    }

    var symbol: String {
        switch self {
        case .models: return "atom"
        case .memory: return "fanblades"
        case .appearance: return "circle.lefthalf.filled"
        case .general: return "slider.horizontal.3"
        case .notifications: return "bell"
        case .devices: return "laptopcomputer.and.iphone"
        case .privacy: return "checkmark.shield"
        }
    }
}

// MARK: - Full-Screen Overlays & Bottom-Sheet Routes

enum MoriIOSOverlay: Hashable, Identifiable {
    // Full-screen routes
    case search(sideOnly: Bool)
    case sideChat(id: String)
    case file(path: String)
    case folder(path: String)
    case memory(id: String)
    case profile(MoriProfile)
    case cognitiveDoc(path: String)
    case memoryChanges
    case editor(MoriEditTarget)
    case photo(path: String)

    // Bottom-sheet routes
    case newSideChat(anchorMessageId: String?, anchorQuote: String?)
    case workTask(id: String)
    case approval(id: String)
    case reminderDetail(approvalId: String)
    case newReminder
    case routines
    case modelPicker
    case depthPicker
    case thinkingPreview
    case attachFile

    var isSheet: Bool {
        switch self {
        case .newSideChat, .workTask, .approval, .reminderDetail, .newReminder,
             .routines, .modelPicker, .depthPicker, .thinkingPreview, .attachFile:
            return true
        case .search, .sideChat, .file, .folder, .memory, .profile,
             .cognitiveDoc, .memoryChanges, .editor, .photo:
            return false
        }
    }

    var id: String {
        switch self {
        case .search(let sideOnly): return "search:\(sideOnly)"
        case .sideChat(let id): return "sideChat:\(id)"
        case .file(let path): return "file:\(path)"
        case .folder(let path): return "folder:\(path)"
        case .memory(let id): return "memory:\(id)"
        case .profile(let profile): return "profile:\(profile.rawValue)"
        case .cognitiveDoc(let path): return "cognitiveDoc:\(path)"
        case .memoryChanges: return "memoryChanges"
        case .editor(let target): return "editor:\(target.stableIdentity)"
        case .photo(let path): return "photo:\(path)"
        case .newSideChat(let mid, let quote): return "newSideChat:\(mid ?? ""):\(quote?.prefix(24) ?? "")"
        case .workTask(let id): return "workTask:\(id)"
        case .approval(let id): return "approval:\(id)"
        case .reminderDetail(let id): return "reminderDetail:\(id)"
        case .newReminder: return "newReminder"
        case .routines: return "routines"
        case .modelPicker: return "modelPicker"
        case .depthPicker: return "depthPicker"
        case .thinkingPreview: return "thinkingPreview"
        case .attachFile: return "attachFile"
        }
    }
}

// MARK: - Shared iPhone 05 Navigation & Presentation Router

@MainActor
final class MoriIOSRouter: ObservableObject {
    @Published var page: MoriIOSPage = .chat
    @Published var leftDrawerOpen: Bool = false
    @Published var rightDrawerOpen: Bool = false
    @Published var overlayStack: [MoriIOSOverlay] = []
    @Published var activeSheet: MoriIOSOverlay? = nil
    @Published var isSettingsPresented: Bool = false
    @Published var settingsInitialCategory: MoriIOSSettingsCategory? = nil

    @Published var searchQuery: String = ""
    @Published var sideSearchQuery: String = ""

    @Published var workspaceTab: Int = 0
    @Published var filesTab: Int = 0
    @Published var memoryTab: Int = 2 // Default to 长期记忆 per iPhone 05 studio.js
    @Published var filesGridMode: Bool = false

    func switchPage(_ target: MoriIOSPage) {
        closeDrawers()
        activeSheet = nil
        overlayStack.removeAll()
        page = target
    }

    func openLeftDrawer() {
        rightDrawerOpen = false
        leftDrawerOpen = true
    }

    func openRightDrawer() {
        leftDrawerOpen = false
        rightDrawerOpen = true
    }

    func closeDrawers() {
        leftDrawerOpen = false
        rightDrawerOpen = false
    }

    func push(_ overlay: MoriIOSOverlay) {
        if overlay.isSheet {
            presentSheet(overlay)
            return
        }
        closeDrawers()
        activeSheet = nil
        if overlayStack.last != overlay {
            overlayStack.append(overlay)
        }
    }

    func pop() {
        guard !overlayStack.isEmpty else { return }
        overlayStack.removeLast()
    }

    func dismissOverlays() {
        overlayStack.removeAll()
        activeSheet = nil
    }

    func presentSheet(_ sheet: MoriIOSOverlay) {
        closeDrawers()
        activeSheet = sheet
    }

    func dismissSheet() {
        activeSheet = nil
    }

    func openSettings(_ category: MoriIOSSettingsCategory? = nil) {
        closeDrawers()
        activeSheet = nil
        settingsInitialCategory = category
        isSettingsPresented = true
    }

    func closeSettings() {
        isSettingsPresented = false
        settingsInitialCategory = nil
    }

    func quoteAndReturnToChat(_ text: String, in store: CompanionStore) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            store.quotedText = trimmed
        }
        closeDrawers()
        dismissOverlays()
        closeSettings()
        page = .chat
    }

    func openSideChat(id: String, in store: CompanionStore) {
        store.selectSideChat(id)
        push(.sideChat(id: id))
    }

    func startSideChat(
        topic: String = "",
        anchorMessageId: String? = nil,
        initialDraft: String? = nil,
        in store: CompanionStore
    ) {
        guard !store.isCreatingSideChat else { return }
        closeDrawers()
        activeSheet = nil
        let cleanTopic = topic.trimmingCharacters(in: .whitespacesAndNewlines)
        Task { [weak self] in
            let existing = Set(store.sideChats.map(\.sessionId))
            await store.createSideChat(topic: String(cleanTopic.prefix(60)), anchorMessageId: anchorMessageId)
            guard let self, let id = store.activeSideChatId else { return }
            if let draft = initialDraft?.trimmingCharacters(in: .whitespacesAndNewlines), !draft.isEmpty, !existing.contains(id) {
                store.sideDraftTextBySession[id] = draft + "\n"
            }
            self.push(.sideChat(id: id))
        }
    }

    func resetForServerChange() {
        closeDrawers()
        dismissOverlays()
        searchQuery = ""
        sideSearchQuery = ""
    }
}
#endif

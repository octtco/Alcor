import SwiftUI

// The same content stays mounted across breakpoints. Only its insets change.
struct MoriColumns {
    let width: CGFloat
    var narrow: Bool { width < 720 }
    var compact: Bool { width < 960 }
    var navigation: CGFloat { narrow ? 0 : compact ? 72 : min(208, max(176, 0.1758 * width)) }
    var inspector: CGFloat {
        if narrow { return 0 }
        return compact ? min(294, max(252, 0.34 * width)) : min(336, max(270, 0.26 * width))
    }
    var header: CGFloat { compact ? 54 : 60 }
    var inset: CGFloat { compact ? (width < 760 ? 16 : 20) : min(52, max(32, width * 0.027)) }
}

struct MoriMacShell: View {
    @ObservedObject var store: CompanionStore
    @Environment(\.openSettings) private var openSettings
    @Environment(\.accessibilityReduceMotion) private var sysReduceMotion
    @AppStorage("mori.reduceMotion") private var appReduceMotion = false
    @AppStorage("mori.followMood") private var followMood = true
    @AppStorage("mori.fixedMood") private var fixedMood = "idle"
    @State private var menuID: UUID?
    @State private var hideRail = false
    @State private var hideRecents = false
    @State private var recentsContextTab = false
    @State private var drawer: Drawer?
    @State private var fileLibrary = MoriLibraryState()
    @State private var memoryLibrary = MoriLibraryState()
    @State private var board = MoriWorkBoard()
    @State private var recentOrder = MoriRecentOrder()
    @State private var celebrating = false
    @State private var previousSection: HubSection?
    private enum Drawer { case rail, recents }

    private var reduceMotion: Bool { sysReduceMotion || appReduceMotion }
    private var zh: Bool { store.language == .zh }
    private var section: HubSection? { store.isHubOpen ? store.hubSection : nil }
    private var activeLibrary: Binding<MoriLibraryState> {
        section == .files ? $fileLibrary : $memoryLibrary
    }
    private var currentLibraryState: MoriLibraryState {
        section == .files ? fileLibrary : memoryLibrary
    }
    private var title: String {
        switch section {
        case .inbox: return zh ? "工作区" : "Workspace"
        case .files: return zh ? "文件" : "Files"
        case .cognitive: return zh ? "记忆" : "Memory"
        case .settings: return zh ? "设置" : "Settings"
        case nil: return zh ? "主对话" : "Conversation"
        }
    }

    private var content: some View {
        GeometryReader { proxy in
            layout(MoriColumns(width: proxy.size.width))
        }
        .background(MoriStyle.canvas).foregroundStyle(MoriStyle.ink)
        .tint(store.accent.color)
        .moriMenus(store: store, selection: $menuID)
        .ignoresSafeArea(.container, edges: .top)
        .environment(\.recordMoriVisit, { recentOrder.visit($0) })
        .onChange(of: store.isSideChatOpen && !store.sideHistoryVisible ? store.activeSideChatId : nil) { _, id in
            if let id { recentOrder.visit(.side(id)) }
        }
        .onChange(of: store.isSideChatOpen) { _, open in if open { drawer = nil } }
        .onChange(of: section) { oldValue, newValue in
            routeSelection(from: oldValue, to: newValue)
        }
    }

    private func routeSelection(from oldValue: HubSection?, to newValue: HubSection?) {
        if newValue == .settings {
            if let prev = oldValue, prev != .settings {
                store.hubSection = prev
                store.isHubOpen = true
            } else {
                store.isHubOpen = false
            }
            openSettings()
            return
        }
        previousSection = newValue
        if newValue == nil {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.06) { store.requestComposerFocus() }
        }
        if newValue != .inbox { drawer = nil }
        if newValue == .files || newValue == .cognitive {
            openLibrarySelection(newValue)
            store.inspectorMemory = nil; store.inspectorPath = nil
            if store.isSideChatOpen { closeSide() }
            if newValue == .cognitive { Task { await store.refreshCognitiveVault() } }
        }
    }

    var body: some View {
        decoratedContent
            .onKeyPress(.escape) { handleEscapeKey() }
            .background { sectionShortcutButtons }
    }

    private var decoratedContent: some View {
        content
            .overlay(alignment: .top) { searchOverlay }
            .animation(reduceMotion ? nil : .easeOut(duration: store.isSearchOpen ? 0.245 : 0.165), value: store.isSearchOpen)
            .sheet(isPresented: $store.showReminderPrompt) { MoriNewReminder(store: store) }
            .onChange(of: store.serverURL) { _, _ in
                recentOrder = MoriRecentOrder(); board = MoriWorkBoard()
                fileLibrary = MoriLibraryState(); memoryLibrary = MoriLibraryState()
            }
            .onChange(of: store.mainMessages.last?.status) { previous, current in
                celebrating = previous == "streaming" && current == "committed"
            }
            .task(id: celebrating) {
                guard celebrating else { return }
                try? await Task.sleep(for: .milliseconds(1300))
                if !Task.isCancelled { celebrating = false }
            }
    }

    @ViewBuilder
    private var searchOverlay: some View {
        if store.isSearchOpen {
            ZStack(alignment: .top) {
                Color.black.opacity(0.035).ignoresSafeArea().onTapGesture { store.isSearchOpen = false }
                MoriSearch(store: store)
                    .frame(maxWidth: 556).clipShape(RoundedRectangle(cornerRadius: 19, style: .continuous))
                    .shadow(color: .black.opacity(0.11), radius: 24, y: 8).padding(.top, 50)
            }.transition(.opacity)
        }
    }

    private func handleEscapeKey() -> KeyPress.Result {
        if menuID != nil { menuID = nil }
        else if store.isSearchOpen { store.isSearchOpen = false }
        else if store.activeModal != nil { store.activeModal = nil }
        else if store.isDistillOpen { store.isDistillOpen = false }
        else if store.inspectorPath != nil { store.inspectorPath = nil }
        else if store.inspectorMemory != nil { store.inspectorMemory = nil }
        else if store.isSideChatOpen && store.isSendingSide { Task { await store.abortSideStream() } }
        else if store.isSideChatOpen || drawer != nil { dismissPanel() }
        else if section == .files && fileLibrary.back() { return .handled }
        else if section == .cognitive && memoryLibrary.back() { return .handled }
        else if section != nil { navigate(nil) }
        else if store.isSendingMain { Task { await store.abortMainStream() } }
        else { return .ignored }
        return .handled
    }

    private var sectionShortcutButtons: some View {
        Group {
            Button("") { navigate(nil) }.keyboardShortcut("1", modifiers: .command)
            Button("") { navigate(.inbox) }.keyboardShortcut("2", modifiers: .command)
            Button("") { navigate(.files) }.keyboardShortcut("3", modifiers: .command)
            Button("") { navigate(.cognitive) }.keyboardShortcut("4", modifiers: .command)
        }
        .frame(width: 0, height: 0)
        .opacity(0)
        .accessibilityHidden(true)
    }

    private func layout(_ columns: MoriColumns) -> some View {
        let left = hideRail ? 0 : columns.navigation
        let side = store.isSideChatOpen
        let floating = columns.narrow || (columns.compact && (side || section != nil))
        let list = section == .inbox ? MoriWorkList(approvals: store.approvals, tasks: store.workSessions, board: board, zh: zh) : nil
        let libState = currentLibraryState
        let shelf = (section == .files || section == .cognitive) ? MoriShelf(store: store, state: libState, files: section == .files) : nil
        let showLibrary = shelf != nil && store.inspectorPath == nil && store.inspectorMemory == nil
        let inspecting = list != nil && store.inspectorPath == nil && store.inspectorMemory == nil
        let hasContent = !showLibrary || (!libState.multiple && (shelf?.profile != nil || shelf?.selected != nil))
        let showRight = side || ((floating ? drawer == .recents : !hideRecents) && hasContent && (!inspecting || list?.current != nil))
        let sideWidth = columns.narrow ? min(316, max(264, columns.width - 24)) : min(336, max(296, columns.inspector + 24))
        let right: CGFloat = side ? sideWidth : (columns.narrow ? 306 : inspecting ? max(288, columns.inspector) : columns.inspector)
        let overlay = (floating && showRight) || (columns.narrow && drawer == .rail)
        return ZStack {
            VStack(spacing: 0) {
                header(columns, left: left, showingRight: showRight, floating: floating)
                ZStack {
                    DialogueStreamView(store: store, topPadding: 12, horizontalInset: columns.inset)
                        .environment(\.moriSurfaceVisible, section == nil)
                        .opacity(section == nil ? 1 : 0).disabled(section != nil)
                        .accessibilityHidden(section != nil)
                    if let list {
                        MoriWorkspace(store: store, board: $board, list: list, inset: columns.inset, inspecting: inspecting && showRight && !side) {
                            showInspector(floating: floating)
                        }
                    } else if let shelf {
                        MoriLibrary(store: store, state: activeLibrary, shelf: shelf, inset: columns.inset) {
                            showInspector(floating: floating)
                        }.id(store.serverURL)
                    }
                }
            }
            .padding(.leading, left)
            .padding(.trailing, showRight && !floating ? right : 0)
            .disabled(overlay)

            if overlay {
                MoriStyle.ink.opacity(0.08).ignoresSafeArea().onTapGesture { dismissPanel() }
            }
            if left > 0 || (columns.narrow && drawer == .rail) {
                let floatingRail = columns.narrow && drawer == .rail
                rail(compact: columns.compact && !columns.narrow, header: columns.header)
                    .frame(width: columns.narrow ? 196 : left)
                    .background(floatingRail ? MoriStyle.elevated : MoriStyle.canvas)
                    .shadow(color: .black.opacity(floatingRail ? 0.12 : 0), radius: 18, x: 4, y: 0)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if showRight {
                Group {
                    if side {
                        SideChatSheetView(store: store, headerHeight: columns.header, onClose: closeSide)
                    } else if let list, inspecting {
                        MoriWorkInspector(store: store, board: $board, list: list, height: columns.header) {
                            if floating { drawer = nil } else { hideRecents = true }
                        }
                    } else if let shelf, showLibrary {
                        MoriLibraryInspector(store: store, state: activeLibrary, shelf: shelf, height: columns.header, close: {
                            if floating { drawer = nil } else { hideRecents = true }
                        }, expand: {
                            activeLibrary.wrappedValue.expanded = true; drawer = nil
                        }).id(store.serverURL)
                    } else {
                        MoriRecents(store: store, order: $recentOrder, showContextTab: $recentsContextTab, headerHeight: columns.header, onClose: {
                            if floating { drawer = nil } else { hideRecents = true }
                        }, navigate: navigate).id(store.serverURL)
                    }
                }
                .frame(width: right)
                .background(floating ? MoriStyle.elevated : MoriStyle.canvas)
                .overlay(alignment: .leading) {
                    if floating {
                        MoriStyle.line.frame(width: 0.5)
                    }
                }
                .shadow(color: .black.opacity(floating ? 0.10 : 0), radius: 20, x: -6, y: 0)
                .frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: showRight)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: hideRail)
        .onChange(of: store.inspectorTask) { _, task in
            guard let task else { return }
            store.inspectorTask = nil
            if section != .inbox { store.openHub(section: .inbox) }
            board.selection = .task(task.id)
            board.filter = MoriWorkItem.task(task).phase == .history ? .history : .all
            recentOrder.visit(.work(task.id))
            showInspector(floating: columns.compact)
        }
        .onChange(of: store.inspectorPath) { _, path in
            if let path {
                recentOrder.visit(.file(path)); store.inspectorMemory = nil
                if floating { drawer = .recents } else { hideRecents = false }
            }
        }
        .onChange(of: store.inspectorMemory) { _, id in
            if let id {
                recentOrder.visit(.memory(id)); store.inspectorPath = nil
                if floating { drawer = .recents } else { hideRecents = false }
            }
        }
        .onChange(of: store.showReminderPrompt) { _, shown in
            if shown { store.isSearchOpen = false }
        }
        .onChange(of: columns.narrow) { if drawer == .rail { drawer = nil } }
        .onChange(of: columns.compact) { if !columns.compact || section != .inbox { drawer = nil } }
    }

    private func showInspector(floating: Bool) {
        if store.isSideChatOpen { closeSide() }
        store.inspectorPath = nil; store.inspectorMemory = nil
        if floating { drawer = .recents } else { hideRecents = false }
    }

    private func openLibrarySelection(_ destination: HubSection?) {
        if destination == .cognitive, let id = store.inspectorMemory {
            memoryLibrary.profile = nil; memoryLibrary.selection = id
        } else if destination == .files, let path = store.inspectorPath {
            fileLibrary.folder = (path as NSString).deletingLastPathComponent
            fileLibrary.selection = path; fileLibrary.expanded = true
        }
    }

    private func navigate(_ destination: HubSection?) {
        drawer = nil
        if destination == section {
            if destination == .files {
                fileLibrary.clearSelection(); fileLibrary.closeSearch(); fileLibrary.folder = ""; fileLibrary.category = 0
            } else if destination == .cognitive {
                memoryLibrary.clearSelection(); memoryLibrary.closeSearch(); memoryLibrary.category = 0
            }
        }
        if destination == .inbox {
            if store.isSideChatOpen { closeSide() }
            store.inspectorPath = nil; store.inspectorMemory = nil
            board.filter = .all; board.selection = nil
        }
        if let destination { store.openHub(section: destination) }
        else { store.isHubOpen = false }
    }

    private func closeSide() {
        store.isSideChatOpen = false
        store.sideHistoryVisible = false; store.sideSearchTarget = nil
        store.isDistillOpen = false
    }

    private func dismissPanel() {
        if store.isSideChatOpen { closeSide() }
        drawer = nil
    }

    private func header(_ columns: MoriColumns, left: CGFloat, showingRight: Bool, floating: Bool) -> some View {
        HStack(spacing: 7) {
            if left <= 72 {
                MoriIconButton(symbol: "sidebar.left", label: zh ? "切换导航栏" : "Toggle navigation") {
                    if columns.narrow { drawer = .rail } else { hideRail.toggle() }
                }.padding(.leading, max(0, 82 - left))
            }
            Text(title).font(.system(size: 16, weight: .semibold)).lineLimit(1)
            Spacer(minLength: 4)
            if section == .files || section == .cognitive {
                MoriLibraryTools(store: store, state: activeLibrary, files: section == .files)
            } else {
                if section == nil, let outline = store.mainContextOutline {
                    let ratio = max(0, min(1, outline.occupancyRatio))
                    let pct = Int((ratio * 100).rounded())
                    let high = ratio >= 0.80
                    Button {
                        if store.isSideChatOpen { closeSide() }
                        store.inspectorPath = nil; store.inspectorMemory = nil
                        recentsContextTab = true
                        if floating { drawer = .recents } else { hideRecents = false }
                    } label: {
                        HStack(spacing: 5) {
                            Circle()
                                .fill(high ? Color.orange : store.accent.color.opacity(0.85))
                                .frame(width: 5.5, height: 5.5)
                            Text("\(pct)%")
                                .font(.system(size: 11.5, weight: high ? .semibold : .regular, design: .monospaced))
                                .monospacedDigit()
                                .foregroundStyle(high ? Color.orange : MoriStyle.secondary)
                        }
                        .padding(.horizontal, 8)
                        .frame(height: 24)
                        .background(MoriStyle.surface, in: Capsule())
                        .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .help(zh ? "上下文窗口占用 \(pct)%（点击查看工作区与分段大纲）" : "Context window \(pct)% (open working state & outline)")
                }
                MoriIconButton(symbol: "magnifyingglass", label: zh ? "搜索对话 (⌘K)" : "Search chats (⌘K)") {
                    store.isSearchOpen = true
                }.disabled(store.mainSession == nil)
            }
            MoriIconButton(symbol: "sidebar.right", label: zh ? "切换右栏" : "Toggle inspector") {
                if store.isSideChatOpen { closeSide() }
                else if floating { drawer = showingRight ? nil : .recents }
                else { hideRecents.toggle() }
            }
        }
        .padding(.leading, left <= 72 ? 0 : columns.inset).padding(.trailing, max(16, columns.inset - 6))
        .frame(height: columns.header)
        .background(WindowDragGestureArea())
    }

    private var mood: (MoriMark.Mood, String) {
        if !store.connectionState.isConnected { return (.resting, zh ? "休息中" : "Resting") }
        if !followMood {
            switch fixedMood {
            case "happy": return (.happy, zh ? "开心" : "Happy")
            case "thinking": return (.thinking, zh ? "思考中" : "Thinking")
            case "resting": return (.resting, zh ? "小憩中" : "Resting")
            default: return (.idle, zh ? "等你开口" : "Listening")
            }
        }
        if store.pendingApprovalsCount > 0 { return (.waiting, zh ? "等你确认" : "Needs review") }
        if store.isSendingMain || store.isSendingSide {
            if store.streamingTurn.hasRunningLiveTool {
                return (.working, zh ? "正在处理" : "Working")
            }
            return (.thinking, zh ? "思考中" : "Thinking")
        }
        if celebrating { return (.happy, zh ? "完成啦" : "All done") }
        if store.workSessions.contains(where: { ["active", "running"].contains($0.status) }) {
            return (.working, zh ? "正在处理" : "Working")
        }
        return (.idle, zh ? "等你开口" : "Listening")
    }

    private var connection: String {
        switch store.connectionState {
        case .connecting: return zh ? "连接中" : "Connecting"
        case .offline: return zh ? "已离线" : "Offline"
        case .connected: return store.isLocalBackend ? (zh ? "本地运行" : "Local") : (zh ? "已连接" : "Connected")
        }
    }

    private func rail(compact: Bool, header: CGFloat) -> some View {
        VStack(spacing: 0) {
            HStack {
                Spacer()
                if !compact {
                    MoriIconButton(symbol: "sidebar.left", label: zh ? "收起导航栏" : "Hide navigation") {
                        if drawer == .rail { drawer = nil } else { hideRail = true }
                    }
                }
            }.frame(height: header).padding(.trailing, 2)
            ScrollView(showsIndicators: false) {
                VStack(spacing: 4) {
                    let state = mood
                    Button { navigate(state.0 == .waiting || state.0 == .working ? .inbox : nil) } label: {
                        HStack(spacing: 0) {
                            MoriMark(mood: state.0, accent: store.accent.color, orbital: true)
                                .frame(width: compact ? 58 : 88).padding(.leading, compact ? 0 : -8)
                            if !compact {
                                VStack(alignment: .leading, spacing: 5) {
                                    Text("Alcor").font(.system(size: 22, weight: .semibold)).tracking(-0.9)
                                    HStack(spacing: 5) {
                                        Circle().fill(state.0 == .resting ? MoriStyle.quiet : store.accent.color).frame(width: 4, height: 4)
                                        Text(state.1).font(.system(size: 11)).foregroundStyle(MoriStyle.quiet)
                                    }
                                }
                                Spacer(minLength: 0)
                            }
                        }.contentShape(Rectangle())
                    }.buttonStyle(.plain).help("Alcor · \(state.1)").accessibilityLabel("Alcor · \(state.1)")
                        .frame(height: compact ? 64 : 88).padding(.bottom, 5)
                    VStack(spacing: 4) {
                        navRow(nil, "bubble.left", zh ? "主对话" : "Chat", compact)
                        navRow(.inbox, "square.grid.2x2", zh ? "工作区" : "Workspace", compact)
                        navRow(.files, "folder", zh ? "文件" : "Files", compact)
                        navRow(.cognitive, "fanblades", zh ? "记忆" : "Memory", compact)
                    }.moriJump(accent: store.accent.color, vertical: true)
                }
            }
            HStack(spacing: 6) {
                if !compact {
                    Circle().fill(store.connectionState.isConnected ? store.accent.color : MoriStyle.quiet).frame(width: 5, height: 5)
                    Text(connection).font(.system(size: 11)).foregroundStyle(MoriStyle.quiet).lineLimit(1)
                    Spacer(minLength: 0)
                }
                MoriIconButton(symbol: "gearshape", label: zh ? "设置 (⌘,)" : "Settings (⌘,)") {
                    drawer = nil; openSettings()
                }
            }.padding(.leading, compact ? 0 : 12).padding(.trailing, compact ? 0 : 3).padding(.bottom, 20)
        }.padding(.horizontal, compact ? 6 : 11)
    }

    private func navRow(_ target: HubSection?, _ symbol: String, _ text: String, _ compact: Bool) -> some View {
        let selected = section == target
        return Button { navigate(target) } label: {
            HStack(spacing: 0) {
                MoriTabStop(active: selected)
                Image(systemName: symbol).font(.system(size: 15, weight: .light)).frame(width: 27)
                if !compact {
                    Text(text).font(.system(size: 13.5, weight: selected ? .medium : .regular)).padding(.leading, 6)
                    Spacer(minLength: 0)
                }
                if target == .inbox && store.inboxBadgeCount > 0 {
                    Text("\(store.inboxBadgeCount)").font(.system(size: 12, weight: .medium)).foregroundStyle(store.accent.textColor)
                }
            }
            .padding(.leading, 4).padding(.trailing, compact ? 4 : 17)
            .frame(maxWidth: .infinity, alignment: compact ? .center : .leading).frame(height: 40)
            .foregroundStyle(selected ? MoriStyle.ink : MoriStyle.secondary)
            .contentShape(Rectangle())
        }
        .buttonStyle(MoriRowStyle(selected: selected)).help(text).accessibilityLabel(text)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

private struct WindowDragGestureArea: NSViewRepresentable {
    func makeNSView(context: Context) -> NSView { DragArea() }
    func updateNSView(_ view: NSView, context: Context) {}
    private final class DragArea: NSView {
        override var mouseDownCanMoveWindow: Bool { true }
    }
}

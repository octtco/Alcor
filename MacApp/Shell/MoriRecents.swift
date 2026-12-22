import SwiftUI

struct MoriRecents: View {
    @ObservedObject var store: CompanionStore
    @Binding var order: MoriRecentOrder
    @Binding var showContextTab: Bool
    let headerHeight: CGFloat
    let onClose: () -> Void
    let navigate: (HubSection?) -> Void
    @State private var files: [WorkspaceFileItemDTO] = []
    @State private var groups = Groups()
    @State private var activeTab: RightPanelTab = .sides
    @State private var sideQuery = ""
    @State private var showDistilledSides = true
    @Namespace private var tabNamespace

    private enum RightPanelTab: String, CaseIterable {
        case sides
        case recent
        case context

        func title(_ zh: Bool) -> String {
            switch self {
            case .sides: return zh ? "旁聊" : "Chats"
            case .recent: return zh ? "最近" : "Recent"
            case .context: return zh ? "上下文" : "Context"
            }
        }
    }

    private struct Groups {
        var pins: [Item] = []
        var files: [Item] = []
        var pinnedSides: [Item] = []
        var activeSides: [Item] = []
        var distilledSides: [Item] = []
        var work: [Item] = []
        var memory: [Item] = []
        var empty: Bool { pins.isEmpty && files.isEmpty && work.isEmpty && memory.isEmpty }
        var totalSideCount: Int { pinnedSides.count + activeSides.count + distilledSides.count }
    }
    @State private var loadFailed = false
    @State private var refresh = 0
    @State private var managing = false
    @State private var inspectingTaskId: String?
    @State private var inspectingApprovalId: String?
    @State private var taskDrafts: [String: String] = [:]
    private var memoryID: String? { store.inspectorMemory }
    private var inspectedTask: SessionDTO? { inspectingTaskId.flatMap { id in store.workSessions.first { $0.id == id } } }
    private var inspectedApproval: ApprovalDTO? { inspectingApprovalId.flatMap { id in store.approvals.first { $0.id == id } } }
    private var hasDetail: Bool { memoryID != nil || store.inspectorPath != nil || inspectedTask != nil || inspectedApproval != nil }
    private var activeDetailDescriptor: (objectId: String, kind: String, stableKey: String, path: String?, title: String)? {
        if let path = store.inspectorPath {
            let match = files.first { $0.path == path } ?? store.workspaceFiles.first { $0.path == path }
            let oid = match?.objectId ?? store.registeredObjects.first { $0.kind == "file" && $0.currentPath == path }?.objectId ?? "file:\(path)"
            return (oid, "file", path, path, match?.basename ?? (path as NSString).lastPathComponent)
        }
        if let id = memoryID {
            let title = store.memories.first { $0.id == id }?.content.prefix(40).description ?? id
            return ("memory:\(id)", "memory", id, nil, title)
        }
        if let id = inspectingTaskId {
            let title = store.workSessions.first { $0.id == id }?.title ?? id
            return ("work:\(id)", "work", id, nil, title)
        }
        return nil
    }
    @FocusState private var focusedPaper: MoriVisit?
    @State private var hoveredFile: MoriVisit?
    @Environment(\.accessibilityReduceMotion) private var sysReduceMotion
    @AppStorage("mori.reduceMotion") private var appReduceMotion = false
    private var reduceMotion: Bool { sysReduceMotion || appReduceMotion }
    private var zh: Bool { store.language == .zh }

    private enum Item: Identifiable {
        case file(WorkspaceFileItemDTO), side(SideChatDTO), work(SessionDTO), memory(MemoryDTO)
        var id: MoriVisit {
            switch self {
            case .file(let file): return .file(file.path)
            case .side(let side): return .side(side.sessionId)
            case .work(let work): return .work(work.id)
            case .memory(let memory): return .memory(memory.id)
            }
        }
        var stableObjectId: String {
            switch self {
            case .file(let file): return file.objectId ?? "file:\(file.path)"
            case .side(let side): return "side_chat:\(side.sessionId)"
            case .work(let work): return "work:\(work.id)"
            case .memory(let memory): return "memory:\(memory.id)"
            }
        }
        var registryMeta: (kind: String, stableKey: String, path: String?) {
            switch self {
            case .file(let file): return ("file", file.path, file.path)
            case .side(let side): return ("side_chat", side.sessionId, nil)
            case .work(let work): return ("work", work.id, nil)
            case .memory(let memory): return ("memory", memory.id, nil)
            }
        }
        var title: String {
            switch self {
            case .file(let file): return file.basename
            case .side(let side): return side.topic
            case .work(let work): return work.title
            case .memory(let memory): return memory.content
            }
        }
        var rowHeight: CGFloat {
            switch self {
            case .side: return 50
            case .work: return 35
            default: return 31
            }
        }
        var isActiveWork: Bool {
            if case .work(let w) = self {
                return ["active", "running", "paused", "awaiting_approval", "unknown"].contains(w.status)
            }
            return false
        }
        var icon: String {
            switch self {
            case .file(let file): return file.isImage ? "photo" : "doc.text"
            case .side: return "arrow.triangle.branch"
            case .work(let work):
                if work.isWaitingForDevice { return "wifi.slash" }
                switch work.status {
                case "active", "running": return "circle.dotted"
                case "paused": return "pause.circle"
                case "completed": return "checkmark.circle"
                default: return "circle"
                }
            case .memory: return "pencil.line"
            }
        }
        var date: String {
            switch self {
            case .file(let file): return file.updatedAt
            case .side(let side): return side.updatedAt ?? side.createdAt ?? ""
            case .work(let work): return work.updatedAt ?? work.createdAt ?? ""
            case .memory(let memory): return memory.createdAt ?? ""
            }
        }
    }

    private var headerTitle: String {
        if store.inspectorPath != nil { return zh ? "文件" : "File" }
        if memoryID != nil { return zh ? "记忆" : "Memory" }
        if inspectedTask != nil || inspectedApproval != nil { return zh ? "任务详情" : "Task" }
        return zh ? "最近使用" : "Recent"
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 6) {
                if hasDetail {
                    MoriIconButton(symbol: "chevron.left", label: zh ? "返回" : "Back") {
                        store.inspectorMemory = nil; store.inspectorPath = nil
                        inspectingTaskId = nil; inspectingApprovalId = nil
                    }
                    Text(headerTitle).font(.system(size: 13.5, weight: .medium))
                } else {
                    HStack(spacing: 2) {
                        ForEach(RightPanelTab.allCases, id: \.self) { tab in
                            panelTabButton(
                                tab.title(zh),
                                active: activeTab == tab,
                                badgeHigh: tab == .context && (store.mainContextOutline?.occupancyRatio ?? 0) >= 0.80
                            ) {
                                selectTab(tab)
                            }
                        }
                    }
                    .padding(2)
                    .background(MoriStyle.mixed(0.055), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                }
                Spacer(minLength: 0)
                if hasDetail {
                    if let desc = activeDetailDescriptor {
                        let pinned = order.isPinned(desc.objectId)
                        MoriIconButton(symbol: pinned ? "pin.fill" : "pin", label: pinned ? (zh ? "取消固定" : "Unpin") : (zh ? "固定到顶部" : "Pin")) {
                            let nextPinned = order.togglePin(desc.objectId)
                            Task {
                                await store.updateRailPref(
                                    objectId: desc.objectId.hasPrefix("obj_") ? desc.objectId : nil,
                                    kind: desc.kind, stableKey: desc.stableKey, currentPath: desc.path, title: desc.title,
                                    pinned: nextPinned
                                )
                            }
                        }
                    }
                    if store.inspectorPath != nil || memoryID != nil {
                        let ids: [String] = store.inspectorPath != nil ? files.map(\.path) : store.memories.map(\.id)
                        if let current = store.inspectorPath ?? memoryID, let i = ids.firstIndex(of: current), ids.count > 1 {
                            ForEach([-1, 1], id: \.self) { offset in
                                MoriIconButton(symbol: offset < 0 ? "chevron.up" : "chevron.down", label: offset < 0 ? (zh ? "上一个" : "Previous") : (zh ? "下一个" : "Next")) {
                                    let id = ids[(i + offset + ids.count) % ids.count]
                                    if memoryID != nil { store.inspectorMemory = id } else { store.inspectorPath = id }
                                }
                            }
                        }
                    }
                } else if activeTab != .context {
                    Button(managing ? (zh ? "完成" : "Done") : (zh ? "管理" : "Manage")) { managing.toggle() }
                        .buttonStyle(.plain).font(.system(size: 12)).foregroundStyle(managing ? store.accent.textColor : MoriStyle.quiet)
                }
                MoriIconButton(symbol: "xmark", label: zh ? "收起右栏" : "Close inspector", action: onClose)
            }.padding(.leading, 20).padding(.trailing, 14).frame(height: headerHeight)
            if let task = inspectedTask {
                MoriTaskDetail(store: store, work: task, draft: Binding(
                    get: { taskDrafts[task.id] ?? "" }, set: { taskDrafts[task.id] = $0.isEmpty ? nil : $0 }
                )) { approvalId in
                    inspectingTaskId = nil
                    inspectingApprovalId = approvalId
                }.id(task.id)
            } else {
                ScrollView {
                    if let path = store.inspectorPath {
                        MoriFileInspector(store: store, path: path) { navigate(.files) }.id(path)
                    } else if let memoryID {
                        memoryDetail(memoryID)
                    } else if let approval = inspectedApproval {
                        approvalDetail(approval)
                    } else if activeTab == .context, let mainId = store.mainSession?.id {
                        MoriContextWorkspaceView(store: store, sessionId: mainId)
                            .padding(.horizontal, 18)
                            .padding(.top, 10)
                            .padding(.bottom, 24)
                    } else if activeTab == .sides {
                        sideChatsListing.padding(.horizontal, 18).padding(.top, 10).padding(.bottom, 24)
                    } else {
                        listing.padding(.horizontal, 20).padding(.top, 13).padding(.bottom, 24)
                    }
                }
            }
        }
        .onAppear {
            if showContextTab { activeTab = .context }
        }
        .onChange(of: showContextTab) { _, wantsContext in
            if wantsContext && activeTab != .context {
                selectTab(.context)
            } else if !wantsContext && activeTab == .context {
                selectTab(.sides)
            }
        }
        .onChange(of: store.inspectorPath) { _, p in if p != nil { inspectingTaskId = nil; inspectingApprovalId = nil } }
        .onChange(of: store.inspectorMemory) { _, m in if m != nil { inspectingTaskId = nil; inspectingApprovalId = nil } }
        .onChange(of: store.memories, initial: true) { updateGroups() }
        .onChange(of: store.sideChats) { updateGroups() }
        .onChange(of: store.workSessions) { updateGroups() }
        .onChange(of: store.railPrefs, initial: true) { _, prefs in
            if !prefs.isEmpty || !order.pinnedObjectIds.isEmpty || !order.hiddenObjectIds.isEmpty {
                order.syncFromBackend(prefs: prefs)
            }
            updateGroups()
        }
        .onChange(of: order) { updateGroups() }
        .onChange(of: managing) { updateGroups() }
        .task(id: fileRequest) {
            guard !fileRequest.isEmpty else { return }
            // Separate from the file page: its search must not filter this list.
            do {
                let result = try await store.api.listWorkspaceFiles(baseURL: store.serverURL)
                guard !Task.isCancelled else { return }
                files = result.files
                updateGroups()
                loadFailed = false
            } catch { if !Task.isCancelled { loadFailed = true } }
        }
    }

    private func selectTab(_ next: RightPanelTab) {
        guard activeTab != next else { return }
        let apply = {
            activeTab = next
            showContextTab = (next == .context)
        }
        if reduceMotion { apply() }
        else { withAnimation(.snappy(duration: 0.22, extraBounce: 0)) { apply() } }
    }

    private func panelTabButton(_ title: String, active: Bool, badgeHigh: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 4) {
                Text(title)
                    .font(.system(size: 12, weight: active ? .medium : .regular))
                    .foregroundStyle(active ? MoriStyle.ink : MoriStyle.secondary)
                if badgeHigh {
                    Circle().fill(Color.orange).frame(width: 5, height: 5)
                }
            }
            .padding(.horizontal, 9)
            .frame(height: 24)
            .background {
                if active {
                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                        .fill(MoriStyle.elevated)
                        .matchedGeometryEffect(id: "macRightPanelTabPill", in: tabNamespace)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private var fileRequest: String {
        let ready = store.connectionState.isConnected && !store.isImportingFile && !store.isSendingMain
        return ready ? "\(store.serverURL)|\(refresh)" : ""
    }

    // Rebuild only for object or ordering changes, never for each streamed token.
    private func updateGroups() {
        let rank = Dictionary(uniqueKeysWithValues: order.visits.enumerated().map { ($1, $0) })
        let pins = Set(order.pinnedObjectIds)
        var pinned: [String: Item] = [:]
        func recent(_ items: [Item], limit: Int?) -> [Item] {
            var seen: Set<String> = []
            let visible = items.filter {
                guard seen.insert($0.stableObjectId).inserted else { return false }
                if pins.contains($0.stableObjectId) { pinned[$0.stableObjectId] = $0; return false }
                if $0.isActiveWork { return true }
                return managing || !order.isHidden($0.stableObjectId)
            }
            let sorted = visible.sorted { a, b in
                let lhs = rank[a.id] ?? .max, rhs = rank[b.id] ?? .max
                return lhs == rhs ? a.date > b.date : lhs < rhs
            }
            if managing || limit == nil { return sorted }
            return Array(sorted.prefix(limit!))
        }
        var next = Groups()
        next.files = recent(files.map(Item.file), limit: 4)
        // All side chats (uncapped!) grouped into pinned, active, and distilled.
        let unpinnedSides = recent(store.sideChats.map(Item.side), limit: nil)
        next.pinnedSides = order.pinnedObjectIds.compactMap { oid in
            if case .side = pinned[oid] { return pinned[oid] }
            return nil
        }
        next.activeSides = unpinnedSides.filter { item in
            if case .side(let s) = item { return !s.isDistilled }
            return false
        }
        next.distilledSides = unpinnedSides.filter { item in
            if case .side(let s) = item { return s.isDistilled }
            return false
        }
        next.work = recent(store.workSessions.map(Item.work), limit: 4)
        next.memory = recent(store.memories.map(Item.memory), limit: 2)
        next.pins = order.pinnedObjectIds.compactMap { pinned[$0] }
        groups = next
    }

    private var sideChatsListing: some View {
        let q = sideQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        let matches: (Item) -> Bool = { item in
            guard !q.isEmpty, case .side(let s) = item else { return true }
            let draft = store.sideDraftTextBySession[s.sessionId] ?? ""
            let lastMsg = store.sideMessagesBySession[s.sessionId]?.last?.content ?? ""
            return "\(s.topic) \(s.distilledSummary ?? "") \(draft) \(lastMsg)".localizedCaseInsensitiveContains(q)
        }
        let pinned = groups.pinnedSides.filter(matches)
        let active = groups.activeSides.filter(matches)
        let distilled = groups.distilledSides.filter(matches)
        let visibleCount = pinned.count + active.count + distilled.count

        return LazyVStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 6) {
                HStack(spacing: 6) {
                    Image(systemName: "magnifyingglass")
                        .font(.system(size: 11.5))
                        .foregroundStyle(MoriStyle.quiet)
                    TextField(zh ? "筛选旁聊…" : "Filter side chats…", text: $sideQuery)
                        .textFieldStyle(.plain)
                        .font(.system(size: 12.5))
                    if !sideQuery.isEmpty {
                        Button { sideQuery = "" } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(.system(size: 11.5))
                                .foregroundStyle(MoriStyle.quiet)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 9)
                .frame(height: 30)
                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 8, style: .continuous))

                Button {
                    store.presentNewSideChat(anchorMessageId: nil, anchorQuote: nil)
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "plus").font(.system(size: 11, weight: .semibold))
                        Text(zh ? "新建" : "New").font(.system(size: 12, weight: .medium))
                    }
                    .foregroundStyle(MoriStyle.canvas)
                    .padding(.horizontal, 10)
                    .frame(height: 30)
                    .background(MoriStyle.ink, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(store.isCreatingSideChat)
            }

            if groups.totalSideCount == 0 {
                VStack(alignment: .leading, spacing: 8) {
                    Text(zh ? "还没有旁聊分支" : "No side chats yet")
                        .font(.system(size: 13.5, weight: .medium))
                        .foregroundStyle(MoriStyle.ink)
                    Text(zh ? "随时从主对话分叉探讨细节，聊完可一键带回结论。" : "Branch off to explore details, then bring key takeaways back.")
                        .font(.system(size: 12))
                        .foregroundStyle(MoriStyle.quiet)
                    Button(zh ? "开启第一个旁聊" : "Start first side chat") {
                        store.presentNewSideChat(anchorMessageId: nil, anchorQuote: nil)
                    }
                    .buttonStyle(.plain)
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(store.accent.textColor)
                    .padding(.top, 2)
                }
                .padding(.top, 10)
            } else if visibleCount == 0 {
                Text(zh ? "没有匹配的旁聊" : "No matching side chats")
                    .font(.system(size: 12.5))
                    .foregroundStyle(MoriStyle.quiet)
                    .padding(.top, 8)
            } else {
                if !pinned.isEmpty {
                    group(zh ? "已固定" : "Pinned", pinned)
                }
                if !active.isEmpty {
                    group(zh ? "进行中 · \(active.count)" : "Active · \(active.count)", active)
                }
                if !distilled.isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        Button {
                            if reduceMotion { showDistilledSides.toggle() }
                            else { withAnimation(.easeOut(duration: 0.16)) { showDistilledSides.toggle() } }
                        } label: {
                            HStack(spacing: 6) {
                                Text(zh ? "已带回主对话 · \(distilled.count)" : "Brought back · \(distilled.count)")
                                    .font(.system(size: 12.5))
                                    .foregroundStyle(MoriStyle.quiet)
                                Spacer(minLength: 0)
                                Image(systemName: showDistilledSides ? "chevron.down" : "chevron.right")
                                    .font(.system(size: 10, weight: .medium))
                                    .foregroundStyle(MoriStyle.quiet)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .padding(.bottom, 2)

                        if showDistilledSides {
                            ForEach(distilled) { row($0) }
                        }
                    }
                }
            }
        }
    }

    private var listing: some View {
        let pendingApprovals = store.approvals.filter { $0.status == "pending" }
        return LazyVStack(alignment: .leading, spacing: 23) {
            if managing {
                Text(zh ? "耐久固定或移出右栏，文件重命名不丢失固定状态，不会删除原内容。" : "Durable pins survive restarts and file renames. Originals are never deleted.")
                    .font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
            }
            group(zh ? "已固定" : "Pinned", groups.pins)
            if managing { group(zh ? "文件" : "Files", groups.files) }
            else if !groups.files.isEmpty {
                VStack(alignment: .leading, spacing: 12) {
                    heading(zh ? "文件" : "Files") { navigate(.files) }
                    fileFan(groups.files)
                }
            }
            if loadFailed {
                Button(zh ? "文件加载失败 · 重试" : "Retry loading files") { refresh += 1 }.buttonStyle(.plain).foregroundStyle(store.accent.textColor)
            }
            let work = groups.work
            if !work.isEmpty || !pendingApprovals.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    heading(zh ? "任务" : "Tasks") { navigate(.inbox) }.padding(.bottom, 5)
                    ForEach(pendingApprovals.prefix(3)) { approval in
                        let item = MoriWorkItem.approval(approval)
                        Button {
                            store.inspectorPath = nil; store.inspectorMemory = nil
                            inspectingTaskId = nil; inspectingApprovalId = approval.id
                        } label: {
                            HStack(spacing: 9) {
                                Image(systemName: item.symbol).font(.system(size: 13, weight: .light)).frame(width: 17).foregroundStyle(store.accent.color)
                                Text(item.title).font(.system(size: 13)).lineLimit(1)
                                Spacer(minLength: 4)
                                Text(item.status(zh)).font(.system(size: 11)).foregroundStyle(store.accent.textColor).lineLimit(1)
                            }.frame(maxWidth: .infinity, minHeight: 35, alignment: .leading).padding(.horizontal, 4).contentShape(Rectangle())
                        }.buttonStyle(MoriRowStyle())
                    }
                    ForEach(work) { row($0) }
                }
            }
            group(zh ? "记忆" : "Memory", groups.memory)
            if !managing && pendingApprovals.isEmpty && groups.empty {
                VStack(alignment: .leading, spacing: 9) {
                    Text(zh ? "暂无最近使用" : "Nothing recent yet").font(.system(size: 13)).foregroundStyle(MoriStyle.quiet)
                    if store.connectionState.isConnected {
                        Button(zh ? "浏览文件" : "Browse files") { navigate(.files) }.buttonStyle(.plain).foregroundStyle(store.accent.textColor)
                    }
                }.padding(.top, 8)
            }
        }
    }

    @ViewBuilder private func group(_ name: String, _ items: [Item]) -> some View {
        if !items.isEmpty {
            VStack(alignment: .leading, spacing: 2) {
                Text(name).font(.system(size: 12.5)).foregroundStyle(MoriStyle.quiet).padding(.bottom, 6)
                ForEach(items) { row($0) }
            }
        }
    }

    private func heading(_ name: String, action: @escaping () -> Void) -> some View {
        Button(name, action: action).buttonStyle(.plain).font(.system(size: 12.5)).foregroundStyle(MoriStyle.quiet)
    }

    private func open(_ item: Item) {
        switch item {
        case .file(let file): inspectingTaskId = nil; inspectingApprovalId = nil; store.inspectorPath = file.path
        case .side(let side): store.openSideChat(id: side.sessionId)
        case .work(let work):
            order.visit(item.id)
            store.inspectorPath = nil; store.inspectorMemory = nil; inspectingApprovalId = nil
            inspectingTaskId = work.id
        case .memory(let memory): inspectingTaskId = nil; inspectingApprovalId = nil; store.inspectorMemory = memory.id
        }
    }

    private func row(_ item: Item) -> some View {
        HStack(spacing: 0) {
            Button { open(item) } label: {
                HStack(alignment: .firstTextBaseline, spacing: 9) {
                    Image(systemName: item.icon).font(.system(size: 13, weight: .light)).frame(width: 17).foregroundStyle(MoriStyle.secondary)
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 5) {
                            Text(item.title).font(.system(size: 13)).lineLimit(1)
                            Spacer(minLength: 0)
                            if case .work(let work) = item {
                                let waitLabel = work.waitingDeviceStatusLabel(zh)
                                Text(waitLabel ?? workStatus(work.status, zh))
                                    .font(.system(size: 11))
                                    .foregroundStyle(waitLabel != nil ? Color.orange : (item.isActiveWork ? store.accent.textColor : MoriStyle.quiet))
                                    .lineLimit(1)
                            } else if case .side(let side) = item, !managing, side.distilledSummary != nil || store.sideMessagesBySession[side.id]?.last != nil || store.sideDraftTextBySession[side.id]?.isEmpty == false {
                                Text(LocalTimestampFormatter.timeOnly(from: item.date)).font(.system(size: 11)).foregroundStyle(MoriStyle.quiet)
                            }
                        }
                        if case .side(let side) = item {
                            let draft = store.sideDraftTextBySession[side.id] ?? ""
                            let excerpt = side.distilledSummary ?? store.sideMessagesBySession[side.id]?.last?.content ?? LocalTimestampFormatter.dialogueHeader(from: side.updatedAt, isZh: zh)
                            if draft.isEmpty {
                                Text(excerpt).font(.system(size: 11.5)).foregroundStyle(MoriStyle.quiet).lineLimit(1)
                            } else {
                                (Text(zh ? "草稿" : "Draft").foregroundColor(store.accent.textColor).fontWeight(.medium) + Text(" · " + draft).foregroundColor(MoriStyle.quiet))
                                    .font(.system(size: 11.5)).lineLimit(1)
                            }
                        }
                    }
                }.frame(maxWidth: .infinity, minHeight: item.rowHeight, alignment: .leading).padding(.horizontal, 4).padding(.vertical, 1).contentShape(Rectangle())
            }.buttonStyle(MoriRowStyle()).opacity(!item.isActiveWork && order.isHidden(item.stableObjectId) ? 0.45 : 1)
            if managing {
                let oid = item.stableObjectId
                let meta = item.registryMeta
                let pinned = order.isPinned(oid), hidden = order.isHidden(oid)
                MoriIconButton(symbol: pinned ? "pin.slash" : "pin", label: pinned ? (zh ? "取消固定" : "Unpin") : (zh ? "固定" : "Pin")) {
                    let nextPinned = order.togglePin(oid)
                    Task {
                        await store.updateRailPref(
                            objectId: oid.hasPrefix("obj_") ? oid : nil,
                            kind: meta.kind, stableKey: meta.stableKey, currentPath: meta.path, title: item.title,
                            pinned: nextPinned
                        )
                    }
                }
                if !pinned && !item.isActiveWork {
                    MoriIconButton(symbol: hidden ? "plus" : "minus", label: hidden ? (zh ? "恢复" : "Restore") : (zh ? "移出" : "Hide")) {
                        let nextHidden = order.toggleHidden(oid)
                        Task {
                            await store.updateRailPref(
                                objectId: oid.hasPrefix("obj_") ? oid : nil,
                                kind: meta.kind, stableKey: meta.stableKey, currentPath: meta.path, title: item.title,
                                hidden: nextHidden
                            )
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder private func fileFan(_ items: [Item]) -> some View {
        let activeKey = hoveredFile ?? focusedPaper
        if let focused = items.first(where: { $0.id == activeKey }) ?? items.first {
            VStack(spacing: 7) {
                HStack(spacing: -7) {
                    ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                        if case .file(let file) = item {
                            let active = activeKey == item.id
                            let angle = Double(index) - Double(items.count - 1) / 2
                            Button { open(item) } label: {
                                paper(file)
                                    .overlay(alignment: .topTrailing) {
                                        if index == 0 {
                                            Image(systemName: "paperclip").font(.system(size: 11)).foregroundStyle(store.accent.color)
                                                .rotationEffect(.degrees(-35)).offset(x: -6, y: -4)
                                        }
                                    }
                                    .rotationEffect(.degrees(active && !reduceMotion ? 0 : angle * 7))
                                    .offset(x: activeKey != nil && !reduceMotion ? angle * 3 : 0, y: active && !reduceMotion ? -8 : abs(angle) * 3)
                            }.buttonStyle(.plain).zIndex(active ? 10 : Double(items.count - index))
                                .focused($focusedPaper, equals: item.id)
                                .help(file.path).accessibilityLabel(file.basename)
                                .onHover { over in
                                    if over { hoveredFile = item.id }
                                    else if hoveredFile == item.id { hoveredFile = nil }
                                }
                        }
                    }
                }.frame(maxWidth: .infinity).frame(height: 88)
                Button { open(focused) } label: {
                    HStack(spacing: 5) {
                        Text(focused.title).font(.system(size: 12.5)).lineLimit(1).truncationMode(.middle)
                        Image(systemName: "arrow.up.right").font(.system(size: 10)).foregroundStyle(MoriStyle.quiet)
                    }
                }.buttonStyle(.plain)
            }.animation(reduceMotion ? nil : .easeOut(duration: activeKey == nil ? 0.285 : 0.345), value: activeKey)
        }
    }

    private func paper(_ file: WorkspaceFileItemDTO) -> some View {
        let ext = (file.basename as NSString).pathExtension
        return Group {
            if file.isImage {
                WorkspaceAsyncThumbnail(workspacePath: file.path, serverURL: store.serverURL, width: 57, height: 70, cornerRadius: 6)
            } else {
                VStack(alignment: .leading, spacing: 5) {
                    Text((file.basename as NSString).deletingPathExtension).font(.system(size: 10, weight: .semibold)).lineLimit(2)
                    MoriPaperText(store: store, file: file, ext: ext).id(file.updatedAt)
                }
                .padding(7).frame(width: 57, height: 70, alignment: .topLeading)
                .background(MoriStyle.elevated, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            }
        }
        .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(MoriStyle.line, lineWidth: 0.7))
        .shadow(color: .black.opacity(0.045), radius: 4, y: 3)
    }

    private func approvalDetail(_ item: ApprovalDTO) -> some View {
        let workItem = MoriWorkItem.approval(item)
        return VStack(alignment: .leading, spacing: 18) {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    Circle().fill(workItem.phase == .history ? MoriStyle.quiet : store.accent.color).frame(width: 5, height: 5)
                    Text(workItem.status(zh)).font(.system(size: 12)).foregroundStyle(MoriStyle.secondary)
                }
                Text(workItem.title).font(.system(size: 17, weight: .medium)).lineSpacing(4).textSelection(.enabled)
            }
            if item.reminderDraft != nil {
                MoriReminderCard(store: store, approval: item, inInspector: true)
                    .disabled(!store.connectionState.isConnected)
            } else {
                InlineApprovalCard(
                    store: store, approval: item, layer: store.approvalLayer(for: item.id), accent: store.accent, isZh: zh,
                    isBusy: store.busyApprovalIds.contains(item.id) || !store.connectionState.isConnected,
                    onSelectLayer: { store.setApprovalLayer($0, for: item.id, surface: "hub") },
                    onApprove: { Task { await store.resolveApproval(item, approve: true, continueInChat: false, surface: "hub") } },
                    onApproveAndContinue: { Task { await store.resolveApproval(item, approve: true, continueInChat: true, surface: "hub") } },
                    onReject: { Task { await store.resolveApproval(item, approve: false, continueInChat: false, surface: "hub") } },
                    onResolveUnknown: { outcome in Task { await store.resolveUnknownApproval(item, outcome: outcome) } },
                    inInspector: true,
                    onApproveSimilar: item.isAcpPermission ? { Task { await store.resolveApproval(item, approve: true, continueInChat: false, surface: "hub", allowSimilar: true) } } : nil
                )
            }
            Button(zh ? "在工作区打开" : "Open in Workspace") {
                inspectingApprovalId = nil
                navigate(.inbox)
            }.buttonStyle(.plain).font(.system(size: 12)).foregroundStyle(store.accent.textColor)
        }.frame(maxWidth: .infinity, alignment: .leading).padding(20)
    }

    private func memoryDetail(_ id: String) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            if let memory = store.memories.first(where: { $0.id == id }) {
                Button(zh ? "引用到主对话" : "Quote in chat") { store.isHubOpen = false; store.quotedText = memory.content }.buttonStyle(.plain).foregroundStyle(store.accent.textColor)
                Text(memory.content).font(.system(size: 14)).lineSpacing(6).textSelection(.enabled)
                Text(LocalTimestampFormatter.dialogueHeader(from: memory.createdAt, isZh: zh)).font(.caption).foregroundStyle(MoriStyle.quiet)
            } else { Text(zh ? "记录已不可用" : "No longer available") }
            Button(zh ? "打开记忆" : "Open memory") { navigate(.cognitive) }.buttonStyle(.plain).foregroundStyle(store.accent.textColor)
        }.frame(maxWidth: .infinity, alignment: .leading).padding(20)
    }
}

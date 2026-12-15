import SwiftUI

// Window-local references only. Never persist file contents, memory text or search results here.
struct MoriRecentOrder: Equatable {
    var pins: [MoriVisit] = []
    var hidden: Set<MoriVisit> = []
    var visits: [MoriVisit] = []

    mutating func visit(_ key: MoriVisit) {
        visits.removeAll { $0 == key }
        visits.insert(key, at: 0)
        visits = Array(visits.prefix(64))
    }

    mutating func togglePin(_ key: MoriVisit) {
        if pins.contains(key) { pins.removeAll { $0 == key } }
        else { hidden.remove(key); pins.insert(key, at: 0) }
    }
}

struct MoriRecents: View {
    @ObservedObject var store: CompanionStore
    @Binding var order: MoriRecentOrder
    let headerHeight: CGFloat
    let onClose: () -> Void
    let navigate: (HubSection?) -> Void
    @State private var files: [WorkspaceFileItemDTO] = []
    @State private var groups = Groups()

    private struct Groups {
        var pins: [Item] = []
        var files: [Item] = []
        var sides: [Item] = []
        var work: [Item] = []
        var memory: [Item] = []
        var empty: Bool { pins.isEmpty && files.isEmpty && sides.isEmpty && work.isEmpty && memory.isEmpty }
    }
    @State private var loadFailed = false
    @State private var refresh = 0
    @State private var managing = false
    private var memoryID: String? { store.inspectorMemory }
    private var hasDetail: Bool { memoryID != nil || store.inspectorPath != nil }
    @FocusState private var focusedPaper: MoriVisit?
    @State private var hoveredFile: MoriVisit?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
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
            case .side: return 43
            case .work: return 31
            default: return 27
            }
        }
        var icon: String {
            switch self {
            case .file(let file): return file.isImage ? "photo" : "doc.text"
            case .side: return "arrow.triangle.branch"
            case .work(let work):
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

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 6) {
                if hasDetail {
                    MoriIconButton(symbol: "chevron.left", label: zh ? "返回" : "Back") { store.inspectorMemory = nil; store.inspectorPath = nil }
                }
                Text(store.inspectorPath != nil ? (zh ? "文件" : "File") : memoryID != nil ? (zh ? "记忆" : "Memory") : (zh ? "最近使用" : "Recent"))
                    .font(.system(size: 13.5, weight: .medium))
                Spacer(minLength: 0)
                if hasDetail {
                    let ids: [String] = store.inspectorPath != nil ? files.map(\.path) : store.memories.map(\.id)
                    if let current = store.inspectorPath ?? memoryID, let i = ids.firstIndex(of: current), ids.count > 1 {
                        ForEach([-1, 1], id: \.self) { offset in
                            MoriIconButton(symbol: offset < 0 ? "chevron.up" : "chevron.down", label: offset < 0 ? (zh ? "上一个" : "Previous") : (zh ? "下一个" : "Next")) {
                                let id = ids[(i + offset + ids.count) % ids.count]
                                if memoryID != nil { store.inspectorMemory = id } else { store.inspectorPath = id }
                            }
                        }
                    }
                } else {
                    Button(managing ? (zh ? "完成" : "Done") : (zh ? "管理" : "Manage")) { managing.toggle() }
                        .buttonStyle(.plain).font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
                }
                MoriIconButton(symbol: "xmark", label: zh ? "收起右栏" : "Close inspector", action: onClose)
            }.padding(.leading, 20).padding(.trailing, 14).frame(height: headerHeight)
            ScrollView {
                if let path = store.inspectorPath {
                    MoriFileInspector(store: store, path: path) { navigate(.files) }.id(path)
                } else if let memoryID {
                    memoryDetail(memoryID)
                } else {
                    listing.padding(.horizontal, 20).padding(.top, 13).padding(.bottom, 24)
                }
            }
        }
        .onChange(of: store.memories, initial: true) { updateGroups() }
        .onChange(of: store.sideChats) { updateGroups() }
        .onChange(of: store.workSessions) { updateGroups() }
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

    private var fileRequest: String {
        let ready = store.connectionState.isConnected && !store.isImportingFile && !store.isSendingMain
        return ready ? "\(store.serverURL)|\(refresh)" : ""
    }

    // Rebuild only for object or ordering changes, never for each streamed token.
    private func updateGroups() {
        let rank = Dictionary(uniqueKeysWithValues: order.visits.enumerated().map { ($1, $0) })
        let pins = Set(order.pins)
        var pinned: [MoriVisit: Item] = [:]
        func recent(_ items: [Item], limit: Int) -> [Item] {
            var seen: Set<MoriVisit> = []
            let visible = items.filter {
                guard seen.insert($0.id).inserted else { return false }
                if pins.contains($0.id) { pinned[$0.id] = $0; return false }
                return managing || !order.hidden.contains($0.id)
            }
            let sorted = visible.sorted { a, b in
                let lhs = rank[a.id] ?? .max, rhs = rank[b.id] ?? .max
                return lhs == rhs ? a.date > b.date : lhs < rhs
            }
            return managing ? sorted : Array(sorted.prefix(limit))
        }
        var next = Groups()
        next.files = recent(files.map(Item.file), limit: 4)
        next.sides = recent(store.sideChats.map(Item.side), limit: 3)
        next.work = recent(store.workSessions.map(Item.work), limit: 4)
        next.memory = recent(store.memories.map(Item.memory), limit: 2)
        next.pins = order.pins.compactMap { pinned[$0] }
        groups = next
    }

    private var listing: some View {
        let pending = store.pendingApprovalsCount
        return LazyVStack(alignment: .leading, spacing: 23) {
            if managing {
                Text(zh ? "固定或移出本窗口的最近使用，不会删除原内容。" : "Pin or hide items in this window. Originals are not deleted.")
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
                Button(zh ? "文件加载失败 · 重试" : "Retry loading files") { refresh += 1 }.buttonStyle(.plain).foregroundStyle(store.accent.color)
            }
            let chats = groups.sides
            if !chats.isEmpty {
                VStack(alignment: .leading, spacing: 5) {
                    heading(zh ? "旁聊" : "Side chats") { store.openSideChat() }
                    ForEach(chats) { row($0) }
                }
            }
            let work = groups.work
            if !work.isEmpty || pending > 0 {
                VStack(alignment: .leading, spacing: 2) {
                    heading(zh ? "任务" : "Tasks") { navigate(.inbox) }.padding(.bottom, 5)
                    if pending > 0 {
                        Button { navigate(.inbox) } label: {
                            HStack(spacing: 9) {
                                Image(systemName: "circle.dashed").frame(width: 17).foregroundStyle(store.accent.color)
                                Text(zh ? "\(pending) 项待确认" : "\(pending) pending")
                            }.font(.system(size: 13)).frame(height: 33)
                        }.buttonStyle(.plain)
                    }
                    ForEach(work) { row($0) }
                }
            }
            group(zh ? "记忆" : "Memory", groups.memory)
            if !managing && pending == 0 && groups.empty {
                VStack(alignment: .leading, spacing: 9) {
                    Text(zh ? "暂无最近使用" : "Nothing recent yet").font(.system(size: 13)).foregroundStyle(MoriStyle.quiet)
                    if store.connectionState.isConnected {
                        Button(zh ? "浏览文件" : "Browse files") { navigate(.files) }.buttonStyle(.plain).foregroundStyle(store.accent.color)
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
        case .file(let file): store.inspectorPath = file.path
        case .side(let side): store.openSideChat(id: side.sessionId)
        case .work(let work): order.visit(item.id); store.inspectorTask = work
        case .memory(let memory): store.inspectorMemory = memory.id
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
                                Text(workStatus(work.status, zh)).font(.system(size: 11)).foregroundStyle(MoriStyle.quiet).lineLimit(1)
                            } else if case .side(let side) = item, !managing, side.distilledSummary != nil || store.sideMessagesBySession[side.id]?.last != nil || store.sideDraftTextBySession[side.id]?.isEmpty == false {
                                Text(LocalTimestampFormatter.timeOnly(from: item.date)).font(.system(size: 11)).foregroundStyle(MoriStyle.quiet)
                            }
                        }
                        if case .side(let side) = item {
                            let draft = store.sideDraftTextBySession[side.id] ?? ""
                            let excerpt = side.distilledSummary ?? store.sideMessagesBySession[side.id]?.last?.content ?? LocalTimestampFormatter.dialogueHeader(from: side.updatedAt, isZh: zh)
                            Text(draft.isEmpty ? excerpt : (zh ? "草稿 · " : "Draft · ") + draft)
                                .font(.system(size: 11.5)).foregroundStyle(MoriStyle.quiet).lineLimit(1)
                        }
                    }
                }.frame(maxWidth: .infinity, minHeight: item.rowHeight, alignment: .leading).padding(.vertical, 1).contentShape(Rectangle())
            }.buttonStyle(MoriRowStyle()).opacity(order.hidden.contains(item.id) ? 0.45 : 1)
            if managing {
                let pinned = order.pins.contains(item.id), hidden = order.hidden.contains(item.id)
                MoriIconButton(symbol: pinned ? "pin.slash" : "pin", label: pinned ? (zh ? "取消固定" : "Unpin") : (zh ? "固定" : "Pin")) { order.togglePin(item.id) }
                if !pinned {
                    MoriIconButton(symbol: hidden ? "plus" : "minus", label: hidden ? (zh ? "恢复" : "Restore") : (zh ? "移出" : "Hide")) {
                        if hidden { order.hidden.remove(item.id) } else { order.hidden.insert(item.id) }
                    }
                }
            }
        }
    }

    @ViewBuilder private func fileFan(_ items: [Item]) -> some View {
        if let focused = items.first(where: { $0.id == (hoveredFile ?? focusedPaper) }) ?? items.first {
            VStack(spacing: 7) {
                HStack(spacing: -7) {
                    ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                        if case .file(let file) = item {
                            let active = (hoveredFile ?? focusedPaper) == item.id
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
                                    .offset(x: hoveredFile != nil && !reduceMotion ? angle * 3 : 0, y: active && !reduceMotion ? -8 : abs(angle) * 3)
                            }.buttonStyle(.plain).zIndex(active ? 10 : Double(index))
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
            }.animation(reduceMotion ? nil : .easeOut(duration: hoveredFile == nil ? 0.285 : 0.345), value: hoveredFile)
        }
    }

    private func paper(_ file: WorkspaceFileItemDTO) -> some View {
        let ext = (file.basename as NSString).pathExtension
        return VStack(alignment: .leading, spacing: 5) {
            if file.isImage {
                WorkspaceAsyncThumbnail(workspacePath: file.path, serverURL: store.serverURL, width: 43, height: 54, cornerRadius: 3)
            } else {
                Text((file.basename as NSString).deletingPathExtension).font(.system(size: 10, weight: .semibold)).lineLimit(2)
                MoriPaperText(store: store, file: file, ext: ext).id(file.updatedAt)
            }
        }.padding(7).frame(width: 57, height: 70, alignment: .topLeading)
            .background(MoriStyle.canvas, in: RoundedRectangle(cornerRadius: 6))
            .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(MoriStyle.line, lineWidth: 0.7))
            .shadow(color: .black.opacity(0.045), radius: 4, y: 3)
    }

    private func memoryDetail(_ id: String) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            if let memory = store.memories.first(where: { $0.id == id }) {
                Button(zh ? "引用到主对话" : "Quote in chat") { store.isHubOpen = false; store.quotedText = memory.content }.buttonStyle(.plain).foregroundStyle(store.accent.color)
                Text(memory.content).font(.system(size: 14)).lineSpacing(6).textSelection(.enabled)
                Text(LocalTimestampFormatter.dialogueHeader(from: memory.createdAt, isZh: zh)).font(.caption).foregroundStyle(MoriStyle.quiet)
            } else { Text(zh ? "记录已不可用" : "No longer available") }
            Button(zh ? "打开记忆" : "Open memory") { navigate(.cognitive) }.buttonStyle(.plain).foregroundStyle(store.accent.color)
        }.frame(maxWidth: .infinity, alignment: .leading).padding(20)
    }
}

private struct MoriPaperText: View {
    let store: CompanionStore
    let file: WorkspaceFileItemDTO
    let ext: String
    @State private var snippet = ""
    var body: some View {
        Group {
            if snippet.isEmpty {
                Spacer(minLength: 0)
                Text(ext.isEmpty ? "FILE" : ext.uppercased()).font(.system(size: 8, weight: .medium)).foregroundStyle(MoriStyle.secondary).lineLimit(1)
                Text(ByteFormatHelper.format(file.sizeBytes)).font(.system(size: 7)).foregroundStyle(MoriStyle.quiet).lineLimit(1)
            } else {
                Text(snippet).font(.system(size: 5.5)).lineSpacing(1.5).lineLimit(5).foregroundStyle(MoriStyle.quiet)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading).accessibilityHidden(true)
            }
        }
        .task(id: file.path) {
            guard file.isText, file.sizeBytes < 64000 else { return }
            let detail = try? await store.api.getWorkspaceFile(baseURL: store.serverURL, path: file.path)
            guard !Task.isCancelled, let body = detail?.content else { return }
            snippet = MessageDTO.previewText(body, filename: file.basename) ?? ""
        }
    }
}

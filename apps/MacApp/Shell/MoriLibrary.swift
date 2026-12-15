import SwiftUI

enum MoriProfile: String, CaseIterable, Identifiable {
    case user = "USER.md", soul = "SOUL.md", style = "STYLE.md", rules = "AGENTS.md"
    var id: String { rawValue }
    func title(_ zh: Bool) -> String {
        switch self {
        case .user: return zh ? "关于你" : "About you"
        case .soul: return zh ? "关于 Mori" : "About Mori"
        case .style: return zh ? "表达习惯" : "Expression"
        case .rules: return zh ? "协作原则" : "Collaboration"
        }
    }
}

struct MoriLibraryState {
    var profile: MoriProfile? = .user
    var category = 0
    var folder = ""
    var sort = 0
    var grid = false
    var searching = false
    var query = ""
    var selection: String?
    var expanded = false
    var editing = false
    var draftDirty = false
    var confirmDiscard = false
    var showingChanges = false
    var multiple = false
    var checked: Set<String> = []

    mutating func clearSelection() {
        selection = nil; expanded = false; editing = false; draftDirty = false; confirmDiscard = false
        showingChanges = false; multiple = false; checked.removeAll()
    }
    mutating func closeSearch() {
        query = ""; searching = false
    }
    mutating func requestExitEdit() {
        if draftDirty { confirmDiscard = true }
        else { editing = false }
    }
    mutating func back() -> Bool {
        if showingChanges { showingChanges = false }
        else if editing { requestExitEdit() }
        else if expanded { expanded = false }
        else if multiple { multiple = false; checked.removeAll() }
        else if !query.isEmpty { query = "" }
        else if searching { closeSearch() }
        else if !folder.isEmpty { folder = (folder as NSString).deletingLastPathComponent }
        else { return false }
        return true
    }
}

private extension WorkspaceFileItemDTO {
    var suffix: String { (basename as NSString).pathExtension.lowercased() }
    var category: Int {
        if isImage { return 3 }
        if ["md", "markdown", "mdx"].contains(suffix) { return 2 }
        if isText && !["", "txt", "rtf", "csv", "tsv", "log"].contains(suffix) { return 4 }
        return 1
    }
    var symbol: String { ["doc", "doc.text", "list.bullet", "photo", "chevron.left.forwardslash.chevron.right"][category] }
}

struct MoriShelf {
    let files: Bool
    let profile: MoriProfile?
    var items: [WorkspaceFileItemDTO] = []
    var folders: [String] = []
    var memories: [MemoryDTO] = []
    var mixed = false
    let ids: [String]
    let selected: String?
    var current: Int? { selected.flatMap { ids.firstIndex(of: $0) } }
    var file: WorkspaceFileItemDTO? { items.first { $0.path == selected } }
    var memory: MemoryDTO? { memories.first { $0.id == selected } }

    @MainActor init(store: CompanionStore, state: MoriLibraryState, files: Bool) {
        self.files = files
        profile = files ? nil : state.profile
        let q = state.query.trimmingCharacters(in: .whitespacesAndNewlines)
        if files {
            let prefix = state.folder.isEmpty ? "" : state.folder + "/"
            let group = q.isEmpty && state.category == 0
            mixed = group && !state.grid && state.sort == 0
            var dirs: Set<String> = []
            for f in store.workspaceFiles where f.path.hasPrefix(prefix) {
                if group, let slash = f.path.dropFirst(prefix.count).firstIndex(of: "/") {
                    dirs.insert(String(f.path[..<slash])); continue
                }
                guard state.category == 0 || state.category == f.category,
                      q.isEmpty || f.path.localizedCaseInsensitiveContains(q) else { continue }
                items.append(f)
            }
            folders = dirs.sorted { $0.localizedStandardCompare($1) == .orderedAscending }
            items.sort { a, b in
                switch state.sort {
                case 0 where a.updatedAt != b.updatedAt: return a.updatedAt > b.updatedAt
                case 1 where a.updatedAt != b.updatedAt: return a.updatedAt < b.updatedAt
                case 3 where a.suffix != b.suffix: return a.suffix < b.suffix
                default: return a.path.localizedStandardCompare(b.path) == .orderedAscending
                }
            }
            ids = items.map(\.path)
        } else {
            memories = store.memories.filter { q.isEmpty || $0.content.localizedCaseInsensitiveContains(q) || $0.kind?.localizedCaseInsensitiveContains(q) == true }
                .sorted { ($0.createdAt ?? "") > ($1.createdAt ?? "") }
            ids = memories.map(\.id)
        }
        if let id = state.selection, state.expanded || ids.contains(id) { selected = id } else { selected = ids.first }
    }
}

struct MoriLibraryTools: View {
    @ObservedObject var store: CompanionStore
    @Binding var state: MoriLibraryState
    let files: Bool
    private var zh: Bool { store.language == .zh }
    var body: some View {
        if !state.expanded && !state.editing && !state.showingChanges {
            if files || state.profile == nil {
                MoriIconButton(symbol: "magnifyingglass", label: files ? (zh ? "搜索文件" : "Search files") : (zh ? "搜索记忆" : "Search memory")) {
                    if state.searching { state.closeSearch() } else { state.searching = true }
                }
            }
            if !files {
                MoriIconButton(symbol: "clock.arrow.circlepath", label: zh ? "记忆变化" : "Memory changes") {
                    state.showingChanges = true
                }
            }
            if files {
                MoriIconButton(symbol: state.grid ? "list.bullet" : "square.grid.2x2", label: zh ? "切换视图" : "Toggle grid") { state.grid.toggle() }
                MoriIconButton(symbol: state.multiple ? "checkmark.square.fill" : "checkmark.square", label: zh ? "多选文件" : "Select files") {
                    state.multiple.toggle(); state.checked.removeAll()
                }
                let sorts = zh ? ["最近修改", "最早修改", "名称排序", "文件类型"] : ["Newest", "Oldest", "Name", "File type"]
                MoriMenuButton(items: sorts.indices.map { i in
                    MoriMenuItem(title: sorts[i], checked: state.sort == i) { state.sort = i }
                } + [MoriMenuItem(title: zh ? "刷新" : "Refresh", icon: "arrow.clockwise", startsGroup: true) {
                    Task { await store.refreshWorkspaceFiles() }
                }], trailing: true) { _ in
                    Image(systemName: "arrow.up.arrow.down").font(.system(size: 15, weight: .light))
                        .foregroundStyle(MoriStyle.secondary).frame(width: 30, height: 30).contentShape(Rectangle())
                }.help(zh ? "排序与刷新" : "Sort and refresh")
            }
        }
    }
}

struct MoriLibrary: View {
    @ObservedObject var store: CompanionStore
    @Binding var state: MoriLibraryState
    let shelf: MoriShelf
    let inset: CGFloat
    let reveal: () -> Void
    @Environment(\.recordMoriVisit) private var visit
    @FocusState private var focused: Bool
    private var zh: Bool { store.language == .zh }
    private var titles: [String] {
        if shelf.files { return zh ? ["全部", "文稿", "笔记", "图片", "代码"] : ["All", "Documents", "Notes", "Images", "Code"] }
        return MoriProfile.allCases.map { $0.title(zh) } + [zh ? "长期记忆" : "Long-term"]
    }
    private var tab: Int {
        if shelf.files { return state.category }
        guard let profile = shelf.profile else { return MoriProfile.allCases.count }
        return MoriProfile.allCases.firstIndex(of: profile) ?? 0
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                if state.showingChanges {
                    MoriIconButton(symbol: "chevron.left", label: zh ? "返回记忆" : "Back") { state.showingChanges = false }
                    Text(zh ? "记忆变化" : "Memory changes").foregroundStyle(MoriStyle.secondary)
                } else if state.editing {
                    MoriIconButton(symbol: "chevron.left", label: zh ? "返回阅读" : "Back") { state.requestExitEdit() }
                    Text(editingHeaderTitle).foregroundStyle(MoriStyle.secondary)
                } else if state.expanded {
                    MoriIconButton(symbol: "chevron.left", label: zh ? "返回列表" : "Back to list") { state.expanded = false }
                    Text(shelf.files ? (zh ? "文件列表" : "Files") : (zh ? "长期记忆" : "Long-term")).foregroundStyle(MoriStyle.secondary)
                } else if state.searching { search }
                else { tabs }
                Spacer(minLength: 0)
                if !state.editing && !state.showingChanges {
                    if let profile = shelf.profile {
                        MoriIconButton(symbol: "square.and.pencil", label: zh ? "编辑档案" : "Edit profile") {
                            state.editing = true
                        }.disabled(store.identityDocs.first(where: { $0.id == profile.id }) == nil)
                    } else if state.expanded, let file = shelf.file, file.isText {
                        MoriIconButton(symbol: "square.and.pencil", label: zh ? "编辑文件" : "Edit file") {
                            state.editing = true
                        }
                    } else if state.expanded, shelf.memory != nil {
                        MoriIconButton(symbol: "square.and.pencil", label: zh ? "纠正记忆" : "Correct memory") {
                            state.editing = true
                        }
                    } else if shelf.files && store.isLoadingWorkspaceFiles {
                        ProgressView().controlSize(.mini)
                    }
                }
            }.font(.system(size: 13)).frame(height: 52).padding(.horizontal, inset)

            if state.showingChanges {
                MoriMemoryChangesView(store: store).padding(.horizontal, inset)
            } else if let profile = shelf.profile {
                if state.editing {
                    MoriInlineEditor(store: store, target: .profile(profile), state: $state).id("edit-profile-\(profile.id)")
                        .padding(.horizontal, inset)
                } else {
                    MoriProfilePage(store: store, profile: profile).id(profile).padding(.horizontal, inset)
                }
            } else {
                listing.opacity(state.expanded ? 0 : 1).disabled(state.expanded).accessibilityHidden(state.expanded)
                    .overlay {
                        if state.expanded {
                            if state.editing, let file = shelf.file, file.isText {
                                MoriInlineEditor(store: store, target: .file(file), state: $state).id("edit-file-\(file.path)")
                                    .padding(.horizontal, inset)
                            } else if state.editing, let memory = shelf.memory {
                                MoriInlineEditor(store: store, target: .memory(memory), state: $state).id("edit-memory-\(memory.id)")
                                    .padding(.horizontal, inset)
                            } else {
                                MoriReader(store: store, shelf: shelf, compact: false, onEdit: { state.editing = true })
                                    .id(shelf.selected).padding(.horizontal, inset)
                            }
                        }
                    }
                if state.multiple { multiBar }
            }
        }
        .task(id: shelf.files) { if shelf.files { await store.refreshWorkspaceFiles() } }
        .onChange(of: shelf.ids) { _, ids in
            state.checked.formIntersection(ids)
            if let id = state.selection, state.expanded && !ids.contains(id) {
                state.expanded = false; state.editing = false; state.draftDirty = false
            }
        }
    }

    private var editingHeaderTitle: String {
        if let profile = shelf.profile { return (zh ? "编辑 · " : "Edit · ") + profile.title(zh) }
        if let file = shelf.file { return (zh ? "编辑 · " : "Edit · ") + file.basename }
        return zh ? "纠正记忆" : "Correct memory"
    }

    private var tabs: some View {
        MoriTabs(titles: titles, index: tab, accent: store.accent.color) { i in
            state.clearSelection(); state.folder = ""
            if shelf.files { state.category = i }
            else {
                let profiles = MoriProfile.allCases
                state.profile = i < profiles.count ? profiles[i] : nil
            }
        }
    }

    private var search: some View {
        Group {
            Image(systemName: "magnifyingglass").font(.system(size: 13.5, weight: .light)).foregroundStyle(store.accent.color)
            TextField(shelf.files ? (zh ? "搜索文件名或路径" : "Search filenames and paths") : (zh ? "搜索记忆" : "Search memory"), text: $state.query)
                .textFieldStyle(.plain).focused($focused).onAppear { focused = true }
                .onSubmit { if let id = shelf.selected { choose(id) } }
                .onKeyPress(keys: [.upArrow, .downArrow]) { key in
                    guard let i = shelf.current else { return .ignored }
                    state.selection = shelf.ids[min(shelf.ids.count - 1, max(0, i + (key.key == .upArrow ? -1 : 1)))]
                    return .handled
                }
                .onExitCommand { _ = state.back() }
            if !state.query.isEmpty {
                MoriIconButton(symbol: "xmark", label: zh ? "清空" : "Clear") { state.query = ""; focused = true }
            }
            Button(zh ? "取消" : "Cancel") { state.closeSearch() }.buttonStyle(.plain).foregroundStyle(MoriStyle.secondary)
        }
    }

    private var listing: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 17) {
                    Color.clear.frame(height: 0).id("lib-top")
                    if !state.folder.isEmpty {
                        Button { state.folder = (state.folder as NSString).deletingLastPathComponent; state.clearSelection() } label: {
                            Label(state.folder, systemImage: "chevron.left").lineLimit(1).truncationMode(.head)
                        }.buttonStyle(.plain).foregroundStyle(MoriStyle.secondary)
                    }
                    if shelf.items.isEmpty && shelf.folders.isEmpty && shelf.memories.isEmpty {
                        if !store.isLoadingWorkspaceFiles {
                            Text(!state.query.isEmpty ? (zh ? "没有匹配的结果" : "No results") : shelf.files ? (zh ? "这里还没有文件" : "No files here") : (zh ? "还没有长期记忆" : "No memories yet"))
                                .foregroundStyle(MoriStyle.quiet).frame(maxWidth: .infinity).padding(.top, 90)
                        }
                    } else if shelf.files { fileGroups }
                    else { memoryGroup }
                }.padding(.horizontal, inset).padding(.top, 12).padding(.bottom, 30)
            }
            .onChange(of: "\(tab)/\(state.folder)/\(state.query)") { _, _ in proxy.scrollTo("lib-top", anchor: .top) }
            .onChange(of: shelf.selected) { _, id in if let id { proxy.scrollTo(id) } }
        }
    }

    @ViewBuilder private var fileGroups: some View {
        let count = shelf.mixed ? min(3, shelf.items.count) : 0
        if count > 0 { group(zh ? "最近修改" : "Recently modified", Array(shelf.items.prefix(count)), grid: true) }
        if shelf.items.count > count {
            let heading = count > 0 ? (zh ? "其他文件" : "Other files") : (zh ? "文件" : "Files")
            group(state.query.isEmpty ? heading : (zh ? "搜索结果" : "Results"), Array(shelf.items.dropFirst(count)), grid: state.grid)
        }
        if !shelf.folders.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                caption(zh ? "文件夹" : "Folders")
                ForEach(shelf.folders, id: \.self) { path in
                    Button { state.folder = path; state.clearSelection() } label: {
                        HStack(spacing: 14) {
                            Image(systemName: "folder").foregroundStyle(MoriStyle.secondary).frame(width: 20)
                            Text((path as NSString).lastPathComponent).lineLimit(1)
                            Spacer(); Image(systemName: "chevron.right").font(.caption).foregroundStyle(MoriStyle.quiet)
                        }.padding(.horizontal, 10).frame(height: 40).contentShape(Rectangle())
                    }.buttonStyle(MoriRowStyle()).disabled(state.multiple)
                }
            }
        }
    }

    private func caption(_ title: String) -> some View {
        Text(title).font(.system(size: 12, weight: .medium)).foregroundStyle(MoriStyle.quiet).frame(height: 24)
    }
    private func group(_ title: String, _ files: [WorkspaceFileItemDTO], grid: Bool) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            caption(title)
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: grid ? 3 : 1), spacing: grid ? 10 : 1) {
                ForEach(files) { file in
                    let active = state.multiple ? state.checked.contains(file.path) : shelf.selected == file.path
                    Button { choose(file.path) } label: {
                        MoriLibraryFile(store: store, file: file, grid: grid, selected: active, multiple: state.multiple)
                            .id(file.updatedAt)
                    }.buttonStyle(MoriRowStyle(selected: active && !grid)).id(file.path).help(file.path)
                }
            }
        }
    }
    private var memoryGroup: some View {
        LazyVStack(alignment: .leading, spacing: 5) {
            caption(zh ? "最近整理" : "Recently added")
            ForEach(shelf.memories) { memory in
                let active = shelf.selected == memory.id
                Button { choose(memory.id) } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 13) {
                        Image(systemName: "text.alignleft").foregroundStyle(active ? store.accent.color : MoriStyle.quiet)
                        Text(memory.content).lineLimit(2).lineSpacing(4).multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
                        Text(LocalTimestampFormatter.dialogueHeader(from: memory.createdAt, isZh: zh)).font(.caption).foregroundStyle(MoriStyle.quiet)
                    }.padding(12).contentShape(Rectangle())
                }.buttonStyle(MoriRowStyle(selected: active)).id(memory.id)
            }
        }
    }
    private func choose(_ id: String) {
        if state.multiple {
            if !state.checked.insert(id).inserted { state.checked.remove(id) }
        } else {
            state.selection = id
            visit(shelf.files ? .file(id) : .memory(id)); reveal()
        }
    }
    private var multiBar: some View {
        HStack(spacing: 18) {
            Text(zh ? "已选 \(state.checked.count) 项" : "\(state.checked.count) selected").foregroundStyle(MoriStyle.quiet)
            Spacer()
            Button(zh ? "复制路径" : "Copy paths") { NativeClipboard.copy(state.checked.sorted().joined(separator: "\n")) }.disabled(state.checked.isEmpty)
            Button(zh ? "引用到主对话" : "Quote in chat") {
                store.quotedText = state.checked.sorted().joined(separator: "\n"); store.isHubOpen = false
            }.disabled(state.checked.isEmpty)
            Button(zh ? "完成" : "Done") { state.multiple = false; state.checked.removeAll() }
        }.buttonStyle(.plain).font(.system(size: 12)).padding(.horizontal, inset).frame(height: 58)
    }
}

private struct MoriLibraryFile: View {
    let store: CompanionStore
    let file: WorkspaceFileItemDTO
    let grid: Bool
    let selected: Bool
    let multiple: Bool
    @State private var snippet = ""
    @State private var image: Image?
    private var date: String { LocalTimestampFormatter.dialogueHeader(from: file.updatedAt, isZh: store.language == .zh) }
    private var tint: Color { selected ? store.accent.color : MoriStyle.secondary }
    var body: some View {
        Group {
            if grid {
                VStack(alignment: .leading, spacing: 7) {
                    thumbnail
                        .frame(maxWidth: .infinity)
                        .frame(height: 102)
                        .background(MoriStyle.surface)
                        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                    HStack(spacing: 6) {
                        if multiple { check }
                        filename.foregroundStyle(selected ? store.accent.textColor : MoriStyle.ink)
                    }.padding(.horizontal, 2)
                    Text(date).font(.caption).foregroundStyle(MoriStyle.quiet).lineLimit(1).padding(.horizontal, 2)
                }
            } else {
                HStack(spacing: 14) {
                    if multiple { check } else { Image(systemName: file.symbol).font(.system(size: 14, weight: .light)).foregroundStyle(tint).frame(width: 20) }
                    VStack(alignment: .leading, spacing: 4) {
                        filename
                        Text(file.path == file.basename ? ByteFormatHelper.format(file.sizeBytes) : file.path)
                            .lineLimit(1).truncationMode(.middle).font(.caption).foregroundStyle(MoriStyle.quiet)
                    }
                    Spacer(minLength: 0)
                    Text(date).font(.caption).foregroundStyle(MoriStyle.quiet).lineLimit(1)
                }.padding(.horizontal, 10).frame(height: 53)
            }
        }.contentShape(Rectangle())
    }
    private var filename: some View { Text(file.basename).lineLimit(1).truncationMode(.middle).font(.system(size: 13, weight: .medium)) }
    private var check: some View { Image(systemName: selected ? "checkmark.circle.fill" : "circle").foregroundStyle(tint) }
    private var thumbnail: some View {
        ZStack {
            if let image {
                image.resizable().scaledToFill().frame(maxWidth: .infinity, maxHeight: .infinity).clipped()
            } else if !snippet.isEmpty {
                VStack(alignment: .leading, spacing: 5) {
                    Text((file.basename as NSString).deletingPathExtension).font(.system(size: 9.5, weight: .semibold)).lineLimit(1)
                    Text(snippet).font(.system(size: 7.5, design: file.category == 4 ? .monospaced : .default)).lineSpacing(2)
                        .lineLimit(5).foregroundStyle(MoriStyle.secondary).multilineTextAlignment(.leading)
                }.padding(10).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            } else {
                Image(systemName: file.symbol).font(.system(size: 26, weight: .thin)).foregroundStyle(tint)
            }
        }.accessibilityHidden(true).task(id: file.path) {
            let server = store.serverURL
            if file.isImage, file.sizeBytes <= 8_000_000, let data = try? await store.api.downloadWorkspaceFile(baseURL: server, path: file.path), !Task.isCancelled {
                image = NativeImageCodec.makeSwiftUIImage(from: data)
            } else if file.isText, file.sizeBytes < 64000, let text = try? await store.api.getWorkspaceFile(baseURL: server, path: file.path).content, !Task.isCancelled {
                snippet = MessageDTO.previewText(text, filename: file.basename) ?? ""
            }
        }
    }
}

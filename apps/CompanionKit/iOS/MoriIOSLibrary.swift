#if os(iOS)
import SwiftUI

// MARK: - iPhone 05 Files Page (文件)

private struct MoriIOSFolderEntry: Identifiable, Equatable {
    let path: String
    let count: Int
    let allImages: Bool
    var id: String { path }
}

@MainActor
private final class MoriIOSFilesIndexCache {
    private var lastSourceFiles: [WorkspaceFileItemDTO] = []
    private var hasComputedSource = false
    private var sortedFiles: [WorkspaceFileItemDTO] = []
    private var cachedTopFolders: [MoriIOSFolderEntry] = []
    private var sourceVersion = 0

    private var lastFilteredVersion = -1
    private var lastTab = -1
    private var lastQuery = ""
    private var cachedFilteredFiles: [WorkspaceFileItemDTO] = []

    private func sameBuffer(_ a: [WorkspaceFileItemDTO], _ b: [WorkspaceFileItemDTO]) -> Bool {
        guard a.count == b.count else { return false }
        if a.isEmpty { return true }
        let addrA = a.withUnsafeBufferPointer(\.baseAddress)
        let addrB = b.withUnsafeBufferPointer(\.baseAddress)
        return addrA != nil && addrA == addrB
    }

    func resolve(
        files: [WorkspaceFileItemDTO],
        tab: Int,
        query: String
    ) -> (items: [WorkspaceFileItemDTO], folders: [MoriIOSFolderEntry]) {
        if !hasComputedSource || (!sameBuffer(files, lastSourceFiles) && files != lastSourceFiles) {
            lastSourceFiles = files
            hasComputedSource = true
            sourceVersion &+= 1
            sortedFiles = files.sorted { a, b in
                if a.updatedAt != b.updatedAt { return a.updatedAt > b.updatedAt }
                return a.path.localizedStandardCompare(b.path) == .orderedAscending
            }
            var counts: [String: (count: Int, allImages: Bool)] = [:]
            for file in files {
                guard let slash = file.path.firstIndex(of: "/") else { continue }
                let dir = String(file.path[..<slash])
                if let existing = counts[dir] {
                    counts[dir] = (existing.count + 1, existing.allImages && file.isImage)
                } else {
                    counts[dir] = (1, file.isImage)
                }
            }
            cachedTopFolders = counts.keys
                .sorted { $0.localizedStandardCompare($1) == .orderedAscending }
                .map { key in
                    let info = counts[key] ?? (0, false)
                    return MoriIOSFolderEntry(path: key, count: info.count, allImages: info.allImages)
                }
        } else if !sameBuffer(files, lastSourceFiles) {
            lastSourceFiles = files
        }

        let folders = (query.isEmpty && tab == 0) ? cachedTopFolders : []

        if lastFilteredVersion != sourceVersion || lastTab != tab || lastQuery != query {
            lastFilteredVersion = sourceVersion
            lastTab = tab
            lastQuery = query
            if !query.isEmpty {
                cachedFilteredFiles = sortedFiles.filter {
                    (tab == 0 || $0.category == tab)
                    && ($0.path.localizedCaseInsensitiveContains(query) || $0.basename.localizedCaseInsensitiveContains(query))
                }
            } else if tab != 0 {
                cachedFilteredFiles = sortedFiles.filter { $0.category == tab }
            } else {
                // On 「全部」 without search, prefer top-level files alongside folders; if all files live inside folders,
                // surface the 2 most recently modified files so the Recent visual tiles remain meaningful.
                let rootOnly = sortedFiles.filter { !$0.path.contains("/") }
                cachedFilteredFiles = rootOnly.isEmpty ? Array(sortedFiles.prefix(2)) : rootOnly
            }
        }

        return (cachedFilteredFiles, folders)
    }
}

struct MoriIOSFilesView: View {
    @ObservedObject var store: CompanionStore
    @ObservedObject var router: MoriIOSRouter

    @Environment(\.recordMoriVisit) private var recordVisit
    @State private var isSearching = false
    @State private var fileQuery = ""
    @State private var indexCache = MoriIOSFilesIndexCache()
    @FocusState private var searchFocused: Bool

    private var zh: Bool { store.language == .zh }

    private var tabTitles: [String] {
        zh ? ["全部", "文稿", "笔记", "图片", "代码"] : ["All", "Docs", "Notes", "Photos", "Code"]
    }

    private var cleanQuery: String {
        fileQuery.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        GeometryReader { geo in
            let gutter = MoriIOSMetrics.gutter(for: geo.size.width)
            let narrow = MoriIOSMetrics.isNarrow(geo.size.width)
            let veryNarrow = MoriIOSMetrics.isVeryNarrow(geo.size.width)
            let isZh = zh
            let resolved = indexCache.resolve(files: store.workspaceFiles, tab: router.filesTab, query: cleanQuery)
            let items = resolved.items
            let folders = resolved.folders

            VStack(spacing: 0) {
                MoriIOSJumpTabs(
                    titles: tabTitles,
                    selection: $router.filesTab,
                    accent: store.accent.color,
                    compactSpacing: true,
                    gutter: gutter,
                    narrow: narrow,
                    veryNarrow: veryNarrow
                ) {
                    HStack(spacing: 0) {
                        MoriIconButton(
                            symbol: isSearching ? "xmark" : "magnifyingglass",
                            label: zh ? "搜索文件" : "Search files"
                        ) {
                            if isSearching {
                                fileQuery = ""
                                isSearching = false
                                searchFocused = false
                            } else {
                                isSearching = true
                                DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) { searchFocused = true }
                            }
                        }

                        MoriIconButton(
                            symbol: router.filesGridMode ? "list.bullet" : "square.grid.2x2",
                            label: router.filesGridMode ? (zh ? "切换混合浏览" : "Hybrid view") : (zh ? "切换网格浏览" : "Grid view")
                        ) {
                            withAnimation(.easeOut(duration: 0.2)) {
                                router.filesGridMode.toggle()
                            }
                        }
                    }
                    .padding(.trailing, -10)
                }

                if isSearching {
                    inPageFileSearchBar(gutter: gutter)
                }

                ScrollViewReader { proxy in
                    ScrollView(.vertical, showsIndicators: false) {
                        LazyVStack(alignment: .leading, spacing: 0) {
                            Color.clear.frame(height: 0).id("ios-files-top")

                            if items.isEmpty && folders.isEmpty {
                                if store.isLoadingWorkspaceFiles {
                                    ProgressView()
                                        .frame(maxWidth: .infinity)
                                        .padding(.vertical, 80)
                                } else {
                                    MoriIOSEmptyState(
                                        message: emptyMessage,
                                        accent: store.accent.color,
                                        actionTitle: emptyActionTitle,
                                        action: emptyAction
                                    )
                                }
                            } else if !cleanQuery.isEmpty {
                                MoriIOSSectionHeader(
                                    title: zh ? "搜索结果" : "Results",
                                    count: items.count,
                                    isFirst: true
                                )
                                if router.filesGridMode || router.filesTab == 3 {
                                    MoriIOSFileTileGrid(store: store, files: items, onOpen: openFile)
                                } else {
                                    ForEach(items) { file in
                                        MoriIOSFileRow(file: file, zh: isZh, veryNarrow: veryNarrow) {
                                            openFile(file)
                                        }
                                        .equatable()
                                    }
                                }
                            } else if router.filesTab != 0 {
                                MoriIOSSectionHeader(
                                    title: tabTitles[min(tabTitles.count - 1, max(0, router.filesTab))],
                                    count: items.count,
                                    isFirst: true
                                )
                                if router.filesGridMode || router.filesTab == 3 {
                                    MoriIOSFileTileGrid(store: store, files: items, onOpen: openFile)
                                } else {
                                    ForEach(items) { file in
                                        MoriIOSFileRow(file: file, zh: isZh, veryNarrow: veryNarrow) {
                                            openFile(file)
                                        }
                                        .equatable()
                                    }
                                }
                            } else {
                                // 「全部」 Hybrid or Grid Mode
                                if !items.isEmpty {
                                    MoriIOSSectionHeader(
                                        title: zh ? "最近修改" : "Recently modified",
                                        isFirst: true
                                    )
                                    if router.filesGridMode {
                                        MoriIOSFileTileGrid(store: store, files: items, onOpen: openFile)
                                    } else {
                                        let featured = Array(items.prefix(2))
                                        let rest = Array(items.dropFirst(2))
                                        MoriIOSFileTileGrid(store: store, files: featured, onOpen: openFile)

                                        if !rest.isEmpty {
                                            MoriIOSSectionHeader(title: zh ? "其他文件" : "Other files")
                                            ForEach(rest) { file in
                                                MoriIOSFileRow(file: file, zh: isZh, veryNarrow: veryNarrow) {
                                                    openFile(file)
                                                }
                                                .equatable()
                                            }
                                        }
                                    }
                                }

                                if !folders.isEmpty {
                                    MoriIOSSectionHeader(
                                        title: zh ? "文件夹" : "Folders",
                                        isFirst: items.isEmpty
                                    )
                                    ForEach(folders, id: \.path) { folder in
                                        let folderSubtitle: String = {
                                            if folder.allImages {
                                                return zh ? "\(folder.count) 张照片" : "\(folder.count) photos"
                                            }
                                            return zh ? "\(folder.count) 份文件" : "\(folder.count) items"
                                        }()
                                        MoriIOSAiryRow(
                                            title: folder.path,
                                            subtitle: folderSubtitle,
                                            minHeight: 56,
                                            titleSize: veryNarrow ? 14.5 : 15.5,
                                            subtitleSize: veryNarrow ? 12 : 12.5,
                                            spacing: veryNarrow ? 10 : 14,
                                            leading: {
                                                Image(systemName: "folder")
                                                    .font(.system(size: 18, weight: .light))
                                                    .foregroundStyle(MoriStyle.secondary)
                                                    .frame(width: 24)
                                            }
                                        ) {
                                            router.push(.folder(path: folder.path))
                                        }
                                    }
                                }
                            }
                        }
                        .padding(.horizontal, gutter)
                        .padding(.top, 8)
                        .padding(.bottom, 28)
                        .moriIOSFolioShift(tab: router.filesTab)
                    }
                    .scrollIndicators(.hidden)
                    .scrollDismissesKeyboard(.interactively)
                    .refreshable {
                        await store.refreshWorkspaceFiles()
                    }
                    .onChange(of: router.filesTab) { _, _ in
                        proxy.scrollTo("ios-files-top", anchor: .top)
                    }
                }
            }
            .background(MoriStyle.canvas)
        }
        .task {
            if store.workspaceFiles.isEmpty {
                await store.refreshWorkspaceFiles()
            }
        }
    }

    private func inPageFileSearchBar(gutter: CGFloat) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 15, weight: .light))
                .foregroundStyle(store.accent.textColor)

            TextField(
                zh ? "搜索工作区文件…" : "Search files…",
                text: $fileQuery,
                prompt: Text(zh ? "搜索工作区文件…" : "Search files…").foregroundStyle(MoriStyle.quiet)
            )
            .textFieldStyle(.plain)
            .font(.system(size: 15.5))
            .foregroundStyle(MoriStyle.ink)
            .focused($searchFocused)
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)

            if !fileQuery.isEmpty {
                Button {
                    fileQuery = ""
                    searchFocused = true
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 15))
                        .foregroundStyle(MoriStyle.dim)
                        .frame(width: 32, height: 32)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(zh ? "清空搜索" : "Clear search")
            }

            Button(zh ? "取消" : "Cancel") {
                fileQuery = ""
                isSearching = false
                searchFocused = false
            }
            .buttonStyle(.plain)
            .font(.system(size: 14))
            .foregroundStyle(MoriStyle.secondary)
            .frame(minHeight: 40)
        }
        .padding(.horizontal, gutter)
        .frame(height: 46)
        .background(MoriStyle.canvas)
    }

    private func openFile(_ file: WorkspaceFileItemDTO) {
        recordVisit(.file(file.path))
        if file.isImage {
            router.push(.photo(path: file.path))
        } else {
            router.push(.file(path: file.path))
        }
    }

    private var emptyMessage: String {
        if !cleanQuery.isEmpty {
            return zh ? "没有找到匹配「\(cleanQuery)」的文件" : "No files match “\(cleanQuery)”"
        }
        if !store.connectionState.isConnected {
            return zh ? "暂时无法连接工作区" : "Workspace offline"
        }
        return router.filesTab == 0
            ? (zh ? "工作区里还没有文件" : "No files yet")
            : (zh ? "这个分类下还没有文件" : "No files in this category")
    }

    private var emptyActionTitle: String? {
        if !cleanQuery.isEmpty { return zh ? "清空搜索" : "Clear search" }
        if router.filesTab != 0 { return zh ? "返回全部" : "Show all" }
        if !store.connectionState.isConnected { return zh ? "重新连接" : "Reconnect" }
        return nil
    }

    private var emptyAction: (() -> Void)? {
        if !cleanQuery.isEmpty { return { fileQuery = "" } }
        if router.filesTab != 0 { return { router.filesTab = 0 } }
        if !store.connectionState.isConnected { return { Task { await store.bootstrapAndConnect() } } }
        return nil
    }
}

// MARK: - Reusable File Grid & Rows (Shared by Files Page & Folder View)

struct MoriIOSFileTileGrid: View {
    let store: CompanionStore
    let files: [WorkspaceFileItemDTO]
    let onOpen: (WorkspaceFileItemDTO) -> Void

    private let columns = [
        GridItem(.flexible(), spacing: 14),
        GridItem(.flexible(), spacing: 14),
    ]

    var body: some View {
        LazyVGrid(columns: columns, spacing: 20) {
            ForEach(Array(files.enumerated()), id: \.element.id) { index, file in
                MoriIOSFileTile(
                    store: store,
                    file: file,
                    showPaperclip: index == 0
                ) {
                    onOpen(file)
                }
            }
        }
        .padding(.top, 5)
    }
}

struct MoriIOSFileTile: View {
    let store: CompanionStore
    let file: WorkspaceFileItemDTO
    let showPaperclip: Bool
    let action: () -> Void

    @State private var snippet: String
    @State private var decodedImage: MoriPlatformImage?
    @State private var imageFailed = false

    init(
        store: CompanionStore,
        file: WorkspaceFileItemDTO,
        showPaperclip: Bool,
        action: @escaping () -> Void
    ) {
        self.store = store
        self.file = file
        self.showPaperclip = showPaperclip
        self.action = action
        let cachedSnippet = file.isText
            ? (MoriFileSnippetCache.get(baseURL: store.serverURL, path: file.path, updatedAt: file.updatedAt) ?? "")
            : ""
        let cachedImage: MoriPlatformImage? = (file.isImage && !file.path.hasPrefix("inbox_images/"))
            ? WorkspaceImageCache.shared.cachedDecodedImage(
                baseURL: store.serverURL,
                workspacePath: file.path,
                maxPixelSize: 640
            )
            : nil
        self._snippet = State(initialValue: cachedSnippet)
        self._decodedImage = State(initialValue: cachedImage)
    }

    private var zh: Bool { store.language == .zh }
    private var ext: String { file.suffix.isEmpty ? "FILE" : file.suffix.uppercased() }
    private var displayTitle: String {
        let base = (file.basename as NSString).deletingPathExtension
        return base.isEmpty ? file.basename : base
    }
    private var dateLabel: String {
        LocalTimestampFormatter.dialogueHeader(from: file.updatedAt, isZh: zh)
    }

    var body: some View {
        Button {
            ChromaticHaptics.soft()
            action()
        } label: {
            VStack(alignment: .leading, spacing: 0) {
                GeometryReader { geo in
                    ZStack {
                        RoundedRectangle(cornerRadius: 15, style: .continuous)
                            .fill(MoriStyle.bubble)

                        if file.isImage {
                            imagePreview(size: geo.size)
                        } else if file.isText {
                            tiltedPaperPreview(size: geo.size)
                        } else {
                            genericTypePreview
                        }
                    }
                    .clipShape(RoundedRectangle(cornerRadius: 15, style: .continuous))
                }
                .aspectRatio(1.45, contentMode: .fit)
                .padding(.bottom, 10)

                Text(file.basename)
                    .font(.system(size: 14, weight: .medium))
                    .foregroundStyle(MoriStyle.ink)
                    .lineLimit(1)
                    .truncationMode(.middle)

                Text(dateLabel.isEmpty ? ext : "\(ext) · \(dateLabel)")
                    .font(.system(size: 12))
                    .monospacedDigit()
                    .foregroundStyle(MoriStyle.quiet)
                    .lineLimit(1)
                    .padding(.top, 3)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .task(id: "\(store.serverURL)|\(file.path)|\(file.updatedAt)") {
            await loadPreview()
        }
    }

    @ViewBuilder
    private func imagePreview(size: CGSize) -> some View {
        if file.path.hasPrefix("inbox_images/") {
            WorkspaceAsyncThumbnail(
                workspacePath: file.path,
                serverURL: store.serverURL,
                width: max(1, size.width),
                height: max(1, size.height),
                cornerRadius: 15
            )
        } else if let decodedImage {
            Image(uiImage: decodedImage)
                .resizable()
                .aspectRatio(contentMode: .fill)
                .frame(width: size.width, height: size.height)
                .clipped()
        } else if imageFailed {
            VStack(spacing: 5) {
                Image(systemName: "photo")
                    .font(.system(size: 22, weight: .light))
                    .foregroundStyle(MoriStyle.quiet)
                Text(ext)
                    .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                    .foregroundStyle(MoriStyle.dim)
            }
        } else {
            ProgressView().controlSize(.mini)
        }
    }

    private func tiltedPaperPreview(size: CGSize) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(displayTitle)
                .font(.system(size: 9.5, weight: .semibold))
                .foregroundStyle(MoriStyle.ink)
                .lineLimit(1)

            if !snippet.isEmpty {
                Text(snippet)
                    .font(.system(size: 7.5, design: file.category == 4 ? .monospaced : .default))
                    .lineSpacing(2)
                    .foregroundStyle(MoriStyle.secondary)
                    .lineLimit(5)
                    .multilineTextAlignment(.leading)
            } else {
                Text(ext + " · " + ByteFormatHelper.format(file.sizeBytes))
                    .font(.system(size: 7.5, design: .monospaced))
                    .foregroundStyle(MoriStyle.quiet)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 10)
        .padding(.top, 11)
        .padding(.bottom, 6)
        .frame(width: size.width * 0.81, height: size.height * 0.94, alignment: .topLeading)
        .background(MoriStyle.leaf, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 6, style: .continuous)
                .strokeBorder(MoriStyle.line, lineWidth: 0.6)
        )
        .overlay(alignment: .topTrailing) {
            if showPaperclip {
                Image(systemName: "paperclip")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(store.accent.color)
                    .rotationEffect(.degrees(-32))
                    .offset(x: -7, y: -5)
            }
        }
        .shadow(color: .black.opacity(0.06), radius: 5, y: 2)
        .rotationEffect(.degrees(-3))
        .offset(y: size.height * 0.12)
    }

    private var genericTypePreview: some View {
        VStack(spacing: 6) {
            Image(systemName: file.symbol)
                .font(.system(size: 22, weight: .light))
                .foregroundStyle(MoriStyle.secondary)
            Text(ext)
                .font(.system(size: 11, weight: .medium, design: .monospaced))
                .foregroundStyle(MoriStyle.quiet)
        }
    }

    private func loadPreview() async {
        let base = store.serverURL
        if file.isImage {
            guard !file.path.hasPrefix("inbox_images/") else { return }
            guard file.sizeBytes <= 10_000_000 else {
                decodedImage = nil
                imageFailed = true
                return
            }
            imageFailed = false
            if let hit = WorkspaceImageCache.shared.cachedDecodedImage(
                baseURL: base,
                workspacePath: file.path,
                maxPixelSize: 640
            ) {
                decodedImage = hit
                return
            }
            var decoded = await WorkspaceImageCache.shared.loadDecodedImage(
                baseURL: base,
                workspacePath: file.path,
                maxPixelSize: 640
            )
            if decoded == nil && !Task.isCancelled {
                if let downloaded = try? await store.api.downloadWorkspaceFile(baseURL: base, path: file.path) {
                    WorkspaceImageCache.shared.store(data: downloaded, baseURL: base, workspacePath: file.path)
                    decoded = await WorkspaceImageCache.shared.loadDecodedImage(
                        baseURL: base,
                        workspacePath: file.path,
                        maxPixelSize: 640
                    )
                    if decoded == nil && !Task.isCancelled {
                        decoded = await WorkspaceImageCache.decodeImageOffMain(from: downloaded, maxPixelSize: 640)
                    }
                }
            }
            guard !Task.isCancelled else { return }
            if let decoded {
                decodedImage = decoded
            } else {
                imageFailed = true
            }
        } else if file.isText, file.sizeBytes < 64_000 {
            if let cached = MoriFileSnippetCache.get(baseURL: base, path: file.path, updatedAt: file.updatedAt) {
                snippet = cached
                return
            }
            if let detail = try? await store.api.getWorkspaceFile(baseURL: base, path: file.path),
               !Task.isCancelled,
               let text = detail.content {
                let preview = MessageDTO.previewText(text, filename: file.basename) ?? ""
                MoriFileSnippetCache.set(preview, baseURL: base, path: file.path, updatedAt: file.updatedAt)
                snippet = preview
            }
        }
    }
}

struct MoriIOSFileRow: View, Equatable {
    let file: WorkspaceFileItemDTO
    let zh: Bool
    var veryNarrow: Bool = false
    let action: () -> Void

    static func == (lhs: MoriIOSFileRow, rhs: MoriIOSFileRow) -> Bool {
        lhs.file == rhs.file && lhs.zh == rhs.zh && lhs.veryNarrow == rhs.veryNarrow
    }

    private var ext: String { file.suffix.isEmpty ? "FILE" : file.suffix.uppercased() }

    private var subtitle: String {
        let dir = (file.path as NSString).deletingLastPathComponent
        let size = ByteFormatHelper.format(file.sizeBytes)
        if !dir.isEmpty { return "\(ext) · \(dir)" }
        return "\(ext) · \(size)"
    }

    var body: some View {
        MoriIOSAiryRow(
            title: file.basename,
            subtitle: subtitle,
            minHeight: 56,
            titleSize: veryNarrow ? 14.5 : 15,
            titleWeight: .medium,
            subtitleSize: veryNarrow ? 12 : 12.5,
            spacing: veryNarrow ? 10 : 14,
            showChevron: false,
            leading: {
                Image(systemName: file.symbol)
                    .font(.system(size: 18, weight: .light))
                    .foregroundStyle(MoriStyle.secondary)
                    .frame(width: 24)
            },
            trailing: {
                Text(LocalTimestampFormatter.dialogueHeader(from: file.updatedAt, isZh: zh))
                    .font(.system(size: 12))
                    .monospacedDigit()
                    .foregroundStyle(MoriStyle.quiet)
                    .lineLimit(1)
            },
            action: action
        )
    }
}

// MARK: - iPhone 05 Memory Page (记忆)

private enum MoriIOSMemoryFeedEntry: Identifiable, Equatable {
    case cognitiveDoc(CognitiveDocDTO)
    case memory(MemoryDTO)

    var id: String {
        switch self {
        case .cognitiveDoc(let doc): return "doc:\(doc.id)"
        case .memory(let mem): return "mem:\(mem.id)"
        }
    }

    var sortStamp: String {
        switch self {
        case .cognitiveDoc(let doc): return doc.updatedAt
        case .memory(let mem): return mem.updatedAt ?? mem.createdAt ?? ""
        }
    }

    var symbol: String {
        switch self {
        case .cognitiveDoc(let doc):
            switch doc.kind {
            case "rule": return "checkmark.shield"
            case "episode": return "book.pages"
            case "note": return "note.text"
            case "candidate": return "sparkles"
            case "skill": return "wrench.and.screwdriver"
            default: return "doc.text"
            }
        case .memory(let mem):
            switch mem.kind {
            case "preference": return "fanblades"
            case "fact": return "leaf"
            case "task_lesson": return "lightbulb"
            default: return "text.alignleft"
            }
        }
    }

    var title: String {
        switch self {
        case .cognitiveDoc(let doc):
            return doc.title.isEmpty ? doc.relPath : doc.title
        case .memory(let mem):
            let first = mem.content
                .components(separatedBy: .newlines)
                .map { $0.trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "#-*•> "))) }
                .first { !$0.isEmpty } ?? mem.content
            return first.count <= 32 ? first : String(first.prefix(32)) + "…"
        }
    }

    var summary: String {
        switch self {
        case .cognitiveDoc(let doc):
            let flat = doc.body
                .components(separatedBy: .newlines)
                .map { $0.trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "#-*•> "))) }
                .filter { !$0.isEmpty }
                .joined(separator: " ")
            return flat.isEmpty ? doc.relPath : flat
        case .memory(let mem):
            return mem.content
                .replacingOccurrences(of: "\n", with: " ")
                .trimmingCharacters(in: .whitespacesAndNewlines)
        }
    }

    func timestampLabel(zh: Bool) -> String {
        let raw: String?
        switch self {
        case .cognitiveDoc(let doc): raw = doc.updatedAt
        case .memory(let mem): raw = mem.updatedAt ?? mem.createdAt
        }
        guard let date = LocalTimestampFormatter.parse(raw) else { return "" }
        if Calendar.current.isDateInToday(date) {
            return LocalTimestampFormatter.timeOnly(from: raw)
        }
        return LocalTimestampFormatter.dialogueHeader(from: raw, isZh: zh)
    }
}

@MainActor
private final class MoriIOSMemoryFeedCache {
    private var lastDocs: [CognitiveDocDTO] = []
    private var lastMemories: [MemoryDTO] = []
    private var hasComputed = false
    private var cachedEntries: [MoriIOSMemoryFeedEntry] = []

    private func sameBuffer<T>(_ a: [T], _ b: [T]) -> Bool {
        guard a.count == b.count else { return false }
        if a.isEmpty { return true }
        let addrA = a.withUnsafeBufferPointer(\.baseAddress)
        let addrB = b.withUnsafeBufferPointer(\.baseAddress)
        return addrA != nil && addrA == addrB
    }

    func entries(docs: [CognitiveDocDTO], memories: [MemoryDTO]) -> [MoriIOSMemoryFeedEntry] {
        let docsSameBuf = sameBuffer(docs, lastDocs)
        let memsSameBuf = sameBuffer(memories, lastMemories)
        if hasComputed && docsSameBuf && memsSameBuf {
            return cachedEntries
        }
        let docsEqual = docsSameBuf || docs == lastDocs
        let memsEqual = memsSameBuf || memories == lastMemories
        if hasComputed && docsEqual && memsEqual {
            lastDocs = docs
            lastMemories = memories
            return cachedEntries
        }
        lastDocs = docs
        lastMemories = memories
        hasComputed = true

        let docIds = Set(docs.map(\.id))
        let docEntries = docs.map(MoriIOSMemoryFeedEntry.cognitiveDoc)
        // Deduplicate projected 1C rules already present in `store.cognitiveDocs`
        let extraMems = memories
            .filter { !docIds.contains($0.id) }
            .map(MoriIOSMemoryFeedEntry.memory)
        cachedEntries = (docEntries + extraMems).sorted { $0.sortStamp > $1.sortStamp }
        return cachedEntries
    }
}

private struct MoriIOSMemoryFeedRow: View, Equatable {
    let entry: MoriIOSMemoryFeedEntry
    let isFirst: Bool
    let accent: ChromaticAccent
    let zh: Bool
    let veryNarrow: Bool
    let action: () -> Void

    static func == (lhs: MoriIOSMemoryFeedRow, rhs: MoriIOSMemoryFeedRow) -> Bool {
        lhs.entry == rhs.entry
            && lhs.isFirst == rhs.isFirst
            && lhs.accent == rhs.accent
            && lhs.zh == rhs.zh
            && lhs.veryNarrow == rhs.veryNarrow
    }

    var body: some View {
        MoriIOSAiryRow(
            title: entry.title,
            subtitle: entry.summary,
            topRightMeta: entry.timestampLabel(zh: zh),
            minHeight: 79,
            titleSize: veryNarrow ? 14.5 : 15.5,
            titleWeight: .medium,
            subtitleSize: 13,
            subtitleLines: 1,
            spacing: 12,
            topAligned: true,
            showChevron: false,
            leading: {
                Image(systemName: entry.symbol)
                    .font(.system(size: 18, weight: .light))
                    .foregroundStyle(isFirst ? accent.color : MoriStyle.secondary)
                    .frame(width: 24)
            },
            action: action
        )
    }
}

struct MoriIOSMemoryView: View {
    @ObservedObject var store: CompanionStore
    @ObservedObject var router: MoriIOSRouter

    @Environment(\.recordMoriVisit) private var recordVisit
    @AppStorage("mori.fontSize") private var fontSize: Double = 16
    @AppStorage("mori.fontFamily") private var fontFamily: String = "system"
    @State private var activeConflict: CognitiveConflictDTO?
    @State private var feedCache = MoriIOSMemoryFeedCache()

    private var zh: Bool { store.language == .zh }

    private var tabTitles: [String] {
        zh ? ["关于你", "关于 Alcor", "长期记忆"] : ["About you", "About Alcor", "Long-term"]
    }

    var body: some View {
        GeometryReader { geo in
            let gutter = MoriIOSMetrics.gutter(for: geo.size.width)
            let narrow = MoriIOSMetrics.isNarrow(geo.size.width)
            let veryNarrow = MoriIOSMetrics.isVeryNarrow(geo.size.width)
            let entries = feedCache.entries(docs: store.cognitiveDocs, memories: store.memories)

            VStack(spacing: 0) {
                MoriIOSJumpTabs(
                    titles: tabTitles,
                    selection: $router.memoryTab,
                    accent: store.accent.color,
                    compactSpacing: false,
                    gutter: gutter,
                    narrow: narrow,
                    veryNarrow: veryNarrow
                ) {
                    MoriIconButton(
                        symbol: "clock.arrow.circlepath",
                        label: zh ? "记忆变化" : "Memory changes"
                    ) {
                        router.push(.memoryChanges)
                    }
                    .padding(.trailing, -10)
                }

                ScrollViewReader { proxy in
                    ScrollView(.vertical, showsIndicators: false) {
                        LazyVStack(alignment: .leading, spacing: 0) {
                            Color.clear.frame(height: 0).id("ios-memory-top")

                            switch router.memoryTab {
                            case 0:
                                profileTab(.user, includeStyleAndRules: false, entries: entries)
                            case 1:
                                profileTab(.soul, includeStyleAndRules: true, entries: entries)
                            default:
                                longTermTab(veryNarrow: veryNarrow, entries: entries)
                            }
                        }
                        .padding(.horizontal, gutter)
                        .padding(.top, 8)
                        .padding(.bottom, 28)
                        .moriIOSFolioShift(tab: router.memoryTab)
                    }
                    .scrollIndicators(.hidden)
                    .refreshable {
                        await store.refreshCognitiveVault()
                        if let bundle = try? await store.api.listMemoryBundle(baseURL: store.serverURL) {
                            store.memories = bundle.memories
                            store.memoryCorrections = bundle.corrections ?? store.memoryCorrections
                        }
                    }
                    .onChange(of: router.memoryTab) { _, _ in
                        proxy.scrollTo("ios-memory-top", anchor: .top)
                    }
                }
            }
            .background(MoriStyle.canvas)
        }
        .task {
            if !store.cognitiveDocs.isEmpty || !store.memories.isEmpty {
                try? await Task.sleep(for: .milliseconds(280))
                guard !Task.isCancelled else { return }
            }
            await store.refreshCognitiveVault()
        }
        .sheet(item: $activeConflict) { conflict in
            MoriIOSVaultConflictSheet(store: store, conflict: conflict)
        }
    }

    // MARK: Tab 0 (关于你) & Tab 1 (关于 Mori)

    @ViewBuilder
    private func profileTab(
        _ profile: MoriProfile,
        includeStyleAndRules: Bool,
        entries: [MoriIOSMemoryFeedEntry]
    ) -> some View {
        let doc = store.identityDocs.first { $0.docKey == profile.rawValue }

        HStack(spacing: 12) {
            Text(profile.rawValue)
                .font(.system(size: 13))
                .foregroundStyle(MoriStyle.quiet)
            Spacer()
            MoriIconButton(
                symbol: "square.and.pencil",
                label: (zh ? "编辑" : "Edit ") + profile.title(zh)
            ) {
                router.push(.editor(.profile(profile)))
            }
            .disabled(doc == nil)
            .padding(.trailing, -10)
        }
        .frame(minHeight: 44)

        if let text = doc?.content, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            RichMarkdownContentView(
                content: text,
                accent: store.accent,
                isZh: zh,
                fontSize: CGFloat(fontSize),
                fontFamily: fontFamily
            )
            .equatable()
            .textSelection(.enabled)
            .padding(.top, 4)
            .padding(.bottom, 12)
        } else {
            Text(zh ? "暂时无法读取档案" : "Profile unavailable")
                .font(MoriStyle.readingFont(size: CGFloat(fontSize), family: fontFamily))
                .foregroundStyle(MoriStyle.quiet)
                .padding(.vertical, 24)
        }

        if includeStyleAndRules {
            MoriIOSSectionHeader(title: zh ? "相处方式" : "How we work together")
            MoriIOSAiryRow(
                title: MoriProfile.style.title(zh),
                subtitle: MoriProfile.style.rawValue,
                minHeight: 58,
                leading: {
                    Image(systemName: "pencil.and.outline")
                        .font(.system(size: 18, weight: .light))
                        .foregroundStyle(MoriStyle.secondary)
                        .frame(width: 24)
                }
            ) {
                router.push(.profile(.style))
            }
            MoriIOSAiryRow(
                title: MoriProfile.rules.title(zh),
                subtitle: MoriProfile.rules.rawValue,
                minHeight: 58,
                leading: {
                    Image(systemName: "book")
                        .font(.system(size: 18, weight: .light))
                        .foregroundStyle(MoriStyle.secondary)
                        .frame(width: 24)
                }
            ) {
                router.push(.profile(.rules))
            }
        }

        let related = relatedEntries(for: profile, from: entries)
        if !related.isEmpty {
            MoriIOSSectionHeader(title: zh ? "相关记忆" : "Related memory")
            ForEach(related) { entry in
                MoriIOSAiryRow(
                    title: entry.title,
                    minHeight: 54,
                    titleSize: 15,
                    leading: {
                        Image(systemName: "link")
                            .font(.system(size: 16, weight: .light))
                            .foregroundStyle(MoriStyle.secondary)
                            .frame(width: 24)
                    }
                ) {
                    openEntry(entry)
                }
            }
        }
    }

    private func relatedEntries(for profile: MoriProfile, from all: [MoriIOSMemoryFeedEntry]) -> [MoriIOSMemoryFeedEntry] {
        if profile == .user {
            let prefs = all.filter { entry in
                switch entry {
                case .cognitiveDoc(let d): return d.kind == "rule" || d.kind == "note"
                case .memory(let m): return m.kind == "preference" || m.kind == "fact"
                }
            }
            return Array((prefs.isEmpty ? all : prefs).prefix(3))
        } else {
            let lessons = all.filter { entry in
                switch entry {
                case .cognitiveDoc(let d): return d.kind == "episode" || d.kind == "rule"
                case .memory(let m): return m.kind == "task_lesson" || m.kind == "preference"
                }
            }
            return Array((lessons.isEmpty ? all : lessons).prefix(3))
        }
    }

    // MARK: Tab 2 (长期记忆)

    @ViewBuilder
    private func longTermTab(veryNarrow: Bool, entries: [MoriIOSMemoryFeedEntry]) -> some View {
        MoriIOSSectionHeader(title: zh ? "最近整理" : "Recently organized", isFirst: true) {
            MoriIconButton(
                symbol: "plus",
                label: zh ? "新建记忆" : "New memory"
            ) {
                router.push(.editor(.newMemory))
            }
            .padding(.trailing, -10)
        }

        if !store.cognitiveConflicts.isEmpty {
            conflictBanner
                .padding(.vertical, 6)
        }

        if entries.isEmpty {
            if store.isLoadingCognitiveVault {
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 72)
            } else {
                MoriIOSEmptyState(
                    message: zh ? "还没有整理好的长期记忆" : "No long-term memories yet",
                    accent: store.accent.color,
                    actionTitle: zh ? "新建记忆" : "New memory"
                ) {
                    router.push(.editor(.newMemory))
                }
            }
        } else {
            let accent = store.accent
            let isZh = zh
            ForEach(Array(entries.enumerated()), id: \.element.id) { index, entry in
                MoriIOSMemoryFeedRow(
                    entry: entry,
                    isFirst: index == 0,
                    accent: accent,
                    zh: isZh,
                    veryNarrow: veryNarrow
                ) {
                    openEntry(entry)
                }
                .equatable()
            }
        }
    }

    private var conflictBanner: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: "exclamationmark.triangle")
                    .font(.system(size: 14, weight: .medium))
                    .foregroundStyle(MoriStyle.danger)
                Text(zh ? "外部 / 多设备编辑冲突（\(store.cognitiveConflicts.count)）" : "Sync conflicts to review (\(store.cognitiveConflicts.count))")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(MoriStyle.danger)
                Spacer()
            }
            ForEach(store.cognitiveConflicts) { conflict in
                Button {
                    ChromaticHaptics.soft()
                    activeConflict = conflict
                } label: {
                    HStack(spacing: 10) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(conflict.title)
                                .font(.system(size: 14, weight: .medium))
                                .foregroundStyle(MoriStyle.ink)
                                .lineLimit(1)
                            Text(conflict.relPath)
                                .font(.system(size: 11.5, design: .monospaced))
                                .foregroundStyle(MoriStyle.quiet)
                                .lineLimit(1)
                        }
                        Spacer()
                        Text(zh ? "对比解决" : "Resolve")
                            .font(.system(size: 13, weight: .medium))
                            .foregroundStyle(store.accent.textColor)
                    }
                    .padding(.vertical, 6)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(14)
        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(MoriStyle.danger.opacity(0.32), lineWidth: 0.75)
        )
    }

    private func openEntry(_ entry: MoriIOSMemoryFeedEntry) {
        switch entry {
        case .cognitiveDoc(let doc):
            recordVisit(.memory(doc.id))
            router.push(.cognitiveDoc(path: doc.relPath))
        case .memory(let memory):
            recordVisit(.memory(memory.id))
            router.push(.memory(id: memory.id))
        }
    }
}
#endif

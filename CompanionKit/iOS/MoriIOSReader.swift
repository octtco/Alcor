#if os(iOS)
import SwiftUI

// MARK: - Unified Overlay & Sheet Router Entrypoint (Called by MoriIOSShell)

struct MoriIOSPageOverlayView: View {
    let store: CompanionStore
    let router: MoriIOSRouter
    let overlay: MoriIOSOverlay

    var body: some View {
        switch overlay {
        case .file(let path):
            MoriIOSFileReader(store: store, router: router, path: path)
        case .folder(let path):
            MoriIOSFolderView(store: store, router: router, folderPath: path)
        case .memory(let id):
            MoriIOSMemoryReader(store: store, router: router, source: .memory(id))
        case .profile(let profile):
            MoriIOSMemoryReader(store: store, router: router, source: .profile(profile))
        case .cognitiveDoc(let path):
            MoriIOSMemoryReader(store: store, router: router, source: .cognitiveDoc(path))
        case .memoryChanges:
            MoriIOSMemoryChangesView(store: store, router: router)
        case .editor(let target):
            MoriIOSEditor(store: store, router: router, target: target)
        case .photo(let path):
            MoriIOSPhotoViewer(store: store, router: router, initialPath: path)
        case .reminderDetail(let approvalId):
            MoriIOSReminderDetailSheet(store: store, router: router, approvalId: approvalId)
        case .newReminder:
            MoriIOSNewReminderSheet(store: store, router: router)
        case .approval(let id):
            MoriIOSApprovalSheet(store: store, router: router, approvalId: id)
        case .workTask(let id):
            MoriIOSWorkTaskSheet(store: store, router: router, taskId: id)
        case .routines:
            MoriIOSRoutinesSheet(store: store, router: router)
        default:
            EmptyView()
        }
    }
}

// MARK: - Shared Fixed Bottom Reading Toolbar (引用到对话 · 发起旁聊)

private struct MoriIOSReadingTools: View {
    let accent: Color
    let zh: Bool
    let isCreatingSideChat: Bool
    let gutter: CGFloat
    let onQuote: () -> Void
    let onSideChat: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            Button {
                ChromaticHaptics.light()
                onQuote()
            } label: {
                HStack(spacing: 7) {
                    Image(systemName: "quote.opening")
                        .font(.system(size: 14, weight: .medium))
                    Text(zh ? "引用到对话" : "Quote in chat")
                        .font(.system(size: 14, weight: .medium))
                }
                .foregroundStyle(accent)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            Spacer(minLength: 8)

            Button {
                ChromaticHaptics.light()
                onSideChat()
            } label: {
                HStack(spacing: 7) {
                    if isCreatingSideChat {
                        ProgressView().controlSize(.mini)
                    } else {
                        Image(systemName: "arrow.triangle.branch")
                            .font(.system(size: 14, weight: .medium))
                    }
                    Text(zh ? "发起旁聊" : "Side chat")
                        .font(.system(size: 14))
                }
                .foregroundStyle(MoriStyle.secondary)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(isCreatingSideChat)
        }
        .padding(.horizontal, gutter)
        .padding(.top, 6)
        .padding(.bottom, 6)
        .background(MoriStyle.canvas)
        .overlay(alignment: .top) {
            MoriStyle.line.frame(height: 0.5)
        }
    }
}

private struct MoriIOSFinMark: View {
    let accent: Color
    var body: some View {
        HStack {
            Spacer()
            MoriMark(accent: accent)
                .frame(width: 15, height: 15)
            Spacer()
        }
        .padding(.top, 28)
        .padding(.bottom, 22)
        .accessibilityHidden(true)
    }
}

// MARK: - Full-Screen File Reader (.file(path:))

struct MoriIOSFileReader: View {
    @ObservedObject var store: CompanionStore
    let router: MoriIOSRouter
    let path: String

    @AppStorage("mori.fontSize") private var fontSize: Double = 16
    @AppStorage("mori.fontFamily") private var fontFamily: String = "system"
    @State private var detail: WorkspaceFileDetailDTO?
    @State private var decodedImage: MoriPlatformImage?
    @State private var loading = true
    @State private var failed = false
    @State private var reloadToken = 0
    @State private var confirmUndo = false
    @State private var copied = false

    private var zh: Bool { store.language == .zh }

    private var fileItem: WorkspaceFileItemDTO? {
        store.workspaceFiles.first { $0.path == path }
    }

    private var filename: String {
        detail?.basename ?? fileItem?.basename ?? (path as NSString).lastPathComponent
    }

    private var ext: String {
        (filename as NSString).pathExtension.lowercased()
    }

    private var isMarkdown: Bool {
        detail?.mimeType == "text/markdown" || ["md", "markdown", "mdx"].contains(ext)
    }

    private var isCode: Bool {
        guard let detail, detail.isText else { return false }
        if isMarkdown || detail.mimeType == "text/plain" || ["", "txt", "rtf", "log"].contains(ext) {
            return false
        }
        return true
    }

    private var headerKindTitle: String {
        if isMarkdown { return zh ? "笔记" : "Note" }
        if isCode { return zh ? "代码" : "Code" }
        if detail?.isImage == true || fileItem?.isImage == true { return zh ? "图片" : "Photo" }
        return zh ? "文稿" : "Document"
    }

    private var displayTitle: String {
        let stem = (filename as NSString).deletingPathExtension
        return (isMarkdown && !stem.isEmpty) ? stem : filename
    }

    private var referenceText: String {
        let prefix = (zh ? "工作区文件：" : "Workspace file: ") + path
        if let content = detail?.content, !content.isEmpty {
            return prefix + "\n" + String(content.prefix(800))
        }
        return prefix
    }

    var body: some View {
        GeometryReader { geo in
            let gutter = MoriIOSMetrics.gutter(for: geo.size.width)
            VStack(spacing: 0) {
                MoriIOSFullHeader(
                    title: headerKindTitle,
                    gutter: gutter,
                    backLabel: zh ? "返回" : "Back"
                ) {
                    router.pop()
                }

                ScrollView(.vertical, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 0) {
                        if loading {
                            ProgressView()
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 88)
                        } else if let detail {
                            Text(displayTitle)
                                .font(.system(size: 24, weight: .semibold))
                                .foregroundStyle(MoriStyle.ink)
                                .lineSpacing(4)
                                .textSelection(.enabled)
                                .padding(.top, 14)

                            metadataBar(detail)

                            fileContent(detail)
                                .padding(.top, 12)

                            MoriIOSFinMark(accent: store.accent.color)
                        } else if failed {
                            MoriIOSEmptyState(
                                message: zh ? "文件暂时不可用" : "File unavailable",
                                accent: store.accent.color,
                                actionTitle: zh ? "重试" : "Retry"
                            ) {
                                reloadToken += 1
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, gutter)
                    .padding(.bottom, 24)
                }
                .scrollIndicators(.hidden)

                if detail != nil {
                    MoriIOSReadingTools(
                        accent: store.accent.textColor,
                        zh: zh,
                        isCreatingSideChat: store.isCreatingSideChat,
                        gutter: gutter,
                        onQuote: {
                            router.quoteAndReturnToChat(referenceText, in: store)
                        },
                        onSideChat: {
                            guard store.connectionState.isConnected else {
                                store.showToast(zh ? "未连接到服务，暂时无法新建旁聊" : "Offline — cannot start side chat")
                                return
                            }
                            router.startSideChat(topic: displayTitle, initialDraft: referenceText, in: store)
                        }
                    )
                }
            }
            .background(MoriStyle.canvas)
        }
        .task(id: "\(path)|\(reloadToken)|\(fileItem?.updatedAt ?? "")") {
            let shouldDefer = reloadToken == 0 && (detail != nil || fileItem != nil)
            await loadFile(deferForTransition: shouldDefer)
        }
        .alert(
            zh ? "恢复上一版本？" : "Restore previous version?",
            isPresented: $confirmUndo
        ) {
            Button(zh ? "恢复" : "Restore", role: .destructive) {
                Task {
                    if await store.undoWorkspaceFile(path: path) {
                        reloadToken += 1
                    }
                }
            }
            Button(zh ? "取消" : "Cancel", role: .cancel) {}
        }
    }

    private func metadataBar(_ detail: WorkspaceFileDetailDTO) -> some View {
        HStack(spacing: 14) {
            Text(LocalTimestampFormatter.dialogueHeader(from: detail.updatedAt, isZh: zh))
                .font(.system(size: 13))
                .monospacedDigit()
                .foregroundStyle(MoriStyle.quiet)
                .lineLimit(1)

            if (detail.snapshotsCount ?? 0) > 0 {
                Button {
                    ChromaticHaptics.soft()
                    confirmUndo = true
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "clock.arrow.circlepath")
                            .font(.system(size: 13))
                        Text(zh ? "上一版" : "Previous")
                            .font(.system(size: 13))
                    }
                    .foregroundStyle(MoriStyle.secondary)
                    .frame(minHeight: 40)
                }
                .buttonStyle(.plain)
                .disabled(store.busyWorkspacePaths.contains(path))
            }

            Spacer(minLength: 4)

            if let text = detail.content, !text.isEmpty {
                MoriIconButton(
                    symbol: copied ? "checkmark" : "doc.on.doc",
                    label: zh ? "复制正文" : "Copy"
                ) {
                    NativeClipboard.copy(text)
                    copied = true
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { copied = false }
                }
            }

            ExportFileButton(filename: detail.basename, isArtifact: false, isZh: zh) {
                await store.downloadWorkspaceFileData(path: detail.path)
            }
            .labelStyle(.iconOnly)
            .font(.system(size: 17, weight: .light))
            .foregroundStyle(MoriStyle.secondary)
            .frame(width: 38, height: 44)

            if detail.isText && detail.truncated != true {
                let targetItem = fileItem ?? WorkspaceFileItemDTO(
                    path: detail.path,
                    basename: detail.basename,
                    sizeBytes: detail.sizeBytes,
                    updatedAt: detail.updatedAt,
                    mimeType: detail.mimeType,
                    isText: detail.isText,
                    isImage: detail.isImage,
                    snapshotsCount: detail.snapshotsCount ?? 0,
                    objectId: detail.objectId,
                    contentHash: detail.contentHash
                )
                MoriIconButton(
                    symbol: "square.and.pencil",
                    label: zh ? "编辑正文" : "Edit"
                ) {
                    router.push(.editor(.file(targetItem)))
                }
                .padding(.trailing, -10)
            }
        }
        .frame(minHeight: 44)
        .padding(.top, 4)
    }

    @ViewBuilder
    private func fileContent(_ detail: WorkspaceFileDetailDTO) -> some View {
        if let text = detail.content {
            VStack(alignment: .leading, spacing: 14) {
                if detail.truncated == true {
                    Text(zh ? "仅预览前 512 KB，导出可获取全文。" : "Preview limited to 512 KB. Export for the full file.")
                        .font(.system(size: 12.5))
                        .foregroundStyle(MoriStyle.quiet)
                        .padding(.horizontal, 12).padding(.vertical, 8)
                        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }

                if isMarkdown {
                    let heading = "# " + (detail.basename as NSString).deletingPathExtension
                    let bodyText = text.hasPrefix(heading + "\n")
                        ? String(text.dropFirst(heading.count)).trimmingCharacters(in: .newlines)
                        : text
                    RichMarkdownContentView(
                        content: bodyText,
                        accent: store.accent,
                        isZh: zh,
                        fontSize: CGFloat(fontSize),
                        fontFamily: fontFamily
                    )
                    .equatable()
                    .textSelection(.enabled)
                } else if ["text/html", "image/svg+xml"].contains(detail.mimeType) {
                    HTMLArtifactCard(
                        rawHTML: text,
                        isSVG: detail.mimeType == "image/svg+xml",
                        accent: store.accent,
                        isZh: zh
                    )
                } else if isCode {
                    ScrollView(.horizontal, showsIndicators: false) {
                        Text(verbatim: text)
                            .font(.system(size: max(12.5, CGFloat(fontSize) - 2.5), design: .monospaced))
                            .lineSpacing(6)
                            .foregroundStyle(MoriStyle.ink)
                            .textSelection(.enabled)
                            .padding(14)
                    }
                    .scrollIndicators(.hidden)
                    .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                } else {
                    Text(verbatim: text)
                        .font(MoriStyle.readingFont(size: CGFloat(fontSize), family: fontFamily))
                        .lineSpacing(8)
                        .foregroundStyle(MoriStyle.ink)
                        .textSelection(.enabled)
                }
            }
        } else if let decodedImage {
            Button {
                router.push(.photo(path: detail.path))
            } label: {
                Image(uiImage: decodedImage)
                    .resizable()
                    .scaledToFit()
                    .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            .buttonStyle(.plain)
        } else {
            VStack(alignment: .leading, spacing: 8) {
                Text(detail.mimeType)
                    .font(.system(size: 14, weight: .medium, design: .monospaced))
                    .foregroundStyle(MoriStyle.ink)
                Text(ByteFormatHelper.format(detail.sizeBytes))
                    .font(.system(size: 13))
                    .foregroundStyle(MoriStyle.quiet)
                Text(zh ? "此文件格式不支持直接预览，可通过上方按钮导出查看。" : "Preview not supported for this file type. Use Export above.")
                    .font(.system(size: 13.5))
                    .foregroundStyle(MoriStyle.secondary)
                    .padding(.top, 4)
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
    }

    private func loadFile(deferForTransition: Bool = false) async {
        let silentRefresh = detail != nil
        if !silentRefresh {
            loading = true
            failed = false
            decodedImage = WorkspaceImageCache.shared.cachedDecodedImage(
                baseURL: store.serverURL,
                workspacePath: path,
                maxPixelSize: 2048
            )
        }
        if deferForTransition {
            try? await Task.sleep(for: .milliseconds(280))
            guard !Task.isCancelled else { return }
        }
        let loaded = await store.loadWorkspaceFileDetail(path: path)
        guard !Task.isCancelled else { return }
        detail = loaded
        loading = false
        guard let loaded else {
            if !silentRefresh { failed = true }
            return
        }
        if loaded.isImage {
            let base = store.serverURL
            if let hit = WorkspaceImageCache.shared.cachedDecodedImage(
                baseURL: base,
                workspacePath: loaded.path,
                maxPixelSize: 2048
            ) {
                decodedImage = hit
                return
            }
            var decoded = await WorkspaceImageCache.shared.loadDecodedImage(
                baseURL: base,
                workspacePath: loaded.path,
                maxPixelSize: 2048
            )
            if decoded == nil && !Task.isCancelled {
                if let downloaded = await store.downloadWorkspaceFileData(path: loaded.path) {
                    WorkspaceImageCache.shared.store(data: downloaded, baseURL: base, workspacePath: loaded.path)
                    decoded = await WorkspaceImageCache.shared.loadDecodedImage(
                        baseURL: base,
                        workspacePath: loaded.path,
                        maxPixelSize: 2048
                    )
                    if decoded == nil && !Task.isCancelled {
                        decoded = await WorkspaceImageCache.decodeImageOffMain(from: downloaded, maxPixelSize: 2048)
                    }
                }
            }
            guard !Task.isCancelled else { return }
            decodedImage = decoded
        }
    }
}

// MARK: - Full-Screen Folder Browser (.folder(path:))

private struct MoriIOSSubfolderEntry: Identifiable, Equatable {
    let path: String
    let name: String
    let count: Int
    var id: String { path }
}

@MainActor
private final class MoriIOSFolderIndexCache {
    private var lastSourceFiles: [WorkspaceFileItemDTO] = []
    private var lastPrefix = ""
    private var hasComputed = false
    private var cachedSubfolders: [MoriIOSSubfolderEntry] = []
    private var cachedDirectFiles: [WorkspaceFileItemDTO] = []
    private var cachedAllImages = false

    private func sameBuffer(_ a: [WorkspaceFileItemDTO], _ b: [WorkspaceFileItemDTO]) -> Bool {
        guard a.count == b.count else { return false }
        if a.isEmpty { return true }
        let addrA = a.withUnsafeBufferPointer(\.baseAddress)
        let addrB = b.withUnsafeBufferPointer(\.baseAddress)
        return addrA != nil && addrA == addrB
    }

    func resolve(
        files: [WorkspaceFileItemDTO],
        prefix: String
    ) -> (dirs: [MoriIOSSubfolderEntry], files: [WorkspaceFileItemDTO], allImages: Bool) {
        if hasComputed && prefix == lastPrefix && sameBuffer(files, lastSourceFiles) {
            return (cachedSubfolders, cachedDirectFiles, cachedAllImages)
        }
        if hasComputed && prefix == lastPrefix && files == lastSourceFiles {
            lastSourceFiles = files
            return (cachedSubfolders, cachedDirectFiles, cachedAllImages)
        }
        lastSourceFiles = files
        lastPrefix = prefix
        hasComputed = true

        var counts: [String: Int] = [:]
        var direct: [WorkspaceFileItemDTO] = []
        for file in files where file.path.hasPrefix(prefix) {
            let rel = file.path.dropFirst(prefix.count)
            if let slash = rel.firstIndex(of: "/") {
                let subName = String(rel[..<slash])
                let full = prefix + subName
                counts[full, default: 0] += 1
            } else {
                direct.append(file)
            }
        }
        cachedSubfolders = counts.keys
            .sorted { $0.localizedStandardCompare($1) == .orderedAscending }
            .map { full in
                MoriIOSSubfolderEntry(
                    path: full,
                    name: (full as NSString).lastPathComponent,
                    count: counts[full] ?? 0
                )
            }
        cachedDirectFiles = direct.sorted { a, b in
            if a.updatedAt != b.updatedAt { return a.updatedAt > b.updatedAt }
            return a.path.localizedStandardCompare(b.path) == .orderedAscending
        }
        cachedAllImages = !cachedDirectFiles.isEmpty && cachedDirectFiles.allSatisfy(\.isImage)
        return (cachedSubfolders, cachedDirectFiles, cachedAllImages)
    }
}

struct MoriIOSFolderView: View {
    @ObservedObject var store: CompanionStore
    let router: MoriIOSRouter
    let folderPath: String

    @Environment(\.recordMoriVisit) private var recordVisit
    @State private var gridOverride: Bool? = nil
    @State private var indexCache = MoriIOSFolderIndexCache()

    private var zh: Bool { store.language == .zh }
    private var folderTitle: String { (folderPath as NSString).lastPathComponent }

    private var prefix: String {
        folderPath.hasSuffix("/") ? folderPath : folderPath + "/"
    }

    var body: some View {
        GeometryReader { geo in
            let gutter = MoriIOSMetrics.gutter(for: geo.size.width)
            let veryNarrow = MoriIOSMetrics.isVeryNarrow(geo.size.width)
            let isZh = zh
            let resolved = indexCache.resolve(files: store.workspaceFiles, prefix: prefix)
            let dirs = resolved.dirs
            let files = resolved.files
            let isGrid = gridOverride ?? resolved.allImages

            VStack(spacing: 0) {
                MoriIOSFullHeader(
                    title: folderTitle,
                    gutter: gutter,
                    backLabel: isZh ? "返回" : "Back",
                    trailing: {
                        MoriIconButton(
                            symbol: isGrid ? "list.bullet" : "square.grid.2x2",
                            label: isZh ? "切换视图" : "Toggle grid"
                        ) {
                            gridOverride = !isGrid
                        }
                        .padding(.trailing, -10)
                    },
                    onBack: { router.pop() }
                )

                ScrollView(.vertical, showsIndicators: false) {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        if dirs.isEmpty && files.isEmpty {
                            MoriIOSEmptyState(
                                message: isZh ? "这个文件夹是空的" : "This folder is empty",
                                accent: store.accent.color
                            )
                        } else {
                            if !dirs.isEmpty {
                                MoriIOSSectionHeader(title: isZh ? "子文件夹" : "Folders", isFirst: true)
                                ForEach(dirs) { dir in
                                    MoriIOSAiryRow(
                                        title: dir.name,
                                        subtitle: isZh ? "\(dir.count) 份文件" : "\(dir.count) items",
                                        minHeight: 56,
                                        leading: {
                                            Image(systemName: "folder")
                                                .font(.system(size: 18, weight: .light))
                                                .foregroundStyle(MoriStyle.secondary)
                                                .frame(width: 24)
                                        }
                                    ) {
                                        router.push(.folder(path: dir.path))
                                    }
                                }
                            }

                            if !files.isEmpty {
                                if !dirs.isEmpty {
                                    MoriIOSSectionHeader(title: isZh ? "文件" : "Files", count: files.count)
                                }
                                if isGrid {
                                    MoriIOSFileTileGrid(store: store, files: files) { file in
                                        openFile(file)
                                    }
                                } else {
                                    ForEach(files) { file in
                                        MoriIOSFileRow(file: file, zh: isZh, veryNarrow: veryNarrow) {
                                            openFile(file)
                                        }
                                        .equatable()
                                    }
                                }
                            }
                        }
                    }
                    .padding(.horizontal, gutter)
                    .padding(.top, 12)
                    .padding(.bottom, 28)
                }
                .scrollIndicators(.hidden)
            }
            .background(MoriStyle.canvas)
        }
    }

    private func openFile(_ file: WorkspaceFileItemDTO) {
        recordVisit(.file(file.path))
        if file.isImage {
            router.push(.photo(path: file.path))
        } else {
            router.push(.file(path: file.path))
        }
    }
}

// MARK: - Full-Screen Memory / Profile / Cognitive Doc Reader

struct MoriIOSMemoryReader: View {
    enum Source: Hashable {
        case memory(String)
        case profile(MoriProfile)
        case cognitiveDoc(String)
    }

    @ObservedObject var store: CompanionStore
    let router: MoriIOSRouter
    let source: Source

    @AppStorage("mori.fontSize") private var fontSize: Double = Double(MoriStyle.replySize)
    @AppStorage("mori.fontFamily") private var fontFamily: String = "system"
    @State private var showSourcesSheet = false
    @State private var showVersionsSheet = false
    @State private var identityVersions: [IdentityVersionDTO] = []
    @State private var loadingVersions = false
    @State private var pendingAction: MemoryDangerAction?

    private enum MemoryDangerAction: String, Identifiable {
        case revoke, purge
        var id: String { rawValue }
    }

    private var zh: Bool { store.language == .zh }

    private var resolvedMemory: MemoryDTO? {
        guard case .memory(let id) = source else { return nil }
        return store.memories.first { $0.id == id }
    }

    private var resolvedDoc: CognitiveDocDTO? {
        guard case .cognitiveDoc(let path) = source else { return nil }
        return store.cognitiveDocs.first { $0.relPath == path || $0.id == path }
    }

    private var resolvedProfileDoc: IdentityDocDTO? {
        guard case .profile(let profile) = source else { return nil }
        return store.identityDocs.first { $0.docKey == profile.rawValue }
    }

    private var headerTitle: String {
        switch source {
        case .profile: return zh ? "个人档案" : "Profile"
        case .cognitiveDoc(let path):
            if let doc = resolvedDoc {
                switch doc.kind {
                case "rule": return zh ? "长期规则" : "Rule"
                case "episode": return "Wiki"
                case "note": return zh ? "认知笔记" : "Note"
                default: return zh ? "长期记忆" : "Memory"
                }
            }
            return path.hasSuffix(".md") ? (zh ? "长期记忆" : "Memory") : (zh ? "长期记忆" : "Memory")
        case .memory: return zh ? "长期记忆" : "Long-term memory"
        }
    }

    private var documentTitle: String {
        switch source {
        case .profile(let profile): return profile.title(zh)
        case .cognitiveDoc:
            let title = resolvedDoc?.title.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return title.isEmpty ? (resolvedDoc?.relPath ?? (zh ? "记忆文档" : "Memory doc")) : title
        case .memory:
            guard let mem = resolvedMemory else { return zh ? "长期记忆" : "Memory" }
            let first = mem.content
                .components(separatedBy: .newlines)
                .map { $0.trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "#-*•> "))) }
                .first { !$0.isEmpty } ?? mem.content
            return first.count <= 36 ? first : String(first.prefix(36)) + "…"
        }
    }

    private var bodyContent: String? {
        switch source {
        case .profile: return resolvedProfileDoc?.content
        case .cognitiveDoc: return resolvedDoc?.body
        case .memory: return resolvedMemory?.content
        }
    }

    private var metaStamp: String {
        switch source {
        case .profile(let profile): return profile.rawValue
        case .cognitiveDoc:
            guard let doc = resolvedDoc else { return "" }
            let stamp = LocalTimestampFormatter.dialogueHeader(from: doc.updatedAt, isZh: zh)
            return stamp.isEmpty ? "v\(doc.version)" : "v\(doc.version) · \(stamp)"
        case .memory:
            return LocalTimestampFormatter.dialogueHeader(from: resolvedMemory?.updatedAt ?? resolvedMemory?.createdAt, isZh: zh)
        }
    }

    private var sourceRefs: [String] {
        switch source {
        case .profile: return []
        case .cognitiveDoc: return resolvedDoc?.sourceRefs ?? []
        case .memory: return resolvedMemory?.sourceRefs ?? []
        }
    }

    private var editTarget: MoriEditTarget? {
        switch source {
        case .profile(let profile): return resolvedProfileDoc != nil ? .profile(profile) : nil
        case .cognitiveDoc: return resolvedDoc.map { .cognitiveDoc($0) }
        case .memory: return resolvedMemory.map { .memory($0) }
        }
    }

    private var referenceText: String {
        guard let body = bodyContent, !body.isEmpty else { return "" }
        return "\(documentTitle)\n\(String(body.prefix(800)))"
    }

    var body: some View {
        GeometryReader { geo in
            let gutter = MoriIOSMetrics.gutter(for: geo.size.width)
            VStack(spacing: 0) {
                MoriIOSFullHeader(
                    title: headerTitle,
                    gutter: gutter,
                    backLabel: zh ? "返回" : "Back"
                ) {
                    router.pop()
                }

                ScrollView(.vertical, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 0) {
                        if let text = bodyContent, !text.isEmpty {
                            Text(documentTitle)
                                .font(.system(size: 24, weight: .semibold))
                                .foregroundStyle(MoriStyle.ink)
                                .lineSpacing(4)
                                .textSelection(.enabled)
                                .padding(.top, 14)

                            metadataBar

                            RichMarkdownContentView(
                                content: text,
                                accent: store.accent,
                                isZh: zh,
                                fontSize: CGFloat(fontSize),
                                fontFamily: fontFamily
                            )
                            .equatable()
                            .textSelection(.enabled)
                            .padding(.top, 10)

                            if case .memory(let id) = source, let mem = resolvedMemory {
                                memoryActions(mem, busy: store.busyMemoryIds.contains(id))
                            }

                            MoriIOSFinMark(accent: store.accent.color)

                            if case .cognitiveDoc = source, let doc = resolvedDoc {
                                cognitiveDocMetaFooter(doc)
                            }
                        } else {
                            MoriIOSEmptyState(
                                message: zh ? "这条记录暂时不可用" : "Content unavailable",
                                accent: store.accent.color
                            )
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, gutter)
                    .padding(.bottom, 24)
                }
                .scrollIndicators(.hidden)

                if !referenceText.isEmpty {
                    MoriIOSReadingTools(
                        accent: store.accent.textColor,
                        zh: zh,
                        isCreatingSideChat: store.isCreatingSideChat,
                        gutter: gutter,
                        onQuote: {
                            router.quoteAndReturnToChat(referenceText, in: store)
                        },
                        onSideChat: {
                            guard store.connectionState.isConnected else {
                                store.showToast(zh ? "未连接到服务，暂时无法新建旁聊" : "Offline — cannot start side chat")
                                return
                            }
                            router.startSideChat(topic: documentTitle, initialDraft: referenceText, in: store)
                        }
                    )
                }
            }
            .background(MoriStyle.canvas)
        }
        .sheet(isPresented: $showSourcesSheet) {
            sourcesSheet
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $showVersionsSheet) {
            profileVersionsSheet
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .alert(item: $pendingAction) { op in
            Alert(
                title: Text(op == .revoke
                            ? (zh ? "撤销这条记忆？" : "Revoke this memory?")
                            : (zh ? "从记忆和历史快照中彻底清除？" : "Purge memory and snapshots?")),
                primaryButton: .destructive(Text(zh ? "确认" : "Confirm")) {
                    guard let mem = resolvedMemory else { return }
                    Task {
                        if op == .revoke {
                            if await store.correctMemory(mem.id) { router.pop() }
                        } else {
                            await store.purgeMemory(mem.id)
                            router.pop()
                        }
                    }
                },
                secondaryButton: .cancel(Text(zh ? "取消" : "Cancel"))
            )
        }
    }

    private var metadataBar: some View {
        HStack(spacing: 16) {
            if !metaStamp.isEmpty {
                Text(metaStamp)
                    .font(.system(size: 13))
                    .monospacedDigit()
                    .foregroundStyle(MoriStyle.quiet)
                    .lineLimit(1)
            }

            if case .profile(let profile) = source {
                Button {
                    ChromaticHaptics.soft()
                    showVersionsSheet = true
                    Task { await loadIdentityVersions(profile) }
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "clock.arrow.circlepath")
                            .font(.system(size: 13))
                        Text(zh ? "上一版" : "Versions")
                            .font(.system(size: 13))
                    }
                    .foregroundStyle(MoriStyle.secondary)
                    .frame(minHeight: 40)
                }
                .buttonStyle(.plain)
            }

            if !sourceRefs.isEmpty {
                Button {
                    ChromaticHaptics.soft()
                    showSourcesSheet = true
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "link")
                            .font(.system(size: 13))
                        Text(zh ? "来源" : "Source")
                            .font(.system(size: 13))
                    }
                    .foregroundStyle(MoriStyle.secondary)
                    .frame(minHeight: 40)
                }
                .buttonStyle(.plain)
            }

            Spacer(minLength: 4)

            if let editTarget {
                MoriIconButton(
                    symbol: "square.and.pencil",
                    label: zh ? "编辑正文" : "Edit"
                ) {
                    router.push(.editor(editTarget))
                }
                .padding(.trailing, -10)
            }
        }
        .frame(minHeight: 44)
        .padding(.top, 4)
    }

    private func memoryActions(_ memory: MemoryDTO, busy: Bool) -> some View {
        HStack(spacing: 20) {
            Button(zh ? "纠正" : "Correct") {
                router.push(.editor(.memory(memory)))
            }
            .foregroundStyle(store.accent.textColor)

            Button(zh ? "撤销" : "Revoke") {
                pendingAction = .revoke
            }
            .foregroundStyle(MoriStyle.secondary)

            Button(zh ? "隐私清除" : "Purge") {
                pendingAction = .purge
            }
            .foregroundStyle(MoriStyle.danger)

            Spacer()
        }
        .buttonStyle(.plain)
        .font(.system(size: 13))
        .padding(.top, 20)
        .disabled(busy)
    }

    private func cognitiveDocMetaFooter(_ doc: CognitiveDocDTO) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            MoriIOSSectionHeader(title: zh ? "文档路径与可见域" : "Vault metadata", isFirst: true)
            Text(doc.relPath)
                .font(.system(size: 12, design: .monospaced))
                .foregroundStyle(MoriStyle.quiet)
                .textSelection(.enabled)
            let vis = doc.visibility?.kind ?? "global"
            Text("v\(doc.version) · \(doc.kind) · \(vis) · \(doc.state)")
                .font(.system(size: 12.5))
                .foregroundStyle(MoriStyle.secondary)
        }
        .padding(.top, 4)
    }

    private var sourcesSheet: some View {
        VStack(alignment: .leading, spacing: 0) {
            MoriIOSSheetHeader(title: zh ? "记忆来源" : "Sources") {
                showSourcesSheet = false
            }
            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(sourceRefs, id: \.self) { ref in
                        sourceRefRow(ref)
                    }
                }
                .padding(.horizontal, 23)
                .padding(.top, 8)
                .padding(.bottom, 24)
            }
            .scrollIndicators(.hidden)
        }
        .background(MoriStyle.canvas.ignoresSafeArea())
    }

    @ViewBuilder
    private func sourceRefRow(_ ref: String) -> some View {
        let sessionId = ref.hasPrefix("session:") ? String(ref.dropFirst("session:".count)) : nil
        if let sessionId, sessionId == store.mainSession?.id {
            MoriIOSAiryRow(
                title: zh ? "主对话" : "Main chat",
                subtitle: ref,
                minHeight: 54,
                leading: {
                    Image(systemName: "bubble.left")
                        .font(.system(size: 17, weight: .light))
                        .foregroundStyle(store.accent.color)
                        .frame(width: 24)
                }
            ) {
                showSourcesSheet = false
                router.switchPage(.chat)
            }
        } else if let sessionId, let side = store.sideChats.first(where: { $0.sessionId == sessionId }) {
            MoriIOSAiryRow(
                title: side.topic,
                subtitle: zh ? "旁聊" : "Side chat",
                minHeight: 54,
                leading: {
                    Image(systemName: "arrow.triangle.branch")
                        .font(.system(size: 17, weight: .light))
                        .foregroundStyle(store.accent.color)
                        .frame(width: 24)
                }
            ) {
                showSourcesSheet = false
                router.openSideChat(id: side.sessionId, in: store)
            }
        } else if store.workspaceFiles.contains(where: { $0.path == ref }) {
            MoriIOSAiryRow(
                title: (ref as NSString).lastPathComponent,
                subtitle: ref,
                minHeight: 54,
                leading: {
                    Image(systemName: "doc.text")
                        .font(.system(size: 17, weight: .light))
                        .foregroundStyle(store.accent.color)
                        .frame(width: 24)
                }
            ) {
                showSourcesSheet = false
                router.push(.file(path: ref))
            }
        } else {
            Text(ref)
                .font(.system(size: 13, design: .monospaced))
                .foregroundStyle(MoriStyle.secondary)
                .textSelection(.enabled)
                .padding(.vertical, 8)
        }
    }

    private var profileVersionsSheet: some View {
        VStack(alignment: .leading, spacing: 0) {
            MoriIOSSheetHeader(title: zh ? "历史版本" : "Version history") {
                showVersionsSheet = false
            }
            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 10) {
                    if loadingVersions {
                        ProgressView().frame(maxWidth: .infinity).padding(.vertical, 36)
                    } else if identityVersions.isEmpty {
                        Text(zh ? "暂无更早的历史版本。" : "No earlier versions available.")
                            .font(.system(size: 14))
                            .foregroundStyle(MoriStyle.quiet)
                            .padding(.top, 28)
                    } else if case .profile(let profile) = source {
                        ForEach(identityVersions) { ver in
                            HStack(spacing: 12) {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text("v\(ver.version)" + (ver.rationale.map { " · \($0)" } ?? ""))
                                        .font(.system(size: 14.5, weight: .medium))
                                        .foregroundStyle(MoriStyle.ink)
                                        .lineLimit(2)
                                    Text(LocalTimestampFormatter.dialogueHeader(from: ver.createdAt, isZh: zh))
                                        .font(.system(size: 12))
                                        .foregroundStyle(MoriStyle.quiet)
                                }
                                Spacer()
                                Button(zh ? "恢复此版" : "Restore") {
                                    Task {
                                        if await store.rollbackIdentityDoc(docKey: profile.rawValue, targetVersion: ver.version) {
                                            showVersionsSheet = false
                                        }
                                    }
                                }
                                .buttonStyle(.plain)
                                .font(.system(size: 13, weight: .medium))
                                .foregroundStyle(store.accent.textColor)
                                .disabled(store.isSavingIdentityDoc)
                            }
                            .padding(.vertical, 10)
                        }
                    }
                }
                .padding(.horizontal, 23)
                .padding(.top, 8)
                .padding(.bottom, 24)
            }
            .scrollIndicators(.hidden)
        }
        .background(MoriStyle.canvas.ignoresSafeArea())
    }

    private func loadIdentityVersions(_ profile: MoriProfile) async {
        let hadCache = !identityVersions.isEmpty
        if !hadCache { loadingVersions = true }
        defer { loadingVersions = false }
        try? await Task.sleep(for: .milliseconds(280))
        guard !Task.isCancelled else { return }
        if let detail = try? await store.api.getIdentityDocDetail(baseURL: store.serverURL, docKey: profile.rawValue) {
            identityVersions = detail.versions ?? []
        }
    }
}

// MARK: - Full-Screen In-Place Editor (.editor(target)) + If-Match Conflict Resolution

struct MoriIOSEditor: View {
    @ObservedObject var store: CompanionStore
    let router: MoriIOSRouter
    let target: MoriEditTarget

    @AppStorage("mori.fontSize") private var fontSize: Double = 16
    @AppStorage("mori.fontFamily") private var fontFamily: String = "system"
    @State private var titleDraft = ""
    @State private var originalTitle = ""
    @State private var original = ""
    @State private var draft = ""
    @State private var expectedHash: String?
    @State private var loading = false
    @State private var saving = false
    @State private var saveError: String?
    @State private var showDiscardDialog = false
    @State private var conflictPayload: ConflictPayloadDTO?
    @State private var showConflictSheet = false

    private static let memorySessions = BackendSessionRouter.makeSessions(requestTimeout: 30, resourceTimeout: 45)

    private var zh: Bool { store.language == .zh }
    private var isNewMemory: Bool {
        if case .newMemory = target { return true }
        return false
    }

    private var isCodeFile: Bool {
        if case .file(let file) = target { return file.category == 4 }
        return false
    }

    private var hasUnsavedChanges: Bool {
        if isNewMemory {
            return !titleDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                || !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        return draft != original || titleDraft != originalTitle
    }

    private var canSave: Bool {
        guard !loading, !saving, hasUnsavedChanges else { return false }
        if isNewMemory {
            return !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        if case .file = target { return true }
        return !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !store.isSavingIdentityDoc
    }

    private var headerTitle: String {
        isNewMemory ? (zh ? "新建记忆" : "New memory") : (zh ? "编辑正文" : "Edit")
    }

    var body: some View {
        GeometryReader { geo in
            let gutter = MoriIOSMetrics.gutter(for: geo.size.width)
            VStack(spacing: 0) {
                MoriIOSFullHeader(
                    title: headerTitle,
                    gutter: gutter,
                    backLabel: zh ? "返回" : "Back",
                    trailing: {
                        Button {
                            Task { await save(force: false) }
                        } label: {
                            Group {
                                if saving {
                                    ProgressView().controlSize(.small)
                                } else {
                                    Text(zh ? "保存" : "Save")
                                        .font(.system(size: 15, weight: .medium))
                                        .foregroundStyle(canSave ? store.accent.textColor : MoriStyle.dim)
                                }
                            }
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(!canSave)
                    },
                    onBack: {
                        if hasUnsavedChanges {
                            showDiscardDialog = true
                        } else {
                            router.pop()
                        }
                    }
                )

                if loading {
                    ProgressView()
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    VStack(alignment: .leading, spacing: 0) {
                        if isNewMemory {
                            TextField(
                                zh ? "标题" : "Title",
                                text: $titleDraft,
                                prompt: Text(zh ? "标题" : "Title").foregroundStyle(MoriStyle.dim)
                            )
                            .textFieldStyle(.plain)
                            .font(.system(size: 22, weight: .semibold))
                            .foregroundStyle(MoriStyle.ink)
                            .padding(.top, 12)
                            .padding(.bottom, 10)
                        } else if case .cognitiveDoc = target {
                            TextField(
                                zh ? "标题" : "Title",
                                text: $titleDraft,
                                prompt: Text(zh ? "标题" : "Title").foregroundStyle(MoriStyle.dim)
                            )
                            .textFieldStyle(.plain)
                            .font(.system(size: 22, weight: .semibold))
                            .foregroundStyle(MoriStyle.ink)
                            .padding(.top, 12)
                            .padding(.bottom, 10)
                        } else {
                            Text(target.displayTitle(zh))
                                .font(.system(size: 22, weight: .semibold))
                                .foregroundStyle(MoriStyle.ink)
                                .padding(.top, 12)
                                .padding(.bottom, 10)
                        }

                        if conflictPayload != nil, !saving {
                            HStack(spacing: 10) {
                                Image(systemName: "exclamationmark.triangle")
                                    .foregroundStyle(MoriStyle.danger)
                                Text(zh ? "文件已在外部更新，已保护双份内容。" : "File changed externally; both copies preserved.")
                                    .font(.system(size: 12.5))
                                    .foregroundStyle(MoriStyle.danger)
                                Spacer()
                                Button(zh ? "对比解决" : "Compare") {
                                    showConflictSheet = true
                                }
                                .buttonStyle(.plain)
                                .font(.system(size: 12.5, weight: .medium))
                                .foregroundStyle(store.accent.textColor)
                            }
                            .padding(.vertical, 8)
                        } else if let saveError {
                            Text(saveError)
                                .font(.system(size: 12.5))
                                .foregroundStyle(MoriStyle.danger)
                                .padding(.bottom, 8)
                        }

                        ZStack(alignment: .topLeading) {
                            if draft.isEmpty {
                                Text(zh ? "写下来…" : "Write here…")
                                    .font(editorFont)
                                    .foregroundStyle(MoriStyle.dim)
                                    .padding(.top, 8)
                                    .padding(.leading, 5)
                                    .allowsHitTesting(false)
                            }
                            TextEditor(text: $draft)
                                .font(editorFont)
                                .lineSpacing(6)
                                .foregroundStyle(MoriStyle.ink)
                                .scrollContentBackground(.hidden)
                                .scrollIndicators(.hidden)
                                .disabled(saving)
                        }
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                    }
                    .padding(.horizontal, gutter)
                    .padding(.bottom, 12)
                }
            }
            .background(MoriStyle.canvas)
        }
        .task { await loadInitial() }
        .confirmationDialog(
            zh ? "放弃修改？" : "Discard changes?",
            isPresented: $showDiscardDialog,
            titleVisibility: .visible
        ) {
            Button(zh ? "放弃修改" : "Discard changes", role: .destructive) {
                router.pop()
            }
            Button(zh ? "继续编辑" : "Keep editing", role: .cancel) {}
        } message: {
            Text(zh ? "未保存的内容将会丢失。" : "Your unsaved edits will be lost.")
        }
        .sheet(isPresented: $showConflictSheet) {
            if let payload = conflictPayload {
                MoriIOSConflictSheet(
                    title: target.displayTitle(zh),
                    diskContent: payload.diskContent ?? "",
                    draftContent: draft,
                    conflictPath: payload.conflictPath,
                    accent: store.accent,
                    zh: zh,
                    onAdoptDisk: {
                        let latest = payload.diskContent ?? ""
                        original = latest
                        draft = latest
                        expectedHash = payload.diskHash
                        conflictPayload = nil
                        showConflictSheet = false
                    },
                    onForceSave: { merged in
                        draft = merged
                        conflictPayload = nil
                        showConflictSheet = false
                        Task { await save(force: true) }
                    }
                )
            }
        }
    }

    private var editorFont: Font {
        if isCodeFile {
            return .system(size: max(13, CGFloat(fontSize) - 2), design: .monospaced)
        }
        return MoriStyle.readingFont(size: CGFloat(fontSize), family: fontFamily)
    }

    private func loadInitial() async {
        if case .cognitiveDoc(let doc) = target {
            let live = store.cognitiveDocs.first { $0.id == doc.id } ?? doc
            titleDraft = live.title
            originalTitle = live.title
        }
        if let text = target.immediateText(in: store) {
            original = text
            draft = text
            expectedHash = target.immediateHash(in: store)
            return
        }
        if case .file(let file) = target {
            loading = true
            defer { loading = false }
            try? await Task.sleep(for: .milliseconds(280))
            guard !Task.isCancelled else { return }
            let loaded = await store.loadWorkspaceFileDetail(path: file.path)
            guard !Task.isCancelled else { return }
            let text = loaded?.content ?? ""
            original = text
            draft = text
            expectedHash = loaded?.contentHash ?? file.contentHash
        }
    }

    private func save(force: Bool) async {
        guard force || canSave else { return }
        ChromaticHaptics.light()
        saving = true
        saveError = nil
        defer { saving = false }

        let outcome: SaveEditOutcome
        switch target {
        case .profile(let doc):
            outcome = await store.saveIdentityDocChecked(
                docKey: doc.id,
                content: draft,
                expectedHash: expectedHash,
                force: force
            )
        case .memory(let memory):
            let clean = draft.trimmingCharacters(in: .whitespacesAndNewlines)
            outcome = await store.correctMemory(memory.id, correctedTruth: clean)
                ? .saved
                : .failed(zh ? "保存失败，草稿已保留。" : "Save failed. Draft preserved.")
        case .file(let file):
            outcome = await store.saveWorkspaceFileChecked(
                path: file.path,
                content: draft,
                expectedHash: expectedHash,
                force: force
            )
        case .cognitiveDoc(let doc):
            let cleanTitle = titleDraft.trimmingCharacters(in: .whitespacesAndNewlines)
            outcome = await store.saveCognitiveDocChecked(
                id: doc.id,
                title: cleanTitle.isEmpty ? doc.title : cleanTitle,
                body: draft,
                expectedHash: expectedHash,
                force: force
            )
        case .newMemory:
            let cleanTitle = titleDraft.trimmingCharacters(in: .whitespacesAndNewlines)
            let cleanBody = draft.trimmingCharacters(in: .whitespacesAndNewlines)
            let content = cleanTitle.isEmpty ? cleanBody : "\(cleanTitle)\n\n\(cleanBody)"
            outcome = await createMemoryViaBackend(content: content)
        }

        switch outcome {
        case .saved:
            store.showToast(zh ? "已保存" : "Saved")
            router.pop()
        case .conflict(let payload):
            conflictPayload = payload
            showConflictSheet = true
        case .failed(let message):
            saveError = message.isEmpty ? (zh ? "保存失败，草稿已保留。" : "Could not save. Draft preserved.") : message
        }
    }

    private struct MemoryAddResponseDTO: Decodable {
        let memory: MemoryDTO?
        let blockedReason: String?
    }

    /// Calls the real backend `POST /api/memories` endpoint and refreshes `store.memories` & vault.
    private func createMemoryViaBackend(content: String) async -> SaveEditOutcome {
        let trimmedBase = store.serverURL
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let root = URL(string: trimmedBase),
              let url = URL(string: "/api/memories", relativeTo: root) else {
            return .failed(zh ? "无效的服务地址" : "Invalid server URL")
        }
        do {
            var req = URLRequest(url: url)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.setValue(ClientDeviceIdentity.deviceId, forHTTPHeaderField: "X-Mori-Device-Id")
            req.setValue(ClientDeviceIdentity.platform, forHTTPHeaderField: "X-Mori-Platform")
            req.setValue(ClientDeviceIdentity.deviceName, forHTTPHeaderField: "X-Mori-Device-Name")
            req.setValue(ClientDeviceIdentity.clientVersion, forHTTPHeaderField: "X-Mori-Client-Version")
            let tok = store.apiToken.trimmingCharacters(in: .whitespacesAndNewlines)
            if !tok.isEmpty {
                req.setValue("Bearer \(tok)", forHTTPHeaderField: "Authorization")
            }
            let body: [String: Any] = [
                "kind": "fact",
                "content": content,
                "dataClass": "personal",
            ]
            req.httpBody = try JSONSerialization.data(withJSONObject: body, options: [])
            let session = BackendSessionRouter.isDirectLocalHost(url) ? Self.memorySessions.direct : Self.memorySessions.remote
            let (data, response) = try await session.data(for: req)
            guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
                let code = (response as? HTTPURLResponse)?.statusCode ?? 0
                let msg = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
                    ?? (zh ? "保存失败（HTTP \(code)）" : "Save failed (HTTP \(code))")
                return .failed(msg)
            }
            // Backend returns HTTP 200 with `{ memory: null, blockedReason: "..." }` when policy rejects persistence.
            if let decoded = try? JSONDecoder().decode(MemoryAddResponseDTO.self, from: data) {
                if let blocked = decoded.blockedReason?.trimmingCharacters(in: .whitespacesAndNewlines), !blocked.isEmpty {
                    return .failed(blocked)
                }
                guard decoded.memory != nil else {
                    return .failed(zh ? "未能保存这条记忆，草稿已保留。" : "Memory was not saved. Your draft is still here.")
                }
            } else {
                let rawObj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
                if let blocked = (rawObj?["blockedReason"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !blocked.isEmpty {
                    return .failed(blocked)
                }
                if rawObj?["memory"] == nil || rawObj?["memory"] is NSNull {
                    return .failed(zh ? "未能保存这条记忆，草稿已保留。" : "Memory was not saved. Your draft is still here.")
                }
            }
            if let bundle = try? await store.api.listMemoryBundle(baseURL: store.serverURL) {
                store.memories = bundle.memories
                store.memoryCorrections = bundle.corrections ?? store.memoryCorrections
            }
            await store.refreshCognitiveVault()
            return .saved
        } catch {
            return .failed(error.localizedDescription)
        }
    }
}

// MARK: - Compact iPhone Conflict Resolution Sheet (If-Match & 1C Vault)

struct MoriIOSConflictSheet: View {
    let title: String
    let diskContent: String
    let draftContent: String
    let conflictPath: String?
    let accent: ChromaticAccent
    let zh: Bool
    let onAdoptDisk: () -> Void
    let onForceSave: (String) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var tab = 0 // 0: Disk, 1: Draft, 2: Manual Merge
    @State private var merged = ""

    private var diffSummary: (added: Int, removed: Int) {
        let oldSet = Set(diskContent.components(separatedBy: .newlines))
        let newSet = Set(draftContent.components(separatedBy: .newlines))
        return (newSet.subtracting(oldSet).count, oldSet.subtracting(newSet).count)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            MoriIOSSheetHeader(title: zh ? "解决编辑冲突" : "Resolve conflict") {
                dismiss()
            }

            VStack(alignment: .leading, spacing: 12) {
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.system(size: 16))
                        .foregroundStyle(MoriStyle.danger)
                        .padding(.top, 2)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(title)
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(MoriStyle.ink)
                        let delta = diffSummary
                        Text(zh
                             ? "文件已在外部更新（草稿较磁盘 +\(delta.added) / -\(delta.removed) 行），双份均已安全保留。"
                             : "Updated externally (+\(delta.added)/-\(delta.removed) lines). Both copies preserved.")
                            .font(.system(size: 12.5))
                            .foregroundStyle(MoriStyle.secondary)
                    }
                }

                if let conflictPath, !conflictPath.isEmpty {
                    Text((zh ? "冲突副本：" : "Backup: ") + conflictPath)
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(MoriStyle.quiet)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }

                Picker("", selection: $tab) {
                    Text(zh ? "磁盘最新版" : "On disk").tag(0)
                    Text(zh ? "你的草稿" : "Your draft").tag(1)
                    Text(zh ? "手工合并" : "Merge").tag(2)
                }
                .pickerStyle(.segmented)
                .onChange(of: tab) { _, newValue in
                    if newValue == 2 && merged.isEmpty {
                        merged = diskContent + "\n\n---\n\n" + draftContent
                    }
                }

                if tab == 0 {
                    diffLinesView(text: diskContent, compareAgainst: draftContent)
                } else if tab == 1 {
                    diffLinesView(text: draftContent, compareAgainst: diskContent)
                } else {
                    TextEditor(text: $merged)
                        .font(.system(size: 13.5, design: .monospaced))
                        .lineSpacing(4)
                        .foregroundStyle(MoriStyle.ink)
                        .scrollContentBackground(.hidden)
                        .scrollIndicators(.hidden)
                        .padding(10)
                        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }

                VStack(spacing: 10) {
                    Button {
                        ChromaticHaptics.light()
                        onForceSave(tab == 2 ? merged : draftContent)
                        dismiss()
                    } label: {
                        Text(tab == 2 ? (zh ? "保存合并结果" : "Save merged") : (zh ? "保留我的草稿覆盖" : "Save my draft"))
                            .font(.system(size: 15, weight: .medium))
                            .foregroundStyle(MoriStyle.canvas)
                            .frame(maxWidth: .infinity)
                            .frame(height: 44)
                            .background(MoriStyle.ink, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
                    }
                    .buttonStyle(.plain)

                    Button {
                        ChromaticHaptics.soft()
                        onAdoptDisk()
                        dismiss()
                    } label: {
                        Text(zh ? "采用磁盘最新版本" : "Adopt disk version")
                            .font(.system(size: 14, weight: .medium))
                            .foregroundStyle(MoriStyle.ink)
                            .frame(maxWidth: .infinity)
                            .frame(height: 42)
                            .background(MoriStyle.bubble, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
                    }
                    .buttonStyle(.plain)
                }
                .padding(.top, 4)
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 20)
        }
        .background(MoriStyle.canvas.ignoresSafeArea())
    }

    private func diffLinesView(text: String, compareAgainst other: String) -> some View {
        let otherLines = Set(other.components(separatedBy: .newlines))
        let lines = text.components(separatedBy: .newlines)
        return ScrollView(.vertical, showsIndicators: false) {
            LazyVStack(alignment: .leading, spacing: 2) {
                ForEach(Array(lines.enumerated()), id: \.offset) { idx, line in
                    let differs = !line.trimmingCharacters(in: .whitespaces).isEmpty && !otherLines.contains(line)
                    Text(verbatim: line.isEmpty ? " " : line)
                        .font(.system(size: 12.5, design: .monospaced))
                        .foregroundStyle(MoriStyle.ink)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(differs ? accent.color.opacity(0.12) : .clear, in: RoundedRectangle(cornerRadius: 4))
                        .id(idx)
                }
            }
            .padding(10)
        }
        .scrollIndicators(.hidden)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(MoriStyle.line, lineWidth: 0.7)
        )
    }
}

struct MoriIOSVaultConflictSheet: View {
    @ObservedObject var store: CompanionStore
    let conflict: CognitiveConflictDTO

    private var zh: Bool { store.language == .zh }

    var body: some View {
        MoriIOSConflictSheet(
            title: conflict.title,
            diskContent: conflict.localBody,
            draftContent: conflict.conflictBody,
            conflictPath: conflict.relPath,
            accent: store.accent,
            zh: zh,
            onAdoptDisk: {
                Task { _ = await store.resolveCognitiveConflict(relPath: conflict.relPath, action: "keep_local") }
            },
            onForceSave: { text in
                let action = text == conflict.conflictBody ? "use_conflict" : "save_merged"
                Task {
                    _ = await store.resolveCognitiveConflict(
                        relPath: conflict.relPath,
                        action: action,
                        mergedBody: action == "save_merged" ? text : nil
                    )
                }
            }
        )
    }
}

// MARK: - Full-Screen Photo Lightbox (.photo(path:))

@MainActor
private final class MoriIOSWorkspaceImagesCache {
    private var lastFiles: [WorkspaceFileItemDTO] = []
    private var hasComputed = false
    private var cachedImages: [WorkspaceFileItemDTO] = []

    private func sameBuffer(_ a: [WorkspaceFileItemDTO], _ b: [WorkspaceFileItemDTO]) -> Bool {
        guard a.count == b.count else { return false }
        if a.isEmpty { return true }
        let addrA = a.withUnsafeBufferPointer(\.baseAddress)
        let addrB = b.withUnsafeBufferPointer(\.baseAddress)
        return addrA != nil && addrA == addrB
    }

    func images(from files: [WorkspaceFileItemDTO]) -> [WorkspaceFileItemDTO] {
        if hasComputed && sameBuffer(files, lastFiles) {
            return cachedImages
        }
        if hasComputed && files == lastFiles {
            lastFiles = files
            return cachedImages
        }
        lastFiles = files
        hasComputed = true
        cachedImages = files
            .filter(\.isImage)
            .sorted { $0.updatedAt > $1.updatedAt }
        return cachedImages
    }
}

struct MoriIOSPhotoViewer: View {
    @ObservedObject var store: CompanionStore
    let router: MoriIOSRouter
    let initialPath: String

    @State private var currentPath: String
    @State private var decodedImage: MoriPlatformImage?
    @State private var loading: Bool
    @State private var failed = false
    @State private var zoomScale: CGFloat = 1
    @State private var lastZoomScale: CGFloat = 1
    @State private var panOffset: CGSize = .zero
    @State private var lastPanOffset: CGSize = .zero
    @State private var imagesCache = MoriIOSWorkspaceImagesCache()

    init(store: CompanionStore, router: MoriIOSRouter, initialPath: String) {
        self.store = store
        self.router = router
        self.initialPath = initialPath
        self._currentPath = State(initialValue: initialPath)
        let preloaded = WorkspaceImageCache.shared.cachedDecodedImage(
            baseURL: store.serverURL,
            workspacePath: initialPath,
            maxPixelSize: 2048
        )
        self._decodedImage = State(initialValue: preloaded)
        self._loading = State(initialValue: preloaded == nil)
    }

    private var zh: Bool { store.language == .zh }

    private var currentFile: WorkspaceFileItemDTO? {
        store.workspaceFiles.first { $0.path == currentPath }
    }

    private var basename: String {
        currentFile?.basename ?? (currentPath as NSString).lastPathComponent
    }

    private var displayTitle: String {
        let stem = (basename as NSString).deletingPathExtension
        return stem.isEmpty ? basename : stem
    }

    private var quoteText: String {
        (zh ? "工作区图片：" : "Workspace photo: ") + currentPath
    }

    var body: some View {
        GeometryReader { geo in
            let gutter = MoriIOSMetrics.gutter(for: geo.size.width)
            VStack(spacing: 0) {
                MoriIOSFullHeader(
                    title: displayTitle,
                    gutter: gutter,
                    backLabel: zh ? "返回" : "Back",
                    trailing: {
                        ExportFileButton(filename: basename, isArtifact: false, isZh: zh) {
                            await loadRawData(for: currentPath)
                        }
                        .labelStyle(.iconOnly)
                        .font(.system(size: 18, weight: .light))
                        .foregroundStyle(MoriStyle.secondary)
                        .frame(width: 44, height: 44)
                        .padding(.trailing, -10)
                    },
                    onBack: { router.pop() }
                )

                // Adaptive Light/Dark Pinch-Zoom Canvas
                ZStack {
                    MoriStyle.canvas

                    if let decodedImage {
                        Image(uiImage: decodedImage)
                            .resizable()
                            .scaledToFit()
                            .clipShape(RoundedRectangle(cornerRadius: zoomScale > 1.02 ? 0 : 16, style: .continuous))
                            .padding(.horizontal, zoomScale > 1.02 ? 0 : gutter)
                            .scaleEffect(zoomScale)
                            .offset(panOffset)
                            .gesture(
                                MagnifyGesture()
                                    .onChanged { value in
                                        zoomScale = min(5.0, max(1.0, lastZoomScale * value.magnification))
                                    }
                                    .onEnded { _ in
                                        if zoomScale <= 1.02 {
                                            withAnimation(.easeOut(duration: 0.2)) {
                                                zoomScale = 1
                                                lastZoomScale = 1
                                                panOffset = .zero
                                                lastPanOffset = .zero
                                            }
                                        } else {
                                            lastZoomScale = zoomScale
                                        }
                                    }
                            )
                            .simultaneousGesture(
                                DragGesture(minimumDistance: 6)
                                    .onChanged { value in
                                        guard zoomScale > 1.02 else { return }
                                        panOffset = CGSize(
                                            width: lastPanOffset.width + value.translation.width,
                                            height: lastPanOffset.height + value.translation.height
                                        )
                                    }
                                    .onEnded { _ in
                                        guard zoomScale > 1.02 else { return }
                                        lastPanOffset = panOffset
                                    }
                            )
                            .onTapGesture(count: 2) {
                                ChromaticHaptics.soft()
                                withAnimation(.easeOut(duration: 0.22)) {
                                    if zoomScale > 1.2 {
                                        zoomScale = 1
                                        lastZoomScale = 1
                                        panOffset = .zero
                                        lastPanOffset = .zero
                                    } else {
                                        zoomScale = 2.4
                                        lastZoomScale = 2.4
                                    }
                                }
                            }
                    } else if loading {
                        ProgressView()
                    } else if failed {
                        MoriIOSEmptyState(
                            message: zh ? "图片暂时无法加载" : "Image unavailable",
                            accent: store.accent.color,
                            actionTitle: zh ? "重试" : "Retry"
                        ) {
                            Task { await reloadCurrentImage() }
                        }
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .clipped()

                // Bottom Thumbnail Rail
                let railItems = imagesCache.images(from: store.workspaceFiles)
                if railItems.count > 1 {
                    let serverURL = store.serverURL
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 10) {
                            ForEach(railItems) { item in
                                let selected = item.path == currentPath
                                Button {
                                    guard item.path != currentPath else { return }
                                    ChromaticHaptics.soft()
                                    currentPath = item.path
                                    zoomScale = 1
                                    lastZoomScale = 1
                                    panOffset = .zero
                                    lastPanOffset = .zero
                                } label: {
                                    MoriIOSPhotoRailThumb(serverURL: serverURL, path: item.path, api: store.api)
                                        .equatable()
                                        .frame(width: 54, height: 54)
                                        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                                        .overlay(
                                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                                .strokeBorder(selected ? store.accent.color : .clear, lineWidth: 2)
                                                .padding(-3)
                                        )
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel(item.basename)
                            }
                        }
                        .padding(.horizontal, gutter)
                        .padding(.vertical, 12)
                    }
                    .scrollIndicators(.hidden)
                    .background(MoriStyle.canvas)
                }

                MoriIOSReadingTools(
                    accent: store.accent.textColor,
                    zh: zh,
                    isCreatingSideChat: store.isCreatingSideChat,
                    gutter: gutter,
                    onQuote: {
                        router.quoteAndReturnToChat(quoteText, in: store)
                    },
                    onSideChat: {
                        guard store.connectionState.isConnected else {
                            store.showToast(zh ? "未连接到服务，暂时无法新建旁聊" : "Offline — cannot start side chat")
                            return
                        }
                        router.startSideChat(topic: displayTitle, initialDraft: quoteText, in: store)
                    }
                )
            }
            .background(MoriStyle.canvas)
        }
        .task(id: "\(store.serverURL)|\(currentPath)") {
            await reloadCurrentImage()
        }
    }

    private func reloadCurrentImage() async {
        let base = store.serverURL
        let path = currentPath
        if let hit = WorkspaceImageCache.shared.cachedDecodedImage(
            baseURL: base,
            workspacePath: path,
            maxPixelSize: 2048
        ) {
            decodedImage = hit
            loading = false
            failed = false
            return
        }
        loading = true
        failed = false
        var decoded = await WorkspaceImageCache.shared.loadDecodedImage(
            baseURL: base,
            workspacePath: path,
            maxPixelSize: 2048
        )
        if decoded == nil && !Task.isCancelled {
            if let downloaded = await store.downloadWorkspaceFileData(path: path) {
                WorkspaceImageCache.shared.store(data: downloaded, baseURL: base, workspacePath: path)
                decoded = await WorkspaceImageCache.shared.loadDecodedImage(
                    baseURL: base,
                    workspacePath: path,
                    maxPixelSize: 2048
                )
                if decoded == nil && !Task.isCancelled {
                    decoded = await WorkspaceImageCache.decodeImageOffMain(from: downloaded, maxPixelSize: 2048)
                }
            }
        }
        guard !Task.isCancelled else { return }
        decodedImage = decoded
        loading = false
        failed = decoded == nil
    }

    private func loadRawData(for path: String) async -> Data? {
        if let cached = await WorkspaceImageCache.shared.load(baseURL: store.serverURL, workspacePath: path) {
            return cached
        }
        if let downloaded = await store.downloadWorkspaceFileData(path: path) {
            WorkspaceImageCache.shared.store(data: downloaded, baseURL: store.serverURL, workspacePath: path)
            return downloaded
        }
        return nil
    }
}

private struct MoriIOSPhotoRailThumb: View, Equatable {
    let serverURL: String
    let path: String
    let api: AssistantAPIClient
    @State private var decodedImage: MoriPlatformImage?

    init(serverURL: String, path: String, api: AssistantAPIClient) {
        self.serverURL = serverURL
        self.path = path
        self.api = api
        let cached = WorkspaceImageCache.shared.cachedDecodedImage(
            baseURL: serverURL,
            workspacePath: path,
            maxPixelSize: 180
        )
        self._decodedImage = State(initialValue: cached)
    }

    static func == (lhs: MoriIOSPhotoRailThumb, rhs: MoriIOSPhotoRailThumb) -> Bool {
        lhs.serverURL == rhs.serverURL && lhs.path == rhs.path
    }

    var body: some View {
        ZStack {
            MoriStyle.bubble
            if let decodedImage {
                Image(uiImage: decodedImage).resizable().scaledToFill()
            } else {
                Image(systemName: "photo")
                    .font(.system(size: 14, weight: .light))
                    .foregroundStyle(MoriStyle.dim)
            }
        }
        .task(id: "\(serverURL)|\(path)") {
            if let hit = WorkspaceImageCache.shared.cachedDecodedImage(
                baseURL: serverURL,
                workspacePath: path,
                maxPixelSize: 180
            ) {
                decodedImage = hit
                return
            }
            var decoded = await WorkspaceImageCache.shared.loadDecodedImage(
                baseURL: serverURL,
                workspacePath: path,
                maxPixelSize: 180
            )
            if decoded == nil && !Task.isCancelled {
                if let downloaded = try? await api.downloadWorkspaceFile(baseURL: serverURL, path: path) {
                    WorkspaceImageCache.shared.store(data: downloaded, baseURL: serverURL, workspacePath: path)
                    decoded = await WorkspaceImageCache.shared.loadDecodedImage(
                        baseURL: serverURL,
                        workspacePath: path,
                        maxPixelSize: 180
                    )
                    if decoded == nil && !Task.isCancelled {
                        decoded = await WorkspaceImageCache.decodeImageOffMain(from: downloaded, maxPixelSize: 180)
                    }
                }
            }
            if !Task.isCancelled, let decoded {
                decodedImage = decoded
            }
        }
    }
}

// MARK: - Full-Screen Memory Changes Log (.memoryChanges)

struct MoriIOSMemoryChangesView: View {
    @ObservedObject var store: CompanionStore
    let router: MoriIOSRouter

    @State private var events: [AuditEventDTO] = []
    @State private var loading = false

    private var zh: Bool { store.language == .zh }

    private var identityEvents: [AuditEventDTO] {
        events.filter { $0.eventType.hasPrefix("identity.") }
    }

    var body: some View {
        GeometryReader { geo in
            let gutter = MoriIOSMetrics.gutter(for: geo.size.width)
            let idEvents = identityEvents
            VStack(spacing: 0) {
                MoriIOSFullHeader(
                    title: zh ? "记忆变化" : "Memory changes",
                    gutter: gutter,
                    backLabel: zh ? "返回" : "Back"
                ) {
                    router.pop()
                }

                ScrollView(.vertical, showsIndicators: false) {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        if loading && store.memoryCorrections.isEmpty && idEvents.isEmpty {
                            ProgressView()
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 80)
                        } else if store.memoryCorrections.isEmpty && idEvents.isEmpty {
                            MoriIOSEmptyState(
                                message: zh ? "还没有记忆或档案变化记录" : "No memory or profile changes yet",
                                accent: store.accent.color
                            )
                        } else {
                            if !store.memoryCorrections.isEmpty {
                                MoriIOSSectionHeader(title: zh ? "记忆纠正与防复生" : "Corrections", isFirst: true)
                                ForEach(store.memoryCorrections) { item in
                                    VStack(alignment: .leading, spacing: 6) {
                                        Text((zh ? "长期记忆 · " : "Memory · ") + LocalTimestampFormatter.dialogueHeader(from: item.createdAt, isZh: zh))
                                            .font(.system(size: 12.5))
                                            .foregroundStyle(MoriStyle.quiet)
                                        Text(item.rejectedClaim)
                                            .font(.system(size: 14))
                                            .strikethrough()
                                            .foregroundStyle(MoriStyle.quiet)
                                        if let truth = item.correctedTruth, !truth.isEmpty {
                                            Text(truth)
                                                .font(.system(size: 16, weight: .medium))
                                                .foregroundStyle(MoriStyle.ink)
                                                .lineSpacing(4)
                                        }
                                    }
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .padding(.vertical, 14)
                                }
                            }

                            if !idEvents.isEmpty {
                                MoriIOSSectionHeader(
                                    title: zh ? "档案变更记录" : "Profile revisions",
                                    isFirst: store.memoryCorrections.isEmpty
                                )
                                ForEach(idEvents) { ev in
                                    VStack(alignment: .leading, spacing: 5) {
                                        Text(eventMeta(ev))
                                            .font(.system(size: 12.5))
                                            .foregroundStyle(MoriStyle.quiet)
                                        Text(eventTitle(ev))
                                            .font(.system(size: 16, weight: .medium))
                                            .foregroundStyle(MoriStyle.ink)
                                        if let rationale = ev.payload?["rationale"]?.stringValue, !rationale.isEmpty {
                                            Text(rationale)
                                                .font(.system(size: 14))
                                                .foregroundStyle(MoriStyle.secondary)
                                                .lineSpacing(4)
                                        }
                                    }
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .padding(.vertical, 14)
                                }
                            }
                        }
                    }
                    .padding(.horizontal, gutter)
                    .padding(.top, 10)
                    .padding(.bottom, 28)
                }
                .scrollIndicators(.hidden)
                .refreshable { await loadEvents() }
            }
            .background(MoriStyle.canvas)
        }
        .task { await loadEvents(deferForTransition: !store.memoryCorrections.isEmpty || !events.isEmpty) }
    }

    private func loadEvents(deferForTransition: Bool = false) async {
        let hasVisible = !store.memoryCorrections.isEmpty || !events.isEmpty
        if !hasVisible { loading = true }
        defer { loading = false }
        if deferForTransition {
            try? await Task.sleep(for: .milliseconds(280))
            guard !Task.isCancelled else { return }
        }
        if let loaded = try? await store.api.listAuditEvents(baseURL: store.serverURL, limit: 80) {
            events = loaded
        }
    }

    private func eventMeta(_ ev: AuditEventDTO) -> String {
        let key = ev.payload?["key"]?.stringValue ?? ""
        let stamp = LocalTimestampFormatter.dialogueHeader(from: ev.createdAt, isZh: zh)
        return [key.isEmpty ? nil : key, stamp.isEmpty ? nil : stamp].compactMap { $0 }.joined(separator: " · ")
    }

    private func eventTitle(_ ev: AuditEventDTO) -> String {
        let key = ev.payload?["key"]?.stringValue ?? ""
        let docName = MoriProfile(rawValue: key)?.title(zh) ?? (key.isEmpty ? (zh ? "档案" : "Profile") : key)
        switch ev.eventType {
        case "identity.updated": return zh ? "更新了「\(docName)」" : "Updated \(docName)"
        case "identity.proposed": return zh ? "提议调整「\(docName)」" : "Proposed change to \(docName)"
        case "identity.proposal_approved": return zh ? "批准了档案变更" : "Approved profile change"
        case "identity.proposal_rejected": return zh ? "拒绝了档案变更" : "Rejected profile change"
        default: return ev.eventType
        }
    }
}
#endif

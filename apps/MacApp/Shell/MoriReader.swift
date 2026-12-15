import SwiftUI

struct MoriLibraryInspector: View {
    @ObservedObject var store: CompanionStore
    @Binding var state: MoriLibraryState
    let shelf: MoriShelf
    let height: CGFloat
    let close: () -> Void
    let expand: () -> Void
    @Environment(\.recordMoriVisit) private var visit
    private var zh: Bool { store.language == .zh }
    private var preview: Bool { shelf.profile == nil && !state.expanded }
    private var heading: String {
        if !preview { return shelf.files ? (zh ? "文件信息" : "File info") : (zh ? "相关内容" : "Related") }
        return shelf.files ? (zh ? "文件预览" : "Preview") : (zh ? "记忆预览" : "Memory")
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 1) {
                Text(heading).font(.system(size: 13.5, weight: .medium)).lineLimit(1)
                Spacer(minLength: 0)
                if preview, let i = shelf.current {
                    if shelf.ids.count > 1 {
                        step(i, -1)
                        Text("\(i + 1) / \(shelf.ids.count)").font(.system(size: 11).monospacedDigit()).foregroundStyle(MoriStyle.quiet)
                        step(i, 1)
                    }
                    MoriIconButton(symbol: "arrow.up.left.and.arrow.down.right", label: zh ? "展开阅读" : "Expand") {
                        select(i); expand()
                    }
                }
                MoriIconButton(symbol: "xmark", label: zh ? "收起右栏" : "Close inspector", action: close)
            }.padding(.leading, 20).padding(.trailing, 12).frame(height: height)
            if preview {
                MoriReader(store: store, shelf: shelf, compact: true).id(shelf.selected).padding(.horizontal, 20)
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 22) {
                        if let file = shelf.file {
                            Text(file.path).textSelection(.enabled).lineSpacing(4)
                            Text(ByteFormatHelper.format(file.sizeBytes) + " · " + LocalTimestampFormatter.dialogueHeader(from: file.updatedAt, isZh: zh))
                                .font(.caption).foregroundStyle(MoriStyle.quiet)
                            if file.snapshotsCount > 0 {
                                Text(zh ? "有 \(file.snapshotsCount) 个历史版本" : "\(file.snapshotsCount) previous versions").foregroundStyle(MoriStyle.secondary)
                            }
                        } else {
                            Text(zh ? "相处方式" : "Profiles").font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
                            ForEach(MoriProfile.allCases.filter { $0 != shelf.profile }) { profile in
                                Button { state.profile = profile; state.clearSelection() } label: {
                                    HStack {
                                        Text(profile.title(zh)); Spacer()
                                        Text(profile.rawValue).font(.caption).foregroundStyle(MoriStyle.quiet)
                                    }.contentShape(Rectangle())
                                }.buttonStyle(.plain)
                            }
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading).padding(22)
                }
            }
        }
    }
    private func step(_ i: Int, _ offset: Int) -> some View {
        MoriIconButton(symbol: offset < 0 ? "chevron.left" : "chevron.right", label: offset < 0 ? (zh ? "上一项" : "Previous") : (zh ? "下一项" : "Next")) {
            select((i + offset + shelf.ids.count) % shelf.ids.count)
        }
    }
    private func select(_ i: Int) {
        let id = shelf.ids[i]; state.selection = id
        visit(shelf.files ? .file(id) : .memory(id))
    }
}

struct MoriProfilePage: View {
    @ObservedObject var store: CompanionStore
    let profile: MoriProfile
    private var zh: Bool { store.language == .zh }
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 19) {
                if let text = store.identityDocs.first(where: { $0.id == profile.id })?.content {
                    if !text.hasPrefix("# ") { Text(profile.title(zh)).font(.system(size: 21, weight: .semibold)) }
                    RichMarkdownView(content: text, accent: store.accent, isZh: zh).textSelection(.enabled)
                } else {
                    Text(zh ? "暂时无法读取档案" : "Profile unavailable").foregroundStyle(MoriStyle.quiet)
                }
            }.frame(maxWidth: MoriStyle.readingWidth, alignment: .leading).padding(.vertical, 22).frame(maxWidth: .infinity)
        }
    }
}

struct MoriReader: View {
    @ObservedObject var store: CompanionStore
    let shelf: MoriShelf
    let compact: Bool
    @State private var detail: WorkspaceFileDetailDTO?
    @State private var image: Image?
    @State private var failed = false
    @State private var retry = 0
    @State private var confirmation: Operation?
    private enum Operation: String, Identifiable {
        case undo, revoke, purge
        var id: String { rawValue }
        func title(_ zh: Bool) -> String {
            switch self {
            case .undo: return zh ? "恢复上一版本" : "Restore previous version"
            case .revoke: return zh ? "撤销这条记忆" : "Revoke memory"
            case .purge: return zh ? "从记忆和历史快照中彻底清除" : "Purge memory and snapshots"
            }
        }
    }
    private var zh: Bool { store.language == .zh }
    private var reference: String {
        if let detail { return (zh ? "工作区文件：" : "Workspace file: ") + detail.path + "\n" + String((detail.content ?? "").prefix(800)) }
        return shelf.memory?.content ?? ""
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if let detail { fileBody(detail) }
                    else if let memory = shelf.memory {
                        Text(LocalTimestampFormatter.dialogueHeader(from: memory.createdAt, isZh: zh)).font(.caption).foregroundStyle(MoriStyle.quiet)
                        RichMarkdownView(content: memory.content, accent: store.accent, isZh: zh, compact: compact).textSelection(.enabled)
                        HStack(spacing: 16) {
                            MoriEditButton(store: store, target: .memory(memory))
                            Button(zh ? "撤销" : "Revoke") { confirmation = .revoke }
                            Button(zh ? "隐私清除" : "Purge") { confirmation = .purge }
                        }.font(.system(size: 12)).buttonStyle(.plain).foregroundStyle(MoriStyle.secondary).disabled(store.busyMemoryIds.contains(memory.id))
                    } else if failed {
                        Text(zh ? "文件暂时不可用" : "File unavailable")
                        Button(zh ? "重试" : "Retry") { retry += 1 }
                    } else if shelf.file != nil || store.isLoadingWorkspaceFiles { ProgressView().controlSize(.small) }
                    else { Text(zh ? "内容暂时不可用" : "Content unavailable").foregroundStyle(MoriStyle.quiet) }
                }.frame(maxWidth: MoriStyle.readingWidth, alignment: .leading).frame(maxWidth: .infinity).padding(.vertical, 22)
            }
            if !reference.isEmpty && !store.isSideChatOpen {
                HStack(spacing: 10) {
                    Button { store.quotedText = reference; store.isHubOpen = false } label: {
                        Label(zh ? "引用到主对话" : "Quote in chat", systemImage: "quote.opening").foregroundStyle(store.accent.color)
                    }
                    Spacer()
                    Button { startSide() } label: {
                        Label(zh ? "发起旁聊" : "Side chat", systemImage: "arrow.triangle.branch").foregroundStyle(MoriStyle.secondary)
                    }.disabled(store.isCreatingSideChat)
                }.buttonStyle(.plain).font(.system(size: 12)).frame(maxWidth: MoriStyle.readingWidth).frame(height: 62)
            }
        }
        .task(id: "\(retry)|\(shelf.file?.updatedAt ?? "")") {
            guard let file = shelf.file else { return }
            failed = false; detail = nil; image = nil
            let loaded = await store.loadWorkspaceFileDetail(path: file.path)
            guard !Task.isCancelled else { return }
            detail = loaded; failed = loaded == nil
            if loaded?.isImage == true {
                let data = await store.downloadWorkspaceFileData(path: file.path)
                guard !Task.isCancelled else { return }
                image = data.flatMap(NativeImageCodec.makeSwiftUIImage); failed = image == nil
            }
        }
        .alert(item: $confirmation) { op in
            Alert(title: Text(op.title(zh) + (zh ? "？" : "?")), primaryButton: .destructive(Text(zh ? "确认" : "Confirm")) {
                Task {
                    switch op {
                    case .undo: if let file = shelf.file, await store.undoWorkspaceFile(path: file.path) { retry += 1 }
                    case .revoke: if let memory = shelf.memory { await store.correctMemory(memory.id) }
                    case .purge: if let memory = shelf.memory { await store.purgeMemory(memory.id) }
                    }
                }
            }, secondaryButton: .cancel())
        }
    }
    @ViewBuilder private func fileBody(_ file: WorkspaceFileDetailDTO) -> some View {
        VStack(spacing: 10) {
            let title = file.mimeType == "text/markdown" ? (file.basename as NSString).deletingPathExtension : file.basename
            Text(title).font(.system(size: compact ? 16 : 21, weight: .semibold)).multilineTextAlignment(.center).foregroundStyle(MoriStyle.ink).textSelection(.enabled)
            HStack(spacing: 12) {
                Text(LocalTimestampFormatter.dialogueHeader(from: file.updatedAt, isZh: zh))
                if let text = file.content { Button(zh ? "复制" : "Copy") { NativeClipboard.copy(text) } }
                ExportFileButton(filename: file.basename, isArtifact: false, isZh: zh) { await store.downloadWorkspaceFileData(path: file.path) }.labelStyle(.iconOnly).help(zh ? "导出保存" : "Save As")
                if let root = store.workspaceRoot, store.isLocalBackend {
                    let directory = URL(fileURLWithPath: root).resolvingSymlinksInPath()
                    let url = directory.appendingPathComponent(file.path).resolvingSymlinksInPath()
                    if url.path.hasPrefix(directory.path + "/"), FileManager.default.fileExists(atPath: url.path) {
                        Button { NSWorkspace.shared.activateFileViewerSelecting([url]) } label: { Image(systemName: "folder") }.help(zh ? "在访达中显示" : "Show in Finder")
                    }
                }
                if (file.snapshotsCount ?? 0) > 0 {
                    Button { confirmation = .undo } label: { Image(systemName: "clock.arrow.circlepath") }
                        .help(Operation.undo.title(zh)).accessibilityLabel(Operation.undo.title(zh)).disabled(store.busyWorkspacePaths.contains(file.path))
                }
            }
        }.buttonStyle(.plain).font(.system(size: 11.5)).foregroundStyle(MoriStyle.secondary).frame(maxWidth: .infinity).padding(.bottom, 8)
        if let text = file.content {
            if file.truncated == true { Text(zh ? "仅预览前 512 KB，导出可获取全文。" : "Preview limited to 512 KB. Export for the full file.").font(.caption) }
            if file.mimeType == "text/markdown" {
                let title = "# " + (file.basename as NSString).deletingPathExtension
                let body = text.hasPrefix(title + "\n") ? String(text.dropFirst(title.count)).trimmingCharacters(in: .newlines) : text
                RichMarkdownView(content: body, accent: store.accent, isZh: zh, compact: compact).textSelection(.enabled)
            } else if !compact && ["text/html", "image/svg+xml"].contains(file.mimeType) {
                HTMLArtifactCard(rawHTML: text, isSVG: file.mimeType == "image/svg+xml", accent: store.accent, isZh: zh)
            } else {
                Text(verbatim: text).font(.system(size: compact ? 13 : 15, design: file.mimeType == "text/plain" ? .default : .monospaced)).lineSpacing(5).textSelection(.enabled)
            }
        } else if let image { image.resizable().scaledToFit() }
        else if file.isImage && !failed { ProgressView().controlSize(.small) }
        else { Text(file.mimeType + " · " + ByteFormatHelper.format(file.sizeBytes)).foregroundStyle(MoriStyle.quiet) }
    }
    private func startSide() {
        let text = reference
        let topic = detail?.basename ?? String(text.prefix(42))
        Task {
            let ids = Set(store.sideChats.map(\.id))
            await store.createSideChat(topic: String(topic.prefix(60)))
            if let id = store.activeSideChatId, !ids.contains(id) { store.sideDraftTextBySession[id] = text + "\n" }
        }
    }
}

enum MoriEditTarget {
    case profile(MoriProfile), memory(MemoryDTO)
    @MainActor func text(in store: CompanionStore) -> String? {
        switch self {
        case .profile(let doc): return store.identityDocs.first { $0.id == doc.id }?.content
        case .memory(let memory): return store.memories.first { $0.id == memory.id }?.content
        }
    }
}

struct MoriEditButton: View {
    @ObservedObject var store: CompanionStore
    let target: MoriEditTarget
    @State private var editing = false
    private var zh: Bool { store.language == .zh }
    var body: some View {
        Button { editing = true } label: {
            switch target {
            case .profile: Image(systemName: "square.and.pencil").font(.system(size: 15, weight: .light)).frame(width: 30, height: 30).accessibilityLabel(zh ? "编辑档案" : "Edit profile")
            case .memory: Text(zh ? "纠正" : "Correct")
            }
        }.buttonStyle(.plain).foregroundStyle(MoriStyle.secondary).disabled(target.text(in: store) == nil)
            .sheet(isPresented: $editing) { MoriEditor(store: store, target: target, original: target.text(in: store) ?? "") }
    }
}

private struct MoriEditor: View {
    @ObservedObject var store: CompanionStore
    let target: MoriEditTarget
    @State private var original: String
    @State private var draft: String
    @State private var discard = false
    @State private var saving = false
    @State private var failed = false
    @Environment(\.dismiss) private var dismiss
    private var zh: Bool { store.language == .zh }
    private var changed: Bool { draft != original }
    private var conflict: Bool { target.text(in: store) != original }
    init(store: CompanionStore, target: MoriEditTarget, original: String) {
        self.store = store; self.target = target; _original = State(initialValue: original); _draft = State(initialValue: original)
    }
    var body: some View {
        VStack(spacing: 18) {
            HStack {
                Button(zh ? "取消" : "Cancel") { if changed { discard = true } else { dismiss() } }.keyboardShortcut(.cancelAction)
                Spacer()
                if case .profile(let doc) = target { Text(doc.title(zh)).fontWeight(.medium) }
                else { Text(zh ? "纠正记忆" : "Correct memory") }
                Spacer()
                Button(zh ? "保存" : "Save") { Task { await save() } }.keyboardShortcut("s").foregroundStyle(store.accent.color)
                    .disabled(!changed || conflict || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || store.isSavingIdentityDoc)
            }.buttonStyle(.plain)
            TextEditor(text: $draft).font(.system(size: 14)).lineSpacing(5).scrollContentBackground(.hidden)
            if conflict && !saving { Text(zh ? "原文已更新，请先复制草稿再重新打开。" : "The original changed. Copy your draft before reopening.") }
            else if failed { Text(zh ? "保存失败，草稿已保留。" : "Could not save. Your draft is still here.") }
        }.padding(26).frame(width: 510, height: 426).background(MoriStyle.canvas).disabled(saving)
            .interactiveDismissDisabled(changed || saving)
            .alert(zh ? "放弃未保存的修改？" : "Discard your changes?", isPresented: $discard) {
                Button(zh ? "继续编辑" : "Keep editing", role: .cancel) {}
                Button(zh ? "放弃" : "Discard", role: .destructive) { dismiss() }
            }
    }
    private func save() async {
        guard !saving, !conflict else { return }
        saving = true
        defer { saving = false }
        switch target {
        case .profile(let doc):
            await store.saveIdentityDoc(docKey: doc.id, content: draft)
            if target.text(in: store) == draft { dismiss() } else { failed = true }
        case .memory(let memory):
            if await store.correctMemory(memory.id, correctedTruth: draft.trimmingCharacters(in: .whitespacesAndNewlines)) { dismiss() } else { failed = true }
        }
    }
}

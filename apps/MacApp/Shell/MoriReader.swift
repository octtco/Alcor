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
    private var preview: Bool { shelf.profile == nil && !state.expanded && !state.showingChanges }
    private var heading: String {
        if state.showingChanges { return zh ? "关于变化" : "History" }
        if !preview {
            if shelf.files { return zh ? "文件信息" : "File info" }
            if shelf.memory != nil { return zh ? "记忆详情" : "Memory info" }
            return zh ? "相关内容" : "Related"
        }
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
                MoriReader(store: store, shelf: shelf, compact: true, onEdit: {
                    state.expanded = true
                    state.editing = true
                }).id(shelf.selected).padding(.horizontal, 20)
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 20) {
                        if let file = shelf.file {
                            fileInfo(file)
                        } else if let memory = shelf.memory {
                            memoryInfo(memory)
                        } else {
                            profileInfo
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading).padding(22)
                }
            }
        }
    }

    @ViewBuilder private func fileInfo(_ file: WorkspaceFileItemDTO) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(zh ? "路径" : "Path").font(.system(size: 11.5)).foregroundStyle(MoriStyle.quiet)
            Text(file.path).font(.system(size: 13)).textSelection(.enabled).lineSpacing(4)
        }
        VStack(alignment: .leading, spacing: 6) {
            Text(zh ? "信息" : "Details").font(.system(size: 11.5)).foregroundStyle(MoriStyle.quiet)
            Text(ByteFormatHelper.format(file.sizeBytes) + " · " + LocalTimestampFormatter.dialogueHeader(from: file.updatedAt, isZh: zh))
                .font(.system(size: 12.5)).foregroundStyle(MoriStyle.secondary)
            if file.snapshotsCount > 0 {
                Text(zh ? "有 \(file.snapshotsCount) 个历史快照，可随时撤销" : "\(file.snapshotsCount) reversible snapshots")
                    .font(.system(size: 12.5)).foregroundStyle(MoriStyle.secondary)
            }
        }
        if file.isText && !state.editing {
            Button { state.editing = true } label: {
                Label(zh ? "在中间栏编辑" : "Edit in place", systemImage: "square.and.pencil")
                    .font(.system(size: 12.5)).foregroundStyle(store.accent.textColor)
            }.buttonStyle(.plain)
        }
    }

    @ViewBuilder private func memoryInfo(_ memory: MemoryDTO) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(zh ? "类型与范围" : "Category & scope").font(.system(size: 11.5)).foregroundStyle(MoriStyle.quiet)
            let kindLabel: String = {
                switch memory.kind {
                case "fact": return zh ? "事实" : "Fact"
                case "preference": return zh ? "偏好" : "Preference"
                case "task_lesson": return zh ? "经验" : "Lesson"
                case "hypothesis": return zh ? "待核实" : "Hypothesis"
                default: return zh ? "长期记忆" : "Memory"
                }
            }()
            let classLabel: String = {
                switch memory.dataClass {
                case "restricted": return zh ? "私密" : "Restricted"
                case "public": return zh ? "公开" : "Public"
                default: return zh ? "个人" : "Personal"
                }
            }()
            Text([kindLabel, classLabel, memory.scope].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                .font(.system(size: 13)).foregroundStyle(MoriStyle.ink)
        }
        VStack(alignment: .leading, spacing: 6) {
            Text(zh ? "时间" : "Timestamps").font(.system(size: 11.5)).foregroundStyle(MoriStyle.quiet)
            Text((zh ? "记录于 " : "Recorded ") + LocalTimestampFormatter.dialogueHeader(from: memory.createdAt, isZh: zh))
                .font(.system(size: 12.5)).foregroundStyle(MoriStyle.secondary)
            if let updated = memory.updatedAt, updated != memory.createdAt {
                Text((zh ? "更新于 " : "Updated ") + LocalTimestampFormatter.dialogueHeader(from: updated, isZh: zh))
                    .font(.system(size: 12.5)).foregroundStyle(MoriStyle.secondary)
            }
        }
        if let refs = memory.sourceRefs, !refs.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Text(zh ? "来源" : "Sources").font(.system(size: 11.5)).foregroundStyle(MoriStyle.quiet)
                ForEach(refs, id: \.self) { ref in
                    sourceRow(ref)
                }
            }
        }
        let relatedCorrections = store.memoryCorrections.filter { $0.memoryId == memory.id }
        if !relatedCorrections.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Text(zh ? "修订记录" : "Corrections").font(.system(size: 11.5)).foregroundStyle(MoriStyle.quiet)
                ForEach(relatedCorrections) { c in
                    VStack(alignment: .leading, spacing: 3) {
                        Text(c.rejectedClaim).font(.system(size: 12)).strikethrough().foregroundStyle(MoriStyle.quiet)
                        if let truth = c.correctedTruth { Text(truth).font(.system(size: 12.5)).foregroundStyle(MoriStyle.ink) }
                    }
                    .padding(10).frame(maxWidth: .infinity, alignment: .leading)
                    .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
            }
        }
        if !state.editing {
            Button { state.editing = true } label: {
                Label(zh ? "纠正这条记忆" : "Correct memory", systemImage: "square.and.pencil")
                    .font(.system(size: 12.5)).foregroundStyle(store.accent.textColor)
            }.buttonStyle(.plain)
        }
    }

    @ViewBuilder private func sourceRow(_ ref: String) -> some View {
        let sessionId = ref.hasPrefix("session:") ? String(ref.dropFirst("session:".count)) : nil
        if let sessionId, sessionId == store.mainSession?.id {
            Button { store.isHubOpen = false } label: {
                Label(zh ? "主对话" : "Main chat", systemImage: "bubble.left")
                    .font(.system(size: 12.5)).foregroundStyle(store.accent.textColor)
            }.buttonStyle(.plain)
        } else if let sessionId, let side = store.sideChats.first(where: { $0.sessionId == sessionId }) {
            Button { store.openSideChat(id: side.sessionId) } label: {
                Label(side.topic, systemImage: "arrow.triangle.branch")
                    .font(.system(size: 12.5)).foregroundStyle(store.accent.textColor)
            }.buttonStyle(.plain)
        } else {
            Text(ref).font(.system(size: 12, design: .monospaced)).foregroundStyle(MoriStyle.secondary).lineLimit(2)
        }
    }

    @ViewBuilder private var profileInfo: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(zh ? "相处方式" : "Profiles").font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
            ForEach(MoriProfile.allCases.filter { $0 != shelf.profile }) { profile in
                Button { state.profile = profile; state.clearSelection() } label: {
                    HStack {
                        Text(profile.title(zh)).font(.system(size: 13))
                        Spacer()
                        Text(profile.rawValue).font(.caption).foregroundStyle(MoriStyle.quiet)
                    }.padding(.vertical, 4).contentShape(Rectangle())
                }.buttonStyle(.plain)
            }
        }
        VStack(alignment: .leading, spacing: 8) {
            Text(zh ? "历史记录" : "History").font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
            Button { state.showingChanges.toggle() } label: {
                HStack(spacing: 7) {
                    Image(systemName: "clock.arrow.circlepath").font(.system(size: 12.5, weight: .light))
                    Text(zh ? "记忆变化" : "Memory changes").font(.system(size: 13))
                    Spacer()
                    if !store.memoryCorrections.isEmpty {
                        Text("\(store.memoryCorrections.count)").font(.caption).monospacedDigit().foregroundStyle(MoriStyle.quiet)
                    }
                    Image(systemName: "chevron.right").font(.system(size: 10)).foregroundStyle(MoriStyle.quiet)
                }.padding(.vertical, 4).contentShape(Rectangle())
            }.buttonStyle(.plain).foregroundStyle(state.showingChanges ? store.accent.textColor : MoriStyle.ink)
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
    var onEdit: (() -> Void)? = nil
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
                            if let onEdit {
                                Button(zh ? "纠正" : "Correct", action: onEdit)
                            }
                            Button(zh ? "撤销" : "Revoke") { confirmation = .revoke }
                            Button(zh ? "隐私清除" : "Purge") { confirmation = .purge }
                        }.font(.system(size: 12)).buttonStyle(.plain).foregroundStyle(MoriStyle.secondary).disabled(store.busyMemoryIds.contains(memory.id))
                    } else if failed {
                        Text(zh ? "文件暂时不可用" : "File unavailable").foregroundStyle(MoriStyle.secondary)
                        Button(zh ? "重试" : "Retry") { retry += 1 }
                            .buttonStyle(.plain).font(.system(size: 12.5, weight: .medium)).foregroundStyle(store.accent.textColor)
                    } else if shelf.file != nil || store.isLoadingWorkspaceFiles { ProgressView().controlSize(.small) }
                    else { Text(zh ? "内容暂时不可用" : "Content unavailable").foregroundStyle(MoriStyle.quiet) }
                }.frame(maxWidth: MoriStyle.readingWidth, alignment: .leading).frame(maxWidth: .infinity).padding(.vertical, 22)
            }
            if !reference.isEmpty && !store.isSideChatOpen {
                HStack(spacing: 10) {
                    Button { store.quotedText = reference; store.isHubOpen = false } label: {
                        Label(zh ? "引用到主对话" : "Quote in chat", systemImage: "quote.opening").foregroundStyle(store.accent.textColor)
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
                if file.isText && file.truncated != true, let onEdit {
                    Button(zh ? "编辑" : "Edit", action: onEdit)
                }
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
            if file.truncated == true { Text(zh ? "仅预览前 512 KB，导出可获取全文。" : "Preview limited to 512 KB. Export for the full file.").font(.caption).foregroundStyle(MoriStyle.quiet) }
            if file.mimeType == "text/markdown" {
                let title = "# " + (file.basename as NSString).deletingPathExtension
                let body = text.hasPrefix(title + "\n") ? String(text.dropFirst(title.count)).trimmingCharacters(in: .newlines) : text
                RichMarkdownView(content: body, accent: store.accent, isZh: zh, compact: compact).textSelection(.enabled)
            } else if !compact && ["text/html", "image/svg+xml"].contains(file.mimeType) {
                HTMLArtifactCard(rawHTML: text, isSVG: file.mimeType == "image/svg+xml", accent: store.accent, isZh: zh)
            } else {
                Text(verbatim: text).font(.system(size: compact ? 13 : 15, design: file.mimeType == "text/plain" ? .default : .monospaced)).lineSpacing(5).textSelection(.enabled)
            }
        } else if let image { image.resizable().scaledToFit().clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous)) }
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
    case profile(MoriProfile), memory(MemoryDTO), file(WorkspaceFileItemDTO)
    @MainActor func immediateText(in store: CompanionStore) -> String? {
        switch self {
        case .profile(let doc): return store.identityDocs.first { $0.id == doc.id }?.content
        case .memory(let memory): return store.memories.first { $0.id == memory.id }?.content
        case .file: return nil
        }
    }
}

struct MoriInlineEditor: View {
    @ObservedObject var store: CompanionStore
    let target: MoriEditTarget
    @Binding var state: MoriLibraryState
    @State private var original = ""
    @State private var draft = ""
    @State private var loading = false
    @State private var saving = false
    @State private var failed = false
    private var zh: Bool { store.language == .zh }
    private var changed: Bool { draft != original }
    private var conflict: Bool {
        guard let current = target.immediateText(in: store) else { return false }
        return !loading && current != original
    }
    private var canSave: Bool {
        guard !loading, !saving, !conflict, changed else { return false }
        if case .file = target { return true }
        return !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !store.isSavingIdentityDoc
    }

    var body: some View {
        VStack(spacing: 0) {
            if loading {
                Spacer()
                ProgressView().controlSize(.small)
                Spacer()
            } else {
                TextEditor(text: $draft)
                    .font(.system(size: 14.5))
                    .lineSpacing(6)
                    .scrollContentBackground(.hidden)
                    .padding(14)
                    .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .frame(maxWidth: MoriStyle.readingWidth, maxHeight: .infinity)
                    .disabled(saving)
                VStack(alignment: .leading, spacing: 8) {
                    if conflict && !saving {
                        Text(zh ? "原文已更新，请先复制草稿再重新打开。" : "The original changed. Copy your draft before reopening.")
                            .font(.system(size: 12)).foregroundStyle(MoriStyle.danger)
                    } else if failed {
                        Text(zh ? "保存失败，草稿已保留。" : "Could not save. Your draft is still here.")
                            .font(.system(size: 12)).foregroundStyle(MoriStyle.danger)
                    }
                    HStack(spacing: 14) {
                        if saving { ProgressView().controlSize(.mini) }
                        else if changed { Text(zh ? "未保存" : "Unsaved").font(.system(size: 12)).foregroundStyle(MoriStyle.quiet) }
                        Spacer()
                        Button(zh ? "取消" : "Cancel") { state.requestExitEdit() }
                            .foregroundStyle(MoriStyle.secondary)
                        Button { Task { await save() } } label: {
                            Text(zh ? "保存" : "Save")
                                .padding(.horizontal, 15).frame(height: 30)
                                .foregroundStyle(canSave ? MoriStyle.canvas : MoriStyle.quiet)
                                .background(canSave ? MoriStyle.ink : MoriStyle.bubble, in: Capsule())
                        }
                        .keyboardShortcut("s")
                        .disabled(!canSave)
                    }
                    .buttonStyle(.plain).font(.system(size: 12.5))
                }
                .frame(maxWidth: MoriStyle.readingWidth)
                .padding(.top, 12).padding(.bottom, 20)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding(.top, 8)
        .onChange(of: changed) { _, dirty in state.draftDirty = dirty }
        .onDisappear { state.draftDirty = false }
        .task { await loadInitial() }
        .alert(zh ? "放弃未保存的修改？" : "Discard your changes?", isPresented: $state.confirmDiscard) {
            Button(zh ? "继续编辑" : "Keep editing", role: .cancel) {}
            Button(zh ? "放弃" : "Discard", role: .destructive) {
                state.draftDirty = false
                state.editing = false
            }
        }
    }

    private func loadInitial() async {
        if let text = target.immediateText(in: store) {
            original = text; draft = text; return
        }
        if case .file(let file) = target {
            loading = true
            defer { loading = false }
            let loaded = await store.loadWorkspaceFileDetail(path: file.path)
            guard !Task.isCancelled else { return }
            let text = loaded?.content ?? ""
            original = text; draft = text
        }
    }

    private func save() async {
        guard canSave else { return }
        saving = true; failed = false
        defer { saving = false }
        switch target {
        case .profile(let doc):
            await store.saveIdentityDoc(docKey: doc.id, content: draft)
            if target.immediateText(in: store) == draft {
                state.draftDirty = false; state.editing = false
            } else { failed = true }
        case .memory(let memory):
            let clean = draft.trimmingCharacters(in: .whitespacesAndNewlines)
            if await store.correctMemory(memory.id, correctedTruth: clean) {
                state.draftDirty = false; state.editing = false
            } else { failed = true }
        case .file(let file):
            if await store.saveWorkspaceFile(path: file.path, content: draft) != nil {
                state.draftDirty = false; state.editing = false
            } else { failed = true }
        }
    }
}

struct MoriMemoryChangesView: View {
    @ObservedObject var store: CompanionStore
    @State private var events: [AuditEventDTO] = []
    @State private var loading = false
    private var zh: Bool { store.language == .zh }

    private var identityEvents: [AuditEventDTO] {
        events.filter { $0.eventType.hasPrefix("identity.") }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                if !store.memoryCorrections.isEmpty {
                    VStack(alignment: .leading, spacing: 10) {
                        Text(zh ? "记忆纠正与防复生" : "Corrections").font(.system(size: 12, weight: .medium)).foregroundStyle(MoriStyle.quiet)
                        ForEach(store.memoryCorrections) { item in
                            VStack(alignment: .leading, spacing: 6) {
                                Text(item.rejectedClaim).font(.system(size: 13)).strikethrough().foregroundStyle(MoriStyle.quiet)
                                if let truth = item.correctedTruth, !truth.isEmpty {
                                    Text(truth).font(.system(size: 13.5)).foregroundStyle(MoriStyle.ink)
                                }
                                Text(LocalTimestampFormatter.dialogueHeader(from: item.createdAt, isZh: zh))
                                    .font(.caption).foregroundStyle(MoriStyle.quiet)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(14)
                            .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        }
                    }
                }
                if !identityEvents.isEmpty {
                    VStack(alignment: .leading, spacing: 10) {
                        Text(zh ? "档案变更记录" : "Profile revisions").font(.system(size: 12, weight: .medium)).foregroundStyle(MoriStyle.quiet)
                        ForEach(identityEvents) { ev in
                            HStack(alignment: .firstTextBaseline, spacing: 10) {
                                Text(eventTitle(ev)).font(.system(size: 13)).foregroundStyle(MoriStyle.ink)
                                Spacer()
                                Text(LocalTimestampFormatter.dialogueHeader(from: ev.createdAt, isZh: zh))
                                    .font(.caption).foregroundStyle(MoriStyle.quiet)
                            }
                            .padding(.vertical, 8).padding(.horizontal, 12)
                            .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        }
                    }
                }
                if loading {
                    ProgressView().controlSize(.small).frame(maxWidth: .infinity).padding(.top, 40)
                } else if store.memoryCorrections.isEmpty && identityEvents.isEmpty {
                    Text(zh ? "还没有记忆或档案变化记录。" : "No memory or profile changes yet.")
                        .font(.system(size: 13.5)).foregroundStyle(MoriStyle.quiet)
                        .frame(maxWidth: .infinity).padding(.top, 80)
                }
            }
            .frame(maxWidth: MoriStyle.readingWidth, alignment: .leading)
            .padding(.vertical, 18)
            .frame(maxWidth: .infinity)
        }
        .task {
            loading = true
            defer { loading = false }
            if let loaded = try? await store.api.listAuditEvents(baseURL: store.serverURL, limit: 80) {
                events = loaded
            }
        }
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

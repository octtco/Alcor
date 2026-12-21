import SwiftUI

// MARK: - Phase 2B Segmented Context Outline & Working State Panel (Shared Mac & iOS)

public struct MoriContextWorkspaceView: View {
    @ObservedObject var store: CompanionStore
    public let sessionId: String

    @State private var draftSessionId = ""
    @State private var draftServerURL = ""
    @State private var goalDraft = ""
    @State private var notesDraft: [String] = []
    @State private var todosDraft: [ContextWorkingTodoDTO] = []
    @State private var newNoteDraft = ""
    @State private var newTodoDraft = ""
    @State private var isDirty = false
    @State private var saveError: String?
    @State private var confirmClear = false
    @State private var activeBlockRead: ContextReadRangeResultDTO?
    @State private var readingBlockId: String?
    @State private var blockReadSeq: Int = 0

    public init(store: CompanionStore, sessionId: String) {
        self.store = store
        self.sessionId = sessionId
    }

    private var zh: Bool { store.language == .zh }
    private var outline: ContextOutlineSnapshotDTO? { store.contextOutlineBySession[sessionId] }
    private var workingState: ContextWorkingStateDTO? { store.workingStateBySession[sessionId] }
    private var isLoading: Bool { store.isLoadingContextBySession.contains(sessionId) }

    /// Matches backend `MAX_WORKING_STATE_BYTES = 12_288` & `MAX_WORKING_STATE_TOKENS = 2_048`.
    private var budgetEstimate: (bytes: Int, tokens: Int) {
        let stateObj: [String: Any] = [
            "sessionId": sessionId,
            "goal": goalDraft,
            "notes": notesDraft,
            "todos": todosDraft.map { ["id": $0.id, "text": $0.text, "status": $0.status] },
            "dataClass": workingState?.dataClass ?? "personal",
            "updatedAt": "2026-12-20T00:00:00.000Z",
        ]
        let jsonData = (try? JSONSerialization.data(withJSONObject: stateObj, options: [])) ?? Data()
        let jsonBytes = jsonData.count
        let jsonTokens = Int(ceil(Double(String(data: jsonData, encoding: .utf8)?.utf16.count ?? jsonBytes) / 4.0))
        // Approximate rendered block overhead too (`<working_state>...</working_state>`).
        var renderedChars = 48 + goalDraft.utf16.count
        for n in notesDraft { renderedChars += n.utf16.count + 4 }
        for t in todosDraft { renderedChars += t.text.utf16.count + t.status.utf16.count + 10 }
        let renderedTokens = Int(ceil(Double(renderedChars) / 4.0))
        return (jsonBytes, max(jsonTokens, renderedTokens))
    }

    private var budgetExceeded: Bool {
        let est = budgetEstimate
        return est.bytes > 12_288 || est.tokens > 2_048
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            occupancyCard
            workingStateCard
            outlineBlocksSection
        }
        .onAppear {
            rebindContextIfNeeded()
        }
        .onChange(of: sessionId) { _, _ in
            rebindContextIfNeeded()
        }
        .onChange(of: store.serverURL) { _, _ in
            rebindContextIfNeeded()
        }
        .task(id: "\(store.serverURL)|\(sessionId)") {
            rebindContextIfNeeded()
            guard !sessionId.isEmpty, store.connectionState.isConnected else { return }
            let targetSession = sessionId
            let targetServer = store.serverURL
            await store.refreshSessionContext(sessionId: targetSession)
            guard !Task.isCancelled, targetSession == sessionId, targetServer == store.serverURL else { return }
            syncDraftIfClean()
        }
        .onChange(of: workingState) { _, _ in
            if draftSessionId == sessionId && draftServerURL == store.serverURL {
                syncDraftIfClean()
            }
        }
        .onDisappear {
            blockReadSeq &+= 1
            readingBlockId = nil
            activeBlockRead = nil
        }
        .sheet(item: Binding(
            get: { activeBlockRead.map(ReadSheetBox.init) },
            set: {
                if $0 == nil {
                    blockReadSeq &+= 1
                    readingBlockId = nil
                    activeBlockRead = nil
                }
            }
        )) { box in
            MoriContextBlockReaderSheet(result: box.result, isZh: zh)
                #if os(iOS)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
                .presentationCornerRadius(26)
                .presentationBackground(MoriStyle.canvas)
                #endif
        }
        .alert(zh ? "清空当前工作区状态？" : "Clear working state?", isPresented: $confirmClear) {
            Button(zh ? "取消" : "Cancel", role: .cancel) {}
            Button(zh ? "清空" : "Clear", role: .destructive) {
                let targetSession = sessionId
                let targetServer = store.serverURL
                Task {
                    let result = await store.saveWorkingState(sessionId: targetSession, clear: true)
                    guard targetSession == sessionId else { return }
                    switch result {
                    case .saved:
                        if targetServer == store.serverURL {
                            saveError = nil
                            isDirty = false
                            syncDraftForce()
                        }
                    case .staleServer:
                        saveError = zh ? "服务已切换，未保存草稿已保留" : "Server changed; unsaved draft preserved"
                    case .failed(let msg):
                        saveError = msg
                    }
                }
            }
        } message: {
            Text(zh ? "将清空本会话的 goal、notes 与 todos，不影响已保存的聊天记录和长期记忆。" : "Clears goal, notes, and todos for this session without deleting chat history or memory.")
        }
    }

    // MARK: - 1. Window Occupancy & Compression Savings

    private var occupancyCard: some View {
        let ratio = max(0, min(1, outline?.occupancyRatio ?? 0))
        let pct = Int((ratio * 100.0).rounded())
        let isHigh = ratio >= 0.80
        let barColor: Color = isHigh ? Color.orange : store.accent.color

        return VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 6) {
                Text(zh ? "上下文窗口" : "Context Window")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(MoriStyle.secondary)
                Spacer(minLength: 4)
                if isLoading {
                    ProgressView().controlSize(.mini)
                } else {
                    Button {
                        ChromaticHaptics.soft()
                        Task { await store.refreshSessionContext(sessionId: sessionId) }
                    } label: {
                        Image(systemName: "arrow.clockwise")
                            .font(.system(size: 11.5))
                            .foregroundStyle(MoriStyle.quiet)
                    }
                    .buttonStyle(.plain)
                    .disabled(!store.connectionState.isConnected)
                }
                Text("\(pct)%")
                    .font(.system(size: 12.5, weight: .semibold))
                    .monospacedDigit()
                    .foregroundStyle(isHigh ? Color.orange : MoriStyle.ink)
            }

            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule()
                        .fill(MoriStyle.mixed(0.08))
                    Capsule()
                        .fill(barColor)
                        .frame(width: max(4, geo.size.width * CGFloat(ratio)))
                }
            }
            .frame(height: 6)

            if let outline {
                HStack(spacing: 6) {
                    Text("\(formatTokens(outline.estimatedProjectedTokens)) / \(formatTokens(outline.contextWindowTokens)) tokens")
                        .font(.system(size: 11.5, design: .monospaced))
                        .foregroundStyle(MoriStyle.secondary)
                    Spacer(minLength: 4)
                    if outline.savedTokens > 0 {
                        Text(zh ? "已省 \(formatTokens(outline.savedTokens))" : "Saved \(formatTokens(outline.savedTokens))")
                            .font(.system(size: 11, weight: .medium))
                            .foregroundStyle(store.accent.textColor)
                    }
                }
                let detailParts: [String] = [
                    zh ? "\(outline.activeBlockCount) 压缩块" : "\(outline.activeBlockCount) blocks",
                    zh ? "\(outline.uncompressedCount) 活跃消息" : "\(outline.uncompressedCount) active",
                    outline.protectedTailStartRef.map { zh ? "尾部保护 \($0)+" : "tail \($0)+" }
                ].compactMap { $0 }
                Text(detailParts.joined(separator: " · "))
                    .font(.system(size: 11))
                    .foregroundStyle(MoriStyle.quiet)
            } else {
                Text(zh ? "连接服务端后查看窗口占用与分段压缩状态。" : "Connect to view context window status.")
                    .font(.system(size: 11.5))
                    .foregroundStyle(MoriStyle.quiet)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    // MARK: - 2. Editable Working State (goal / notes / todos)

    private var workingStateCard: some View {
        let est = budgetEstimate
        let nearLimit = est.bytes > 10_000 || est.tokens > 1_750

        return VStack(alignment: .leading, spacing: 11) {
            HStack(spacing: 6) {
                Text(zh ? "工作区状态" : "Working State")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(MoriStyle.secondary)
                Spacer(minLength: 4)
                Text("\(ByteFormatHelper.format(est.bytes)) · ~\(est.tokens)/2048 tok")
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundStyle(budgetExceeded ? MoriStyle.danger : (nearLimit ? Color.orange : MoriStyle.quiet))
                if !(goalDraft.isEmpty && notesDraft.isEmpty && todosDraft.isEmpty) {
                    Button(zh ? "清空" : "Clear") { confirmClear = true }
                        .buttonStyle(.plain)
                        .font(.system(size: 11.5))
                        .foregroundStyle(MoriStyle.quiet)
                        .disabled(store.isSavingWorkingState)
                }
            }

            // Goal (custom Binding so programmatic sync NEVER triggers isDirty)
            VStack(alignment: .leading, spacing: 4) {
                Text(zh ? "当前目标 (goal)" : "Goal")
                    .font(.system(size: 11))
                    .foregroundStyle(MoriStyle.quiet)
                TextField(
                    zh ? "记录本阶段主线目标（最多 600 字）…" : "Current conversation goal…",
                    text: Binding(
                        get: { goalDraft },
                        set: { next in
                            if goalDraft != next {
                                goalDraft = next
                                isDirty = true
                            }
                        }
                    ),
                    axis: .vertical
                )
                .textFieldStyle(.plain)
                .font(.system(size: 13))
                .lineLimit(1...4)
                .padding(.horizontal, 10)
                .padding(.vertical, 8)
                .background(MoriStyle.canvas, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            }

            // Notes
            VStack(alignment: .leading, spacing: 6) {
                Text(zh ? "备忘要点 (\(notesDraft.count)/20)" : "Notes (\(notesDraft.count)/20)")
                    .font(.system(size: 11))
                    .foregroundStyle(MoriStyle.quiet)
                ForEach(Array(notesDraft.enumerated()), id: \.offset) { idx, note in
                    HStack(alignment: .top, spacing: 6) {
                        Text("•")
                            .foregroundStyle(store.accent.textColor)
                        Text(note)
                            .font(.system(size: 12.5))
                            .foregroundStyle(MoriStyle.ink)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Button {
                            notesDraft.remove(at: idx)
                            isDirty = true
                        } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 10, weight: .medium))
                                .foregroundStyle(MoriStyle.quiet)
                                .frame(width: 22, height: 22)
                        }
                        .buttonStyle(.plain)
                    }
                    .padding(.horizontal, 9)
                    .padding(.vertical, 6)
                    .background(MoriStyle.canvas, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                }
                if notesDraft.count < 20 {
                    HStack(spacing: 6) {
                        TextField(zh ? "添加一条要点…" : "Add a note…", text: $newNoteDraft)
                            .textFieldStyle(.plain)
                            .font(.system(size: 12.5))
                            .onSubmit { appendNote() }
                        Button { appendNote() } label: {
                            Image(systemName: "plus.circle.fill")
                                .font(.system(size: 16))
                                .foregroundStyle(newNoteDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? MoriStyle.dim : store.accent.color)
                        }
                        .buttonStyle(.plain)
                        .disabled(newNoteDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                    .padding(.horizontal, 10)
                    .frame(height: 34)
                    .background(MoriStyle.canvas, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                }
            }

            // Todos
            VStack(alignment: .leading, spacing: 6) {
                Text(zh ? "待办清单 (\(todosDraft.count)/30)" : "Todos (\(todosDraft.count)/30)")
                    .font(.system(size: 11))
                    .foregroundStyle(MoriStyle.quiet)
                ForEach(Array(todosDraft.enumerated()), id: \.element.id) { idx, todo in
                    HStack(alignment: .center, spacing: 8) {
                        Button {
                            ChromaticHaptics.soft()
                            todosDraft[idx].status = nextTodoStatus(todo.status)
                            isDirty = true
                        } label: {
                            Image(systemName: todoSymbol(todo.status))
                                .font(.system(size: 14))
                                .foregroundStyle(todoColor(todo.status))
                                .frame(width: 22, height: 22)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(todoStatusLabel(todo.status))

                        Text(todo.text)
                            .font(.system(size: 12.5))
                            .strikethrough(todo.status == "done")
                            .foregroundStyle(todo.status == "done" ? MoriStyle.quiet : MoriStyle.ink)
                            .frame(maxWidth: .infinity, alignment: .leading)

                        Text(todoStatusLabel(todo.status))
                            .font(.system(size: 10.5))
                            .foregroundStyle(todoColor(todo.status))

                        Button {
                            todosDraft.remove(at: idx)
                            isDirty = true
                        } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 10, weight: .medium))
                                .foregroundStyle(MoriStyle.quiet)
                                .frame(width: 22, height: 22)
                        }
                        .buttonStyle(.plain)
                    }
                    .padding(.horizontal, 9)
                    .padding(.vertical, 6)
                    .background(MoriStyle.canvas, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                }

                if todosDraft.count < 30 {
                    HStack(spacing: 6) {
                        TextField(zh ? "添加待办事项…" : "Add a todo…", text: $newTodoDraft)
                            .textFieldStyle(.plain)
                            .font(.system(size: 12.5))
                            .onSubmit { appendTodo() }
                        Button { appendTodo() } label: {
                            Image(systemName: "plus.circle.fill")
                                .font(.system(size: 16))
                                .foregroundStyle(newTodoDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? MoriStyle.dim : store.accent.color)
                        }
                        .buttonStyle(.plain)
                        .disabled(newTodoDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                    .padding(.horizontal, 10)
                    .frame(height: 34)
                    .background(MoriStyle.canvas, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                }
            }

            if let saveError {
                Text(saveError)
                    .font(.system(size: 11.5))
                    .foregroundStyle(MoriStyle.danger)
            }

            if isDirty {
                HStack(spacing: 8) {
                    Button(zh ? "放弃修改" : "Revert") {
                        isDirty = false
                        saveError = nil
                        syncDraftForce()
                    }
                    .buttonStyle(.plain)
                    .font(.system(size: 12))
                    .foregroundStyle(MoriStyle.quiet)

                    Spacer()

                    Button {
                        submitSave()
                    } label: {
                        HStack(spacing: 5) {
                            if store.isSavingWorkingState { ProgressView().controlSize(.mini) }
                            Text(zh ? "保存工作区" : "Save state")
                                .font(.system(size: 12, weight: .medium))
                        }
                        .foregroundStyle(!budgetExceeded ? MoriStyle.canvas : MoriStyle.quiet)
                        .padding(.horizontal, 13)
                        .frame(height: 30)
                        .background(!budgetExceeded ? MoriStyle.ink : MoriStyle.bubble, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .disabled(store.isSavingWorkingState || budgetExceeded || !store.connectionState.isConnected)
                }
                .padding(.top, 2)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    // MARK: - 3. Compressed Segments (Read-Only Drilldown)

    @ViewBuilder
    private var outlineBlocksSection: some View {
        let blocks = (outline?.entries ?? []).filter { $0.kind == "compressed_block" }
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Text(zh ? "分段压缩大纲" : "Compressed Segments")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(MoriStyle.secondary)
                if !blocks.isEmpty {
                    Text("\(blocks.count)")
                        .font(.system(size: 11.5))
                        .monospacedDigit()
                        .foregroundStyle(MoriStyle.quiet)
                }
                Spacer()
            }

            if blocks.isEmpty {
                Text(zh ? "暂无已压缩的上下文块；当对话变长触发分段压缩后，可在此只读回看历史原文而不破坏缓存。" : "No compressed segments yet. Compressed blocks can be inspected read-only without breaking prompt cache.")
                    .font(.system(size: 12))
                    .lineSpacing(3.5)
                    .foregroundStyle(MoriStyle.quiet)
            } else {
                ForEach(blocks) { entry in
                    let bid = entry.blockId ?? entry.ref
                    let busy = readingBlockId == bid
                    Button {
                        ChromaticHaptics.soft()
                        openBlock(bid)
                    } label: {
                        VStack(alignment: .leading, spacing: 5) {
                            HStack(spacing: 6) {
                                Image(systemName: "archivebox")
                                    .font(.system(size: 11.5))
                                    .foregroundStyle(store.accent.textColor)
                                Text(entry.topic?.isEmpty == false ? entry.topic! : entry.ref)
                                    .font(.system(size: 13, weight: .medium))
                                    .foregroundStyle(MoriStyle.ink)
                                    .lineLimit(1)
                                Spacer(minLength: 4)
                                if busy {
                                    ProgressView().controlSize(.mini)
                                } else {
                                    Image(systemName: "chevron.right")
                                        .font(.system(size: 10, weight: .medium))
                                        .foregroundStyle(MoriStyle.quiet)
                                }
                            }
                            let meta: [String] = [
                                entry.range,
                                entry.coveredCount.map { zh ? "\($0) 条消息" : "\($0) msgs" },
                                "\(formatTokens(entry.estimatedTokens)) tok"
                            ].compactMap { $0 }
                            Text(meta.joined(separator: " · "))
                                .font(.system(size: 11, design: .monospaced))
                                .foregroundStyle(MoriStyle.quiet)
                            if !entry.preview.isEmpty {
                                Text(entry.preview)
                                    .font(.system(size: 12))
                                    .foregroundStyle(MoriStyle.secondary)
                                    .lineLimit(2)
                            }
                        }
                        .padding(11)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(busy || !store.connectionState.isConnected)
                }
            }
        }
    }

    // MARK: - Helpers

    private func rebindContextIfNeeded() {
        let serverChanged = draftServerURL != store.serverURL
        let sessionChanged = draftSessionId != sessionId
        guard serverChanged || sessionChanged else { return }
        blockReadSeq &+= 1
        readingBlockId = nil
        activeBlockRead = nil
        if sessionChanged {
            // Switching sessions MUST reset draft to prevent cross-session write pollution (A06).
            draftSessionId = sessionId
            draftServerURL = store.serverURL
            newNoteDraft = ""
            newTodoDraft = ""
            isDirty = false
            saveError = nil
            syncDraftForce()
        } else if serverChanged {
            draftServerURL = store.serverURL
            if !isDirty {
                saveError = nil
                syncDraftForce()
            } else {
                saveError = zh ? "服务已切换，未保存草稿已保留（如需放弃请点击「放弃修改」）" : "Server changed; unsaved draft preserved"
            }
        }
    }

    private func syncDraftIfClean() {
        guard !isDirty, draftSessionId == sessionId, draftServerURL == store.serverURL else { return }
        syncDraftForce()
    }

    private func syncDraftForce() {
        goalDraft = workingState?.goal ?? ""
        notesDraft = workingState?.notes ?? []
        todosDraft = workingState?.todos ?? []
    }

    private func appendNote() {
        let clean = String(newNoteDraft.trimmingCharacters(in: .whitespacesAndNewlines).prefix(400))
        guard !clean.isEmpty, notesDraft.count < 20 else { return }
        notesDraft.append(clean)
        newNoteDraft = ""
        isDirty = true
    }

    private func appendTodo() {
        let clean = String(newTodoDraft.trimmingCharacters(in: .whitespacesAndNewlines).prefix(240))
        guard !clean.isEmpty, todosDraft.count < 30 else { return }
        todosDraft.append(ContextWorkingTodoDTO(text: clean, status: "pending"))
        newTodoDraft = ""
        isDirty = true
    }

    private func submitSave() {
        guard draftSessionId == sessionId else {
            rebindContextIfNeeded()
            return
        }
        if !newNoteDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { appendNote() }
        if !newTodoDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { appendTodo() }
        saveError = nil
        let targetSession = sessionId
        let targetServer = store.serverURL
        let cleanGoal = String(goalDraft.trimmingCharacters(in: .whitespacesAndNewlines).prefix(600))
        Task {
            let result = await store.saveWorkingState(
                sessionId: targetSession,
                goal: cleanGoal,
                notes: notesDraft,
                todos: todosDraft
            )
            guard targetSession == sessionId else { return }
            switch result {
            case .saved:
                if targetServer == store.serverURL {
                    saveError = nil
                    isDirty = false
                    draftServerURL = targetServer
                    syncDraftForce()
                } else {
                    saveError = zh ? "服务已切换，未保存草稿已保留" : "Server changed; unsaved draft preserved"
                }
            case .staleServer:
                saveError = zh ? "服务已切换，未保存草稿已保留" : "Server changed; unsaved draft preserved"
            case .failed(let msg):
                saveError = msg
            }
        }
    }

    private func openBlock(_ blockId: String) {
        guard readingBlockId == nil else { return }
        blockReadSeq &+= 1
        let seq = blockReadSeq
        let capturedSession = sessionId
        let capturedServer = store.serverURL
        readingBlockId = blockId
        Task {
            defer {
                if seq == blockReadSeq { readingBlockId = nil }
            }
            if let res = await store.readContextBlock(sessionId: capturedSession, blockId: blockId),
               seq == blockReadSeq,
               capturedSession == sessionId,
               capturedServer == store.serverURL {
                activeBlockRead = res
            }
        }
    }

    private func formatTokens(_ count: Int) -> String {
        if count >= 1000 {
            return String(format: "%.1fk", Double(count) / 1000.0)
        }
        return "\(count)"
    }

    private func nextTodoStatus(_ raw: String) -> String {
        switch raw {
        case "pending": return "in_progress"
        case "in_progress": return "done"
        case "done": return "blocked"
        default: return "pending"
        }
    }

    private func todoSymbol(_ raw: String) -> String {
        switch raw {
        case "done": return "checkmark.circle.fill"
        case "in_progress": return "circle.lefthalf.filled"
        case "blocked": return "exclamationmark.circle"
        default: return "circle"
        }
    }

    private func todoColor(_ raw: String) -> Color {
        switch raw {
        case "done": return store.accent.color
        case "in_progress": return store.accent.textColor
        case "blocked": return MoriStyle.danger
        default: return MoriStyle.quiet
        }
    }

    private func todoStatusLabel(_ raw: String) -> String {
        switch raw {
        case "done": return zh ? "已完成" : "Done"
        case "in_progress": return zh ? "进行中" : "Active"
        case "blocked": return zh ? "阻塞" : "Blocked"
        default: return zh ? "待办" : "Pending"
        }
    }
}

private struct ReadSheetBox: Identifiable {
    let result: ContextReadRangeResultDTO
    var id: String { "\(result.sessionId)|\(result.rangeLabel)" }
}

private struct MoriContextBlockReaderSheet: View {
    let result: ContextReadRangeResultDTO
    let isZh: Bool
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(isZh ? "只读回看 · \(result.rangeLabel)" : "Read-Only · \(result.rangeLabel)")
                        .font(.system(size: 15.5, weight: .semibold))
                        .foregroundStyle(MoriStyle.ink)
                    Text(isZh ? "不会解压原块，不影响主对话提示词缓存 · 共 \(result.totalMatched) 条" : "Read-only — prompt cache intact · \(result.totalMatched) items")
                        .font(.system(size: 11.5))
                        .foregroundStyle(MoriStyle.quiet)
                }
                Spacer()
                Button { dismiss() } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(MoriStyle.secondary)
                        .frame(width: 28, height: 28)
                        .background(MoriStyle.surface, in: Circle())
                }
                .buttonStyle(.plain)
            }

            ScrollView {
                LazyVStack(alignment: .leading, spacing: 10) {
                    ForEach(result.items) { item in
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(spacing: 6) {
                                Text(item.ref)
                                    .font(.system(size: 11, design: .monospaced))
                                    .foregroundStyle(MoriStyle.quiet)
                                Text(roleTitle(item.role))
                                    .font(.system(size: 11.5, weight: .medium))
                                    .foregroundStyle(MoriStyle.secondary)
                                Spacer()
                                Text(LocalTimestampFormatter.dialogueHeader(from: item.createdAt, isZh: isZh))
                                    .font(.system(size: 11))
                                    .foregroundStyle(MoriStyle.quiet)
                            }
                            Text(item.content)
                                .font(.system(size: 13))
                                .lineSpacing(4)
                                .foregroundStyle(MoriStyle.ink)
                                .textSelection(.enabled)
                        }
                        .padding(11)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                    }
                    if result.truncated {
                        Text(isZh ? "内容较长，仅展示前段预览。" : "Content truncated for preview.")
                            .font(.system(size: 11.5))
                            .foregroundStyle(MoriStyle.quiet)
                    }
                }
            }
        }
        .padding(20)
        #if os(macOS)
        .frame(width: 520, height: 460)
        #endif
        .background(MoriStyle.canvas)
    }

    private func roleTitle(_ role: String) -> String {
        switch role {
        case "user": return isZh ? "你" : "You"
        case "assistant": return "Alcor"
        default: return isZh ? "系统" : "System"
        }
    }
}

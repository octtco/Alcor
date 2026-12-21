import SwiftUI

struct MoriWorkInspector: View {
    @ObservedObject var store: CompanionStore
    @Binding var board: MoriWorkBoard
    let list: MoriWorkList
    let height: CGFloat
    let close: () -> Void
    @Environment(\.recordMoriVisit) private var visit
    private var zh: Bool { store.language == .zh }
    private var index: Int? { list.visible.firstIndex { $0.id == list.current?.id } }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 2) {
                Text(zh ? "任务详情" : "Details").font(.system(size: 13.5, weight: .medium))
                Spacer(minLength: 2)
                if let index, list.visible.count > 1 {
                    MoriIconButton(symbol: "chevron.left", label: zh ? "上一个任务" : "Previous") { move(index - 1) }
                    Text("\(index + 1) / \(list.visible.count)").font(.system(size: 11)).monospacedDigit().foregroundStyle(MoriStyle.quiet)
                    MoriIconButton(symbol: "chevron.right", label: zh ? "下一个任务" : "Next") { move(index + 1) }
                }
                MoriIconButton(symbol: "xmark", label: zh ? "收起详情" : "Close details", action: close)
            }.frame(height: height).padding(.leading, 20).padding(.trailing, 12)
            if let item = list.current {
                Group {
                    switch item {
                    case .task(let work):
                        MoriTaskDetail(store: store, work: work, draft: Binding(
                            get: { board.drafts[work.id] ?? "" }, set: { board.drafts[work.id] = $0.isEmpty ? nil : $0 }
                        )) { board.selection = .approval($0) }
                    case .approval(let approval):
                        ScrollView {
                            VStack(alignment: .leading, spacing: 18) {
                                VStack(alignment: .leading, spacing: 9) {
                                    HStack(spacing: 6) {
                                        Circle().fill(item.phase == .history ? MoriStyle.quiet : store.accent.color).frame(width: 5, height: 5)
                                        Text(item.status(zh)).font(.system(size: 12)).foregroundStyle(MoriStyle.secondary)
                                    }
                                    Text(item.title).font(.system(size: 19, weight: .medium)).lineSpacing(4).textSelection(.enabled)
                                }
                                approvalDetail(approval)
                            }.frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 20).padding(.top, 14).padding(.bottom, 32)
                        }
                    }
                }.id(item.id)
                .onChange(of: item.id, initial: true) { _, id in board.selection = id }
            } else { Spacer() }
        }
    }

    private func move(_ offset: Int) {
        let count = list.visible.count
        let id = list.visible[(offset + count) % count].id
        board.selection = id
        if case .task(let key) = id { visit(.work(key)) }
    }

    @ViewBuilder private func approvalDetail(_ item: ApprovalDTO) -> some View {
        if item.reminderDraft != nil {
            MoriReminderCard(store: store, approval: item, inInspector: true)
                .disabled(!store.connectionState.isConnected)
        } else {
            InlineApprovalCard(
                store: store, approval: item, layer: store.approvalLayer(for: item.id), accent: store.accent, isZh: zh,
                isBusy: store.busyApprovalIds.contains(item.id) || !store.connectionState.isConnected,
                onSelectLayer: { store.setApprovalLayer($0, for: item.id, surface: "hub") },
                onApprove: { resolve(item, approve: true) },
                onApproveAndContinue: { resolve(item, approve: true, resume: true) },
                onReject: { resolve(item, approve: false) },
                onResolveUnknown: { outcome in Task { await store.resolveUnknownApproval(item, outcome: outcome) } },
                inInspector: true,
                onApproveSimilar: item.isAcpPermission ? { Task { await store.resolveApproval(item, approve: true, continueInChat: false, surface: "hub", allowSimilar: true) } } : nil
            )
        }
        if let id = item.sessionId {
            if let task = store.workSessions.first(where: { $0.id == id }) {
                Button { board.selection = .task(id); visit(.work(id)) } label: {
                    Label(task.title, systemImage: "arrow.up.left")
                }.buttonStyle(.plain).foregroundStyle(MoriStyle.secondary)
            } else if id == store.mainSession?.id {
                Button {
                    store.isHubOpen = false
                    if let messageID = item.details?["messageId"]?.stringValue {
                        Task { await store.jumpToMainMessage(id: messageID) }
                    }
                } label: { Label(zh ? "来自主对话" : "From chat", systemImage: "bubble.left") }
                    .buttonStyle(.plain).foregroundStyle(MoriStyle.secondary)
            } else if let side = store.sideChats.first(where: { $0.sessionId == id }) {
                Button { store.openSideChat(id: id) } label: { Label(side.topic, systemImage: "arrow.triangle.branch") }
                    .buttonStyle(.plain).foregroundStyle(MoriStyle.secondary)
            }
        }
        if let next = list.visible.first(where: { $0.phase == .waiting && $0.id != .approval(item.id) }), item.status != "pending" {
            Button(zh ? "处理下一项 →" : "Next review →") { board.selection = next.id }
                .buttonStyle(.plain).foregroundStyle(store.accent.textColor)
        }
    }

    private func resolve(_ item: ApprovalDTO, approve: Bool, resume: Bool = false) {
        Task { await store.resolveApproval(item, approve: approve, continueInChat: resume, surface: "hub") }
    }
}

struct MoriTaskDetail: View {
    @ObservedObject var store: CompanionStore
    let work: SessionDTO
    @Binding var draft: String
    let review: (String) -> Void
    @State private var loading = true
    @State private var effects: [WorkDisclosedSideEffectDTO] = []
    @State private var confirmCancel = false
    @State private var logOpen = false
    @State private var worktreeDiffOpen = false
    @State private var artifact: WorkArtifactDTO?
    @State private var composerFocused = false
    @AppStorage("mori.sendMode") private var sendMode: String = "enter"
    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @AppStorage("mori.reduceMotion") private var appReduce = false
    private var still: Bool { sysReduce || appReduce }
    private var zh: Bool { store.language == .zh }
    private var paused: Bool { work.status == "paused" }
    private var busy: Bool { store.busyWorkSessionIds.contains(work.id) }
    private var pending: [ApprovalDTO] { store.approvals.filter { $0.sessionId == work.id && $0.status == "pending" } }
    private var detail: WorkSessionDetailDTO? {
        guard store.openWorkSessionId == work.id, store.activeWorkDetail?.session.id == work.id else { return nil }
        return store.activeWorkDetail
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 23) {
                    introduction
                    if let detail {
                        if work.status == "completed" { results(detail) }
                        attention(detail)
                        worktreeChangesSection(detail)
                        if work.status != "completed" { results(detail) }
                        if let entries = detail.executions, !entries.isEmpty {
                            if work.status == "active" || paused, let latest = entries.max(by: { ($0.createdAt ?? "") < ($1.createdAt ?? "") }) {
                                activity(latest)
                            }
                            updates(detail)
                            log(entries)
                        } else { updates(detail) }
                    } else if loading { ProgressView().controlSize(.small) }
                    else { Button(zh ? "重新加载详情" : "Reload details") { Task { await load() } }.buttonStyle(.plain).foregroundStyle(store.accent.textColor) }
                }.frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 20).padding(.top, 14).padding(.bottom, 24)
            }
            if let detail, work.status == "active" || paused { controls(detail).padding(.horizontal, 18).padding(.bottom, 19) }
        }.font(.system(size: 13.5))
        .task { await load() }
        .onDisappear {
            if store.openWorkSessionId == work.id { store.openWorkSessionId = nil; store.activeWorkDetail = nil }
        }
        .sheet(item: $artifact) { WorkArtifactSheet(artifact: $0, accent: store.accent, isZh: zh) }
    }

    private var introduction: some View {
        VStack(alignment: .leading, spacing: 9) {
            let waitingLabel = paused ? (detail?.spec?.waitingDeviceLabel(zh: zh) ?? work.waitingDeviceStatusLabel(zh)) : nil
            let isWaitingDevice = waitingLabel != nil
            let state = waitingLabel
                ?? (detail?.spec?.pendingClarification != nil && paused ? (zh ? "等你回复" : "Needs a reply") : workStatus(work.status, zh))
            HStack(spacing: 6) {
                Circle()
                    .fill(isWaitingDevice ? Color.orange : (work.status == "active" || !pending.isEmpty ? store.accent.color : MoriStyle.quiet))
                    .frame(width: 5, height: 5)
                Text(state)
                    .font(.system(size: 12, weight: isWaitingDevice ? .medium : .regular))
                    .foregroundStyle(isWaitingDevice ? Color.orange : MoriStyle.secondary)
            }
            Text(work.title).font(.system(size: 19, weight: .medium)).lineSpacing(4).textSelection(.enabled)
            if let goal = detail?.spec?.goal, !goal.isEmpty, goal != work.title {
                Text(goal).lineSpacing(5).foregroundStyle(MoriStyle.secondary).textSelection(.enabled)
            }
            let date = LocalTimestampFormatter.dialogueHeader(from: work.updatedAt ?? work.createdAt, isZh: zh)
            let time = date.isEmpty ? nil : (zh ? "\(date) 更新" : "Updated \(date)")
            let agentTag = detail?.spec?.acpAgentId.flatMap { $0.isEmpty ? nil : "ACP · \($0)" }
            let nodeTag = detail?.spec?.nodeId.flatMap { ($0.isEmpty || $0 == "local") ? nil : (zh ? "节点 \($0)" : "Node \($0)") }
            let meta = [source, agentTag, nodeTag, time].compactMap { $0 }.joined(separator: "  ·  ")
            if !meta.isEmpty { Text(meta).font(.system(size: 11.5)).foregroundStyle(MoriStyle.quiet) }
            if let branch = detail?.spec?.worktreeBranch, !branch.isEmpty {
                let changedCount = detail?.spec?.changedFiles?.count ?? 0
                HStack(spacing: 6) {
                    Image(systemName: "arrow.triangle.branch").font(.system(size: 10.5))
                    Text(branch).font(.system(size: 11.5, design: .monospaced)).lineLimit(1).truncationMode(.middle)
                    if changedCount > 0 {
                        Text(zh ? "· \(changedCount) 个文件改动" : "· \(changedCount) files").font(.system(size: 11))
                    }
                }
                .foregroundStyle(MoriStyle.quiet)
            }
        }
    }

    private var source: String? {
        if let routine = store.routines.first(where: { $0.lastWorkSessionId == work.id }) { return routine.title }
        guard let id = detail?.spec?.parentSessionId else { return nil }
        if id == store.mainSession?.id { return zh ? "主对话" : "Chat" }
        return store.sideChats.first { $0.sessionId == id }?.topic ?? store.workSessions.first { $0.id == id }?.title
    }
    private func load() async {
        loading = true
        await store.loadWorkSessionDetail(work.id)
        loading = false
    }

    @ViewBuilder private func attention(_ detail: WorkSessionDetailDTO) -> some View {
        if paused, let waitNode = detail.spec?.waitingForNodeId?.trimmingCharacters(in: .whitespacesAndNewlines), !waitNode.isEmpty {
            let isTargetOnline = waitNode != "any_online"
                && store.nodesSnapshot?.nodes.first(where: { $0.nodeId == waitNode })?.online == true
            VStack(alignment: .leading, spacing: 7) {
                HStack(spacing: 7) {
                    Image(systemName: "wifi.slash")
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(Color.orange)
                    Text(detail.spec?.waitingDeviceLabel(zh: zh) ?? (zh ? "等待设备上线" : "Waiting for device"))
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(MoriStyle.ink)
                    Spacer(minLength: 4)
                    if isTargetOnline {
                        Button(zh ? "立即续跑" : "Drain now") {
                            Task { _ = await store.drainNode(nodeId: waitNode) }
                        }
                        .buttonStyle(.plain)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(store.accent.textColor)
                        .disabled(store.isMutatingNodes || !store.connectionState.isConnected)
                    }
                }
                if let reason = detail.spec?.waitingForDeviceReason, !reason.isEmpty {
                    Text(reason)
                        .font(.system(size: 12.5))
                        .lineSpacing(3.5)
                        .foregroundStyle(MoriStyle.secondary)
                        .textSelection(.enabled)
                }
                let sinceText = LocalTimestampFormatter.dialogueHeader(from: detail.spec?.waitingForDeviceSince, isZh: zh)
                let policyText = detail.spec?.nodePolicy
                let foot = [
                    sinceText.isEmpty ? nil : (zh ? "排队于 \(sinceText)" : "Queued \(sinceText)"),
                    policyText.map { zh ? "策略：\($0)" : "Policy: \($0)" }
                ].compactMap { $0 }.joined(separator: " · ")
                if !foot.isEmpty {
                    Text(foot)
                        .font(.system(size: 11))
                        .foregroundStyle(MoriStyle.quiet)
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.orange.opacity(0.08), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(Color.orange.opacity(0.28), lineWidth: 0.7))
        }
        if let handoff = detail.spec?.handoffContext {
            VStack(alignment: .leading, spacing: 4) {
                Label(
                    zh ? "交接自「\(handoff.sourceTitle)」" : "Handed off from “\(handoff.sourceTitle)”",
                    systemImage: "arrow.triangle.swap"
                )
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(MoriStyle.secondary)
                if let summary = handoff.diffSummary ?? handoff.deliverySummary, !summary.isEmpty {
                    Text(summary).font(.system(size: 11.5)).foregroundStyle(MoriStyle.quiet).lineLimit(3)
                }
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        if paused, let question = detail.spec?.pendingClarification?.question {
            Label(question, systemImage: "questionmark.bubble").lineSpacing(4).textSelection(.enabled)
        }
        if paused, detail.spec?.isWaitingForDevice != true, let reason = detail.spec?.pauseReason, !reason.isEmpty { Text(reason).lineSpacing(4).textSelection(.enabled) }
        else if paused && detail.spec?.isWaitingForDevice != true && detail.messages?.last?.metadata?["stepLimitReached"]?.boolValue == true {
            Text(zh ? "已达到本轮步数上限" : "Step limit reached")
        }
        ForEach(pending) { item in
            Button { review(item.id) } label: { Label(item.title, systemImage: "arrow.up.right") }.buttonStyle(.plain)
        }
        if !effects.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Text(zh ? "以下操作不会随任务撤销" : "These actions are not undone")
                ForEach(Array(effects.enumerated()), id: \.offset) { _, effect in
                    Text("\(toolName(effect.toolName)) · \(workStatus(effect.status ?? "unknown", zh))")
                }
            }.font(.system(size: 12)).foregroundStyle(MoriStyle.secondary)
        }
    }

    private func toolName(_ raw: String?) -> String {
        guard let raw else { return zh ? "任务操作" : "Task action" }
        return zh ? ToolDisplayHelper.friendlyTitle(for: raw) : raw.replacingOccurrences(of: "_", with: " ")
    }

    @ViewBuilder private func worktreeChangesSection(_ detail: WorkSessionDetailDTO) -> some View {
        let changedFiles = detail.spec?.changedFiles ?? detail.spec?.handoffContext?.changedFiles ?? []
        let diffSummary = detail.spec?.diffSummary ?? detail.spec?.handoffContext?.diffSummary
        let branch = detail.spec?.worktreeBranch ?? detail.spec?.handoffContext?.branch
        let worktreePath = detail.spec?.worktreePath ?? detail.spec?.handoffContext?.worktreePath

        if !changedFiles.isEmpty || (diffSummary?.isEmpty == false) {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    Image(systemName: "doc.badge.gearshape")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(store.accent.textColor)
                    Text(zh ? "代码改动（\(changedFiles.count) 个文件）" : "Code changes (\(changedFiles.count) files)")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(MoriStyle.ink)
                    Spacer(minLength: 4)
                    if let worktreePath, !worktreePath.isEmpty {
                        Button(zh ? "在访达中打开" : "Reveal") {
                            NSWorkspace.shared.selectFile(nil, inFileViewerRootedAtPath: worktreePath)
                        }
                        .buttonStyle(.plain)
                        .font(.system(size: 11))
                        .foregroundStyle(store.accent.textColor)
                    }
                }

                if let branch, !branch.isEmpty {
                    Text(zh ? "工作分支：\(branch)" : "Branch: \(branch)")
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(MoriStyle.quiet)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }

                if !changedFiles.isEmpty {
                    VStack(alignment: .leading, spacing: 3) {
                        ForEach(changedFiles.prefix(worktreeDiffOpen ? changedFiles.count : 6), id: \.self) { file in
                            HStack(spacing: 6) {
                                Image(systemName: "doc.plaintext")
                                    .font(.system(size: 10))
                                    .foregroundStyle(MoriStyle.quiet)
                                Text(file)
                                    .font(.system(size: 11.5, design: .monospaced))
                                    .foregroundStyle(MoriStyle.secondary)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                                    .textSelection(.enabled)
                                    .help(file)
                            }
                        }
                        if changedFiles.count > 6 && !worktreeDiffOpen {
                            Button(zh ? "展开其余 \(changedFiles.count - 6) 个文件" : "Show \(changedFiles.count - 6) more files") {
                                withAnimation(.easeOut(duration: 0.16)) { worktreeDiffOpen = true }
                            }
                            .buttonStyle(.plain)
                            .font(.system(size: 11))
                            .foregroundStyle(store.accent.textColor)
                            .padding(.top, 2)
                        }
                    }
                }

                if let diffSummary, !diffSummary.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        Button {
                            withAnimation(.easeOut(duration: 0.16)) { worktreeDiffOpen.toggle() }
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: worktreeDiffOpen ? "chevron.down" : "chevron.right")
                                    .font(.system(size: 9.5, weight: .semibold))
                                Text(zh ? (worktreeDiffOpen ? "收起改动预览" : "查看改动预览 (Diff)") : (worktreeDiffOpen ? "Hide diff" : "View diff"))
                                    .font(.system(size: 11.5, weight: .medium))
                            }
                            .foregroundStyle(store.accent.textColor)
                        }
                        .buttonStyle(.plain)

                        if worktreeDiffOpen {
                            let lines = diffSummary.components(separatedBy: .newlines)
                            ScrollView([.vertical, .horizontal], showsIndicators: true) {
                                LazyVStack(alignment: .leading, spacing: 2.5) {
                                    ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                                        let isDel = line.hasPrefix("-") && !line.hasPrefix("---")
                                        let isAdd = line.hasPrefix("+") && !line.hasPrefix("+++")
                                        Text(line.isEmpty ? " " : line)
                                            .font(.system(size: 11.5, design: .monospaced))
                                            .foregroundStyle(isDel ? MoriStyle.danger : (isAdd ? store.accent.textColor : MoriStyle.secondary))
                                            .frame(maxWidth: .infinity, alignment: .leading)
                                    }
                                }
                                .padding(10)
                                .textSelection(.enabled)
                            }
                            .scrollIndicators(.visible)
                            .frame(maxHeight: 240)
                            .background(MoriStyle.canvas, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                        }
                    }
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(MoriStyle.line, lineWidth: 0.6))
        }
    }
    private func actionName(_ entry: WorkExecutionDTO) -> String {
        if entry.toolName == "workspace_list" || (entry.toolName == "workspace_read" && entry.args?["action"]?.stringValue == "list") {
            return zh ? "读取工作区文件列表" : "Read workspace file list"
        }
        return toolName(entry.toolName)
    }
    private func activity(_ entry: WorkExecutionDTO) -> some View {
        let status = entry.status ?? "unknown"
        let done = status == "completed"
        let label = done && zh ? "已" + actionName(entry) : actionName(entry) + " · " + workStatus(status, zh)
        return HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: done ? "checkmark" : "circle.dotted").font(.system(size: 11)).foregroundStyle(store.accent.color)
            Text(label).font(.system(size: 12.5)).foregroundStyle(MoriStyle.secondary)
        }
    }

    @ViewBuilder private func updates(_ detail: WorkSessionDetailDTO) -> some View {
        let waiting = detail.spec?.pendingUpdates?.compactMap(\.text) ?? []
        let recorded = detail.spec?.confirmedNotes ?? []
        if !waiting.isEmpty || !recorded.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                Text(zh ? "你的补充" : "Your notes").font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
                ForEach(Array(waiting.enumerated()), id: \.offset) { _, note in
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Text(note).lineSpacing(4).textSelection(.enabled)
                        Spacer(minLength: 0)
                        Text(zh ? "等待处理" : "Queued").font(.system(size: 11.5)).foregroundStyle(MoriStyle.quiet).fixedSize()
                    }
                }
                ForEach(Array(recorded.enumerated()), id: \.offset) { _, text in
                    Label(text, systemImage: "checkmark").foregroundStyle(MoriStyle.secondary).textSelection(.enabled)
                }
            }
        }
    }

    @ViewBuilder private func results(_ detail: WorkSessionDetailDTO) -> some View {
        let files = detail.artifacts ?? store.workArtifacts.filter { $0.sessionId == work.id }
        if !files.isEmpty {
            VStack(alignment: .leading, spacing: 9) {
                Text(zh ? "任务成果" : "Results").font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
                ForEach(files) { file in
                    Button { artifact = file } label: {
                        HStack(spacing: 8) {
                            Image(systemName: "doc.text").foregroundStyle(MoriStyle.secondary)
                            Text(file.title).lineLimit(2)
                            Spacer(minLength: 2)
                            Text("v\(file.version)").font(.caption).foregroundStyle(MoriStyle.quiet)
                            Image(systemName: "arrow.up.right").font(.caption)
                        }.frame(minHeight: 30).contentShape(Rectangle())
                    }.buttonStyle(.plain)
                }
            }
        }
    }

    private func controls(_ detail: WorkSessionDetailDTO) -> some View {
        let waitingDevice = detail.spec?.isWaitingForDevice == true
        let needsReply = detail.spec?.pendingClarification != nil
        let note = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let blocked = !pending.isEmpty || detail.factCard?.status == "unknown" || detail.executions?.contains { $0.status == "awaiting_approval" } == true
        let suspended = store.restorePaused || store.backgroundPaused
        let prompt = needsReply ? (zh ? "回复 Alcor…" : "Reply to Alcor…") : (zh ? "补充要求…" : "Add instructions…")
        return VStack(alignment: .leading, spacing: 12) {
            if paused && waitingDevice {
                Text(zh ? "目标设备上线后将自动续跑；若设备已在线请点击上方「立即续跑」。" : "Resumes automatically when the target device comes online, or tap Drain now above.")
                    .font(.caption).foregroundStyle(MoriStyle.secondary)
            } else if paused && (blocked || suspended) {
                Text(blocked ? (zh ? "请先核实或确认待处理的操作。" : "Review pending actions first.") : (zh ? "后台任务已全局暂停。" : "Background work is paused."))
                    .font(.caption).foregroundStyle(MoriStyle.secondary)
            }
            if !(paused && waitingDevice) {
                HStack(alignment: .bottom, spacing: 6) {
                    MoriMacComposerTextView(
                        text: $draft,
                        placeholder: prompt,
                        fontSize: 13.5,
                        minHeight: 24,
                        maxHeight: 140,
                        sendMode: sendMode,
                        isSending: false,
                        onFocusChange: { composerFocused = $0 },
                        onSubmit: {
                            let clean = draft.trimmingCharacters(in: .whitespacesAndNewlines)
                            if !paused && !clean.isEmpty { control("update", note: draft) }
                        }
                    )
                    .padding(.vertical, 4)
                    if !note.isEmpty && !paused {
                        Button { control("update", note: draft) } label: {
                            Image(systemName: "arrow.up").font(.system(size: 13, weight: .medium))
                                .foregroundStyle(MoriStyle.canvas).frame(width: 27, height: 27).background(store.accent.color, in: Circle())
                        }.buttonStyle(.plain).help(zh ? "提交补充" : "Send instructions")
                    }
                }.padding(.leading, 10).padding(.trailing, 8).padding(.vertical, 5).moriComposer(active: composerFocused, radius: 14)
            }
            HStack(spacing: 10) {
                Button(zh ? "取消任务" : "Cancel task") { confirmCancel = true }.foregroundStyle(MoriStyle.quiet)
                    .confirmationDialog(zh ? "确定取消任务？已执行的操作不会撤销。" : "Cancel this task? Completed actions won’t be undone.", isPresented: $confirmCancel, titleVisibility: .visible) {
                        Button(zh ? "取消任务" : "Cancel task", role: .destructive) { control("cancel") }
                    }
                Spacer(minLength: 0)
                if busy { ProgressView().controlSize(.mini) }
                if paused {
                    if !waitingDevice {
                        let canResume = !(blocked || suspended || (note.isEmpty && needsReply))
                        Button { control("resume", note: note.isEmpty ? nil : draft) } label: {
                            Text(note.isEmpty ? (zh ? "继续任务" : "Resume") : (zh ? "提交并继续" : "Send & resume"))
                                .padding(.horizontal, 12).frame(height: 29)
                                .foregroundStyle(canResume ? MoriStyle.canvas : MoriStyle.quiet)
                                .background(canResume ? MoriStyle.ink : MoriStyle.bubble, in: Capsule())
                        }.disabled(!canResume)
                    }
                } else {
                    Button { control("pause") } label: { Label(zh ? "暂停" : "Pause", systemImage: "pause") }
                }
            }.buttonStyle(.plain).font(.system(size: 12)).frame(minHeight: 29)
        }.disabled(busy || !store.connectionState.isConnected || detail.session.status != work.status)
    }
    private func control(_ action: String, note: String? = nil) {
        Task {
            guard let result = await store.controlWorkSession(work.id, action: action, note: note) else { return }
            effects = result.disclosedSideEffects ?? []
            if let note, draft == note { draft = "" }
        }
    }
    private func log(_ entries: [WorkExecutionDTO]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                if still { logOpen.toggle() }
                else { withAnimation(.easeOut(duration: 0.18)) { logOpen.toggle() } }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 10, weight: .medium))
                        .rotationEffect(.degrees(logOpen ? 90 : 0))
                    Text(zh ? "操作记录" : "Activity")
                    Text("\(entries.count)").monospacedDigit()
                    Spacer()
                }
                .font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
                .contentShape(Rectangle())
            }.buttonStyle(.plain)
            if logOpen {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(entries) { entry in
                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 6) {
                                Circle()
                                    .fill(entry.status == "failed" ? MoriStyle.danger : (entry.status == "completed" ? store.accent.color : Color.orange))
                                    .frame(width: 5.5, height: 5.5)
                                Text(actionName(entry)).fontWeight(.medium).textSelection(.enabled).help(entry.toolName ?? "")
                                Spacer(minLength: 4)
                                Text(workStatus(entry.status ?? "—", zh))
                                    .font(.system(size: 11))
                                    .foregroundStyle(entry.status == "failed" ? MoriStyle.danger : MoriStyle.quiet)
                            }
                            if let summary = executionDetailSummary(entry), !summary.isEmpty {
                                Text(summary)
                                    .font(.system(size: 11.5))
                                    .foregroundStyle(MoriStyle.secondary)
                                    .lineLimit(3)
                                    .textSelection(.enabled)
                            }
                            if entry.sideEffect == true {
                                Text(zh ? "外部写操作" : "External write action")
                                    .font(.system(size: 10.5))
                                    .foregroundStyle(MoriStyle.quiet)
                            }
                            if let error = entry.errorText { Text(error).foregroundStyle(MoriStyle.danger).textSelection(.enabled) }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.vertical, 7).padding(.horizontal, 10)
                        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .font(.system(size: 12))
                    }
                }
            }
        }
    }

    private func executionDetailSummary(_ entry: WorkExecutionDTO) -> String? {
        if let args = entry.args {
            for key in ["path", "command", "cmd", "query", "url", "title", "goal"] {
                if let val = args[key]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines), !val.isEmpty {
                    return val.count > 120 ? String(val.prefix(119)) + "…" : val
                }
            }
        }
        return nil
    }
}

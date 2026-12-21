import SwiftUI
#if os(macOS)
import AppKit
#elseif os(iOS)
import UIKit
#endif

public struct CompanionHubView<CaptureSection: View>: View {
    @ObservedObject public var store: CompanionStore
    @Environment(\.recordMoriVisit) private var recordVisit
    @State private var selectedFile: WorkspaceFileItemDTO?
    @State private var fileQuery = ""
    @State private var selectedWork: SessionDTO?
    @State private var routineEditor: RoutineEditorTarget?
    @State private var selectedArtifact: WorkArtifactDTO?
    public let onClose: () -> Void
    @ViewBuilder public let captureSection: () -> CaptureSection

    public init(store: CompanionStore, onClose: @escaping () -> Void, @ViewBuilder captureSection: @escaping () -> CaptureSection) {
        self.store = store; self.onClose = onClose; self.captureSection = captureSection
    }

    private var isZh: Bool { store.language == .zh }

    public var body: some View {
        VStack(spacing: 0) {
            #if os(iOS)
            // Top bar + Hero identity + Hub tabs
            VStack(spacing: 14) {
                HStack(alignment: .center, spacing: 12) {
                    OrbitalSealAvatar(size: 46, accent: store.accent, colorKey: store.accent.rawValue, showNoticeDot: store.hasUnreadNotice)
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 7) {
                            Text(store.companionName).font(.system(size: 17, weight: .semibold)).foregroundStyle(ChromaticPalette.fgPrimary)
                            Circle().fill(store.connectionState.isConnected ? store.accent.color : ChromaticPalette.fgMuted.opacity(0.45)).frame(width: 6, height: 6)
                            Text(store.primaryModelName).font(.system(size: 11, design: .monospaced)).foregroundStyle(ChromaticPalette.fgMuted).lineLimit(1)
                        }
                        Text(store.companionBio).font(.system(size: 12)).foregroundStyle(ChromaticPalette.fgSecondary).lineLimit(1)
                    }
                    Spacer(minLength: 8)
                    Button { ChromaticHaptics.light(); onClose() } label: {
                        Image(systemName: "xmark").font(.system(size: 12, weight: .semibold)).foregroundStyle(ChromaticPalette.fgMuted)
                            .frame(width: 28, height: 28).background(Circle().fill(ChromaticPalette.bgWell))
                    }
                    .buttonStyle(.plain)
                }

                CosmosSegmentedTabs(
                    selection: $store.hubSection,
                    items: [
                        CosmosTabItem(value: .inbox, title: isZh ? "事务" : "Work", badgeCount: store.inboxBadgeCount),
                        CosmosTabItem(value: .files, title: isZh ? "文件" : "Files"),
                        CosmosTabItem(value: .cognitive, title: isZh ? "记忆" : "Memory"),
                        CosmosTabItem(value: .settings, title: isZh ? "设置" : "Settings"),
                    ],
                    accent: store.accent, compact: true
                ).minimumScaleFactor(0.8)
            }
            .padding(.horizontal, 24).padding(.top, 20).padding(.bottom, 14)

            Rectangle().fill(ChromaticPalette.hairline).frame(height: 1)

            #endif

            ScrollView(.vertical, showsIndicators: false) {
                Group {
                    switch store.hubSection {
                    case .inbox: inboxAndWorkTab
                    case .files: workspaceFilesTab
                    case .cognitive: HubCognitiveView(store: store)
                    case .settings: HubSettingsView(store: store, captureSection: captureSection)
                    }
                }
                .padding(.horizontal, 24).padding(.vertical, 20)
                .contentShape(Rectangle())
                #if os(iOS)
                .onTapGesture { NativeKeyboard.dismiss() }
                #endif
            }
            .scrollIndicators(.hidden)
            .scrollDismissesKeyboard(.interactively)
        }
        .background(ChromaticPalette.bgCanvas)
        .sheet(item: $selectedFile) { file in
            WorkspaceFilePreviewSheet(store: store, file: file)
        }
        .sheet(item: $selectedWork, onDismiss: {
            store.openWorkSessionId = nil
            store.activeWorkDetail = nil
        }) { work in
            WorkSessionDetailSheet(store: store, work: work)
                .onAppear { store.unseenWorkNoticeIds.removeAll() }
        }
        .sheet(item: $routineEditor) { target in
            RoutineEditorSheet(store: store, routine: target.routine)
        }
        .sheet(item: $selectedArtifact) { artifact in
            WorkArtifactSheet(artifact: artifact, accent: store.accent, isZh: isZh)
        }
        .onChange(of: store.hubSection) { _, _ in NativeKeyboard.dismiss() }
    }

    // MARK: - Tab 1: Inbox Approvals & Work Sessions

    private var inboxAndWorkTab: some View {
        VStack(alignment: .leading, spacing: 18) {
            if store.restorePaused {
                HStack(spacing: 12) {
                    Image(systemName: "exclamationmark.triangle").foregroundStyle(store.accent.color)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(isZh ? "数据库恢复暂停中" : "Paused After Restore").font(.system(size: 13, weight: .semibold)).foregroundStyle(ChromaticPalette.fgPrimary)
                        Text(store.restorePausedReason ?? (isZh ? "后台任务已默认暂停，核实后可解除暂停。" : "Verify state before resuming background tasks."))
                            .font(.system(size: 12)).foregroundStyle(ChromaticPalette.fgSecondary)
                    }
                    Spacer()
                    Button { Task { await store.clearRestorePause() } } label: {
                        Text(isZh ? "解除暂停" : "Resume").font(.system(size: 12, weight: .medium)).foregroundStyle(ChromaticPalette.fgOnAccent)
                            .padding(.horizontal, 12).frame(height: 28).background(Capsule().fill(store.accent.color.opacity(store.isUpdatingSystemState ? 0.55 : 1)))
                    }
                    .buttonStyle(.plain).disabled(store.isUpdatingSystemState)
                }
                .padding(14).porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)
            }

            // Pending Approvals (supports both normal approval and unknown_side_effect verify)
            VStack(alignment: .leading, spacing: 10) {
                sectionHeader(isZh ? "待处理审批" : "Pending Approvals", count: store.pendingApprovalsCount)
                let pending = store.approvals.filter { $0.status == "pending" }
                if pending.isEmpty {
                    emptyCard(isZh ? "暂无待处理审批" : "No pending approvals", desc: isZh ? "需要单次提权或核实外部结果的操作会汇总在这里。" : "Actions requiring approval or external verification appear here.")
                } else {
                    ForEach(pending) { app in
                        InlineApprovalCard(
                            store: store, approval: app,
                            layer: store.approvalLayer(for: app.id),
                            accent: store.accent, isZh: isZh, isBusy: store.busyApprovalIds.contains(app.id),
                            onSelectLayer: { store.setApprovalLayer($0, for: app.id, surface: "hub") },
                            onApprove: { Task { await store.resolveApproval(app, approve: true, continueInChat: false, surface: "hub") } },
                            onApproveAndContinue: app.supportsContinueInChat ? { () -> Void in Task { await store.resolveApproval(app, approve: true, continueInChat: true, surface: "hub") } } : nil,
                            onReject: { Task { await store.resolveApproval(app, approve: false, continueInChat: false, surface: "hub") } },
                            onResolveUnknown: app.isUnknownSideEffect ? { (outcome: String) -> Void in Task { await store.resolveUnknownApproval(app, outcome: outcome) } } : nil
                        )
                    }
                }
            }

            // Work Sessions
            VStack(alignment: .leading, spacing: 10) {
                sectionHeader(isZh ? "后台事务 (Work Sessions)" : "Work Sessions", count: store.workSessions.count)
                if store.workSessions.isEmpty {
                    emptyCard(isZh ? "暂无后台事务" : "No work sessions yet", desc: isZh ? "多步骤执行或深度研究任务会由后台 Worker 独立运行。" : "Background worker tasks appear here.")
                } else {
                    VStack(spacing: 0) {
                        let visible = store.workSessions
                        ForEach(Array(visible.enumerated()), id: \.element.id) { idx, work in
                            HStack(spacing: 10) {
                                Button { recordVisit(.work(work.id)); selectedWork = work } label: {
                                    HStack(spacing: 10) {
                                        Circle().fill(work.status == "active" ? store.accent.color : ChromaticPalette.fgMuted.opacity(0.45)).frame(width: 7, height: 7)
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(work.title).font(.system(size: 13, weight: .semibold)).foregroundStyle(ChromaticPalette.fgPrimary).lineLimit(1)
                                            Text("\(workStatus(work.status, isZh)) · \(LocalTimestampFormatter.dialogueHeader(from: work.updatedAt ?? work.createdAt, isZh: isZh))")
                                                .font(.system(size: 11)).foregroundStyle(ChromaticPalette.fgMuted)
                                        }
                                        Spacer(minLength: 8)
                                        Image(systemName: "chevron.right").font(.caption).foregroundStyle(ChromaticPalette.fgMuted)
                                    }
                                    .padding(.vertical, 10).contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                let workBusy = store.busyWorkSessionIds.contains(work.id)
                                if work.status == "active" {
                                    miniAction(isZh ? "暂停" : "Pause", disabled: workBusy) { Task { await store.controlWorkSession(work.id, action: "pause") } }
                                    miniAction(isZh ? "取消" : "Cancel", disabled: workBusy) { Task { await store.controlWorkSession(work.id, action: "cancel") } }
                                } else if work.status == "paused" {
                                    miniAction(isZh ? "恢复" : "Resume", primary: true, disabled: workBusy) { Task { await store.controlWorkSession(work.id, action: "resume") } }
                                    miniAction(isZh ? "取消" : "Cancel", disabled: workBusy) { Task { await store.controlWorkSession(work.id, action: "cancel") } }
                                }
                            }
                            ForEach(store.workArtifacts.filter { $0.sessionId == work.id }) { artifact in
                                Button { selectedArtifact = artifact } label: {
                                    HStack(spacing: 8) {
                                        Image(systemName: "doc.text")
                                        Text(artifact.title).lineLimit(1)
                                        Spacer(minLength: 4)
                                        Text("v\(artifact.version)").monospacedDigit()
                                        Image(systemName: "chevron.right").font(.caption2)
                                    }
                                    .font(.subheadline).foregroundStyle(store.accent.color)
                                    .padding(.leading, 17).frame(minHeight: 44).contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }
                            if idx < visible.count - 1 { Rectangle().fill(ChromaticPalette.hairline).frame(height: 1) }
                        }
                    }
                    .padding(.horizontal, 16).padding(.vertical, 6)
                    .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)
                }
            }

            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    sectionHeader(isZh ? "定时任务 (Routines)" : "Routines", count: store.routines.count)
                    miniAction(isZh ? "+ 新建" : "+ New", primary: true) { routineEditor = RoutineEditorTarget(routine: nil) }
                }
                ForEach(store.routines) { routine in
                    routineRow(routine)
                }
            }
        }
        .task {
            store.unseenWorkNoticeIds.removeAll()
            await store.refreshRoutines()
        }
    }

    private func routineRow(_ routine: RoutineDTO) -> some View {
        let busy = store.busyRoutineIds.contains(routine.id)
        let active = store.workSessions.contains { $0.id == routine.lastWorkSessionId && $0.status == "active" }
        return HStack(spacing: 10) {
            Button { routineEditor = RoutineEditorTarget(routine: routine) } label: {
                VStack(alignment: .leading, spacing: 4) {
                    Text(routine.title).font(.system(size: 13, weight: .semibold)).foregroundStyle(ChromaticPalette.fgPrimary).lineLimit(2)
                    Text(routine.schedule.summary(isZh)).foregroundStyle(ChromaticPalette.fgSecondary)
                    Text(routine.runSummary(isZh)).foregroundStyle(ChromaticPalette.fgMuted)
                }
                .font(.caption).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            }.buttonStyle(.plain).disabled(busy)
            Toggle(routine.title, isOn: Binding(get: { routine.enabled }, set: { _ in Task { await store.toggleRoutine(routine) } }))
                .labelsHidden().toggleStyle(.switch).controlSize(.small).tint(store.accent.color).disabled(busy)
            if busy { ProgressView().controlSize(.small) }
            else {
                miniAction(isZh ? "立即运行" : "Run now", disabled: active || store.restorePaused || store.backgroundPaused) {
                    Task { await store.runRoutineNow(routine) }
                }
            }
        }
        .padding(14).porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)
    }

    private var workspaceFilesTab: some View {
        LazyVStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 12) {
                TextField(isZh ? "搜索文件名或路径" : "Search files and paths", text: $fileQuery)
                    .textFieldStyle(.roundedBorder)
                Button { Task { await store.refreshWorkspaceFiles(query: fileQuery) } } label: {
                    if store.isLoadingWorkspaceFiles { ProgressView().controlSize(.small) }
                    else { Image(systemName: "arrow.clockwise") }
                }
                .frame(width: 32, height: 32).buttonStyle(.plain).foregroundStyle(store.accent.color)
                .accessibilityLabel(isZh ? "刷新" : "Refresh").disabled(store.isLoadingWorkspaceFiles)
            }
            if store.workspaceFiles.isEmpty && !store.isLoadingWorkspaceFiles {
                emptyCard(isZh ? "未找到文件" : "No files found", desc: isZh ? "工作区中的文件会显示在这里。" : "Workspace files appear here.")
            }
            ForEach(store.workspaceFiles) { file in
                Button { recordVisit(.file(file.path)); selectedFile = file } label: {
                    HStack(spacing: 12) {
                        Image(systemName: file.isImage ? "photo" : (file.isText ? "doc.text" : "doc"))
                            .foregroundStyle(store.accent.color).frame(width: 22)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(file.basename).font(.subheadline.weight(.medium)).lineLimit(1).truncationMode(.middle)
                            let dir = (file.path as NSString).deletingLastPathComponent
                            if !dir.isEmpty { Text(dir).font(.caption).lineLimit(1).truncationMode(.middle).foregroundStyle(.secondary) }
                            Text("\(ByteFormatHelper.format(file.sizeBytes)) · \(LocalTimestampFormatter.dialogueHeader(from: file.updatedAt, isZh: isZh))")
                                .font(.caption2).foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 0)
                        if file.snapshotsCount > 0 {
                            Label("\(file.snapshotsCount)", systemImage: "clock.arrow.circlepath")
                                .font(.caption).foregroundStyle(store.accent.color).padding(6).background(store.accent.soft, in: Capsule())
                        }
                        Image(systemName: "chevron.right").font(.caption).foregroundStyle(.secondary)
                    }.padding(14).contentShape(Rectangle())
                        .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)
                }.buttonStyle(.plain)
            }
        }
        .task(id: fileQuery) {
            if !fileQuery.isEmpty { try? await Task.sleep(for: .milliseconds(220)) }
            guard !Task.isCancelled else { return }
            await store.refreshWorkspaceFiles(query: fileQuery)
        }
    }

    private func sectionHeader(_ title: String, count: Int) -> some View {
        HStack {
            Text(title).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(ChromaticPalette.fgPrimary)
            Spacer()
            if count > 0 {
                Text("\(count)").font(.system(size: 11, weight: .medium, design: .monospaced)).foregroundStyle(ChromaticPalette.fgMuted)
                    .padding(.horizontal, 7).frame(height: 20).background(Capsule().fill(ChromaticPalette.bgWell))
            }
        }
    }

    private func emptyCard(_ title: String, desc: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.system(size: 13, weight: .medium)).foregroundStyle(ChromaticPalette.fgSecondary)
            Text(desc).font(.system(size: 12)).foregroundStyle(ChromaticPalette.fgMuted)
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading)
        .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)
    }
    private func miniAction(_ title: String, primary: Bool = false, disabled: Bool = false, action: @escaping () -> Void) -> some View {
        Button { ChromaticHaptics.light(); action() } label: {
            Text(title).font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(primary ? ChromaticPalette.fgOnAccent : ChromaticPalette.fgSecondary)
                .padding(.horizontal, 10).frame(height: 25)
                .background(Capsule().fill(primary ? store.accent.color : ChromaticPalette.bgWell))
                .opacity(disabled ? 0.5 : 1)
        }
        .buttonStyle(.plain).disabled(disabled)
    }
}

func workStatus(_ status: String, _ isZh: Bool) -> String {
    switch status {
    case "active", "running": return isZh ? "执行中" : "Running"
    case "pending": return isZh ? "执行结果待定" : "Pending"
    case "planned": return isZh ? "已计划" : "Planned"
    case "approved": return isZh ? "已批准" : "Approved"
    case "paused": return isZh ? "已暂停" : "Paused"
    case "completed": return isZh ? "已完成" : "Completed"
    case "cancelled": return isZh ? "已取消" : "Cancelled"
    case "awaiting_approval": return isZh ? "等待审批" : "Awaiting approval"
    case "unknown": return isZh ? "需核实外部结果" : "Verify external outcome"
    default: return isZh ? TraceStepStatus.shortLabel(status) : status
    }
}

struct WorkSessionDetailSheet: View {
    @ObservedObject var store: CompanionStore
    let work: SessionDTO
    @Environment(\.dismiss) private var dismiss
    @State private var selectedArtifact: WorkArtifactDTO?
    @State private var note = ""
    @State private var feedback = ""
    @State private var busy = false
    @State private var loading = true
    private var isZh: Bool { store.language == .zh }

    private func status(_ detail: WorkSessionDetailDTO) -> String {
        if detail.session.status == "paused" {
            if detail.factCard?.status == "unknown" { return workStatus("unknown", isZh) }
            if detail.spec?.pendingClarification != nil { return isZh ? "等待澄清" : "Awaiting clarification" }
            if detail.executions?.contains(where: { $0.status == "awaiting_approval" }) == true { return workStatus("awaiting_approval", isZh) }
            if detail.messages?.last?.metadata?["stepLimitReached"]?.boolValue == true || detail.spec?.pauseReason?.contains("步数上限") == true {
                return isZh ? "已达步数上限" : "Step limit reached"
            }
        }
        return workStatus(detail.session.status, isZh)
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(work.title).font(.headline)
                Spacer()
                Button(isZh ? "完成" : "Done") { dismiss() }.keyboardShortcut(.cancelAction)
            }.padding(20)
            Divider()
            ScrollView(.vertical, showsIndicators: false) {
                if let detail = store.activeWorkDetail, detail.session.id == work.id {
                    VStack(alignment: .leading, spacing: 16) {
                        Text(status(detail)).font(.headline).foregroundStyle(store.accent.color)
                        if let goal = detail.spec?.goal { Text(goal).textSelection(.enabled) }
                        if detail.session.status == "paused", let question = detail.spec?.pendingClarification?.question { Label(question, systemImage: "questionmark.circle") }
                        if detail.session.status == "paused", let reason = detail.spec?.pauseReason { Text(reason).foregroundStyle(.secondary) }
                        if !feedback.isEmpty {
                            Text(feedback).font(.callout).padding(12).frame(maxWidth: .infinity, alignment: .leading)
                                .background(store.accent.soft, in: RoundedRectangle(cornerRadius: 12))
                        }
                        if ["active", "paused"].contains(detail.session.status) { controls(detail) }
                        notes(isZh ? "已确认" : "Confirmed", detail.spec?.confirmedNotes ?? [])
                        notes(isZh ? "待处理补充" : "Pending updates", detail.spec?.pendingUpdates?.compactMap(\.text) ?? [])
                        if let artifacts = detail.artifacts, !artifacts.isEmpty {
                            Text(isZh ? "产物" : "Artifacts").font(.headline)
                            ForEach(artifacts) { artifact in
                                Button { selectedArtifact = artifact } label: {
                                    Label("\(artifact.title) · v\(artifact.version)", systemImage: "doc.text")
                                }.buttonStyle(.plain).foregroundStyle(store.accent.color)
                            }
                        }
                        if let entries = detail.executions, !entries.isEmpty {
                            Text(isZh ? "执行记录" : "Execution log").font(.headline)
                            ForEach(entries) { entry in
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(entry.toolName ?? "—").font(.system(.callout, design: .monospaced))
                                    Text(workStatus(entry.status ?? "—", isZh) + (entry.sideEffect == true ? (isZh ? " · 外部操作" : " · Side effect") : ""))
                                        .foregroundStyle(.secondary)
                                    if let error = entry.errorText { Text(error).foregroundStyle(ChromaticPalette.diffDelFg).textSelection(.enabled) }
                                }.font(.caption)
                            }
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading).padding(20)
                } else if loading { ProgressView().padding() }
                else { Button(isZh ? "重新加载" : "Reload") { Task { await load() } }.padding() }
            }
            .scrollIndicators(.hidden)
        }
        .background(ChromaticPalette.bgCanvas).tint(store.accent.color)
        #if os(macOS)
        .frame(minWidth: 440, idealWidth: 560, minHeight: 380, idealHeight: 600)
        #endif
        .task { await load() }
        .sheet(item: $selectedArtifact) { WorkArtifactSheet(artifact: $0, accent: store.accent, isZh: isZh) }
    }

    private func load() async {
        loading = true
        await store.loadWorkSessionDetail(work.id)
        loading = false
    }

    @ViewBuilder private func notes(_ title: String, _ values: [String]) -> some View {
        if !values.isEmpty {
            Text(title).font(.headline)
            ForEach(Array(values.enumerated()), id: \.offset) { _, text in Text(text).font(.callout) }
        }
    }

    private func controls(_ detail: WorkSessionDetailDTO) -> some View {
        let paused = detail.session.status == "paused"
        let empty = note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let blocked = detail.factCard?.status == "unknown" || detail.executions?.contains { $0.status == "awaiting_approval" } == true
        return VStack(alignment: .leading, spacing: 10) {
            TextField(isZh ? "补充要求或回复澄清" : "Add instructions or clarify", text: $note, axis: .vertical)
                .lineLimit(1...5).textFieldStyle(.roundedBorder)
            HStack {
                if paused {
                    Button(isZh ? (empty ? "恢复" : "提交并恢复") : (empty ? "Resume" : "Send and resume")) { control("resume", note: note) }
                        .disabled(blocked || (empty && detail.spec?.pendingClarification != nil))
                } else {
                    Button(isZh ? "提交补充" : "Update") { control("update", note: note) }.disabled(empty)
                    Button(isZh ? "暂停" : "Pause") { control("pause") }
                }
                Spacer()
                Button(isZh ? "取消事务" : "Cancel task", role: .destructive) { control("cancel") }
            }.buttonStyle(.bordered)
            if paused && blocked { Text(isZh ? "请先在待处理审批中核实或授权。" : "Resolve the pending item in Inbox first.").font(.caption) }
        }.disabled(busy)
    }

    private func control(_ action: String, note: String? = nil) {
        busy = true
        Task {
            defer { busy = false }
            if let result = await store.controlWorkSession(work.id, action: action, note: note) {
                feedback = result.disclosure
                if note != nil { self.note = "" }
            } else { feedback = store.toastMessage ?? "" }
        }
    }
}

struct WorkArtifactSheet: View {
    let artifact: WorkArtifactDTO
    let accent: ChromaticAccent
    let isZh: Bool
    @Environment(\.dismiss) private var dismiss
    @State private var copied = false

    private var exportName: String {
        let invalid = CharacterSet(charactersIn: "/\\:*?\"<>|").union(.controlCharacters)
        var title = artifact.title.components(separatedBy: invalid).joined(separator: "-").trimmingCharacters(in: .whitespacesAndNewlines)
        while title.utf8.count > 210 { title.removeLast() }
        return "\(title.isEmpty ? "Artifact" : title)-v\(artifact.version).md"
    }

    var body: some View {
        #if os(iOS)
        iOSBody
        #else
        macBody
        #endif
    }

    #if os(iOS)
    private var iOSBody: some View {
        VStack(spacing: 0) {
            HStack(spacing: 2) {
                Text(isZh ? "产出报告" : "Report")
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(MoriStyle.quiet)
                    .padding(.leading, 11)
                Spacer(minLength: 8)
                Button {
                    guard let content = artifact.content, !content.isEmpty else { return }
                    ChromaticHaptics.light()
                    NativeClipboard.copy(content)
                    copied = true
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.6) { copied = false }
                } label: {
                    Image(systemName: copied ? "checkmark" : "doc.on.doc")
                        .font(.system(size: 16.5, weight: .light))
                        .foregroundStyle(copied ? accent.textColor : MoriStyle.secondary)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(artifact.content?.isEmpty != false)
                .accessibilityLabel(copied ? (isZh ? "已复制" : "Copied") : (isZh ? "复制全文" : "Copy all"))

                if let content = artifact.content, !content.isEmpty {
                    ExportFileButton(filename: exportName, isArtifact: true, isZh: isZh) { Data(content.utf8) }
                        .labelStyle(.iconOnly)
                        .font(.system(size: 16.5, weight: .light))
                        .foregroundStyle(MoriStyle.secondary)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                        .buttonStyle(.plain)
                }

                Button {
                    ChromaticHaptics.soft()
                    dismiss()
                } label: {
                    Text(isZh ? "完成" : "Done")
                        .font(.system(size: 15, weight: .medium))
                        .foregroundStyle(MoriStyle.ink)
                        .padding(.horizontal, 10)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 12)
            .frame(height: 52)

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 0) {
                    Text(artifact.title)
                        .font(.system(size: 24, weight: .semibold))
                        .foregroundStyle(MoriStyle.ink)
                        .lineSpacing(4)
                        .textSelection(.enabled)
                        .padding(.top, 10)

                    HStack(spacing: 6) {
                        Text("v\(artifact.version)")
                        if let date = artifact.updatedAt {
                            let formatted = LocalTimestampFormatter.dialogueHeader(from: date, isZh: isZh)
                            if !formatted.isEmpty {
                                Text("·")
                                Text(formatted)
                            }
                        }
                    }
                    .font(.system(size: 13))
                    .monospacedDigit()
                    .foregroundStyle(MoriStyle.quiet)
                    .padding(.top, 8)

                    if let raw = artifact.content, !raw.isEmpty {
                        let heading = "# " + artifact.title
                        let bodyText = raw.hasPrefix(heading + "\n")
                            ? String(raw.dropFirst(heading.count)).trimmingCharacters(in: .newlines)
                            : raw
                        RichMarkdownView(content: bodyText, accent: accent, isZh: isZh)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.top, 18)
                    } else {
                        Text(isZh ? "此版本暂无正文。" : "No content for this version.")
                            .font(.system(size: 15))
                            .foregroundStyle(MoriStyle.quiet)
                            .padding(.top, 24)
                    }

                    HStack {
                        Spacer()
                        MoriMark(accent: accent.color)
                            .frame(width: 15, height: 15)
                        Spacer()
                    }
                    .padding(.top, 28)
                    .padding(.bottom, 12)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 23)
                .padding(.bottom, 24)
            }
            .scrollIndicators(.hidden)
        }
        .background(MoriStyle.canvas.ignoresSafeArea())
        .presentationDragIndicator(.visible)
    }
    #else
    private var macBody: some View {
        VStack(spacing: 0) {
            HStack(spacing: 14) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(artifact.title).font(.headline).foregroundStyle(ChromaticPalette.fgPrimary)
                    HStack {
                        Text("v\(artifact.version)")
                        if let date = artifact.updatedAt {
                            Text(LocalTimestampFormatter.dialogueHeader(from: date, isZh: isZh))
                        }
                    }
                    .font(.caption).foregroundStyle(ChromaticPalette.fgMuted)
                }
                Spacer(minLength: 0)
                Button {
                    if let content = artifact.content {
                        NativeClipboard.copy(content)
                        copied = true
                    }
                } label: {
                    Label(copied ? (isZh ? "已复制" : "Copied") : (isZh ? "复制全文" : "Copy all"),
                          systemImage: copied ? "checkmark" : "doc.on.doc")
                        .labelStyle(.iconOnly).frame(width: 32, height: 44)
                }
                .disabled(artifact.content?.isEmpty != false)
                if let content = artifact.content, !content.isEmpty {
                    ExportFileButton(filename: exportName, isArtifact: true, isZh: isZh) { Data(content.utf8) }
                }
                Button(isZh ? "完成" : "Done") { dismiss() }
                    .foregroundStyle(MoriStyle.ink)
                    .keyboardShortcut(.cancelAction)
            }
            .buttonStyle(.plain).foregroundStyle(MoriStyle.secondary).padding(.horizontal, 20).padding(.vertical, 14)
            MoriStyle.line.frame(height: 0.5)
            ScrollView(.vertical, showsIndicators: false) {
                if let content = artifact.content, !content.isEmpty {
                    RichMarkdownView(content: content, accent: accent, isZh: isZh)
                        .textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading).padding(20)
                } else {
                    Text(isZh ? "此版本暂无正文。" : "No content for this version.").foregroundStyle(MoriStyle.quiet).padding(20)
                }
            }
            .scrollIndicators(.hidden)
        }
        .background(MoriStyle.canvas)
        #if os(macOS)
        .frame(minWidth: 480, idealWidth: 680, minHeight: 360, idealHeight: 600)
        #endif
    }
    #endif
}

struct WorkspaceFilePreviewSheet: View {
    @ObservedObject var store: CompanionStore
    let file: WorkspaceFileItemDTO
    @Environment(\.dismiss) private var dismiss
    @State private var detail: WorkspaceFileDetailDTO?
    @State private var image: Image?
    @State private var loading = true
    @State private var copied = false
    @State private var failure: String?
    private var isZh: Bool { store.language == .zh }
    private var busy: Bool { loading || store.busyWorkspacePaths.contains(file.path) }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(file.basename).font(.headline).lineLimit(1).truncationMode(.middle)
                Spacer()
                Button(isZh ? "完成" : "Done") { dismiss() }.keyboardShortcut(.cancelAction)
            }.padding(20)
            Divider()
            if loading { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
            else if let detail {
                ScrollView(.vertical, showsIndicators: false) {
                    preview(detail).frame(maxWidth: .infinity, alignment: .leading).padding(20)
                }
                .scrollIndicators(.hidden)
            } else {
                Button(isZh ? "重新加载" : "Reload") { Task { await load() } }.frame(maxHeight: .infinity)
            }
            if let failure { Text(failure).foregroundStyle(.red).font(.caption).padding(8) }
            Divider()
            actions.padding(16).disabled(busy)
        }
        .background(ChromaticPalette.bgCanvas).tint(store.accent.color)
        #if os(macOS)
        .frame(minWidth: 520, idealWidth: 680, minHeight: 380, idealHeight: 600)
        #endif
        .task { await load() }
    }

    @ViewBuilder private func preview(_ detail: WorkspaceFileDetailDTO) -> some View {
        if let content = detail.content {
            VStack(alignment: .leading, spacing: 12) {
                if detail.truncated == true {
                    Text(isZh ? "仅预览前 512 KB，导出可获取完整文件。" : "Preview limited to 512 KB. Export for the full file.")
                        .font(.caption).foregroundStyle(.secondary)
                }
                if detail.mimeType == "text/markdown" {
                    RichMarkdownView(content: content, accent: store.accent, isZh: isZh)
                } else {
                    Text(verbatim: content).font(.system(.callout, design: .monospaced))
                }
            }.textSelection(.enabled)
        } else if let image {
            image.resizable().scaledToFit().frame(maxWidth: .infinity)
        } else {
            VStack(alignment: .leading, spacing: 8) {
                Label(detail.basename, systemImage: "doc").font(.headline)
                Text(detail.path).textSelection(.enabled)
                Text("\(detail.mimeType) · \(ByteFormatHelper.format(detail.sizeBytes))")
                Text(LocalTimestampFormatter.dialogueHeader(from: detail.updatedAt, isZh: isZh))
            }.font(.callout).padding(16).frame(maxWidth: .infinity, alignment: .leading)
                .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)
        }
    }

    private var actions: some View {
        VStack(spacing: 10) {
            HStack {
                if let content = detail?.content {
                    Button(copied ? (isZh ? "已复制" : "Copied") : (isZh ? "复制" : "Copy")) {
                        NativeClipboard.copy(content); copied = true
                    }
                }
                #if os(macOS)
                if let url = localFile {
                    Button(isZh ? "在访达中显示" : "Show in Finder") { NSWorkspace.shared.activateFileViewerSelecting([url]) }
                }
                #endif
                Spacer()
                ExportFileButton(filename: file.basename, isArtifact: false, isZh: isZh) {
                    await store.downloadWorkspaceFileData(path: file.path)
                }
            }
            if (detail?.snapshotsCount ?? file.snapshotsCount) > 0 {
                Button(isZh ? "撤回上一版本" : "Restore previous version") {
                    Task {
                        if await store.undoWorkspaceFile(path: file.path) { await load() }
                        else { failure = store.toastMessage }
                    }
                }
            }
        }.buttonStyle(.bordered)
    }

    #if os(macOS)
    private var localFile: URL? {
        guard store.isLocalBackend, let root = store.workspaceRoot else { return nil }
        let url = URL(fileURLWithPath: root).appendingPathComponent(file.path).resolvingSymlinksInPath()
        guard url.path.hasPrefix(root + "/"), FileManager.default.fileExists(atPath: url.path) else { return nil }
        return url
    }
    #endif

    private func load() async {
        loading = true; copied = false; image = nil; failure = nil
        defer { loading = false }
        detail = await store.loadWorkspaceFileDetail(path: file.path)
        guard let detail else { failure = store.toastMessage; return }
        if detail.isImage {
            let base = store.serverURL
            var decoded: MoriPlatformImage?
            if file.path.hasPrefix("inbox_images/") {
                decoded = await WorkspaceImageCache.shared.loadDecodedImage(baseURL: base, workspacePath: file.path, maxPixelSize: 2048)
            }
            if decoded == nil && !Task.isCancelled {
                if let cached = WorkspaceImageCache.shared.cachedDecodedImage(baseURL: base, workspacePath: file.path, maxPixelSize: 2048) {
                    decoded = cached
                } else if let data = await store.downloadWorkspaceFileData(path: file.path), !Task.isCancelled {
                    WorkspaceImageCache.shared.store(data: data, baseURL: base, workspacePath: file.path)
                    decoded = await WorkspaceImageCache.shared.loadDecodedImage(baseURL: base, workspacePath: file.path, maxPixelSize: 2048)
                    if decoded == nil && !Task.isCancelled {
                        decoded = await WorkspaceImageCache.decodeImageOffMain(from: data, maxPixelSize: 2048)
                    }
                }
            }
            guard !Task.isCancelled else { return }
            image = decoded.map(NativeImageCodec.makeSwiftUIImage(from:))
        }
    }
}

struct ExportFileButton: View {
    let filename: String
    let isArtifact: Bool
    let isZh: Bool
    let data: () async -> Data?
    @State private var exporting = false
    @State private var failure: String?
    #if os(iOS)
    @State private var temporaryFile: URL?
    @State private var sharing = false
    #endif

    var body: some View {
        Button { Task { await export() } } label: {
            if exporting { ProgressView().controlSize(.small) }
            else {
                #if os(macOS)
                Label(isArtifact ? (isZh ? "导出 .md" : "Export .md") : (isZh ? "导出保存" : "Save As"), systemImage: "square.and.arrow.down")
                #else
                Label(isArtifact ? (isZh ? "分享 / 存储" : "Share / Save") : (isZh ? "分享 / 存储到文件" : "Share / Save to Files"), systemImage: "square.and.arrow.up")
                #endif
            }
        }
        .disabled(exporting).lineLimit(1).fixedSize(horizontal: true, vertical: false)
        .alert(isZh ? "导出失败" : "Export failed", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
            Button(isZh ? "好" : "OK", role: .cancel) {}
        } message: { Text(failure ?? "") }
        #if os(iOS)
        .sheet(isPresented: $sharing, onDismiss: {
            if let temporaryFile { try? FileManager.default.removeItem(at: temporaryFile.deletingLastPathComponent()) }
            temporaryFile = nil
        }) {
            if let temporaryFile { FileActivitySheet(url: temporaryFile) }
        }
        #endif
    }

    @MainActor private func export() async {
        guard !exporting else { return }
        exporting = true
        defer { exporting = false }
        do {
            guard !filename.isEmpty, filename != ".", filename != "..", !filename.contains("/"), !filename.contains("\0") else {
                throw CocoaError(.fileWriteInvalidFileName)
            }
            guard let bytes = await data() else { failure = isZh ? "无法下载文件" : "Could not download file"; return }
            #if os(macOS)
            let panel = NSSavePanel()
            panel.nameFieldStringValue = filename
            guard panel.runModal() == .OK, let url = panel.url else { return }
            try bytes.write(to: url, options: .atomic)
            #elseif os(iOS)
            let directory = FileManager.default.temporaryDirectory.appendingPathComponent("pa-export/\(UUID().uuidString)", isDirectory: true)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            let url = directory.appendingPathComponent(filename)
            try bytes.write(to: url, options: .atomic)
            temporaryFile = url
            sharing = true
            #endif
        } catch { failure = error.localizedDescription }
    }
}

#if os(iOS)
private struct FileActivitySheet: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [url], applicationActivities: nil)
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
#endif


private func weekdayLabels(_ isZh: Bool) -> [String] {
    isZh ? ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] : ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
}

extension RoutineScheduleDTO {
    func summary(_ isZh: Bool) -> String {
        switch kind {
        case "weekly":
            let day = weekdayLabels(isZh)[weekday ?? 0]
            return (isZh ? "每\(day) " : "Every \(day) ") + (time ?? "")
        case "interval": return isZh ? "每 \(everyMinutes ?? 0) 分钟" : "Every \(everyMinutes ?? 0) min"
        default: return (isZh ? "每天 " : "Daily ") + (time ?? "")
        }
    }
}

extension RoutineDTO {
    func runSummary(_ isZh: Bool) -> String {
        let label: String
        switch lastStatus {
        case "triggered": label = isZh ? "已触发" : "Started"
        case "failed": label = isZh ? "失败" : "Failed"
        case "skipped": label = isZh ? "已跳过" : "Skipped"
        default: return isZh ? "尚未运行" : "Never run"
        }
        let date = lastStatus == "skipped" ? updatedAt : lastRunAt
        return [label, LocalTimestampFormatter.dialogueHeader(from: date, isZh: isZh), lastError].compactMap { $0 }.joined(separator: " · ")
    }
}

struct RoutineEditorTarget: Identifiable {
    let routine: RoutineDTO?
    var id: String { routine?.id ?? "new" }
}

struct RoutineEditorSheet: View {
    @ObservedObject var store: CompanionStore
    let routine: RoutineDTO?
    @Environment(\.dismiss) private var dismiss
    @State private var title = ""
    @State private var goal = ""
    @State private var enabled = false
    @State private var kind = "daily"
    @State private var time = "08:30"
    @State private var weekday = 1
    @State private var minutes = "60"
    @State private var confirmingDelete = false
    @State private var failure: String?
    private var isZh: Bool { store.language == .zh }
    private var busy: Bool { store.isSavingRoutine || store.busyRoutineIds.contains(routine?.id ?? "") }
    private var valid: Bool {
        guard (1...80).contains(title.trimmingCharacters(in: .whitespacesAndNewlines).count),
              (1...2000).contains(goal.trimmingCharacters(in: .whitespacesAndNewlines).count) else { return false }
        if kind == "interval" { return (15...10080).contains(Int(minutes) ?? 0) }
        return time.range(of: #"^([01]\d|2[0-3]):[0-5]\d$"#, options: .regularExpression) != nil
    }

    var body: some View {
        VStack(spacing: 12) {
            HStack {
                Text(isZh ? "定时任务" : "Routine").font(.system(size: 16, weight: .semibold)).foregroundStyle(MoriStyle.ink)
                Spacer()
                Button(isZh ? "取消" : "Cancel") { dismiss() }
                    .buttonStyle(.plain).foregroundStyle(MoriStyle.secondary).keyboardShortcut(.cancelAction)
            }
            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 14) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(isZh ? "标题" : "Title").font(.system(size: 12.5)).foregroundStyle(MoriStyle.secondary)
                        TextField(isZh ? "最多 80 字" : "Up to 80 characters", text: $title)
                            .textFieldStyle(.plain).font(.system(size: 13.5))
                            .padding(.horizontal, 12).frame(height: 36)
                            .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        Text(isZh ? "任务目标" : "Goal").font(.system(size: 12.5)).foregroundStyle(MoriStyle.secondary)
                        TextEditor(text: $goal)
                            .scrollContentBackground(.hidden)
                            .scrollIndicators(.hidden)
                            .font(.system(size: 13.5)).lineSpacing(4)
                            .frame(minHeight: 124).padding(10)
                            .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                    HStack(spacing: 4) {
                        ForEach([("daily", isZh ? "每天" : "Daily"), ("weekly", isZh ? "每周" : "Weekly"), ("interval", isZh ? "间隔" : "Interval")], id: \.0) { item in
                            Button { kind = item.0 } label: {
                                Text(item.1)
                                    .font(.system(size: 12.5, weight: kind == item.0 ? .medium : .regular))
                                    .foregroundStyle(kind == item.0 ? MoriStyle.ink : MoriStyle.secondary)
                                    .frame(maxWidth: .infinity).frame(height: 28)
                                    .background(kind == item.0 ? MoriStyle.elevated : .clear, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                                    .contentShape(Rectangle())
                            }.buttonStyle(.plain)
                        }
                    }
                    .padding(3)
                    .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    if kind == "weekly" {
                        Picker(isZh ? "星期" : "Weekday", selection: $weekday) {
                            ForEach(0..<7, id: \.self) { i in Text(weekdayLabels(isZh)[i]).tag(i) }
                        }
                    }
                    if kind == "interval" {
                        HStack {
                            Text(isZh ? "间隔分钟（15–10080）" : "Minutes (15–10080)").font(.system(size: 13)).foregroundStyle(MoriStyle.secondary)
                            Spacer()
                            TextField("60", text: $minutes)
                                .textFieldStyle(.plain).font(.system(size: 13).monospacedDigit())
                                .multilineTextAlignment(.trailing)
                                .padding(.horizontal, 10).frame(width: 88, height: 32)
                                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        }
                    } else {
                        HStack {
                            Text(isZh ? "运行时间（HH:MM）" : "Time (HH:MM)").font(.system(size: 13)).foregroundStyle(MoriStyle.secondary)
                            Spacer()
                            TextField("08:30", text: $time)
                                .textFieldStyle(.plain).font(.system(size: 13).monospacedDigit())
                                .multilineTextAlignment(.trailing)
                                .padding(.horizontal, 10).frame(width: 88, height: 32)
                                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        }
                    }
                    Toggle(isZh ? "启用定时运行" : "Enable schedule", isOn: $enabled).toggleStyle(.switch)
                    if let failure { Text(failure).font(.caption).foregroundStyle(MoriStyle.danger) }
                }
            }
            .scrollIndicators(.hidden)
            HStack {
                if let routine {
                    Button(isZh ? "删除" : "Delete", role: .destructive) { confirmingDelete = true }
                        .buttonStyle(.plain).foregroundStyle(MoriStyle.danger)
                        .confirmationDialog(isZh ? "删除这个定时任务？" : "Delete routine?", isPresented: $confirmingDelete) {
                            Button(isZh ? "删除" : "Delete", role: .destructive) {
                                Task { if await store.deleteRoutine(routine) { dismiss() } else { failure = store.toastMessage } }
                            }
                        }
                }
                Spacer()
                if busy { ProgressView().controlSize(.small) }
                Button { Task { await save() } } label: {
                    Text(isZh ? "保存" : "Save")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(MoriStyle.canvas)
                        .padding(.horizontal, 18).frame(height: 30)
                        .background(MoriStyle.ink, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                }
                .buttonStyle(.plain).disabled(!valid).opacity(valid ? 1 : 0.38)
            }
        }
        .padding(22).background(MoriStyle.canvas).foregroundStyle(MoriStyle.ink).tint(store.accent.color).disabled(busy).interactiveDismissDisabled(busy)
        #if os(macOS)
        .frame(width: 460, height: 520)
        #endif
        .onAppear {
            guard let routine else { return }
            title = routine.title; goal = routine.goal; enabled = routine.enabled
            kind = routine.schedule.kind; time = routine.schedule.time ?? "08:30"
            weekday = routine.schedule.weekday ?? 1; minutes = String(routine.schedule.everyMinutes ?? 60)
        }
    }

    private func save() async {
        let schedule = RoutineScheduleDTO(kind: kind, time: kind == "interval" ? nil : time,
                                          weekday: kind == "weekly" ? weekday : nil, everyMinutes: kind == "interval" ? Int(minutes) : nil)
        if await store.saveRoutine(id: routine?.id, title: title, goal: goal, enabled: enabled,
                                   schedule: schedule, dataClass: routine?.dataClass ?? "personal") { dismiss() }
        else { failure = store.toastMessage }
    }
}

import SwiftUI

public struct CompanionHubView<CaptureSection: View>: View {
    @ObservedObject public var store: CompanionStore
    @State private var selectedArtifact: WorkArtifactDTO?
    public let onClose: () -> Void
    @ViewBuilder public let captureSection: () -> CaptureSection

    public init(store: CompanionStore, onClose: @escaping () -> Void, @ViewBuilder captureSection: @escaping () -> CaptureSection) {
        self.store = store; self.onClose = onClose; self.captureSection = captureSection
    }

    private var isZh: Bool { store.language == .zh }

    public var body: some View {
        VStack(spacing: 0) {
            // Top bar + Hero identity + 3 Golden-Core tabs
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
                        CosmosTabItem(value: .inbox, title: isZh ? "待处理与事务" : "Inbox & Work", badgeCount: store.pendingApprovalsCount),
                        CosmosTabItem(value: .cognitive, title: isZh ? "认知与记忆" : "Identity & Memory"),
                        CosmosTabItem(value: .settings, title: isZh ? "设置" : "Settings"),
                    ],
                    accent: store.accent
                )
            }
            .padding(.horizontal, 24).padding(.top, 20).padding(.bottom, 14)

            Rectangle().fill(ChromaticPalette.hairline).frame(height: 1)

            ScrollView(.vertical) {
                Group {
                    switch store.hubSection {
                    case .inbox: inboxAndWorkTab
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
            .scrollDismissesKeyboard(.interactively)
        }
        .background(ChromaticPalette.bgCanvas)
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
                            .padding(.horizontal, 12).frame(height: 28).background(Capsule().fill(store.accent.color))
                    }
                    .buttonStyle(.plain)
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
                            approval: app,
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
                                Circle().fill(work.status == "active" ? store.accent.color : ChromaticPalette.fgMuted.opacity(0.45)).frame(width: 7, height: 7)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(work.title).font(.system(size: 13, weight: .semibold)).foregroundStyle(ChromaticPalette.fgPrimary).lineLimit(1)
                                    Text("\(work.status) · \(LocalTimestampFormatter.dialogueHeader(from: work.updatedAt ?? work.createdAt, isZh: isZh))")
                                        .font(.system(size: 11)).foregroundStyle(ChromaticPalette.fgMuted)
                                }
                                Spacer(minLength: 8)
                                if work.status == "active" {
                                    miniAction(isZh ? "暂停" : "Pause") { Task { await store.controlWorkSession(work.id, action: "pause") } }
                                    miniAction(isZh ? "取消" : "Cancel") { Task { await store.controlWorkSession(work.id, action: "cancel") } }
                                } else if work.status == "paused" {
                                    miniAction(isZh ? "恢复" : "Resume", primary: true) { Task { await store.controlWorkSession(work.id, action: "resume") } }
                                    miniAction(isZh ? "取消" : "Cancel") { Task { await store.controlWorkSession(work.id, action: "cancel") } }
                                }
                            }
                            .padding(.vertical, 10)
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

    private func miniAction(_ title: String, primary: Bool = false, action: @escaping () -> Void) -> some View {
        Button { ChromaticHaptics.light(); action() } label: {
            Text(title).font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(primary ? ChromaticPalette.fgOnAccent : ChromaticPalette.fgSecondary)
                .padding(.horizontal, 10).frame(height: 25)
                .background(Capsule().fill(primary ? store.accent.color : ChromaticPalette.bgWell))
        }
        .buttonStyle(.plain)
    }
}

private struct WorkArtifactSheet: View {
    let artifact: WorkArtifactDTO
    let accent: ChromaticAccent
    let isZh: Bool
    @Environment(\.dismiss) private var dismiss
    @State private var copied = false

    var body: some View {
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
                Button(isZh ? "完成" : "Done") { dismiss() }.keyboardShortcut(.cancelAction)
            }
            .buttonStyle(.plain).foregroundStyle(accent.color).padding(20)
            Divider()
            ScrollView {
                if let content = artifact.content, !content.isEmpty {
                    RichMarkdownView(content: content, accent: accent, isZh: isZh)
                        .textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading).padding(20)
                } else {
                    Text(isZh ? "此版本暂无正文。" : "No content for this version.").padding(20)
                }
            }
        }
        .background(ChromaticPalette.bgCanvas)
        #if os(macOS)
        .frame(minWidth: 480, idealWidth: 680, minHeight: 360, idealHeight: 600)
        #endif
    }
}

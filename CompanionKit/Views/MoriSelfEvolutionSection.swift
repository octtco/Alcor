import SwiftUI

// MARK: - Self-Evolution & Reflection Control & Proposal History (Shared Mac & iOS)

public struct MoriSelfEvolutionSection: View {
    @ObservedObject var store: CompanionStore
    public var onDiagnoseSent: (() -> Void)?

    @State private var showAllProposals = false
    @State private var expandedFileProposalIds: Set<String> = []
    @State private var actionFeedback: FeedbackBanner?
    @State private var feedbackClearTask: Task<Void, Never>?

    private struct FeedbackBanner: Equatable {
        let text: String
        let isError: Bool
    }

    private struct AgentSwapOption: Identifiable {
        let id: String
        let title: String
        let implementerAgentId: String
        let reviewerAgentId: String
    }

    public init(store: CompanionStore, onDiagnoseSent: (() -> Void)? = nil) {
        self.store = store
        self.onDiagnoseSent = onDiagnoseSent
    }

    private var zh: Bool { store.language == .zh }

    private var settings: AutoEvolutionSettingsDTO? { store.autoEvolutionSettings }

    private var visibleProposals: [SelfEvolutionProposalDTO] {
        let all = store.evolutionProposals
        if showAllProposals || all.count <= 6 {
            return all
        }
        return Array(all.prefix(6))
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            settingsControlCard

            if let feedback = actionFeedback {
                HStack(alignment: .top, spacing: 7) {
                    Image(systemName: feedback.isError ? "exclamationmark.circle.fill" : "checkmark.circle.fill")
                        .font(.system(size: 12.5))
                        .foregroundStyle(feedback.isError ? MoriStyle.danger : store.accent.textColor)
                        .padding(.top, 1)
                    Text(feedback.text)
                        .font(.system(size: 12))
                        .lineSpacing(3)
                        .foregroundStyle(MoriStyle.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 4)
                }
                .padding(.horizontal, 11)
                .padding(.vertical, 8)
                .background(
                    (feedback.isError ? MoriStyle.danger : store.accent.color).opacity(0.09),
                    in: RoundedRectangle(cornerRadius: 10, style: .continuous)
                )
            }

            proposalsHeaderRow

            if store.evolutionProposals.isEmpty {
                emptyProposalsCard
            } else {
                VStack(spacing: 9) {
                    ForEach(visibleProposals) { proposal in
                        proposalCard(proposal)
                    }
                }

                if store.evolutionProposals.count > 6 {
                    Button {
                        ChromaticHaptics.soft()
                        withAnimation(.easeOut(duration: 0.18)) {
                            showAllProposals.toggle()
                        }
                    } label: {
                        HStack(spacing: 5) {
                            Text(
                                showAllProposals
                                    ? (zh ? "收起较早记录" : "Show fewer")
                                    : (zh ? "展开全部（共 \(store.evolutionProposals.count) 条）" : "Show all (\(store.evolutionProposals.count))")
                            )
                            Image(systemName: showAllProposals ? "chevron.up" : "chevron.down")
                                .font(.system(size: 10, weight: .semibold))
                        }
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(store.accent.textColor)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .onDisappear {
            feedbackClearTask?.cancel()
            feedbackClearTask = nil
        }
    }

    // MARK: - Auto-Evolution Settings & Summary Card

    private var settingsControlCard: some View {
        let enabled = settings?.enabled ?? true
        let limit = max(1, min(3, settings?.maxProposalsPerDay ?? 1))
        let todayCount = settings?.todayCount ?? 0
        let inFlight = settings?.inFlight == true
        let isBusy = !store.connectionState.isConnected || store.isSavingAutoEvolutionSettings

        return VStack(alignment: .leading, spacing: 11) {
            HStack(alignment: .center, spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(zh ? "夜间自动进化" : "Auto self-evolution")
                            .font(.system(size: 13.5, weight: .medium))
                            .foregroundStyle(MoriStyle.ink)
                        if inFlight {
                            HStack(spacing: 4) {
                                ProgressView().controlSize(.mini)
                                Text(zh ? "运行中" : "Running")
                                    .font(.system(size: 10.5, weight: .medium))
                                    .foregroundStyle(store.accent.textColor)
                            }
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2)
                            .background(store.accent.color.opacity(0.11), in: Capsule())
                        }
                    }
                    Text(
                        zh
                            ? "每日反思发现可改进问题后，自动在隔离分支完成修改与交叉评审，合入前必先征得你同意"
                            : "Drafts, implements, and cross-reviews improvements on an isolated branch; always asks before merging"
                    )
                    .font(.system(size: 11.5))
                    .lineSpacing(2.5)
                    .foregroundStyle(MoriStyle.quiet)
                    .fixedSize(horizontal: false, vertical: true)
                }

                Spacer(minLength: 6)

                Toggle("", isOn: Binding(
                    get: { enabled },
                    set: { next in
                        Task {
                            let ok = await store.updateAutoEvolutionSettings(enabled: next)
                            if ok {
                                setFeedback(
                                    next
                                        ? (zh ? "已开启夜间自动进化" : "Auto self-evolution enabled")
                                        : (zh ? "已暂停夜间自动进化" : "Auto self-evolution paused"),
                                    isError: false
                                )
                            } else if let msg = store.toastMessage {
                                setFeedback(msg, isError: true)
                            }
                        }
                    }
                ))
                .labelsHidden()
                #if os(iOS)
                .toggleStyle(MoriIOSToggleStyle(accent: store.accent.color))
                #else
                .toggleStyle(.switch)
                .controlSize(.small)
                #endif
                .disabled(isBusy)
            }

            MoriStyle.line.frame(height: 0.5)

            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(zh ? "每日提案上限" : "Daily proposal limit")
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(MoriStyle.ink)
                    Text(zh ? "今日已生成 \(todayCount) / \(limit) 次" : "Used \(todayCount) / \(limit) today")
                        .font(.system(size: 11))
                        .foregroundStyle(MoriStyle.quiet)
                }

                Spacer(minLength: 6)

                HStack(spacing: 5) {
                    ForEach(1...3, id: \.self) { count in
                        let selected = limit == count
                        Button {
                            guard !selected else { return }
                            ChromaticHaptics.soft()
                            Task {
                                let ok = await store.updateAutoEvolutionSettings(maxProposalsPerDay: count)
                                if ok {
                                    setFeedback(
                                        zh ? "每日进化提案上限已调整为 \(count) 次" : "Daily limit set to \(count)",
                                        isError: false
                                    )
                                } else if let msg = store.toastMessage {
                                    setFeedback(msg, isError: true)
                                }
                            }
                        } label: {
                            Text(zh ? "\(count) 次" : "\(count)")
                                .font(.system(size: 11.5, weight: selected ? .semibold : .regular))
                                .monospacedDigit()
                                .foregroundStyle(selected ? store.accent.textColor : MoriStyle.secondary)
                                #if os(iOS)
                                .padding(.horizontal, 11)
                                .frame(minHeight: 30)
                                #else
                                .padding(.horizontal, 9)
                                .frame(height: 24)
                                #endif
                                .background(
                                    selected ? store.accent.color.opacity(0.14) : MoriStyle.canvas,
                                    in: Capsule()
                                )
                                .overlay(
                                    Capsule()
                                        .strokeBorder(selected ? store.accent.color.opacity(0.45) : MoriStyle.line, lineWidth: 0.7)
                                )
                        }
                        .buttonStyle(.plain)
                        .disabled(isBusy)
                    }
                }
            }

            if let summary = trimmedNonEmpty(settings?.lastSummary) {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 6) {
                        Image(systemName: "sparkles")
                            .font(.system(size: 10.5))
                            .foregroundStyle(store.accent.textColor)
                        Text(zh ? "上次反思与进化摘要" : "Last reflection & evolution summary")
                            .font(.system(size: 11, weight: .medium))
                            .foregroundStyle(MoriStyle.secondary)
                        Spacer(minLength: 4)
                        if let runAt = trimmedNonEmpty(settings?.lastRunAt) {
                            Text(LocalTimestampFormatter.dialogueHeader(from: runAt, isZh: zh))
                                .font(.system(size: 10.5))
                                .foregroundStyle(MoriStyle.quiet)
                        }
                    }
                    Text(summary)
                        .font(.system(size: 11.5))
                        .lineSpacing(3)
                        .foregroundStyle(MoriStyle.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(MoriStyle.canvas, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            } else if let runAt = trimmedNonEmpty(settings?.lastRunAt) {
                HStack(spacing: 6) {
                    Image(systemName: "clock")
                        .font(.system(size: 11))
                        .foregroundStyle(MoriStyle.quiet)
                    Text(zh ? "上次检查时间：\(LocalTimestampFormatter.dialogueHeader(from: runAt, isZh: zh))" : "Last checked: \(LocalTimestampFormatter.dialogueHeader(from: runAt, isZh: zh))")
                        .font(.system(size: 11.5))
                        .foregroundStyle(MoriStyle.quiet)
                }
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(MoriStyle.line, lineWidth: 0.6)
        )
    }

    // MARK: - Proposals Header & Empty State

    private var proposalsHeaderRow: some View {
        let count = store.evolutionProposals.count
        return HStack(spacing: 8) {
            Text(zh ? "近期进化提案（\(count)）" : "Recent proposals (\(count))")
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(MoriStyle.secondary)

            Spacer(minLength: 4)

            Button {
                ChromaticHaptics.soft()
                Task {
                    await store.refreshEvolutionProposals()
                    if store.acpRoster == nil {
                        await store.refreshExecutorRoster()
                    }
                }
            } label: {
                HStack(spacing: 5) {
                    if store.isLoadingEvolutionProposals {
                        ProgressView().controlSize(.mini)
                    } else {
                        Image(systemName: "arrow.clockwise")
                            .font(.system(size: 11, weight: .medium))
                    }
                    Text(zh ? "刷新" : "Refresh")
                        .font(.system(size: 12, weight: .medium))
                }
                .foregroundStyle(store.accent.textColor)
                #if os(iOS)
                .padding(.horizontal, 10)
                .frame(minHeight: 30)
                #else
                .padding(.horizontal, 8)
                .frame(height: 25)
                #endif
                .background(store.accent.color.opacity(0.10), in: Capsule())
            }
            .buttonStyle(.plain)
            .disabled(!store.connectionState.isConnected || store.isLoadingEvolutionProposals)
        }
        .padding(.top, 2)
    }

    private var emptyProposalsCard: some View {
        HStack(spacing: 9) {
            if store.isLoadingEvolutionProposals {
                ProgressView().controlSize(.small)
                Text(zh ? "正在读取进化记录…" : "Loading evolution history…")
                    .font(.system(size: 12.5))
                    .foregroundStyle(MoriStyle.quiet)
            } else {
                Image(systemName: "sparkles")
                    .font(.system(size: 13))
                    .foregroundStyle(MoriStyle.quiet)
                Text(
                    store.connectionState.isConnected
                        ? (zh ? "暂无进化提案。当 Alcor 在日常或夜间反思中发现值得改进的问题时，会在这里展示完整进展与结果。" : "No proposals yet. When Alcor drafts an improvement after reflection, its full progress and outcome will appear here.")
                        : (zh ? "连接服务后可查看自主进化记录与操作按钮。" : "Connect to view self-evolution proposals and actions.")
                )
                .font(.system(size: 12))
                .lineSpacing(3)
                .foregroundStyle(MoriStyle.quiet)
                .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
    }

    // MARK: - Individual Proposal Card

    private func proposalCard(_ proposal: SelfEvolutionProposalDTO) -> some View {
        let isBusy = store.busyEvolutionProposalIds.contains(proposal.id)
            || store.busyApprovalIds.contains(proposal.approvalId ?? "evo:\(proposal.id)")
        let badge = statusBadgeMeta(for: proposal.status)
        let timestamp = trimmedNonEmpty(proposal.updatedAt) ?? trimmedNonEmpty(proposal.createdAt)
        let changedFiles = proposal.changedFiles ?? []
        let filesExpanded = expandedFileProposalIds.contains(proposal.id)
        let implementer = trimmedNonEmpty(proposal.implementerAgentId)
        let reviewer = trimmedNonEmpty(proposal.reviewerAgentId) ?? trimmedNonEmpty(proposal.crossReview?.reviewerAgentId)
        let summaryText = trimmedNonEmpty(proposal.summary)

        return VStack(alignment: .leading, spacing: 8) {
            // Row 1: Status badge + category pill + timestamp
            HStack(spacing: 6) {
                HStack(spacing: 4) {
                    if badge.isLive {
                        Circle()
                            .fill(badge.tint)
                            .frame(width: 5.5, height: 5.5)
                    } else {
                        Image(systemName: badge.symbol)
                            .font(.system(size: 9.5, weight: .semibold))
                            .foregroundStyle(badge.tint)
                    }
                    Text(badge.label)
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(badge.tint)
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(badge.tint.opacity(0.12), in: Capsule())

                if let categoryLabel = friendlyCategoryLabel(proposal.category) {
                    Text(categoryLabel)
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(MoriStyle.secondary)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2.5)
                        .background(MoriStyle.canvas, in: Capsule())
                }

                Spacer(minLength: 4)

                if let timestamp {
                    Text(LocalTimestampFormatter.dialogueHeader(from: timestamp, isZh: zh))
                        .font(.system(size: 11))
                        .foregroundStyle(MoriStyle.quiet)
                        .lineLimit(1)
                }
            }

            // Row 2: Title & concise summary
            Text(proposal.title)
                .font(.system(size: 13.5, weight: .medium))
                .foregroundStyle(MoriStyle.ink)
                .fixedSize(horizontal: false, vertical: true)

            if let summaryText, summaryText != proposal.title {
                Text(summaryText)
                    .font(.system(size: 12))
                    .lineSpacing(2.5)
                    .foregroundStyle(MoriStyle.secondary)
                    .lineLimit(3)
                    .fixedSize(horizontal: false, vertical: true)
            }

            // Row 3: Implementer -> Reviewer agent badges
            if implementer != nil || reviewer != nil {
                HStack(spacing: 5) {
                    if let implementer {
                        agentPill(
                            role: zh ? "实现" : "Build",
                            name: friendlyAgentName(implementer)
                        )
                    }
                    if implementer != nil && reviewer != nil {
                        Image(systemName: "arrow.right")
                            .font(.system(size: 9.5, weight: .medium))
                            .foregroundStyle(MoriStyle.quiet)
                    }
                    if let reviewer {
                        agentPill(
                            role: zh ? "评审" : "Review",
                            name: friendlyAgentName(reviewer)
                        )
                    }
                }
            }

            // Row 4: Prominent failure / rejection / rollback / review callout
            if let callout = reasonCallout(for: proposal) {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 5) {
                        Image(systemName: callout.symbol)
                            .font(.system(size: 11.5, weight: .semibold))
                            .foregroundStyle(callout.tint)
                        Text(callout.heading)
                            .font(.system(size: 11.5, weight: .semibold))
                            .foregroundStyle(callout.tint)
                    }
                    Text(callout.body)
                        .font(.system(size: 12))
                        .lineSpacing(3)
                        .foregroundStyle(MoriStyle.ink)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)

                    if !callout.bullets.isEmpty {
                        VStack(alignment: .leading, spacing: 3) {
                            ForEach(callout.bullets, id: \.self) { bullet in
                                HStack(alignment: .top, spacing: 5) {
                                    Text("·")
                                        .font(.system(size: 11.5, weight: .semibold))
                                        .foregroundStyle(callout.tint)
                                    Text(bullet)
                                        .font(.system(size: 11.5))
                                        .lineSpacing(2.5)
                                        .foregroundStyle(MoriStyle.secondary)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                            }
                        }
                        .padding(.top, 2)
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(callout.tint.opacity(0.08), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 9, style: .continuous)
                        .strokeBorder(callout.tint.opacity(0.28), lineWidth: 0.7)
                )
            }

            // Row 5: Changed files summary (when non-empty)
            if !changedFiles.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Button {
                        ChromaticHaptics.soft()
                        withAnimation(.easeOut(duration: 0.16)) {
                            if filesExpanded {
                                expandedFileProposalIds.remove(proposal.id)
                            } else {
                                expandedFileProposalIds.insert(proposal.id)
                            }
                        }
                    } label: {
                        HStack(spacing: 5) {
                            Image(systemName: "doc.text")
                                .font(.system(size: 11))
                                .foregroundStyle(MoriStyle.quiet)
                            Text(changedFilesPreview(changedFiles))
                                .font(.system(size: 11.5))
                                .foregroundStyle(MoriStyle.secondary)
                                .lineLimit(1)
                                .truncationMode(.tail)
                            Spacer(minLength: 4)
                            Image(systemName: filesExpanded ? "chevron.up" : "chevron.down")
                                .font(.system(size: 9.5, weight: .semibold))
                                .foregroundStyle(MoriStyle.quiet)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)

                    if filesExpanded {
                        VStack(alignment: .leading, spacing: 3) {
                            ForEach(changedFiles, id: \.self) { filePath in
                                Text(filePath)
                                    .font(.system(size: 11, design: .monospaced))
                                    .foregroundStyle(MoriStyle.secondary)
                                    .textSelection(.enabled)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        .padding(.horizontal, 9)
                        .padding(.vertical, 6)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(MoriStyle.canvas, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    }
                }
            }

            // Row 6: 1-click next-step action bar
            proposalActionBar(proposal, isBusy: isBusy)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(
                    proposal.status == "awaiting_approval"
                        ? store.accent.color.opacity(0.35)
                        : (proposal.needsManualIntervention ? MoriStyle.danger.opacity(0.5) : MoriStyle.line),
                    lineWidth: proposal.status == "awaiting_approval" || proposal.needsManualIntervention ? 1 : 0.6
                )
        )
    }

    // MARK: - Next-Step Actions

    @ViewBuilder
    private func proposalActionBar(_ proposal: SelfEvolutionProposalDTO, isBusy: Bool) -> some View {
        let connected = store.connectionState.isConnected
        if proposal.status == "rejected" || proposal.status == "failed" {
            let swapOptions = agentSwapOptions(for: proposal)
            MoriEvolutionWrapLayout(horizontalSpacing: 7, verticalSpacing: 7) {
                Button {
                    ChromaticHaptics.soft()
                    Task {
                        let started = await store.retryEvolutionProposal(id: proposal.id)
                        if started != nil {
                            setFeedback(
                                zh ? "已重新启动「\(proposal.title)」，完成后会在主对话通知你" : "Re-run started for “\(proposal.title)”",
                                isError: false
                            )
                        } else if let msg = store.toastMessage {
                            setFeedback(msg, isError: true)
                        }
                    }
                } label: {
                    HStack(spacing: 5) {
                        if isBusy {
                            ProgressView().controlSize(.mini)
                        } else {
                            Image(systemName: "arrow.clockwise")
                                .font(.system(size: 11, weight: .semibold))
                        }
                        Text(zh ? "重新运行" : "Retry")
                            .font(.system(size: 12, weight: .medium))
                    }
                    .foregroundStyle(store.accent.textColor)
                    .padding(.horizontal, 11)
                    .frame(minHeight: actionButtonHeight)
                    .background(store.accent.color.opacity(0.13), in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(!connected || isBusy)

                if !swapOptions.isEmpty {
                    Menu {
                        ForEach(swapOptions) { opt in
                            Button(opt.title) {
                                ChromaticHaptics.soft()
                                Task {
                                    let started = await store.retryEvolutionProposal(
                                        id: proposal.id,
                                        implementerAgentId: opt.implementerAgentId,
                                        reviewerAgentId: opt.reviewerAgentId
                                    )
                                    if started != nil {
                                        setFeedback(
                                            zh ? "已切换为 \(friendlyAgentName(opt.implementerAgentId)) → \(friendlyAgentName(opt.reviewerAgentId)) 重新运行" : "Retrying with \(friendlyAgentName(opt.implementerAgentId)) -> \(friendlyAgentName(opt.reviewerAgentId))",
                                            isError: false
                                        )
                                    } else if let msg = store.toastMessage {
                                        setFeedback(msg, isError: true)
                                    }
                                }
                            }
                        }
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "arrow.triangle.2.circlepath")
                                .font(.system(size: 11, weight: .medium))
                            Text(zh ? "换代理重试" : "Swap agent")
                                .font(.system(size: 12, weight: .medium))
                            Image(systemName: "chevron.down")
                                .font(.system(size: 9, weight: .semibold))
                        }
                        .foregroundStyle(MoriStyle.ink)
                        .padding(.horizontal, 11)
                        .frame(minHeight: actionButtonHeight)
                        .background(MoriStyle.canvas, in: Capsule())
                        .overlay(Capsule().strokeBorder(MoriStyle.line, lineWidth: 0.7))
                    }
                    #if os(macOS)
                    .menuStyle(.borderlessButton)
                    .fixedSize()
                    #endif
                    .disabled(!connected || isBusy)
                }

                Button {
                    ChromaticHaptics.soft()
                    Task {
                        let sent = await store.askAlcorToDiagnoseEvolutionProposal(proposal)
                        if sent {
                            setFeedback(
                                zh ? "已让 Alcor 在主对话诊断该提案原因" : "Sent diagnosis request to Main Chat",
                                isError: false
                            )
                        } else {
                            setFeedback(
                                zh ? "已将诊断问题填入主对话输入框" : "Prefilled diagnosis prompt in Main Chat",
                                isError: false
                            )
                        }
                        onDiagnoseSent?()
                    }
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "bubble.left.and.sparkles")
                            .font(.system(size: 11, weight: .medium))
                        Text(zh ? "让 Alcor 诊断" : "Ask Alcor to diagnose")
                            .font(.system(size: 12, weight: .medium))
                    }
                    .foregroundStyle(MoriStyle.secondary)
                    .padding(.horizontal, 11)
                    .frame(minHeight: actionButtonHeight)
                    .background(MoriStyle.canvas, in: Capsule())
                    .overlay(Capsule().strokeBorder(MoriStyle.line, lineWidth: 0.7))
                }
                .buttonStyle(.plain)
                .disabled(isBusy)
            }
            .padding(.top, 2)
        } else if proposal.status == "awaiting_approval" {
            MoriEvolutionWrapLayout(horizontalSpacing: 8, verticalSpacing: 7) {
                Button {
                    ChromaticHaptics.soft()
                    Task {
                        let updated = await store.applyEvolutionProposal(id: proposal.id, approvalId: proposal.approvalId)
                        if updated?.status == "applied" {
                            setFeedback(zh ? "已批准并合入「\(proposal.title)」" : "Approved and merged “\(proposal.title)”", isError: false)
                        } else if let msg = store.toastMessage {
                            setFeedback(msg, isError: updated?.status != "applied")
                        }
                    }
                } label: {
                    HStack(spacing: 5) {
                        if isBusy {
                            ProgressView().controlSize(.mini).tint(MoriStyle.canvas)
                        } else {
                            Image(systemName: "checkmark")
                                .font(.system(size: 11, weight: .semibold))
                        }
                        Text(zh ? "批准合入" : "Approve & merge")
                            .font(.system(size: 12, weight: .semibold))
                    }
                    .foregroundStyle(MoriStyle.canvas)
                    .padding(.horizontal, 13)
                    .frame(minHeight: actionButtonHeight)
                    .background(MoriStyle.ink, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(!connected || isBusy)

                Button {
                    ChromaticHaptics.soft()
                    Task {
                        let updated = await store.rejectEvolutionProposal(
                            id: proposal.id,
                            reason: zh ? "用户在设置中驳回" : "Rejected from Settings"
                        )
                        if updated != nil {
                            setFeedback(zh ? "已驳回「\(proposal.title)」" : "Rejected “\(proposal.title)”", isError: false)
                        } else if let msg = store.toastMessage {
                            setFeedback(msg, isError: true)
                        }
                    }
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "xmark")
                            .font(.system(size: 10.5, weight: .semibold))
                        Text(zh ? "驳回" : "Reject")
                            .font(.system(size: 12, weight: .medium))
                    }
                    .foregroundStyle(MoriStyle.danger)
                    .padding(.horizontal, 12)
                    .frame(minHeight: actionButtonHeight)
                    .background(MoriStyle.danger.opacity(0.10), in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(!connected || isBusy)
            }
            .padding(.top, 2)
        } else if ["implementing", "verifying", "reviewing", "merging"].contains(proposal.status) {
            HStack(spacing: 6) {
                ProgressView().controlSize(.mini)
                Text(zh ? "正在后台执行，完成后会自动在主对话通知你" : "Running in the background — you'll be notified in Main Chat")
                    .font(.system(size: 11.5))
                    .foregroundStyle(MoriStyle.quiet)
            }
            .padding(.top, 2)
        } else if proposal.status == "rolled_back" || proposal.needsManualIntervention {
            MoriEvolutionWrapLayout(horizontalSpacing: 7, verticalSpacing: 7) {
                Button {
                    ChromaticHaptics.soft()
                    Task {
                        _ = await store.askAlcorToDiagnoseEvolutionProposal(proposal)
                        setFeedback(
                            zh ? "已让 Alcor 在主对话协助排查回滚原因" : "Asked Alcor to inspect rollback in Main Chat",
                            isError: false
                        )
                        onDiagnoseSent?()
                    }
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "bubble.left.and.sparkles")
                            .font(.system(size: 11, weight: .medium))
                        Text(zh ? "让 Alcor 诊断" : "Ask Alcor to diagnose")
                            .font(.system(size: 12, weight: .medium))
                    }
                    .foregroundStyle(MoriStyle.secondary)
                    .padding(.horizontal, 11)
                    .frame(minHeight: actionButtonHeight)
                    .background(MoriStyle.canvas, in: Capsule())
                    .overlay(Capsule().strokeBorder(MoriStyle.line, lineWidth: 0.7))
                }
                .buttonStyle(.plain)
            }
            .padding(.top, 2)
        }
    }

    private var actionButtonHeight: CGFloat {
        #if os(iOS)
        return 32
        #else
        return 27
        #endif
    }

    // MARK: - Helpers & Plain-Language Formatting

    private struct StatusBadgeMeta {
        let label: String
        let symbol: String
        let tint: Color
        let isLive: Bool
    }

    private func statusBadgeMeta(for status: String) -> StatusBadgeMeta {
        switch status {
        case "awaiting_approval":
            return StatusBadgeMeta(label: zh ? "待审批" : "Needs approval", symbol: "hand.raised.fill", tint: store.accent.textColor, isLive: false)
        case "applied":
            return StatusBadgeMeta(label: zh ? "已合入" : "Applied", symbol: "checkmark.circle.fill", tint: Color.green, isLive: false)
        case "rejected":
            return StatusBadgeMeta(label: zh ? "未通过" : "Not passed", symbol: "xmark.circle.fill", tint: Color.orange, isLive: false)
        case "failed":
            return StatusBadgeMeta(label: zh ? "已中止" : "Stopped", symbol: "exclamationmark.triangle.fill", tint: MoriStyle.danger, isLive: false)
        case "implementing":
            return StatusBadgeMeta(label: zh ? "实现中" : "Implementing", symbol: "hammer", tint: store.accent.textColor, isLive: true)
        case "verifying":
            return StatusBadgeMeta(label: zh ? "验证中" : "Verifying", symbol: "checkmark.shield", tint: store.accent.textColor, isLive: true)
        case "reviewing":
            return StatusBadgeMeta(label: zh ? "评审中" : "Reviewing", symbol: "eye", tint: store.accent.textColor, isLive: true)
        case "merging":
            return StatusBadgeMeta(label: zh ? "合入中" : "Merging", symbol: "arrow.triangle.merge", tint: store.accent.textColor, isLive: true)
        case "rolled_back":
            return StatusBadgeMeta(label: zh ? "已回滚" : "Rolled back", symbol: "arrow.uturn.backward.circle.fill", tint: Color.orange, isLive: false)
        case "rollback_failed":
            return StatusBadgeMeta(label: zh ? "回滚失败" : "Rollback failed", symbol: "exclamationmark.octagon.fill", tint: MoriStyle.danger, isLive: false)
        case "draft":
            return StatusBadgeMeta(label: zh ? "准备中" : "Draft", symbol: "doc.badge.ellipsis", tint: MoriStyle.quiet, isLive: false)
        default:
            return StatusBadgeMeta(label: status, symbol: "circle", tint: MoriStyle.quiet, isLive: false)
        }
    }

    private func friendlyCategoryLabel(_ category: String?) -> String? {
        guard let category = trimmedNonEmpty(category) else { return nil }
        switch category {
        case "agent_code_fix":
            return zh ? "能力修复" : "Code fix"
        case "acp_routing":
            return zh ? "代理调度优化" : "Agent routing"
        case "memory_or_prompt":
            return zh ? "记忆与表达优化" : "Memory & prompt"
        default:
            return category
        }
    }

    private func friendlyAgentName(_ raw: String) -> String {
        switch raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "agy": return "Antigravity"
        case "claude_code": return "Claude Code"
        case "codex": return "Codex"
        case "opencode": return "OpenCode"
        case "pi": return "Pi"
        case "custom": return zh ? "自定义代理" : "Custom"
        default: return raw
        }
    }

    private func agentPill(role: String, name: String) -> some View {
        HStack(spacing: 4) {
            Text(role)
                .font(.system(size: 10.5))
                .foregroundStyle(MoriStyle.quiet)
            Text(name)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(MoriStyle.ink)
        }
        .padding(.horizontal, 7)
        .padding(.vertical, 2.5)
        .background(MoriStyle.canvas, in: Capsule())
    }

    private struct ReasonCallout {
        let heading: String
        let body: String
        let bullets: [String]
        let symbol: String
        let tint: Color
    }

    private func reasonCallout(for proposal: SelfEvolutionProposalDTO) -> ReasonCallout? {
        if proposal.needsManualIntervention {
            let detail = trimmedNonEmpty(proposal.rollbackBlockedReason)
                ?? trimmedNonEmpty(proposal.rollbackReason)
                ?? trimmedNonEmpty(proposal.failureReason)
                ?? (zh ? "自动回滚被阻断，请人工检查仓库状态" : "Automatic rollback was blocked; inspect repository manually")
            return ReasonCallout(
                heading: zh ? "需要人工检查仓库" : "Manual repository check required",
                body: detail,
                bullets: [],
                symbol: "exclamationmark.octagon.fill",
                tint: MoriStyle.danger
            )
        }

        if proposal.status == "rolled_back" {
            let detail = trimmedNonEmpty(proposal.rollbackReason)
                ?? trimmedNonEmpty(proposal.failureReason)
                ?? (zh ? "合入后健康检查未通过，已自动回滚到改动前状态" : "Post-merge health check failed; automatically rolled back")
            return ReasonCallout(
                heading: zh ? "已自动回滚" : "Automatically rolled back",
                body: detail,
                bullets: [],
                symbol: "arrow.uturn.backward.circle.fill",
                tint: Color.orange
            )
        }

        if proposal.status == "failed" {
            let detail = trimmedNonEmpty(proposal.failureReason)
                ?? trimmedNonEmpty(proposal.rejectionReason)
                ?? (zh ? "本次运行未能完成，建议点击下方「让 Alcor 诊断」查看详细原因" : "Run did not complete; ask Alcor to inspect logs")
            var bullets: [String] = []
            if let violations = proposal.pathFenceViolations, !violations.isEmpty {
                bullets += violations.prefix(2).map { "\($0.normalizedPath): \($0.reason)" }
            }
            return ReasonCallout(
                heading: zh ? "中止原因" : "Why it stopped",
                body: detail,
                bullets: bullets,
                symbol: "exclamationmark.triangle.fill",
                tint: MoriStyle.danger
            )
        }

        if proposal.status == "rejected" {
            let detail = trimmedNonEmpty(proposal.rejectionReason)
                ?? trimmedNonEmpty(proposal.crossReview?.summary)
                ?? trimmedNonEmpty(proposal.failureReason)
                ?? (zh ? "未通过独立评审或已被驳回" : "Did not pass review or was rejected")
            var bullets: [String] = []
            if let findings = proposal.crossReview?.findings, !findings.isEmpty {
                bullets += findings.prefix(2).compactMap(trimmedNonEmpty)
            }
            if let violations = proposal.pathFenceViolations, !violations.isEmpty {
                bullets += violations.prefix(2).map { "\($0.normalizedPath): \($0.reason)" }
            }
            return ReasonCallout(
                heading: zh ? "未通过原因" : "Why it did not pass",
                body: detail,
                bullets: bullets,
                symbol: "xmark.circle.fill",
                tint: Color.orange
            )
        }

        if proposal.status == "awaiting_approval", let reviewSummary = trimmedNonEmpty(proposal.crossReview?.summary) {
            return ReasonCallout(
                heading: zh ? "独立评审结论" : "Cross-review summary",
                body: reviewSummary,
                bullets: [],
                symbol: "checkmark.seal.fill",
                tint: store.accent.textColor
            )
        }

        return nil
    }

    private func changedFilesPreview(_ files: [String]) -> String {
        let names = files.prefix(3).map { ($0 as NSString).lastPathComponent }
        let sep = zh ? "、" : ", "
        let joined = names.joined(separator: sep)
        if files.count > 3 {
            return zh ? "涉及 \(files.count) 个文件：\(joined) 等" : "\(files.count) files: \(joined)…"
        }
        return zh ? "涉及 \(files.count) 个文件：\(joined)" : "\(files.count) files: \(joined)"
    }

    private func agentSwapOptions(for proposal: SelfEvolutionProposalDTO) -> [AgentSwapOption] {
        var options: [AgentSwapOption] = []
        var seenPairs: Set<String> = []

        let currentImp = trimmedNonEmpty(proposal.implementerAgentId)
        let currentRev = trimmedNonEmpty(proposal.reviewerAgentId) ?? trimmedNonEmpty(proposal.crossReview?.reviewerAgentId)

        if let imp = currentImp, let rev = currentRev, imp.lowercased() != rev.lowercased() {
            let key = "\(rev)->\(imp)"
            seenPairs.insert(key)
            options.append(AgentSwapOption(
                id: key,
                title: zh
                    ? "互换代理（\(friendlyAgentName(rev)) 实现 → \(friendlyAgentName(imp)) 评审）"
                    : "Swap roles (\(friendlyAgentName(rev)) -> \(friendlyAgentName(imp)))",
                implementerAgentId: rev,
                reviewerAgentId: imp
            ))
        }

        let readyAgents: [String] = {
            if let roster = store.acpRoster {
                let live = roster.entries
                    .filter { $0.nodeId == "local" && $0.enabled && $0.ready }
                    .map(\.agentId)
                if live.count >= 2 { return live }
            }
            let fromStatuses = store.acpStatuses.values
                .filter { $0.available && $0.authenticated }
                .map(\.agentId)
            if fromStatuses.count >= 2 { return fromStatuses }
            return ["claude_code", "codex", "agy"]
        }()

        for candidateImp in readyAgents {
            if candidateImp.lowercased() == currentImp?.lowercased() { continue }
            guard let candidateRev = readyAgents.first(where: { $0.lowercased() != candidateImp.lowercased() }) else { continue }
            let key = "\(candidateImp)->\(candidateRev)"
            guard seenPairs.insert(key).inserted else { continue }
            options.append(AgentSwapOption(
                id: key,
                title: zh
                    ? "改由 \(friendlyAgentName(candidateImp)) 实现（\(friendlyAgentName(candidateRev)) 评审）"
                    : "Use \(friendlyAgentName(candidateImp)) (review: \(friendlyAgentName(candidateRev)))",
                implementerAgentId: candidateImp,
                reviewerAgentId: candidateRev
            ))
        }

        return options
    }

    private func trimmedNonEmpty(_ value: String?) -> String? {
        guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
            return nil
        }
        return trimmed
    }

    private func setFeedback(_ text: String, isError: Bool) {
        feedbackClearTask?.cancel()
        withAnimation(.easeOut(duration: 0.16)) {
            actionFeedback = FeedbackBanner(text: text, isError: isError)
        }
        feedbackClearTask = Task { @MainActor in
            try? await Task.sleep(for: .seconds(4.5))
            guard !Task.isCancelled else { return }
            withAnimation(.easeOut(duration: 0.2)) {
                actionFeedback = nil
            }
        }
    }
}

// MARK: - Responsive Flow Wrap Layout for Action Capsules

private struct MoriEvolutionWrapLayout: Layout {
    var horizontalSpacing: CGFloat = 8
    var verticalSpacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxWidth = proposal.width ?? .infinity
        var lineWidth: CGFloat = 0
        var lineHeight: CGFloat = 0
        var totalWidth: CGFloat = 0
        var totalHeight: CGFloat = 0

        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if lineWidth > 0 && lineWidth + horizontalSpacing + size.width > maxWidth {
                totalHeight += lineHeight + verticalSpacing
                totalWidth = max(totalWidth, lineWidth)
                lineWidth = size.width
                lineHeight = size.height
            } else {
                if lineWidth > 0 { lineWidth += horizontalSpacing }
                lineWidth += size.width
                lineHeight = max(lineHeight, size.height)
            }
        }
        totalWidth = max(totalWidth, lineWidth)
        totalHeight += lineHeight
        return CGSize(width: totalWidth, height: totalHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX
        var y = bounds.minY
        var lineHeight: CGFloat = 0

        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > bounds.minX && x + size.width > bounds.maxX {
                x = bounds.minX
                y += lineHeight + verticalSpacing
                lineHeight = 0
            }
            subview.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + horizontalSpacing
            lineHeight = max(lineHeight, size.height)
        }
    }
}

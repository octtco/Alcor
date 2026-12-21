import SwiftUI

/// Approval Card — Defaults to Summary with in-place Diff toggle; switches to 「未生效 / 已生效」 for unknown_side_effect.
public struct InlineApprovalCard: View {
    private let store: CompanionStore?
    private let inInspector: Bool
    public let approval: ApprovalDTO
    public let layer: ApprovalLayer
    public let accent: ChromaticAccent
    public let isZh: Bool
    public let isBusy: Bool
    public let onSelectLayer: (ApprovalLayer) -> Void
    public let onApprove: () -> Void
    public let onApproveAndContinue: (() -> Void)?
    public let onApproveAndApply: (() -> Void)?
    public let onApproveSimilar: (() -> Void)?
    public let onApproveRemember: (() -> Void)?
    public let onReject: () -> Void
    public let onRejectRemember: (() -> Void)?
    public let onResolveUnknown: ((String) -> Void)?

    @State private var inspectorDiffOpen = false
    @State private var showAllEvolutionFiles = false
    @State private var rememberForFuture = false

    public init(
        store: CompanionStore? = nil,
        approval: ApprovalDTO,
        layer: ApprovalLayer,
        accent: ChromaticAccent,
        isZh: Bool,
        isBusy: Bool = false,
        onSelectLayer: @escaping (ApprovalLayer) -> Void,
        onApprove: @escaping () -> Void,
        onApproveAndContinue: (() -> Void)? = nil,
        onReject: @escaping () -> Void,
        onResolveUnknown: ((String) -> Void)? = nil,
        inInspector: Bool = false,
        onApproveSimilar: (() -> Void)? = nil,
        onApproveRemember: (() -> Void)? = nil,
        onRejectRemember: (() -> Void)? = nil,
        onApproveAndApply: (() -> Void)? = nil
    ) {
        self.store = store
        self.inInspector = inInspector
        self.approval = approval; self.layer = layer; self.accent = accent; self.isZh = isZh; self.isBusy = isBusy
        self.onSelectLayer = onSelectLayer; self.onApprove = onApprove
        self.onApproveAndContinue = onApproveAndContinue; self.onApproveSimilar = onApproveSimilar
        self.onApproveRemember = onApproveRemember
        self.onApproveAndApply = onApproveAndApply
        self.onReject = onReject; self.onRejectRemember = onRejectRemember; self.onResolveUnknown = onResolveUnknown
    }

    private func triggerApprove() {
        if rememberForFuture && approval.isAcpPermission {
            if let onApproveRemember {
                onApproveRemember()
            } else if let store {
                Task {
                    await store.resolveApproval(
                        approval,
                        approve: true,
                        continueInChat: false,
                        surface: inInspector ? "hub" : "dialogue",
                        allowSimilar: true,
                        remember: true
                    )
                }
            } else {
                onApprove()
            }
        } else {
            onApprove()
        }
    }

    private func triggerReject() {
        if rememberForFuture && approval.isAcpPermission {
            if let onRejectRemember {
                onRejectRemember()
            } else if let store {
                Task {
                    await store.resolveApproval(
                        approval,
                        approve: false,
                        continueInChat: false,
                        surface: inInspector ? "hub" : "dialogue",
                        remember: true
                    )
                }
            } else {
                onReject()
            }
        } else {
            onReject()
        }
    }

    private var linkedProposal: SelfEvolutionProposalDTO? {
        guard let store, let pid = approval.evolutionProposalId else { return nil }
        return store.evolutionProposalsById[pid]
    }

    private func triggerApproveAndApply() {
        if let onApproveAndApply {
            onApproveAndApply()
        } else if let store {
            Task { await store.resolveApproval(approval, approve: true, continueInChat: false, surface: inInspector ? "hub" : "dialogue", applyNow: true) }
        } else {
            onApprove()
        }
    }

    public var body: some View {
        if let store, approval.reminderDraft != nil {
            MoriReminderCard(store: store, approval: approval).id(approval.id)
        } else if inInspector { inspector }
        else { moriInline }
    }

    private var moriInline: some View {
        Group {
            if approval.status != "pending" {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 8) {
                        Image(systemName: approval.status == "approved" || approval.status == "resolved" ? "checkmark" : "minus")
                            .font(.system(size: 11.5, weight: .semibold))
                            .foregroundStyle(approval.status == "approved_failed" ? MoriStyle.danger : accent.textColor)
                        Text("\(approval.title) · \(resolvedLabel)")
                            .font(.system(size: 13))
                            .foregroundStyle(MoriStyle.quiet)
                            .lineLimit(1)
                    }
                    if approval.isSelfEvolutionMerge {
                        selfEvolutionPostStatusBlock
                    }
                }
                .padding(.top, 2)
            } else {
                VStack(alignment: .leading, spacing: 11) {
                    HStack(alignment: .center, spacing: 10) {
                        HStack(spacing: 8) {
                            Circle().fill(approval.isSelfEvolutionMerge ? Color.orange : accent.color).frame(width: 6, height: 6)
                            Text(approval.title)
                                .font(.system(size: 13.5, weight: .medium))
                                .foregroundStyle(MoriStyle.ink)
                                .lineLimit(2)
                                .help(approval.title)
                        }
                        Spacer(minLength: 8)
                        moriInlineTabs
                    }

                    if layer == .summary {
                        if approval.isSelfEvolutionMerge {
                            selfEvolutionAuditBlock
                        }
                        if let action = approval.browserActionSummary {
                            Text(verbatim: action)
                                .font(.system(size: 12.5, design: .monospaced))
                                .foregroundStyle(MoriStyle.ink)
                                .textSelection(.enabled)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Text(approval.summary)
                            .font(.system(size: 13.5))
                            .lineSpacing(4.5)
                            .foregroundStyle(MoriStyle.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    } else {
                        moriDiffBlock
                    }

                    if approval.isAcpPermission && !approval.isSelfEvolutionMerge && !approval.isUnknownSideEffect {
                        rememberPreferenceToggle
                    }

                    ViewThatFits(in: .horizontal) {
                        HStack(alignment: .center, spacing: 10) {
                            Text(isZh ? approval.scopeHintZh : approval.scopeHintEn)
                                .font(.system(size: 12))
                                .foregroundStyle(MoriStyle.quiet)
                                .lineLimit(2)
                                .help(isZh ? approval.scopeHintZh : approval.scopeHintEn)
                            Spacer(minLength: 8)
                            HStack(spacing: 8) { moriActionButtons }
                                .fixedSize(horizontal: true, vertical: false)
                                .opacity(isBusy ? 0.65 : 1)
                        }
                        VStack(alignment: .leading, spacing: 8) {
                            Text(isZh ? approval.scopeHintZh : approval.scopeHintEn)
                                .font(.system(size: 12))
                                .foregroundStyle(MoriStyle.quiet)
                                .lineLimit(3)
                            HStack(spacing: 8) {
                                Spacer(minLength: 0)
                                moriActionButtons
                            }
                            .opacity(isBusy ? 0.65 : 1)
                        }
                    }
                    .padding(.top, 2)
                }
                .padding(.horizontal, 16).padding(.vertical, 14)
                #if os(macOS)
                .frame(maxWidth: 560, alignment: .leading)
                #else
                .frame(maxWidth: 460, alignment: .leading)
                #endif
                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 15, style: .continuous))
                .animation(.easeOut(duration: 0.16), value: layer)
            }
        }
    }

    private var moriInlineTabs: some View {
        HStack(spacing: 2) {
            moriTabButton(isZh ? "摘要" : "Summary", active: layer == .summary) { onSelectLayer(.summary) }
            moriTabButton(isZh ? "改动明细" : "Diff", active: layer == .diff) { onSelectLayer(.diff) }
        }
        .padding(2)
        .background(MoriStyle.mixed(0.055), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }

    private func moriTabButton(_ title: String, active: Bool, action: @escaping () -> Void) -> some View {
        Button {
            ChromaticHaptics.soft()
            action()
        } label: {
            Text(title)
                .font(.system(size: 12, weight: active ? .medium : .regular))
                .foregroundStyle(active ? MoriStyle.ink : MoriStyle.secondary)
                .padding(.horizontal, 9).frame(height: 24)
                .background(active ? MoriStyle.elevated : .clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private var moriDiffBlock: some View {
        let lines = approval.diffText.components(separatedBy: .newlines)
        return VStack(alignment: .leading, spacing: 0) {
            #if os(macOS)
            ScrollView([.vertical, .horizontal], showsIndicators: true) {
                diffLinesView(lines)
            }
            .scrollIndicators(.visible)
            .frame(maxHeight: 280)
            #else
            ScrollView([.vertical, .horizontal], showsIndicators: true) {
                diffLinesView(lines)
            }
            .frame(maxHeight: 240)
            #endif
            if lines.count > 12 {
                HStack {
                    Text(isZh ? "共 \(lines.count) 行明细 · 可上下左右滚动查看" : "\(lines.count) lines · scroll to inspect")
                        .font(.system(size: 10.5))
                        .foregroundStyle(MoriStyle.quiet)
                    Spacer()
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .overlay(alignment: .top) { Rectangle().fill(MoriStyle.line).frame(height: 0.5) }
            }
        }
        .background(MoriStyle.canvas, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private func diffLinesView(_ lines: [String]) -> some View {
        LazyVStack(alignment: .leading, spacing: 3) {
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                let isDel = line.hasPrefix("-") && !line.hasPrefix("---")
                let isAdd = line.hasPrefix("+") && !line.hasPrefix("+++")
                Text(line.isEmpty ? " " : line)
                    .font(.system(size: 12, design: .monospaced))
                    .foregroundStyle(isDel ? MoriStyle.danger : (isAdd ? accent.textColor : MoriStyle.secondary))
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
        .textSelection(.enabled)
    }

    private var rememberPreferenceToggle: some View {
        Button {
            ChromaticHaptics.soft()
            rememberForFuture.toggle()
        } label: {
            HStack(spacing: 6) {
                Image(systemName: rememberForFuture ? "checkmark.square.fill" : "square")
                    .font(.system(size: 13))
                    .foregroundStyle(rememberForFuture ? accent.color : MoriStyle.quiet)
                Text(isZh ? "永久记住同类（以后不再重复询问，可在设置 → 隐私中随时撤销）" : "Always remember similar (manage anytime in Settings → Privacy)")
                    .font(.system(size: 11.5))
                    .foregroundStyle(rememberForFuture ? MoriStyle.ink : MoriStyle.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(isBusy)
    }

    @ViewBuilder
    private var moriActionButtons: some View {
        if approval.isUnknownSideEffect {
            if let onResolveUnknown {
                moriButton(isZh ? "未生效" : "Not Applied", primary: false) { onResolveUnknown("failed") }
                moriButton(isZh ? "已生效" : "Applied", primary: true) { onResolveUnknown("completed") }
            }
        } else if approval.isSelfEvolutionMerge {
            moriButton(isZh ? "拒绝" : "Reject", primary: false, action: onReject)
            moriButton(isZh ? "仅批准" : "Approve only", primary: false, action: onApprove)
            moriButton(isZh ? "批准并合入" : "Approve & Merge", primary: true, action: triggerApproveAndApply)
        } else {
            moriButton(
                rememberForFuture && approval.isAcpPermission
                    ? (isZh ? "永久拒绝" : "Always deny")
                    : (isZh ? "暂不调整" : "Skip"),
                primary: false,
                action: triggerReject
            )
            if approval.isAcpPermission, !rememberForFuture {
                let similarAction: (() -> Void)? = onApproveSimilar ?? (store != nil ? {
                    guard let store else { return }
                    Task {
                        await store.resolveApproval(
                            approval,
                            approve: true,
                            continueInChat: false,
                            surface: inInspector ? "hub" : "dialogue",
                            allowSimilar: true
                        )
                    }
                } : nil)
                if let similarAction {
                    moriButton(isZh ? "本次任务放行同类" : "Allow similar", primary: false, action: similarAction)
                }
            }
            if let onApproveAndContinue, approval.supportsContinueInChat {
                moriButton(isZh ? "仅批准" : "Approve", primary: false, action: triggerApprove)
                moriButton(isZh ? "确认并继续" : "Confirm & Continue", primary: true, action: onApproveAndContinue)
            } else {
                let primaryTitle: String = {
                    if rememberForFuture && approval.isAcpPermission {
                        return isZh ? "批准并记住" : "Approve & Remember"
                    }
                    return isZh ? (approval.isAcpPermission ? "批准" : "确认写入") : (approval.isAcpPermission ? "Approve" : "Confirm")
                }()
                moriButton(primaryTitle, primary: true, action: triggerApprove)
            }
        }
    }

    private func moriButton(_ label: String, primary: Bool, action: @escaping () -> Void) -> some View {
        #if os(iOS)
        let height: CGFloat = 36
        #else
        let height: CGFloat = 30
        #endif
        return Button {
            ChromaticHaptics.light()
            action()
        } label: {
            HStack(spacing: 5) {
                if primary && isBusy { ProgressView().controlSize(.mini) }
                Text(label)
                    .font(.system(size: 12.5, weight: primary ? .medium : .regular))
                    .foregroundStyle(primary ? MoriStyle.canvas : MoriStyle.quiet)
            }
            .padding(.horizontal, primary ? 15 : 10).frame(height: height)
            .background(primary ? MoriStyle.ink : .clear, in: Capsule())
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(isBusy)
    }

    private var inspector: some View {
        VStack(alignment: .leading, spacing: 14) {
            if approval.isSelfEvolutionMerge {
                selfEvolutionAuditBlock
                selfEvolutionPostStatusBlock
            }
            if let action = approval.browserActionSummary {
                Text(verbatim: action).font(.system(size: 12, design: .monospaced)).textSelection(.enabled)
            }
            Text(approval.summary).font(.system(size: 13.5)).lineSpacing(5).textSelection(.enabled)
            VStack(alignment: .leading, spacing: 8) {
                Button {
                    inspectorDiffOpen.toggle()
                    onSelectLayer(inspectorDiffOpen ? .diff : .summary)
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: inspectorDiffOpen ? "chevron.down" : "chevron.right")
                            .font(.system(size: 10.5, weight: .medium))
                        Text(isZh ? "改动明细" : "Details")
                            .font(.system(size: 12.5))
                    }
                    .foregroundStyle(MoriStyle.quiet)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                if inspectorDiffOpen || layer == .diff {
                    moriDiffBlock
                }
            }
            if approval.status == "pending" {
                if approval.isAcpPermission && !approval.isSelfEvolutionMerge && !approval.isUnknownSideEffect {
                    rememberPreferenceToggle
                }
                Text(isZh ? approval.scopeHintZh : approval.scopeHintEn).font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
                HStack(spacing: 8) { moriActionButtons }.opacity(isBusy ? 0.65 : 1)
            }
        }
    }

    @ViewBuilder
    private var selfEvolutionAuditBlock: some View {
        let files = linkedProposal?.changedFiles ?? approval.evolutionChangedFiles
        let branch = linkedProposal?.branchName ?? approval.evolutionBranchName
        let sha = linkedProposal?.patchSha256 ?? approval.evolutionPatchSha256
        let verifyOk = linkedProposal?.verifyPassed ?? approval.evolutionVerifyPassed
        let implementer = linkedProposal?.implementerAgentId ?? approval.evolutionImplementerAgentId
        let reviewer = linkedProposal?.reviewerAgentId ?? linkedProposal?.crossReview?.reviewerAgentId ?? approval.evolutionReviewerAgentId
        let verdict = linkedProposal?.crossReview?.verdict ?? approval.evolutionReviewVerdict
        let reviewSummary = linkedProposal?.crossReview?.summary ?? approval.evolutionReviewSummary

        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Label(
                    verifyOk ? (isZh ? "验证通过" : "Verify passed") : (isZh ? "待验证" : "Unverified"),
                    systemImage: verifyOk ? "checkmark.seal.fill" : "exclamationmark.triangle"
                )
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(verifyOk ? accent.textColor : Color.orange)

                if let reviewer, !reviewer.isEmpty {
                    Text("·").foregroundStyle(MoriStyle.quiet)
                    let reviewPair = (implementer?.isEmpty == false) ? "\(implementer!) → \(reviewer)" : reviewer
                    Text(verdict == "approved" ? "\(reviewPair) ✓" : reviewPair)
                        .font(.system(size: 11.5))
                        .foregroundStyle(MoriStyle.secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
            }

            if let branch, !branch.isEmpty {
                HStack(spacing: 6) {
                    Image(systemName: "arrow.triangle.branch")
                        .font(.system(size: 10.5))
                        .foregroundStyle(MoriStyle.quiet)
                    Text(branch)
                        .font(.system(size: 11.5, design: .monospaced))
                        .foregroundStyle(MoriStyle.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    if let sha, !sha.isEmpty {
                        Spacer(minLength: 4)
                        Text("sha:\(String(sha.prefix(12)))")
                            .font(.system(size: 10.5, design: .monospaced))
                            .foregroundStyle(MoriStyle.quiet)
                    }
                }
            } else if let sha, !sha.isEmpty {
                Text("patch sha256: \(String(sha.prefix(16)))…")
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(MoriStyle.quiet)
            }

            if let reviewSummary, !reviewSummary.isEmpty {
                Text(reviewSummary)
                    .font(.system(size: 12))
                    .lineSpacing(3)
                    .foregroundStyle(MoriStyle.secondary)
                    .lineLimit(3)
            }

            if !files.isEmpty {
                let shown = showAllEvolutionFiles ? files : Array(files.prefix(4))
                VStack(alignment: .leading, spacing: 3) {
                    Text(isZh ? "改动文件（\(files.count)）" : "Changed files (\(files.count))")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(MoriStyle.quiet)
                    ForEach(shown, id: \.self) { file in
                        Text(file)
                            .font(.system(size: 11.5, design: .monospaced))
                            .foregroundStyle(MoriStyle.ink)
                            .lineLimit(1)
                            .truncationMode(.middle)
                            .textSelection(.enabled)
                    }
                    if files.count > 4 {
                        Button(showAllEvolutionFiles ? (isZh ? "收起文件列表" : "Show fewer") : (isZh ? "展开全部 \(files.count) 个文件" : "Show all \(files.count) files")) {
                            showAllEvolutionFiles.toggle()
                        }
                        .buttonStyle(.plain)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(accent.textColor)
                    }
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(MoriStyle.canvas, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(MoriStyle.line, lineWidth: 0.6))
    }

    @ViewBuilder
    private var selfEvolutionPostStatusBlock: some View {
        if let prop = linkedProposal {
            if prop.needsManualIntervention {
                SelfEvolutionInterventionCard(proposal: prop, isZh: isZh)
            } else if prop.status == "rolled_back" {
                VStack(alignment: .leading, spacing: 4) {
                    Label(isZh ? "合入后健康检查未通过，已自动回滚" : "Health check failed — auto rolled back", systemImage: "arrow.uturn.backward.circle")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Color.orange)
                    if let reason = prop.rollbackReason, !reason.isEmpty {
                        Text(reason)
                            .font(.system(size: 12))
                            .foregroundStyle(MoriStyle.secondary)
                            .textSelection(.enabled)
                    }
                }
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.orange.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            } else if prop.status == "applied" {
                HStack(spacing: 6) {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.system(size: 12))
                        .foregroundStyle(accent.color)
                    Text(isZh ? "已成功合入主分支" : "Merged into main branch")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(accent.textColor)
                    if let sha = prop.mergedCommitSha, !sha.isEmpty {
                        Text(String(sha.prefix(8)))
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundStyle(MoriStyle.quiet)
                    }
                }
            } else if approval.status == "approved",
                      prop.status == "awaiting_approval" || prop.status == "approved",
                      let store {
                HStack(spacing: 8) {
                    Text(isZh ? "提案已批准，尚未合入主分支" : "Approved, not merged yet")
                        .font(.system(size: 12))
                        .foregroundStyle(MoriStyle.secondary)
                    Spacer(minLength: 4)
                    moriButton(isZh ? "立即合入" : "Merge now", primary: true) {
                        Task { _ = await store.applyEvolutionProposal(id: prop.id, approvalId: approval.id) }
                    }
                }
            } else if prop.status == "failed", let reason = prop.failureReason, !reason.isEmpty {
                Text(reason)
                    .font(.system(size: 12))
                    .foregroundStyle(MoriStyle.danger)
                    .textSelection(.enabled)
            }
        }
    }

    private var resolvedLabel: String {
        if let prop = linkedProposal {
            switch prop.status {
            case "applied": return isZh ? "已批准并合入" : "Approved & Merged"
            case "rolled_back": return isZh ? "已自动回滚" : "Auto Rolled Back"
            case "rollback_failed": return isZh ? "回滚失败 · 需人工介入" : "Rollback Failed"
            case "failed": return isZh ? "合入失败" : "Merge Failed"
            case "rejected": return isZh ? "已拒绝" : "Rejected"
            default: break
            }
        }
        switch approval.status {
        case "approved": return isZh ? "已批准" : "Approved"
        case "approved_failed": return isZh ? "已批准 · 执行失败" : "Approved · Failed"
        case "approved_unknown": return isZh ? "已批准 · 结果未知待核实" : "Approved · Unknown"
        case "resolved": return isZh ? "已核实归档" : "Resolved"
        case "expired": return isZh ? "已过期归档" : "Expired"
        default: return isZh ? "已拒绝并归档" : "Rejected"
        }
    }
}

public struct SelfEvolutionInterventionCard: View {
    public let proposal: SelfEvolutionProposalDTO
    public let isZh: Bool

    public init(proposal: SelfEvolutionProposalDTO, isZh: Bool) {
        self.proposal = proposal
        self.isZh = isZh
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 7) {
                Image(systemName: "exclamationmark.octagon.fill")
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(MoriStyle.danger)
                Text(isZh ? "自进化自动回滚失败 · 需要人工检查仓库" : "Self-evolution rollback failed — manual intervention required")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(MoriStyle.danger)
            }
            Text(proposal.title)
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(MoriStyle.ink)
            if let blocked = proposal.rollbackBlockedReason, !blocked.isEmpty {
                Text(blocked)
                    .font(.system(size: 12))
                    .lineSpacing(3)
                    .foregroundStyle(MoriStyle.ink)
                    .textSelection(.enabled)
            } else if let reason = proposal.rollbackReason, !reason.isEmpty {
                Text(reason)
                    .font(.system(size: 12))
                    .lineSpacing(3)
                    .foregroundStyle(MoriStyle.ink)
                    .textSelection(.enabled)
            }
            HStack(spacing: 8) {
                if let branch = proposal.branchName, !branch.isEmpty {
                    Text(branch)
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(MoriStyle.secondary)
                }
                if let head = proposal.preMergeHeadSha, !head.isEmpty {
                    Text("pre-merge: \(String(head.prefix(8)))")
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(MoriStyle.secondary)
                }
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(MoriStyle.danger.opacity(0.08), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(MoriStyle.danger.opacity(0.55), lineWidth: 1))
    }
}

public struct SelfEvolutionInterventionBanner: View {
    @ObservedObject var store: CompanionStore

    public init(store: CompanionStore) {
        self.store = store
    }

    public var body: some View {
        let items = store.evolutionInterventionProposals
        if !items.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(items) { prop in
                    SelfEvolutionInterventionCard(proposal: prop, isZh: store.language == .zh)
                }
            }
        }
    }
}

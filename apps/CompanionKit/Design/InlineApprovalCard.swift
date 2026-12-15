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
    public let onReject: () -> Void
    public let onResolveUnknown: ((String) -> Void)?

    @State private var isHovered = false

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
        inInspector: Bool = false
    ) {
        self.store = store
        self.inInspector = inInspector
        self.approval = approval; self.layer = layer; self.accent = accent; self.isZh = isZh; self.isBusy = isBusy
        self.onSelectLayer = onSelectLayer; self.onApprove = onApprove
        self.onApproveAndContinue = onApproveAndContinue; self.onReject = onReject; self.onResolveUnknown = onResolveUnknown
    }

    public var body: some View {
        #if os(macOS)
        if let store, approval.reminderDraft != nil {
            MoriReminderCard(store: store, approval: approval).id(approval.id)
        } else if inInspector { inspector }
        else { moriInline }
        #else
        standard
        #endif
    }

    #if os(macOS)
    @State private var inspectorDiffOpen = false

    private var moriInline: some View {
        Group {
            if approval.status != "pending" {
                HStack(spacing: 8) {
                    Image(systemName: approval.status == "approved" || approval.status == "resolved" ? "checkmark" : "minus")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(approval.status == "approved_failed" ? MoriStyle.danger : accent.textColor)
                    Text("\(approval.title) · \(resolvedLabel)")
                        .font(.system(size: 13))
                        .foregroundStyle(MoriStyle.quiet)
                        .lineLimit(1)
                }
                .padding(.top, 2)
            } else {
                VStack(alignment: .leading, spacing: 11) {
                    HStack(alignment: .center, spacing: 10) {
                        HStack(spacing: 8) {
                            Circle().fill(accent.color).frame(width: 6, height: 6)
                            Text(approval.title)
                                .font(.system(size: 13.5, weight: .medium))
                                .foregroundStyle(MoriStyle.ink)
                                .lineLimit(1)
                        }
                        Spacer(minLength: 8)
                        moriInlineTabs
                    }

                    if layer == .summary {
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

                    HStack(alignment: .center, spacing: 10) {
                        Text(isZh ? approval.scopeHintZh : approval.scopeHintEn)
                            .font(.system(size: 12))
                            .foregroundStyle(MoriStyle.quiet)
                            .lineLimit(1)
                        Spacer(minLength: 8)
                        HStack(spacing: 8) { moriActionButtons }.opacity(isBusy ? 0.65 : 1)
                    }
                    .padding(.top, 2)
                }
                .padding(.horizontal, 16).padding(.vertical, 14)
                .frame(maxWidth: 460, alignment: .leading)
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
        Button(action: action) {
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
        return ScrollView([.vertical, .horizontal], showsIndicators: true) {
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
        .frame(maxHeight: 240)
        .background(MoriStyle.canvas, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    @ViewBuilder
    private var moriActionButtons: some View {
        if approval.isUnknownSideEffect {
            if let onResolveUnknown {
                moriButton(isZh ? "未生效" : "Not Applied", primary: false) { onResolveUnknown("failed") }
                moriButton(isZh ? "已生效" : "Applied", primary: true) { onResolveUnknown("completed") }
            }
        } else {
            moriButton(isZh ? "暂不调整" : "Skip", primary: false, action: onReject)
            if let onApproveAndContinue, approval.supportsContinueInChat {
                moriButton(isZh ? "仅批准" : "Approve", primary: false, action: onApprove)
                moriButton(isZh ? "确认并继续" : "Confirm & Continue", primary: true, action: onApproveAndContinue)
            } else {
                moriButton(isZh ? "确认写入" : "Confirm", primary: true, action: onApprove)
            }
        }
    }

    private func moriButton(_ label: String, primary: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 5) {
                if primary && isBusy { ProgressView().controlSize(.mini) }
                Text(label)
                    .font(.system(size: 12.5, weight: primary ? .medium : .regular))
                    .foregroundStyle(primary ? MoriStyle.canvas : MoriStyle.quiet)
            }
            .padding(.horizontal, primary ? 15 : 10).frame(height: 30)
            .background(primary ? MoriStyle.ink : .clear, in: Capsule())
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(isBusy)
    }

    private var inspector: some View {
        VStack(alignment: .leading, spacing: 14) {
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
                Text(isZh ? approval.scopeHintZh : approval.scopeHintEn).font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
                HStack(spacing: 8) { moriActionButtons }.opacity(isBusy ? 0.65 : 1)
            }
        }
    }
    #endif

    private var standard: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center, spacing: 10) {
                DiaMiniStack(
                    systemIcon: approval.isIdentityProposal ? "sparkles"
                        : (approval.isUnknownSideEffect ? "questionmark.circle" : "chevron.left.forwardslash.chevron.right"),
                    accent: accent, isHovered: isHovered
                )
                VStack(alignment: .leading, spacing: 2) {
                    Text(approval.title).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(ChromaticPalette.fgPrimary).lineLimit(1)
                    Text(approval.kindLabel).font(.system(size: 11)).foregroundStyle(ChromaticPalette.fgMuted)
                }
                Spacer(minLength: 8)
                CosmosSegmentedTabs(
                    selection: Binding(get: { layer }, set: { onSelectLayer($0) }),
                    items: [CosmosTabItem(value: .summary, title: isZh ? "摘要" : "Summary"), CosmosTabItem(value: .diff, title: isZh ? "改动明细" : "Diff")],
                    accent: accent, compact: true
                )
            }

            if layer == .summary {
                if let action = approval.browserActionSummary {
                    Text(verbatim: action).font(.system(size: 12.5, weight: .medium, design: .monospaced))
                        .foregroundStyle(ChromaticPalette.fgPrimary).textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Text(approval.summary).font(.system(size: 13)).lineSpacing(3.5).foregroundStyle(ChromaticPalette.fgSecondary)
                    .fixedSize(horizontal: false, vertical: true).transition(.opacity)
            } else {
                diffBlockView.transition(.opacity)
            }

            ViewThatFits(in: .horizontal) {
                HStack(alignment: .center, spacing: 8) {
                    scopeHint.fixedSize(horizontal: true, vertical: false)
                    Spacer(minLength: 6)
                    singleLineControls.fixedSize(horizontal: true, vertical: false)
                }
                VStack(alignment: .leading, spacing: 8) { scopeHint; approvalControls }
            }
        }
        .padding(.horizontal, 15).padding(.vertical, 14)
        .frame(maxWidth: ChromaticPalette.desktopColumnMax, alignment: .leading)
        .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: accent)
        .animation(.easeOut(duration: 0.16), value: layer)
        .onHover { isHovered = $0 }
    }

    private var scopeHint: some View {
        Text(isZh ? approval.scopeHintZh : approval.scopeHintEn)
            .font(.system(size: 11.5, weight: .medium)).foregroundStyle(accent.color)
    }

    @ViewBuilder
    private var singleLineControls: some View {
        if approval.status == "pending" {
            HStack(spacing: 6) { actionButtons }.opacity(isBusy ? 0.72 : 1.0)
        } else {
            resolvedStatusText
        }
    }

    @ViewBuilder
    private var approvalControls: some View {
        if approval.status == "pending" {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 6) { actionButtons }.fixedSize(horizontal: true, vertical: false)
                VStack(alignment: .leading, spacing: 6) { actionButtons }
            }.opacity(isBusy ? 0.72 : 1.0)
        } else {
            resolvedStatusText
        }
    }

    private var resolvedStatusText: some View {
        Text(resolvedLabel).font(.system(size: 12, weight: .medium))
            .foregroundStyle(approval.status == "approved_failed" ? ChromaticPalette.diffDelFg : (approval.status == "approved_unknown" ? accent.color : ChromaticPalette.fgMuted))
    }

    @ViewBuilder
    private var actionButtons: some View {
        if approval.isUnknownSideEffect {
            if let onResolveUnknown {
                pillButton(isZh ? "未生效" : "Not Applied", primary: false) { onResolveUnknown("failed") }
                pillButton(isZh ? "已生效" : "Applied", primary: true) { onResolveUnknown("completed") }
            } else {
                Text(isZh ? "请在桌面端待处理中核实" : "Verify in Inbox").font(.system(size: 11.5)).foregroundStyle(ChromaticPalette.fgMuted)
            }
        } else {
            pillButton(isZh ? "拒绝" : "Reject", primary: false, action: onReject)
            if let onApproveAndContinue, approval.supportsContinueInChat {
                pillButton(isZh ? "仅批准" : "Approve", primary: false, action: onApprove)
                pillButton(isZh ? "批准并继续" : "Approve & Continue", primary: true, action: onApproveAndContinue)
            } else {
                pillButton(isZh ? "批准执行" : "Approve", primary: true, action: onApprove)
            }
        }
    }

    private func pillButton(_ label: String, primary: Bool, action: @escaping () -> Void) -> some View {
        let fill = inInspector ? (primary ? MoriStyle.ink : Color.clear) : (primary ? accent.color : ChromaticPalette.bgWell)
        return Button { ChromaticHaptics.light(); action() } label: {
            HStack(spacing: 5) {
                if primary && isBusy { ProgressView().controlSize(.mini).tint(ChromaticPalette.fgOnAccent) }
                Text(label).font(.system(size: 12, weight: .medium)).foregroundStyle(primary ? ChromaticPalette.fgOnAccent : ChromaticPalette.fgSecondary)
            }
            .padding(.horizontal, primary ? 13 : inInspector ? 5 : 11).frame(height: 28)
            .background(fill, in: Capsule()).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(isBusy)
    }

    private var resolvedLabel: String {
        switch approval.status {
        case "approved": return isZh ? "已批准" : "Approved"
        case "approved_failed": return isZh ? "已批准 · 执行失败" : "Approved · Failed"
        case "approved_unknown": return isZh ? "已批准 · 结果未知待核实" : "Approved · Unknown"
        case "resolved": return isZh ? "已核实归档" : "Resolved"
        case "expired": return isZh ? "已过期归档" : "Expired"
        default: return isZh ? "已拒绝并归档" : "Rejected"
        }
    }

    private var diffBlockView: some View {
        let lines = approval.diffText.components(separatedBy: .newlines)
        return ScrollView([.vertical, .horizontal], showsIndicators: true) {
            LazyVStack(alignment: .leading, spacing: 2) {
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                    let isDel = line.hasPrefix("-") && !line.hasPrefix("---"), isAdd = line.hasPrefix("+") && !line.hasPrefix("+++")
                    Text(line.isEmpty ? " " : line).font(.system(size: 11.5, design: .monospaced))
                        .foregroundStyle(isDel ? ChromaticPalette.diffDelFg : (isAdd ? ChromaticPalette.diffAddFg : ChromaticPalette.fgSecondary))
                        .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 11).padding(.vertical, 2)
                        .background(isDel ? ChromaticPalette.diffDelBg : (isAdd ? ChromaticPalette.diffAddBg : Color.clear))
                }
            }
            .padding(.vertical, 5).textSelection(.enabled)
        }
        .frame(maxHeight: 280)
        .background(
            RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous).fill(ChromaticPalette.bgDiff)
                .overlay(RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous).strokeBorder(Color(hex: 0x141822).opacity(0.055), lineWidth: 1))
        )
    }
}

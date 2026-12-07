import SwiftUI

/// Approval Card — Defaults cleanly to `摘要` (Summary), with smooth in-place `改动明细` Diff toggle.
public struct InlineApprovalCard: View {
    public let approval: ApprovalDTO
    public let layer: ApprovalLayer
    public let accent: ChromaticAccent
    public let isZh: Bool
    public let isBusy: Bool
    public let onSelectLayer: (ApprovalLayer) -> Void
    public let onApprove: () -> Void
    public let onApproveAndContinue: (() -> Void)?
    public let onReject: () -> Void

    @State private var isHovered = false

    public init(
        approval: ApprovalDTO,
        layer: ApprovalLayer,
        accent: ChromaticAccent,
        isZh: Bool,
        isBusy: Bool = false,
        onSelectLayer: @escaping (ApprovalLayer) -> Void,
        onApprove: @escaping () -> Void,
        onApproveAndContinue: (() -> Void)? = nil,
        onReject: @escaping () -> Void
    ) {
        self.approval = approval
        self.layer = layer
        self.accent = accent
        self.isZh = isZh
        self.isBusy = isBusy
        self.onSelectLayer = onSelectLayer
        self.onApprove = onApprove
        self.onApproveAndContinue = onApproveAndContinue
        self.onReject = onReject
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center, spacing: 10) {
                DiaMiniStack(
                    systemIcon: approval.isIdentityProposal
                        ? "sparkles"
                        : (approval.isHostReadElevation ? "doc.text.magnifyingglass" : "chevron.left.forwardslash.chevron.right"),
                    accent: accent,
                    isHovered: isHovered
                )

                VStack(alignment: .leading, spacing: 2) {
                    Text(approval.title)
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(ChromaticPalette.fgPrimary)
                        .lineLimit(1)
                    Text(approval.kindLabel)
                        .font(.system(size: 11))
                        .foregroundStyle(ChromaticPalette.fgMuted)
                }

                Spacer(minLength: 8)

                CosmosSegmentedTabs(
                    selection: Binding(
                        get: { layer },
                        set: { onSelectLayer($0) }
                    ),
                    items: [
                        CosmosTabItem(value: .summary, title: isZh ? "摘要" : "Summary"),
                        CosmosTabItem(value: .diff, title: isZh ? "改动明细" : "Diff"),
                    ],
                    accent: accent,
                    compact: true
                )
            }

            if layer == .summary {
                Text(approval.summary)
                    .font(.system(size: 13))
                    .lineSpacing(3.5)
                    .foregroundStyle(ChromaticPalette.fgSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .transition(.opacity)
            } else {
                diffBlockView
                    .transition(.opacity)
            }

            HStack(alignment: .center, spacing: 8) {
                Text(isZh ? approval.scopeHintZh : approval.scopeHintEn)
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(accent.color)
                    .lineLimit(1)

                Spacer(minLength: 6)

                if approval.status == "pending" {
                    HStack(spacing: 6) {
                        Button {
                            ChromaticHaptics.light()
                            onReject()
                        } label: {
                            Text(isZh ? "拒绝" : "Reject")
                                .font(.system(size: 12, weight: .medium))
                                .foregroundStyle(ChromaticPalette.fgSecondary)
                                .padding(.horizontal, 11)
                                .frame(height: 28)
                                .background(Capsule().fill(ChromaticPalette.bgWell))
                        }
                        .buttonStyle(.plain)
                        .disabled(isBusy)

                        if let onApproveAndContinue, approval.supportsContinueInChat {
                            Button {
                                ChromaticHaptics.light()
                                onApprove()
                            } label: {
                                Text(isZh ? "仅批准" : "Approve")
                                    .font(.system(size: 12, weight: .medium))
                                    .foregroundStyle(ChromaticPalette.fgSecondary)
                                    .padding(.horizontal, 11)
                                    .frame(height: 28)
                                    .background(Capsule().fill(ChromaticPalette.bgWell))
                            }
                            .buttonStyle(.plain)
                            .disabled(isBusy)

                            Button {
                                ChromaticHaptics.light()
                                onApproveAndContinue()
                            } label: {
                                HStack(spacing: 5) {
                                    if isBusy {
                                        ProgressView()
                                            .controlSize(.mini)
                                            .tint(ChromaticPalette.fgOnAccent)
                                    }
                                    Text(isZh ? "批准并继续" : "Approve & Continue")
                                        .font(.system(size: 12, weight: .medium))
                                        .foregroundStyle(ChromaticPalette.fgOnAccent)
                                }
                                .padding(.horizontal, 13)
                                .frame(height: 28)
                                .background(Capsule().fill(accent.color))
                            }
                            .buttonStyle(.plain)
                            .disabled(isBusy)
                        } else {
                            Button {
                                ChromaticHaptics.light()
                                onApprove()
                            } label: {
                                HStack(spacing: 5) {
                                    if isBusy {
                                        ProgressView()
                                            .controlSize(.mini)
                                            .tint(ChromaticPalette.fgOnAccent)
                                    }
                                    Text(isZh ? "批准执行" : "Approve")
                                        .font(.system(size: 12, weight: .medium))
                                        .foregroundStyle(ChromaticPalette.fgOnAccent)
                                }
                                .padding(.horizontal, 13)
                                .frame(height: 28)
                                .background(Capsule().fill(accent.color))
                            }
                            .buttonStyle(.plain)
                            .disabled(isBusy)
                        }
                    }
                    .opacity(isBusy ? 0.72 : 1.0)
                } else {
                    Text(
                        approval.status == "approved" || approval.status == "resolved"
                            ? (isZh ? "已批准并生效" : "Approved")
                            : (isZh ? "已拒绝并归档" : "Rejected")
                    )
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(ChromaticPalette.fgMuted)
                }
            }
        }
        .padding(.horizontal, 15)
        .padding(.vertical, 14)
        .frame(maxWidth: ChromaticPalette.desktopColumnMax, alignment: .leading)
        .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: accent)
        .animation(.easeOut(duration: 0.16), value: layer)
        .onHover { isHovered = $0 }
    }

    @ViewBuilder
    private var diffBlockView: some View {
        let lines = approval.diffText.components(separatedBy: .newlines)
        ScrollView([.vertical, .horizontal], showsIndicators: true) {
            LazyVStack(alignment: .leading, spacing: 2) {
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                    let isDel = line.hasPrefix("-") && !line.hasPrefix("---")
                    let isAdd = line.hasPrefix("+") && !line.hasPrefix("+++")
                    Text(line.isEmpty ? " " : line)
                        .font(.system(size: 11.5, design: .monospaced))
                        .foregroundStyle(isDel ? ChromaticPalette.diffDelFg : (isAdd ? ChromaticPalette.diffAddFg : ChromaticPalette.fgSecondary))
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 11)
                        .padding(.vertical, 2)
                        .background(isDel ? ChromaticPalette.diffDelBg : (isAdd ? ChromaticPalette.diffAddBg : Color.clear))
                }
            }
            .padding(.vertical, 5)
            .textSelection(.enabled)
        }
        .frame(maxHeight: 280)
        .background(
            RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous)
                .fill(ChromaticPalette.bgDiff)
                .overlay(
                    RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous)
                        .strokeBorder(Color(hex: 0x141822).opacity(0.055), lineWidth: 1)
                )
        )
    }
}

import SwiftUI

/// Fixed-width Family Stateful Morphing Check Pill:
/// - Variable-length steps use pure hollow circles (unselected) / solid accent circle (selected), zero per-step icons
/// - First dot (Summary / 总结) is slightly larger (10pt vs 6.5pt)
/// - Constant width (500pt max on desktop, fluid on iOS) so neither cycling dots nor expanding causes horizontal shift
public struct FamilyTraceCard: View {
    public let steps: [TraceStepItem]
    public let accent: ChromaticAccent
    public let traceId: String?
    public let isLive: Bool
    public let onExpandToggle: ((Bool) -> Void)?
    public let onDotSelect: ((Int, Bool) -> Void)?
    public let onStepRowClick: ((Int) -> Void)?

    @State private var activeIndex: Int = 0
    @State private var isExpanded: Bool = false
    @State private var livePulse: Bool = false

    public init(
        steps: [TraceStepItem],
        accent: ChromaticAccent,
        traceId: String? = nil,
        isLive: Bool = false,
        onExpandToggle: ((Bool) -> Void)? = nil,
        onDotSelect: ((Int, Bool) -> Void)? = nil,
        onStepRowClick: ((Int) -> Void)? = nil
    ) {
        self.steps = steps
        self.accent = accent
        self.traceId = traceId
        self.isLive = isLive
        self.onExpandToggle = onExpandToggle
        self.onDotSelect = onDotSelect
        self.onStepRowClick = onStepRowClick
    }

    private var currentStep: TraceStepItem {
        guard !steps.isEmpty else {
            return TraceStepItem(id: "empty", title: "已完成后台核查", subtitle: "", meta: "", isSummary: true)
        }
        return steps[min(activeIndex, steps.count - 1)]
    }

    private var detailSteps: [TraceStepItem] {
        steps.filter { !$0.isSummary }
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 12) {
                Button {
                    ChromaticHaptics.light()
                    withAnimation(.spring(response: 0.30, dampingFraction: 0.84)) {
                        isExpanded.toggle()
                    }
                    onExpandToggle?(isExpanded)
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            if isLive && currentStep.status == .running {
                                Circle()
                                    .fill(accent.color)
                                    .frame(width: 6, height: 6)
                                    .scaleEffect(livePulse ? 1.25 : 0.78)
                                    .opacity(livePulse ? 1.0 : 0.45)
                            }
                            Text(currentStep.title)
                                .id("title-\(currentStep.id)-\(currentStep.title)")
                                .font(.system(size: 12.5, weight: .semibold))
                                .foregroundStyle(ChromaticPalette.fgPrimary)
                                .lineLimit(1)
                                .transition(.asymmetric(
                                    insertion: .opacity.combined(with: .offset(y: 5)),
                                    removal: .opacity.combined(with: .offset(y: -4))
                                ))
                        }

                        if !currentStep.subtitle.isEmpty {
                            Text(currentStep.subtitle)
                                .id("sub-\(currentStep.id)-\(currentStep.subtitle)")
                                .font(.system(size: 11))
                                .foregroundStyle(ChromaticPalette.fgMuted)
                                .lineLimit(1)
                                .transition(.opacity)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                // Pure hollow/solid dot switcher capsule (first summary dot slightly larger)
                HStack(spacing: 6) {
                    ForEach(Array(steps.enumerated()), id: \.element.id) { idx, step in
                        let active = idx == activeIndex
                        let diameter: CGFloat = step.isSummary ? 10 : 6.5
                        Button {
                            ChromaticHaptics.soft()
                            let nextIdx: Int
                            if active {
                                nextIdx = (activeIndex + 1) % max(1, steps.count)
                            } else {
                                nextIdx = idx
                            }
                            withAnimation(.spring(response: 0.28, dampingFraction: 0.72)) {
                                activeIndex = nextIdx
                            }
                            onDotSelect?(nextIdx, nextIdx == 0)
                        } label: {
                            Circle()
                                .fill(active ? accent.color : Color.clear)
                                .overlay(
                                    Circle()
                                        .strokeBorder(
                                            active
                                                ? accent.color
                                                : accent.color.opacity(step.isSummary ? 0.62 : 0.45),
                                            lineWidth: step.isSummary ? 1.65 : 1.45
                                        )
                                )
                                .frame(width: diameter, height: diameter)
                                .background(
                                    Circle()
                                        .fill(active ? accent.soft : .clear)
                                        .frame(width: diameter + 5, height: diameter + 5)
                                )
                                .scaleEffect(active ? (step.isSummary ? 1.05 : 1.10) : 1.0)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .background(
                    Capsule()
                        .fill(accent.color.opacity(0.045))
                        .overlay(Capsule().fill(Color(hex: 0xF5F6F8).opacity(0.7)).allowsHitTesting(false))
                )
            }
            .padding(.leading, 14)
            .padding(.trailing, 9)
            .padding(.vertical, 9)

            if isExpanded && !detailSteps.isEmpty {
                VStack(spacing: 4) {
                    ForEach(Array(detailSteps.enumerated()), id: \.element.id) { idx, item in
                        let stepIndex = idx + 1
                        let focused = activeIndex == stepIndex
                        Button {
                            ChromaticHaptics.soft()
                            let target = min(stepIndex, max(0, steps.count - 1))
                            withAnimation(.spring(response: 0.28, dampingFraction: 0.78)) {
                                activeIndex = target
                            }
                            onStepRowClick?(target)
                        } label: {
                            HStack(spacing: 8) {
                                if item.status == .running {
                                    Circle()
                                        .fill(accent.color)
                                        .frame(width: 6, height: 6)
                                        .scaleEffect(livePulse ? 1.25 : 0.75)
                                        .frame(width: 16, height: 16)
                                } else {
                                    Text("\(idx + 1)")
                                        .font(.system(size: 10, weight: .semibold, design: .rounded))
                                        .foregroundStyle(focused ? accent.color : ChromaticPalette.fgSecondary)
                                        .frame(width: 16, height: 16)
                                        .background(Circle().fill(focused ? accent.soft : ChromaticPalette.bgWell))
                                }

                                VStack(alignment: .leading, spacing: 1) {
                                    Text(item.title)
                                        .font(.system(size: 12))
                                        .foregroundStyle(focused ? ChromaticPalette.fgPrimary : ChromaticPalette.fgSecondary)
                                        .lineLimit(1)
                                    if !item.subtitle.isEmpty && item.subtitle != item.title {
                                        Text(item.subtitle)
                                            .font(.system(size: 10.5))
                                            .foregroundStyle(ChromaticPalette.fgMuted)
                                            .lineLimit(1)
                                    }
                                }

                                Spacer(minLength: 8)

                                if !item.meta.isEmpty {
                                    Text(item.meta)
                                        .font(.system(size: 10.5, design: .monospaced))
                                        .foregroundStyle(
                                            item.status == .awaitingApproval || item.status == .running
                                                ? accent.color
                                                : (item.status == .failed ? ChromaticPalette.diffDelFg : ChromaticPalette.fgMuted)
                                        )
                                }
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 7)
                            .background(
                                RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous)
                                    .fill(focused ? Color.white : ChromaticPalette.bgCanvas)
                                    .shadow(
                                        color: focused ? Color(hex: 0x141822).opacity(0.06) : .clear,
                                        radius: focused ? 2 : 0,
                                        x: 0,
                                        y: 1
                                    )
                            )
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 7)
                .padding(.bottom, 7)
                .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        .frame(maxWidth: ChromaticPalette.desktopColumnMax, alignment: .leading)
        .porcelainSurface(.tactile, radius: ChromaticPalette.radiusCard, accent: accent)
        .onAppear {
            if isLive {
                withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) {
                    livePulse = true
                }
            }
        }
        .onChange(of: isLive) { _, nowLive in
            if nowLive {
                withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) {
                    livePulse = true
                }
            } else {
                withAnimation(.easeOut(duration: 0.2)) {
                    livePulse = false
                }
            }
        }
        .onChange(of: steps.count) { _, newCount in
            if activeIndex >= newCount {
                activeIndex = max(0, newCount - 1)
            }
        }
    }
}

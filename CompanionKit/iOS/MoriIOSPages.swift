#if os(iOS)
import SwiftUI
import UIKit

// MARK: - iPhone 05 Page Layout Metrics

enum MoriIOSMetrics {
    @MainActor
    static var currentWindowWidth: CGFloat {
        UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .first(where: { $0.activationState == .foregroundActive })?.screen.bounds.width
            ?? UIApplication.shared.connectedScenes
            .compactMap { ($0 as? UIWindowScene)?.screen.bounds.width }
            .first
            ?? 394
    }

    static func gutter(for width: CGFloat) -> CGFloat {
        width < 360 ? 17 : 23
    }

    static func isNarrow(_ width: CGFloat) -> Bool {
        width < 375
    }

    static func isVeryNarrow(_ width: CGFloat) -> Bool {
        width < 360
    }
}

// MARK: - Sticky Jumping Filter Bar (iPhone 05 `changeTab` 360ms Jump)

private struct MoriIOSTabTravellerKey: PreferenceKey {
    static let defaultValue: Anchor<CGPoint>? = nil
    static func reduce(value: inout Anchor<CGPoint>?, nextValue: () -> Anchor<CGPoint>?) {
        value = nextValue() ?? value
    }
}

struct MoriIOSJumpTabs<Trailing: View>: View {
    let titles: [String]
    @Binding var selection: Int
    let accent: Color
    var compactSpacing: Bool = false
    var gutter: CGFloat = 23
    var narrow: Bool = false
    var veryNarrow: Bool = false
    var badgeIndices: Set<Int> = []
    @ViewBuilder let trailing: () -> Trailing

    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @AppStorage("mori.reduceMotion") private var appReduce = false
    private var still: Bool { sysReduce || appReduce }

    private var spacing: CGFloat {
        if veryNarrow { return compactSpacing ? 6 : 11 }
        if narrow { return compactSpacing ? 10 : 13 }
        return compactSpacing ? 12 : 19
    }

    private var activeSlotLeadingGap: CGFloat {
        veryNarrow ? 4 : 7
    }

    private var fontSize: CGFloat {
        veryNarrow ? 13 : 14
    }

    var body: some View {
        HStack(spacing: 8) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: spacing) {
                    ForEach(titles.indices, id: \.self) { index in
                        let active = selection == index
                        Button {
                            guard selection != index else { return }
                            ChromaticHaptics.soft()
                            selection = index
                        } label: {
                            HStack(spacing: 0) {
                                Color.clear
                                    .frame(width: active ? (13 + activeSlotLeadingGap) : 0, height: 13)
                                    .overlay(alignment: .leading) {
                                        Color.clear
                                            .frame(width: 13, height: 13)
                                            .anchorPreference(key: MoriIOSTabTravellerKey.self, value: .center) { active ? $0 : nil }
                                    }
                                Text(titles[index])
                                    .font(.system(size: fontSize, weight: active ? .semibold : .regular))
                                    .foregroundStyle(active ? MoriStyle.ink : MoriStyle.quiet)
                                    .lineLimit(1)
                                    .fixedSize(horizontal: true, vertical: false)
                                if badgeIndices.contains(index) {
                                    Circle()
                                        .fill(Color.orange)
                                        .frame(width: 5.5, height: 5.5)
                                        .padding(.leading, 4)
                                }
                            }
                            .frame(minWidth: veryNarrow ? 37 : 42, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(active ? .isSelected : [])
                        .accessibilityLabel(titles[index])
                    }
                }
                .animation(still ? nil : .timingCurve(0.24, 0.84, 0.23, 1.0, duration: 0.30), value: selection)
                .overlayPreferenceValue(MoriIOSTabTravellerKey.self) { anchor in
                    GeometryReader { proxy in
                        if let anchor {
                            MoriIOSTravellerMark(target: proxy[anchor], selection: selection, accent: accent)
                                .transaction { $0.animation = nil }
                        }
                    }
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
                }
            }
            .scrollIndicators(.hidden)
            .scrollBounceBehavior(.basedOnSize)

            trailing()
        }
        .padding(.horizontal, gutter)
        .frame(minHeight: 44)
        .padding(.bottom, 4)
        .background(MoriStyle.canvas)
        .overlay(alignment: .bottom) {
            LinearGradient(
                colors: [MoriStyle.canvas, MoriStyle.canvas.opacity(0)],
                startPoint: .top,
                endPoint: .bottom
            )
            .frame(height: 9)
            .offset(y: 9)
            .allowsHitTesting(false)
        }
        .zIndex(2)
    }
}

extension MoriIOSJumpTabs where Trailing == EmptyView {
    init(
        titles: [String],
        selection: Binding<Int>,
        accent: Color,
        compactSpacing: Bool = false,
        gutter: CGFloat = 23,
        narrow: Bool = false,
        veryNarrow: Bool = false,
        badgeIndices: Set<Int> = []
    ) {
        self.titles = titles
        self._selection = selection
        self.accent = accent
        self.compactSpacing = compactSpacing
        self.gutter = gutter
        self.narrow = narrow
        self.veryNarrow = veryNarrow
        self.badgeIndices = badgeIndices
        self.trailing = { EmptyView() }
    }
}

private struct MoriIOSTravellerValues {
    var offsetX: CGFloat = 0
    var liftY: CGFloat = 0
    var angle: Double = 0
    var scaleX: CGFloat = 1
    var scaleY: CGFloat = 1
}

/// Exact iPhone 05 `changeTab` 360ms traveller physics using native GPU-driven `keyframeAnimator` (120fps):
/// 0% -> 42% (151ms): x travels 44% (`dx * 0.56` remaining), lift -10pt, rotate ±25° along direction
/// 42% -> 80% (137ms): x arrives (`0`), dip +2pt, rotate 0°, squash 1.20 × 0.79
/// 80% -> 100% (72ms): settle cleanly to (0, 0), scale 1 × 1
private struct MoriIOSTravellerMark: View {
    let target: CGPoint
    let selection: Int
    let accent: Color

    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @AppStorage("mori.reduceMotion") private var appReduce = false
    @State private var lastTarget: CGPoint?
    @State private var lastSelection: Int?
    @State private var hopDX: CGFloat = 0
    @State private var hopTrigger = 0

    private var still: Bool { sysReduce || appReduce }

    var body: some View {
        let reduced = still
        let currentDX: CGFloat = reduced ? 0 : hopDX
        MoriMark(accent: accent)
            .frame(width: 13, height: 13)
            .keyframeAnimator(initialValue: MoriIOSTravellerValues(), trigger: hopTrigger) { content, value in
                content
                    .scaleEffect(x: reduced ? 1 : value.scaleX, y: reduced ? 1 : value.scaleY, anchor: .bottom)
                    .rotationEffect(.degrees(reduced ? 0 : value.angle))
                    .offset(x: reduced ? 0 : value.offsetX, y: reduced ? 0 : value.liftY)
            } keyframes: { _ in
                let dx: CGFloat = currentDX
                let peakRot: Double = dx == 0 ? 0 : (dx > 0 ? -25 : 25)
                let lift: CGFloat = dx == 0 ? 0 : -10
                let dip: CGFloat = dx == 0 ? 0 : 2
                let squashX: CGFloat = dx == 0 ? 1 : 1.20
                let squashY: CGFloat = dx == 0 ? 1 : 0.79

                KeyframeTrack(\.offsetX) {
                    MoveKeyframe(dx)
                    CubicKeyframe(dx * 0.56, duration: 0.151)
                    CubicKeyframe(0, duration: 0.137)
                    LinearKeyframe(0, duration: 0.072)
                }
                KeyframeTrack(\.liftY) {
                    MoveKeyframe(0)
                    CubicKeyframe(lift, duration: 0.151)
                    CubicKeyframe(dip, duration: 0.137)
                    CubicKeyframe(0, duration: 0.072)
                }
                KeyframeTrack(\.angle) {
                    MoveKeyframe(0)
                    CubicKeyframe(peakRot, duration: 0.151)
                    CubicKeyframe(0, duration: 0.137)
                    LinearKeyframe(0, duration: 0.072)
                }
                KeyframeTrack(\.scaleX) {
                    MoveKeyframe(1)
                    LinearKeyframe(1, duration: 0.151)
                    CubicKeyframe(squashX, duration: 0.137)
                    CubicKeyframe(1, duration: 0.072)
                }
                KeyframeTrack(\.scaleY) {
                    MoveKeyframe(1)
                    LinearKeyframe(1, duration: 0.151)
                    CubicKeyframe(squashY, duration: 0.137)
                    CubicKeyframe(1, duration: 0.072)
                }
            }
            .position(target)
            .onAppear {
                if lastTarget == nil { lastTarget = target }
                if lastSelection == nil { lastSelection = selection }
            }
            .onChange(of: target) { _, newValue in
                guard !still else {
                    lastTarget = newValue
                    lastSelection = selection
                    hopDX = 0
                    return
                }
                if let old = lastTarget, lastSelection != selection {
                    let delta = old.x - newValue.x
                    if abs(delta) > 1.5 {
                        hopDX = delta
                        hopTrigger &+= 1
                    }
                }
                lastTarget = newValue
                lastSelection = selection
            }
    }
}

// MARK: - Folio Body Transition (7pt shift in 205ms)

struct MoriIOSFolioShiftModifier: ViewModifier {
    let tab: Int
    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @AppStorage("mori.reduceMotion") private var appReduce = false
    @State private var offsetX: CGFloat = 0
    @State private var contentOpacity: Double = 1

    private var still: Bool { sysReduce || appReduce }

    func body(content: Content) -> some View {
        content
            .offset(x: still ? 0 : offsetX)
            .opacity(still ? 1 : contentOpacity)
            .onChange(of: tab) { oldValue, newValue in
                guard oldValue != newValue, !still else { return }
                offsetX = newValue > oldValue ? 7 : -7
                contentOpacity = 0.35
                withAnimation(.easeOut(duration: 0.205)) {
                    offsetX = 0
                    contentOpacity = 1
                }
            }
    }
}

extension View {
    func moriIOSFolioShift(tab: Int) -> some View {
        modifier(MoriIOSFolioShiftModifier(tab: tab))
    }
}

// MARK: - Section Headers & Buttons

struct MoriIOSSectionHeader<Trailing: View>: View {
    let title: String
    var count: Int? = nil
    var detail: String? = nil
    var isFirst: Bool = false
    @ViewBuilder let trailing: () -> Trailing

    var body: some View {
        HStack(spacing: 8) {
            HStack(spacing: 6) {
                Text(title)
                if let count {
                    Text("\(count)").monospacedDigit()
                }
                if let detail, !detail.isEmpty {
                    Text("·")
                    Text(detail).monospacedDigit()
                }
            }
            .font(.system(size: 13, weight: .regular))
            .foregroundStyle(MoriStyle.quiet)
            .lineLimit(1)

            Spacer(minLength: 8)
            trailing()
        }
        .frame(minHeight: 35)
        .padding(.top, isFirst ? 0 : 18)
        .padding(.bottom, 2)
    }
}

extension MoriIOSSectionHeader where Trailing == EmptyView {
    init(title: String, count: Int? = nil, detail: String? = nil, isFirst: Bool = false) {
        self.title = title
        self.count = count
        self.detail = detail
        self.isFirst = isFirst
        self.trailing = { EmptyView() }
    }
}

struct MoriIOSMoreButton: View {
    let title: String
    let action: () -> Void

    var body: some View {
        Button {
            ChromaticHaptics.soft()
            action()
        } label: {
            HStack(spacing: 4) {
                Text(title)
                Image(systemName: "chevron.right")
                    .font(.system(size: 10, weight: .medium))
            }
            .font(.system(size: 12.5))
            .foregroundStyle(MoriStyle.secondary)
            .frame(minHeight: 40)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

// MARK: - Airy Pressable Row Style & Shared Row

struct MoriIOSRowButtonStyle: ButtonStyle {
    var cornerRadius: CGFloat = 12
    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @AppStorage("mori.reduceMotion") private var appReduce = false
    private var still: Bool { sysReduce || appReduce }

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .padding(.horizontal, 8)
            .background(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .fill(configuration.isPressed ? MoriStyle.bubble : Color.clear)
            )
            .padding(.horizontal, -8)
            .scaleEffect(configuration.isPressed && !still ? 0.992 : 1)
            .animation(still ? nil : .easeOut(duration: 0.16), value: configuration.isPressed)
    }
}

struct MoriIOSAiryRow<Leading: View, Trailing: View>: View {
    let title: String
    var subtitle: String? = nil
    var topRightMeta: String? = nil
    var minHeight: CGFloat = 61
    var titleSize: CGFloat = 15.5
    var titleWeight: Font.Weight = .medium
    var subtitleSize: CGFloat = 12.5
    var subtitleLines: Int = 1
    var spacing: CGFloat = 14
    var topAligned: Bool = false
    var showChevron: Bool = true
    @ViewBuilder let leading: () -> Leading
    @ViewBuilder let trailing: () -> Trailing
    let action: () -> Void

    var body: some View {
        Button {
            ChromaticHaptics.soft()
            action()
        } label: {
            HStack(alignment: topAligned ? .top : .center, spacing: spacing) {
                leading()
                    .padding(.top, topAligned ? 2 : 0)

                VStack(alignment: .leading, spacing: topAligned ? 5 : 4) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(title)
                            .font(.system(size: titleSize, weight: titleWeight))
                            .foregroundStyle(MoriStyle.ink)
                            .lineLimit(1)
                            .truncationMode(.tail)
                        if let topRightMeta, !topRightMeta.isEmpty {
                            Spacer(minLength: 4)
                            Text(topRightMeta)
                                .font(.system(size: 12))
                                .monospacedDigit()
                                .foregroundStyle(MoriStyle.quiet)
                                .lineLimit(1)
                                .fixedSize(horizontal: true, vertical: false)
                        }
                    }

                    if let subtitle, !subtitle.isEmpty {
                        Text(subtitle)
                            .font(.system(size: subtitleSize))
                            .foregroundStyle(MoriStyle.quiet)
                            .lineLimit(subtitleLines)
                            .multilineTextAlignment(.leading)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                trailing()

                if showChevron && topRightMeta == nil {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(MoriStyle.dim)
                }
            }
            .padding(.vertical, topAligned ? 13 : 8)
            .frame(minHeight: minHeight, alignment: topAligned ? .top : .center)
            .contentShape(Rectangle())
        }
        .buttonStyle(MoriIOSRowButtonStyle())
    }
}

extension MoriIOSAiryRow where Trailing == EmptyView {
    init(
        title: String,
        subtitle: String? = nil,
        topRightMeta: String? = nil,
        minHeight: CGFloat = 61,
        titleSize: CGFloat = 15.5,
        titleWeight: Font.Weight = .medium,
        subtitleSize: CGFloat = 12.5,
        subtitleLines: Int = 1,
        spacing: CGFloat = 14,
        topAligned: Bool = false,
        showChevron: Bool = true,
        @ViewBuilder leading: @escaping () -> Leading,
        action: @escaping () -> Void
    ) {
        self.title = title
        self.subtitle = subtitle
        self.topRightMeta = topRightMeta
        self.minHeight = minHeight
        self.titleSize = titleSize
        self.titleWeight = titleWeight
        self.subtitleSize = subtitleSize
        self.subtitleLines = subtitleLines
        self.spacing = spacing
        self.topAligned = topAligned
        self.showChevron = showChevron
        self.leading = leading
        self.trailing = { EmptyView() }
        self.action = action
    }
}

// MARK: - Progress Ring & Working Pulse

/// Conic progress ring (19pt in list rows, 46pt in task focus header).
/// Only displays a quantitative fill when `progress` is truly known (never fabricated).
struct MoriIOSProgressRing: View {
    var size: CGFloat = 19
    var progress: Double? = nil
    var paused: Bool = false
    var completed: Bool = false
    var accent: Color

    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @AppStorage("mori.reduceMotion") private var appReduce = false
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.moriSurfaceVisible) private var surfaceVisible
    @State private var spinning = false

    private var still: Bool { sysReduce || appReduce }
    private var lineWidth: CGFloat { size >= 36 ? 3.5 : 2.2 }
    private var ringColor: Color { paused ? MoriStyle.quiet : accent }

    var body: some View {
        let shouldAnimate = progress == nil && !paused && !completed && !still && scenePhase == .active && surfaceVisible
        ZStack {
            Circle()
                .stroke(MoriStyle.line, lineWidth: lineWidth)

            if completed {
                Circle()
                    .stroke(ringColor, lineWidth: lineWidth)
                Image(systemName: "checkmark")
                    .font(.system(size: size * 0.42, weight: .semibold))
                    .foregroundStyle(ringColor)
            } else if let progress {
                let clamped = min(1, max(0.04, progress))
                Circle()
                    .trim(from: 0, to: clamped)
                    .stroke(ringColor, style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
                    .rotationEffect(.degrees(-90))
            } else if paused {
                Circle()
                    .trim(from: 0, to: 0.62)
                    .stroke(MoriStyle.quiet, style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
                    .rotationEffect(.degrees(-90))
            } else if shouldAnimate {
                Circle()
                    .trim(from: 0, to: 0.64)
                    .stroke(
                        AngularGradient(
                            colors: [ringColor.opacity(0.18), ringColor],
                            center: .center,
                            startAngle: .degrees(0),
                            endAngle: .degrees(230)
                        ),
                        style: StrokeStyle(lineWidth: lineWidth, lineCap: .round)
                    )
                    .rotationEffect(.degrees(spinning ? 270 : -90))
                    .onAppear {
                        withAnimation(.linear(duration: 3.0).repeatForever(autoreverses: false)) {
                            spinning = true
                        }
                    }
                    .onDisappear { spinning = false }
            } else {
                Circle()
                    .trim(from: 0, to: 0.64)
                    .stroke(ringColor, style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
                    .rotationEffect(.degrees(-90))
            }

            if paused {
                HStack(spacing: max(2.2, size * 0.14)) {
                    Capsule()
                        .fill(MoriStyle.quiet)
                        .frame(width: max(1.4, size * 0.08), height: size * 0.34)
                    Capsule()
                        .fill(MoriStyle.quiet)
                        .frame(width: max(1.4, size * 0.08), height: size * 0.34)
                }
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// Working pulse bars (hidden on narrow < 375pt or Reduce Motion per iPhone 05 spec).
struct MoriIOSWorkPulse: View {
    let accent: Color
    let narrow: Bool
    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @AppStorage("mori.reduceMotion") private var appReduce = false
    private var still: Bool { sysReduce || appReduce }

    var body: some View {
        if !narrow && !still {
            MoriPulse(accent: accent)
        }
    }
}

// MARK: - Calm Empty State (85pt Resting MoriMark)

struct MoriIOSEmptyState: View {
    let message: String
    let accent: Color
    var actionTitle: String? = nil
    var action: (() -> Void)? = nil

    var body: some View {
        VStack(spacing: 10) {
            MoriMark(mood: .resting, accent: accent, orbital: true)
                .frame(width: 85)
                .padding(.bottom, 6)

            Text(message)
                .font(.system(size: 14))
                .foregroundStyle(MoriStyle.secondary)
                .multilineTextAlignment(.center)

            if let actionTitle, let action {
                Button {
                    ChromaticHaptics.soft()
                    action()
                } label: {
                    HStack(spacing: 4) {
                        Text(actionTitle)
                        Image(systemName: "chevron.right")
                            .font(.system(size: 10, weight: .medium))
                    }
                    .font(.system(size: 13.5, weight: .medium))
                    .foregroundStyle(accent)
                    .frame(minHeight: 40)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 84)
    }
}

// MARK: - Shared Sheet & Full-Screen Overlay Headers

struct MoriIOSSheetHeader<Trailing: View>: View {
    let title: String
    var gutter: CGFloat = 23
    @ViewBuilder let trailing: () -> Trailing
    let onClose: () -> Void

    var body: some View {
        HStack(spacing: 6) {
            Text(title)
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(MoriStyle.ink)
                .lineLimit(1)
                .truncationMode(.tail)

            Spacer(minLength: 8)

            trailing()

            Button {
                ChromaticHaptics.soft()
                onClose()
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(MoriStyle.secondary)
                    .frame(width: 29, height: 29)
                    .background(MoriStyle.bubble, in: Circle())
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .padding(.trailing, -7)
            .accessibilityLabel("关闭")
        }
        .padding(.horizontal, gutter)
        .frame(height: 52)
    }
}

extension MoriIOSSheetHeader where Trailing == EmptyView {
    init(title: String, gutter: CGFloat = 23, onClose: @escaping () -> Void) {
        self.title = title
        self.gutter = gutter
        self.trailing = { EmptyView() }
        self.onClose = onClose
    }
}

/// Synchronous single-pass Layout that queries a vertical ScrollView's ideal content height
/// on Frame 0 so compact sheets hug tightly and tall sheets scroll cleanly — zero PreferenceKey or mid-flight jumps.
private struct MoriIOSSheetScrollLayout: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let child = subviews.first else { return .zero }
        let width = proposal.width
        let ideal = child.sizeThatFits(ProposedViewSize(width: width, height: nil))
        let maxHeight = proposal.height ?? ideal.height
        return CGSize(
            width: width ?? ideal.width,
            height: min(ideal.height, maxHeight)
        )
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(
            at: bounds.origin,
            anchor: .topLeading,
            proposal: ProposedViewSize(width: bounds.width, height: bounds.height)
        )
    }
}

/// Content-hugging bottom-sheet container for `MoriIOSShell.bottomSheetLayer`.
/// Computes exact height synchronously on Frame 0 (zero `@State` resize mid-slide-up) and preserves ScrollView identity.
struct MoriIOSSheetScaffold<Trailing: View, Content: View>: View {
    let title: String
    let onClose: () -> Void
    @ViewBuilder let trailing: () -> Trailing
    @ViewBuilder let content: (CGFloat) -> Content

    var body: some View {
        let gutter = MoriIOSMetrics.gutter(for: MoriIOSMetrics.currentWindowWidth)
        VStack(spacing: 0) {
            MoriIOSSheetHeader(
                title: title,
                gutter: gutter,
                trailing: trailing,
                onClose: onClose
            )

            MoriIOSSheetScrollLayout {
                ScrollView(.vertical, showsIndicators: false) {
                    content(gutter)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .scrollIndicators(.hidden)
                .scrollBounceBehavior(.basedOnSize)
                .scrollDismissesKeyboard(.interactively)
            }
        }
        .background(MoriStyle.canvas)
    }
}

extension MoriIOSSheetScaffold where Trailing == EmptyView {
    init(
        title: String,
        onClose: @escaping () -> Void,
        @ViewBuilder content: @escaping (CGFloat) -> Content
    ) {
        self.title = title
        self.onClose = onClose
        self.trailing = { EmptyView() }
        self.content = content
    }
}

struct MoriIOSFullHeader<Trailing: View>: View {
    let title: String
    var gutter: CGFloat = 23
    var backLabel: String = "返回"
    @ViewBuilder let trailing: () -> Trailing
    let onBack: () -> Void

    var body: some View {
        HStack(spacing: 4) {
            Button {
                ChromaticHaptics.soft()
                onBack()
            } label: {
                Image(systemName: "chevron.left")
                    .font(.system(size: 18, weight: .medium))
                    .foregroundStyle(MoriStyle.secondary)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .padding(.leading, -14)
            .accessibilityLabel(backLabel)

            Text(title)
                .font(.system(size: 16, weight: .medium))
                .foregroundStyle(MoriStyle.ink)
                .lineLimit(1)
                .truncationMode(.middle)

            Spacer(minLength: 8)

            trailing()
        }
        .padding(.horizontal, gutter)
        .frame(height: 52)
        .background(MoriStyle.canvas)
    }
}

extension MoriIOSFullHeader where Trailing == EmptyView {
    init(title: String, gutter: CGFloat = 23, backLabel: String = "返回", onBack: @escaping () -> Void) {
        self.title = title
        self.gutter = gutter
        self.backLabel = backLabel
        self.trailing = { EmptyView() }
        self.onBack = onBack
    }
}
#endif

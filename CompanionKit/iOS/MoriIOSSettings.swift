#if os(iOS)
import Combine
import SwiftUI
import UIKit

// MARK: - Responsive Airy Settings Environment & Helpers

private struct MoriSettingsInsetKey: EnvironmentKey {
    static let defaultValue: CGFloat = 26
}

private struct MoriSettingsNarrowKey: EnvironmentKey {
    static let defaultValue: Bool = false
}

private struct MoriSettingsReduceMotionKey: EnvironmentKey {
    static let defaultValue: Bool = false
}

extension EnvironmentValues {
    var moriSettingsInset: CGFloat {
        get { self[MoriSettingsInsetKey.self] }
        set { self[MoriSettingsInsetKey.self] = newValue }
    }

    var moriSettingsNarrow: Bool {
        get { self[MoriSettingsNarrowKey.self] }
        set { self[MoriSettingsNarrowKey.self] = newValue }
    }

    var moriSettingsReduceMotion: Bool {
        get { self[MoriSettingsReduceMotionKey.self] }
        set { self[MoriSettingsReduceMotionKey.self] = newValue }
    }
}

/// Keeps native iOS edge swipe-to-pop active when the standard navigation bar is hidden for custom Airy headers.
private struct MoriSwipeBackEnabler: UIViewControllerRepresentable {
    let enabled: Bool

    func makeUIViewController(context: Context) -> Controller {
        let vc = Controller()
        vc.swipeEnabled = enabled
        return vc
    }

    func updateUIViewController(_ uiViewController: Controller, context: Context) {
        uiViewController.swipeEnabled = enabled
        uiViewController.apply()
    }

    final class Controller: UIViewController {
        var swipeEnabled = true

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            apply()
        }

        func apply() {
            guard let nav = navigationController else { return }
            nav.interactivePopGestureRecognizer?.isEnabled = swipeEnabled
            if swipeEnabled {
                nav.interactivePopGestureRecognizer?.delegate = nil
            }
        }
    }
}

// MARK: - Mascot Mood Catalog

enum MoriMascotMoodCatalog {
    struct Option: Identifiable {
        let key: String
        let mood: MoriMark.Mood
        let zh: String
        let en: String
        var id: String { key }
        func title(_ isZh: Bool) -> String { isZh ? zh : en }
    }

    static let all: [Option] = [
        Option(key: "idle", mood: .idle, zh: "等你开口", en: "Listening"),
        Option(key: "thinking", mood: .thinking, zh: "正在思考", en: "Thinking"),
        Option(key: "working", mood: .working, zh: "正在处理", en: "Working"),
        Option(key: "waiting", mood: .waiting, zh: "等你确认", en: "Waiting"),
        Option(key: "happy", mood: .happy, zh: "完成啦", en: "Done"),
        Option(key: "resting", mood: .resting, zh: "休息一下", en: "Resting"),
    ]

    static func option(for key: String) -> Option {
        all.first { $0.key == key } ?? all[0]
    }
}

// MARK: - Signature iPhone 05 Airy Toggle (850ms Peek-Face Thumb)

struct MoriIOSToggleStyle: ToggleStyle {
    let accent: Color

    func makeBody(configuration: Configuration) -> some View {
        ToggleSwitchBody(configuration: configuration, accent: accent)
    }

    private struct ToggleSwitchBody: View {
        let configuration: ToggleStyleConfiguration
        let accent: Color

        @Environment(\.isEnabled) private var isEnabled
        @Environment(\.moriSettingsReduceMotion) private var still

        @State private var peekOpacity: Double = 0
        @State private var peekScale: CGFloat = 0.6
        @State private var peekRotation: Double = -26
        @State private var peekTask: Task<Void, Never>?

        var body: some View {
            Button {
                guard isEnabled else { return }
                let turningOn = !configuration.isOn
                ChromaticHaptics.soft()
                if still {
                    configuration.isOn = turningOn
                } else {
                    withAnimation(.spring(response: 0.27, dampingFraction: 0.72)) {
                        configuration.isOn = turningOn
                    }
                    if turningOn {
                        triggerPeekFace()
                    } else {
                        cancelPeekFace()
                    }
                }
            } label: {
                ZStack {
                    Capsule()
                        .fill(configuration.isOn ? accent : MoriStyle.mixed(0.14))
                        .frame(width: 45, height: 27)
                        .animation(still ? nil : .easeInOut(duration: 0.22), value: configuration.isOn)

                    ZStack {
                        Circle()
                            .fill(Color.white)
                            .frame(width: 23, height: 23)
                            .shadow(color: Color.black.opacity(0.14), radius: 2.5, x: 0, y: 1)
                            .shadow(color: Color.black.opacity(0.06), radius: 0.8, x: 0, y: 0.5)

                        if !still && peekOpacity > 0.005 {
                            MoriMark(accent: accent)
                                .frame(width: 18, height: 18)
                                .rotationEffect(.degrees(peekRotation))
                                .scaleEffect(peekScale)
                                .opacity(peekOpacity)
                                .allowsHitTesting(false)
                        }
                    }
                    .offset(x: configuration.isOn ? 9 : -9)
                }
                .scaleEffect(0.95, anchor: .trailing)
                .frame(minWidth: 45, minHeight: 44, alignment: .trailing)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .opacity(isEnabled ? 1 : 0.54)
            .accessibilityValue(configuration.isOn ? "1" : "0")
            .onDisappear { cancelPeekFace() }
        }

        private func cancelPeekFace() {
            peekTask?.cancel()
            peekTask = nil
            peekOpacity = 0
            peekScale = 0.6
            peekRotation = -26
        }

        /// Mirrors iPhone 05 controls.js line 154: 850ms peek-face inside the thumb on turn-on.
        private func triggerPeekFace() {
            peekTask?.cancel()
            peekOpacity = 0
            peekScale = 0.6
            peekRotation = -26

            peekTask = Task { @MainActor in
                withAnimation(.easeOut(duration: 0.212)) {
                    peekOpacity = 1
                    peekScale = 1.07
                    peekRotation = 14
                }
                try? await Task.sleep(for: .milliseconds(212))
                guard !Task.isCancelled else { return }

                withAnimation(.easeInOut(duration: 0.366)) {
                    peekOpacity = 1
                    peekScale = 1.0
                    peekRotation = 9
                }
                try? await Task.sleep(for: .milliseconds(366))
                guard !Task.isCancelled else { return }

                withAnimation(.easeInOut(duration: 0.272)) {
                    peekOpacity = 0
                    peekScale = 0.74
                    peekRotation = 9
                }
                try? await Task.sleep(for: .milliseconds(272))
                guard !Task.isCancelled else { return }
                peekOpacity = 0
                peekTask = nil
            }
        }
    }
}

// MARK: - 23-Bar Live Mini Waveform (Matches iPhone 05 prefs.js miniWave)

struct MoriMiniDepthWave: View {
    let depthIndex: Int
    var totalLevels: Int = 4
    let accent: Color
    var compact: Bool = false

    @Environment(\.moriSettingsReduceMotion) private var still

    private var targetProgress: Double {
        let clampedIdx = max(0, min(max(0, totalLevels - 1), depthIndex))
        return totalLevels <= 1 ? 0.5 : Double(clampedIdx) / Double(totalLevels - 1)
    }

    var body: some View {
        MoriMiniDepthWaveCanvas(
            progress: targetProgress,
            targetProgress: targetProgress,
            accent: accent,
            compact: compact
        )
        .animation(still ? nil : .easeOut(duration: 0.24), value: targetProgress)
        .accessibilityHidden(true)
    }
}

private struct MoriMiniDepthWaveCanvas: View, Animatable {
    var progress: Double
    let targetProgress: Double
    let accent: Color
    let compact: Bool

    var animatableData: Double {
        get { progress }
        set { progress = newValue }
    }

    private static let barCount = 23
    private static let baseHeights: [Double] = (0..<barCount).map {
        2.0 + abs(3.0 * sin(Double($0) * 0.65))
    }

    private var barWidth: CGFloat { compact ? 1.3 : 1.85 }
    private var spacing: CGFloat { compact ? 1.0 : 1.6 }
    private var totalWidth: CGFloat {
        CGFloat(Self.barCount) * barWidth + CGFloat(Self.barCount - 1) * spacing
    }

    var body: some View {
        Canvas(opaque: false, colorMode: .nonLinear, rendersAsynchronously: false) { context, size in
            let w = barWidth
            let step = w + spacing
            let centerBar = 4.0 + progress * 15.0
            let invSigma = 1.0 / 3.3
            let halfHeight = size.height * 0.5
            let settled = abs(progress - targetProgress) < 1e-4

            var path = Path()
            for i in 0..<Self.barCount {
                let d = (Double(i) - centerBar) * invSigma
                let raw = Self.baseHeights[i] + 17.0 * exp(-(d * d))
                let barHeight = CGFloat(settled ? raw.rounded() : raw)
                let rect = CGRect(
                    x: CGFloat(i) * step,
                    y: halfHeight - barHeight * 0.5,
                    width: w,
                    height: barHeight
                )
                let radius = min(1.5, min(w, barHeight) * 0.5)
                path.addRoundedRect(
                    in: rect,
                    cornerSize: CGSize(width: radius, height: radius),
                    style: .continuous
                )
            }
            context.fill(path, with: .color(accent.opacity(0.78)))
        }
        .frame(width: totalWidth, height: 26)
    }
}

// MARK: - Shared Airy Settings Primitives

struct MoriSettingsHeader<Trailing: View>: View {
    let backTitle: String
    var title: String = ""
    let onBack: () -> Void
    @ViewBuilder var trailing: () -> Trailing

    @Environment(\.moriSettingsInset) private var inset
    @Environment(\.moriSettingsNarrow) private var narrow

    init(
        backTitle: String,
        title: String = "",
        onBack: @escaping () -> Void,
        @ViewBuilder trailing: @escaping () -> Trailing = { EmptyView() }
    ) {
        self.backTitle = backTitle
        self.title = title
        self.onBack = onBack
        self.trailing = trailing
    }

    var body: some View {
        ZStack {
            HStack(spacing: 0) {
                Button {
                    ChromaticHaptics.soft()
                    onBack()
                } label: {
                    HStack(spacing: 3) {
                        Image(systemName: "chevron.left")
                            .font(.system(size: narrow ? 15 : 16, weight: .regular))
                            .foregroundStyle(MoriStyle.ink)
                        Text(backTitle)
                            .font(.system(size: narrow ? 13 : 14, weight: .regular))
                            .foregroundStyle(MoriStyle.secondary)
                            .lineLimit(1)
                    }
                    .frame(minHeight: 44)
                    .padding(.trailing, 8)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(backTitle)

                Spacer(minLength: 8)

                trailing()
            }

            if !title.isEmpty {
                Text(title)
                    .font(.system(size: 17, weight: .semibold))
                    .tracking(-0.2)
                    .foregroundStyle(MoriStyle.ink)
                    .lineLimit(1)
                    .padding(.horizontal, 92)
            }
        }
        .frame(height: 52)
        .padding(.leading, max(10, inset - 11))
        .padding(.trailing, max(12, inset - 9))
        .background(MoriStyle.canvas)
    }
}

struct MoriSettingsChapterTitle: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.system(size: 26, weight: .semibold))
            .tracking(-0.65)
            .foregroundStyle(MoriStyle.ink)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, 13)
            .padding(.bottom, 22)
    }
}

struct MoriSettingsGroup<Content: View>: View {
    var title: String? = nil
    var caption: String? = nil
    var topSpacing: CGFloat = 0
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let title, !title.isEmpty {
                Text(title)
                    .font(.system(size: 13, weight: .medium))
                    .tracking(0.1)
                    .foregroundStyle(MoriStyle.quiet)
                    .padding(.bottom, 9)
            }
            content()
            if let caption, !caption.isEmpty {
                Text(caption)
                    .font(.system(size: 12.5))
                    .lineSpacing(4.5)
                    .foregroundStyle(MoriStyle.quiet)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 7)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, topSpacing)
    }
}

struct MoriSettingsNavRow<Accessory: View>: View {
    let title: String
    var subtitle: String? = nil
    var value: String? = nil
    var symbol: String? = nil
    var minHeight: CGFloat = 56
    var showChevron: Bool = true
    var disabled: Bool = false
    let action: () -> Void
    @ViewBuilder var accessory: () -> Accessory

    @Environment(\.moriSettingsNarrow) private var narrow

    init(
        title: String,
        subtitle: String? = nil,
        value: String? = nil,
        symbol: String? = nil,
        minHeight: CGFloat = 56,
        showChevron: Bool = true,
        disabled: Bool = false,
        action: @escaping () -> Void,
        @ViewBuilder accessory: @escaping () -> Accessory = { EmptyView() }
    ) {
        self.title = title
        self.subtitle = subtitle
        self.value = value
        self.symbol = symbol
        self.minHeight = minHeight
        self.showChevron = showChevron
        self.disabled = disabled
        self.action = action
        self.accessory = accessory
    }

    var body: some View {
        Button {
            ChromaticHaptics.soft()
            action()
        } label: {
            HStack(spacing: narrow ? 7 : 10) {
                if let symbol {
                    Image(systemName: symbol)
                        .font(.system(size: 18, weight: .light))
                        .foregroundStyle(MoriStyle.secondary)
                        .frame(width: 24)
                }
                VStack(alignment: .leading, spacing: 3) {
                    Text(title)
                        .font(.system(size: narrow ? 15 : 16, weight: .regular))
                        .foregroundStyle(MoriStyle.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    if let subtitle, !subtitle.isEmpty {
                        Text(subtitle)
                            .font(.system(size: narrow ? 12 : 12.5))
                            .foregroundStyle(MoriStyle.quiet)
                            .lineLimit(2)
                    }
                }
                Spacer(minLength: 8)
                accessory()
                if let value, !value.isEmpty {
                    Text(value)
                        .font(.system(size: narrow ? 13 : 14))
                        .foregroundStyle(MoriStyle.quiet)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                if showChevron {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(MoriStyle.dim)
                }
            }
            .padding(.vertical, 10)
            .frame(minHeight: minHeight, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(MoriSettingsPressStyle())
        .disabled(disabled)
        .opacity(disabled ? 0.54 : 1)
    }
}

struct MoriSettingsToggleRow: View {
    let title: String
    var subtitle: String? = nil
    @Binding var isOn: Bool
    let accent: Color
    var disabled: Bool = false

    @Environment(\.moriSettingsNarrow) private var narrow

    var body: some View {
        HStack(spacing: 14) {
            VStack(alignment: .leading, spacing: 3) {
                Text(title)
                    .font(.system(size: narrow ? 15 : 16, weight: .regular))
                    .foregroundStyle(MoriStyle.ink)
                    .fixedSize(horizontal: false, vertical: true)
                if let subtitle, !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.system(size: narrow ? 12 : 12.5))
                        .lineSpacing(2)
                        .foregroundStyle(MoriStyle.quiet)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 8)
            Toggle(title, isOn: $isOn)
                .labelsHidden()
                .toggleStyle(MoriIOSToggleStyle(accent: accent))
                .accessibilityLabel(title)
                .disabled(disabled)
        }
        .padding(.vertical, 10)
        .frame(minHeight: 56)
        .opacity(disabled ? 0.54 : 1)
    }
}

struct MoriSettingsInfoRow: View {
    let title: String
    var value: String? = nil
    var subtitle: String? = nil
    var monospacedValue: Bool = false

    @Environment(\.moriSettingsNarrow) private var narrow

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(title)
                    .font(.system(size: narrow ? 15 : 16, weight: .regular))
                    .foregroundStyle(MoriStyle.ink)
                if let subtitle, !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.system(size: narrow ? 12 : 12.5))
                        .foregroundStyle(MoriStyle.quiet)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 8)
            if let value, !value.isEmpty {
                Text(value)
                    .font(.system(size: narrow ? 13 : 14, design: monospacedValue ? .monospaced : .default))
                    .foregroundStyle(MoriStyle.quiet)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
        }
        .padding(.vertical, 10)
        .frame(minHeight: 54)
    }
}

struct MoriSettingsActionRow: View {
    let title: String
    var symbol: String? = "plus"
    var accent: Color
    var destructive: Bool = false
    var busy: Bool = false
    var disabled: Bool = false
    let action: () -> Void

    var body: some View {
        Button {
            ChromaticHaptics.soft()
            action()
        } label: {
            HStack(spacing: 8) {
                if busy {
                    ProgressView().controlSize(.small)
                } else if let symbol {
                    Image(systemName: symbol)
                        .font(.system(size: 16, weight: .regular))
                }
                Text(title)
                    .font(.system(size: 15, weight: .regular))
                Spacer()
            }
            .foregroundStyle(destructive ? MoriStyle.danger : accent)
            .frame(minHeight: 48)
            .contentShape(Rectangle())
        }
        .buttonStyle(MoriSettingsPressStyle())
        .disabled(disabled || busy)
        .opacity((disabled || busy) ? 0.5 : 1)
    }
}

struct MoriSettingsField<Content: View>: View {
    let label: String
    var subtitle: String? = nil
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label)
                .font(.system(size: 13))
                .foregroundStyle(MoriStyle.quiet)
            content()
                .font(.system(size: 15))
                .foregroundStyle(MoriStyle.ink)
                .padding(.horizontal, 14)
                .frame(minHeight: 44)
                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            if let subtitle, !subtitle.isEmpty {
                Text(subtitle)
                    .font(.system(size: 12))
                    .foregroundStyle(MoriStyle.quiet)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.vertical, 6)
    }
}

struct MoriSettingsPressStyle: ButtonStyle {
    @Environment(\.moriSettingsReduceMotion) private var still

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed && !still ? 0.985 : 1)
            .opacity(configuration.isPressed ? 0.72 : 1)
            .animation(still ? nil : .easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

// MARK: - Airy Bottom Sheet Chrome & Pickers

struct MoriSettingsSheetHeader: View {
    let title: String
    let doneLabel: String
    let accentText: Color
    let onDone: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            Capsule()
                .fill(MoriStyle.mixed(0.15))
                .frame(width: 35, height: 4)
                .padding(.top, 9)
                .padding(.bottom, 6)
            HStack {
                Text(title)
                    .font(.system(size: 17, weight: .semibold))
                    .tracking(-0.2)
                    .foregroundStyle(MoriStyle.ink)
                Spacer()
                Button {
                    ChromaticHaptics.soft()
                    onDone()
                } label: {
                    Text(doneLabel)
                        .font(.system(size: 15, weight: .medium))
                        .foregroundStyle(accentText)
                        .frame(minWidth: 44, minHeight: 44, alignment: .trailing)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 24)
            .frame(height: 46)
        }
        .background(MoriStyle.canvas)
    }
}

struct MoriPickerOption: Identifiable {
    let id: String
    let title: String
    var subtitle: String? = nil
    var swatch: Color? = nil
    var mood: MoriMark.Mood? = nil
    var mascotStyle: MoriMascotStyle? = nil
}

struct MoriSettingsPickerSheet: View {
    let title: String
    let options: [MoriPickerOption]
    let selectedId: String
    let accent: ChromaticAccent
    let zh: Bool
    var showMarkOnSelectedColor: Bool = false
    let onSelect: (String) -> Void

    @Environment(\.dismiss) private var dismiss
    @AppStorage("mori.appearance") private var appearance = "system"

    private var preferredScheme: ColorScheme? {
        appearance == "dark" ? .dark : appearance == "light" ? .light : nil
    }

    var body: some View {
        VStack(spacing: 0) {
            MoriSettingsSheetHeader(
                title: title,
                doneLabel: zh ? "完成" : "Done",
                accentText: accent.textColor
            ) {
                dismiss()
            }

            ScrollView(.vertical, showsIndicators: false) {
                VStack(spacing: 0) {
                    ForEach(options) { item in
                        let selected = item.id == selectedId
                        Button {
                            ChromaticHaptics.soft()
                            onSelect(item.id)
                            dismiss()
                        } label: {
                            HStack(spacing: 12) {
                                if let mascotStyle = item.mascotStyle {
                                    MoriMark(mood: item.mood ?? .idle, accent: accent.color, orbital: true, styleOverride: mascotStyle)
                                        .frame(width: 54, height: 40)
                                } else if let mood = item.mood {
                                    MoriMark(mood: mood, accent: accent.color, orbital: true)
                                        .frame(width: 51, height: 38)
                                } else if let swatch = item.swatch {
                                    if selected && showMarkOnSelectedColor {
                                        MoriMark(accent: swatch)
                                            .frame(width: 19, height: 19)
                                            .frame(width: 22, height: 22)
                                    } else {
                                        Circle()
                                            .fill(swatch)
                                            .frame(width: 17, height: 17)
                                            .frame(width: 22, height: 22)
                                    }
                                }

                                VStack(alignment: .leading, spacing: 2) {
                                    Text(item.title)
                                        .font(.system(size: 16, weight: selected ? .medium : .regular))
                                        .foregroundStyle(MoriStyle.ink)
                                    if let subtitle = item.subtitle, !subtitle.isEmpty {
                                        Text(subtitle)
                                            .font(.system(size: 12.5))
                                            .foregroundStyle(MoriStyle.quiet)
                                            .fixedSize(horizontal: false, vertical: true)
                                    }
                                }
                                Spacer(minLength: 8)
                                if selected {
                                    Image(systemName: "checkmark")
                                        .font(.system(size: 15, weight: .semibold))
                                        .foregroundStyle(accent.color)
                                }
                            }
                            .padding(.vertical, 10)
                            .frame(minHeight: 56)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(MoriSettingsPressStyle())
                        .accessibilityAddTraits(selected ? .isSelected : [])
                    }
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 22)
            }
        }
        .background(MoriStyle.canvas)
        .foregroundStyle(MoriStyle.ink)
        .scrollIndicators(.hidden)
        .preferredColorScheme(preferredScheme)
    }
}

/// Matches iPhone 05 `settings.png`: grab handle, "思考深度" + "完成", and live interactive `MoriDepthWave`.
struct MoriSettingsDepthSheet: View {
    @ObservedObject var store: CompanionStore
    let slot: String
    let title: String

    @Environment(\.dismiss) private var dismiss
    @AppStorage("mori.appearance") private var appearance = "system"
    @State private var selectedIndex: Int
    @State private var pendingKey: String?
    @State private var saving = false

    init(store: CompanionStore, slot: String, title: String) {
        self.store = store
        self.slot = slot
        self.title = title
        let cap = store.reasoningCapability(forSlot: slot)
        let initialEffort = slot == "worker" ? store.workerReasoningEffort : store.companionReasoningEffort
        _selectedIndex = State(initialValue: MoriEffortCatalog.index(for: initialEffort, in: cap))
    }

    private var zh: Bool { store.language == .zh }
    private var preferredScheme: ColorScheme? {
        appearance == "dark" ? .dark : appearance == "light" ? .light : nil
    }
    private var capability: MoriReasoningCapability {
        store.reasoningCapability(forSlot: slot)
    }
    private var currentBackendEffort: String {
        slot == "worker" ? store.workerReasoningEffort : store.companionReasoningEffort
    }

    var body: some View {
        let cap = capability
        let compactLabels = cap.supported.count >= 5
        let labels = MoriEffortCatalog.labels(for: cap, zh: zh, compact: compactLabels)

        return VStack(spacing: 0) {
            MoriSettingsSheetHeader(
                title: title,
                doneLabel: zh ? "完成" : "Done",
                accentText: store.accent.textColor
            ) {
                dismiss()
            }

            VStack(spacing: 10) {
                if cap.isSupported {
                    MoriDepthWave(
                        labels: labels,
                        accent: store.accent.color,
                        selected: Binding(
                            get: { min(max(0, selectedIndex), max(0, labels.count - 1)) },
                            set: { next in
                                selectedIndex = next
                                commitEffort(MoriEffortCatalog.key(for: next, in: cap))
                            }
                        ),
                        zh: zh,
                        labelColor: store.accent.textColor
                    )
                    .disabled(!store.connectionState.isConnected)
                    .opacity(store.connectionState.isConnected ? 1 : 0.5)

                    if !cap.supportsOff {
                        Text(zh ? "当前模型不支持关闭思考" : "This model always uses thinking")
                            .font(.system(size: 12.5))
                            .foregroundStyle(MoriStyle.quiet)
                    }
                } else {
                    Text(zh ? "当前模型不支持思考深度调节。" : "This model does not support thinking depth.")
                        .font(.system(size: 14))
                        .foregroundStyle(MoriStyle.quiet)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 36)
                }

                if !store.connectionState.isConnected {
                    Text(zh ? "当前离线，连接后端后可修改默认思考深度。" : "Offline. Connect to change default depth.")
                        .font(.system(size: 12.5))
                        .foregroundStyle(MoriStyle.quiet)
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 12)
            .padding(.bottom, 26)
        }
        .background(MoriStyle.canvas)
        .foregroundStyle(MoriStyle.ink)
        .scrollIndicators(.hidden)
        .preferredColorScheme(preferredScheme)
        .onChange(of: currentBackendEffort) { _, next in
            if pendingKey == nil {
                selectedIndex = MoriEffortCatalog.index(for: next, in: capability)
            }
        }
        .onChange(of: capability) { _, nextCap in
            if pendingKey == nil {
                selectedIndex = MoriEffortCatalog.index(for: currentBackendEffort, in: nextCap)
            }
        }
    }

    private func commitEffort(_ effort: String) {
        guard store.connectionState.isConnected else { return }
        pendingKey = effort
        guard !saving else { return }
        saving = true
        Task {
            defer { saving = false }
            while let next = pendingKey {
                await store.setReasoningEffort(next, forSlot: slot)
                if pendingKey == next { pendingKey = nil }
            }
        }
    }
}

// MARK: - Independent Settings Navigation Root

private enum MoriSettingsRoute: Hashable {
    case category(MoriIOSSettingsCategory)
    case profile(MoriProfile)
    case editProfile(MoriProfile)
    case memoryChanges
    case thinkingMotion
    case toolPolicies
}

#if DEBUG
@MainActor
private enum MoriSettingsDebugPreview {
    static var applied = false
}
#endif

struct MoriIOSSettingsRoot<CaptureSection: View>: View {
    @ObservedObject var store: CompanionStore
    let router: MoriIOSRouter
    let sourceTitle: String
    let onClose: () -> Void
    @ViewBuilder let captureSection: () -> CaptureSection

    @State private var path: [MoriSettingsRoute] = []
    @State private var showingHomeDepthSheet = false
    @State private var winkActive = false
    @State private var winkAngle: Double = -7
    @State private var winkLift: CGFloat = 0
    @State private var winkTask: Task<Void, Never>?

    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @AppStorage("mori.reduceMotion") private var appReduce = false
    @AppStorage("mori.appearance") private var appearance = "system"
    @AppStorage("mori.minimal") private var minimal = false
    @AppStorage("mori.fixedMood") private var fixedMoodKey = "idle"
    @AppStorage("mori.followMood") private var followMood = true

    private var zh: Bool { store.language == .zh }
    private var still: Bool { sysReduce || appReduce }
    private var preferredScheme: ColorScheme? {
        appearance == "dark" ? .dark : appearance == "light" ? .light : nil
    }

    init(
        store: CompanionStore,
        router: MoriIOSRouter,
        sourceTitle: String,
        onClose: @escaping () -> Void,
        @ViewBuilder captureSection: @escaping () -> CaptureSection
    ) {
        self.store = store
        self.router = router
        self.sourceTitle = sourceTitle
        self.onClose = onClose
        self.captureSection = captureSection
    }

    var body: some View {
        GeometryReader { geo in
            let isNarrow = geo.size.width <= 350
            let inset: CGFloat = isNarrow ? 17 : 26

            NavigationStack(path: $path) {
                airySettingsHome(narrow: isNarrow, inset: inset)
                    .toolbar(.hidden, for: .navigationBar)
                    .navigationDestination(for: MoriSettingsRoute.self) { route in
                        destinationView(for: route)
                            .toolbar(.hidden, for: .navigationBar)
                            .background(MoriSwipeBackEnabler(enabled: !isEditorRoute(route)))
                    }
            }
            .environment(\.moriSettingsInset, inset)
            .environment(\.moriSettingsNarrow, isNarrow)
        }
        .background(MoriStyle.canvas.ignoresSafeArea())
        .foregroundStyle(MoriStyle.ink)
        .tint(store.accent.color)
        .scrollIndicators(.hidden)
        .preferredColorScheme(preferredScheme)
        .sheet(isPresented: $showingHomeDepthSheet) {
            MoriSettingsDepthSheet(
                store: store,
                slot: "companion",
                title: zh ? "思考深度" : "Thinking depth"
            )
            .presentationDetents([.height(276), .medium])
            .presentationDragIndicator(.hidden)
            .presentationCornerRadius(28)
            .presentationBackground(MoriStyle.canvas)
        }
        .onAppear {
            if let initial = router.settingsInitialCategory {
                path = [.category(initial)]
                router.settingsInitialCategory = nil
            }
            #if DEBUG
            if !MoriSettingsDebugPreview.applied {
                MoriSettingsDebugPreview.applied = true
                let args = ProcessInfo.processInfo.arguments
                if let idx = args.firstIndex(of: "-mori-preview"), idx + 1 < args.count {
                    let route = args[idx + 1]
                    if route == "settingsDepth" {
                        Task { @MainActor in
                            try? await Task.sleep(for: .milliseconds(350))
                            showingHomeDepthSheet = true
                        }
                    } else if route == "toolPolicies" {
                        path = [.category(.privacy), .toolPolicies]
                    }
                }
            }
            #endif
        }
        .onReceive(router.$settingsInitialCategory.dropFirst().compactMap { $0 }) { next in
            path = [.category(next)]
            router.settingsInitialCategory = nil
        }
        .environment(\.moriSettingsReduceMotion, still)
        .onDisappear {
            winkTask?.cancel()
            winkTask = nil
        }
    }

    private func isEditorRoute(_ route: MoriSettingsRoute) -> Bool {
        if case .editProfile = route { return true }
        return false
    }

    private func popOneLevel() {
        if !path.isEmpty {
            path.removeLast()
        } else {
            onClose()
        }
    }

    // MARK: - Airy Settings Home (iPhone 05 Screen 3)

    private func airySettingsHome(narrow: Bool, inset: CGFloat) -> some View {
        let companionCap = store.reasoningCapability(forSlot: "companion")
        let depthIndex = MoriEffortCatalog.index(for: store.companionReasoningEffort, in: companionCap)
        let depthLabel = MoriEffortCatalog.label(for: store.companionReasoningEffort, in: companionCap, zh: zh)
        let resolvedMood = MoriMoodResolver.resolve(
            store: store,
            followMood: followMood,
            fixedMood: fixedMoodKey,
            celebrating: winkActive,
            zh: zh
        ).mood
        let homeMood = winkActive ? MoriMark.Mood.happy : resolvedMood

        return VStack(spacing: 0) {
            MoriSettingsHeader(
                backTitle: sourceTitle.isEmpty ? (zh ? "主对话" : "Chat") : sourceTitle,
                onBack: onClose
            )

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 0) {
                    // Header Row: 30pt semibold "设置" + 87x66 tilted -7° orbital MoriMark
                    HStack(alignment: .center, spacing: 12) {
                        Text(zh ? "设置" : "Settings")
                            .font(.system(size: narrow ? 29 : 30, weight: .semibold))
                            .tracking(-0.8)
                            .foregroundStyle(MoriStyle.ink)
                        Spacer()
                        Button {
                            triggerHeaderWink()
                        } label: {
                            MoriMark(mood: homeMood, accent: store.accent.color, orbital: true)
                                .environment(\.moriSurfaceVisible, path.isEmpty && !showingHomeDepthSheet)
                                .frame(width: 87, height: 66)
                                .rotationEffect(.degrees(winkAngle))
                                .offset(y: winkLift)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .padding(.trailing, -5)
                        .accessibilityLabel(zh ? "和 Alcor 打招呼" : "Say hi to Alcor")
                    }
                    .frame(minHeight: 71)
                    .padding(.top, 1)
                    .padding(.bottom, 15)

                    // Row 1: 模型 (left opens Models settings; right live 23-bar mini wave opens Depth sheet)
                    HStack(spacing: narrow ? 10 : 14) {
                        Button {
                            ChromaticHaptics.soft()
                            path.append(.category(.models))
                        } label: {
                            HStack(spacing: narrow ? 10 : 14) {
                                Image(systemName: MoriIOSSettingsCategory.models.symbol)
                                    .font(.system(size: 19, weight: .light))
                                    .foregroundStyle(MoriStyle.secondary)
                                    .frame(width: 24)
                                    .offset(y: -11)

                                VStack(alignment: .leading, spacing: 4) {
                                    Text(MoriIOSSettingsCategory.models.title(zh))
                                        .font(.system(size: narrow ? 15.5 : 16, weight: .medium))
                                        .foregroundStyle(MoriStyle.ink)
                                    Text(store.primaryModelName)
                                        .font(.system(size: narrow ? 12 : 12.5))
                                        .foregroundStyle(MoriStyle.mixed(0.62))
                                        .lineLimit(1)
                                        .truncationMode(.middle)
                                }
                                Spacer(minLength: 4)
                            }
                            .frame(maxWidth: .infinity, minHeight: 79, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(MoriSettingsPressStyle())

                        if companionCap.isSupported {
                            Button {
                                ChromaticHaptics.soft()
                                showingHomeDepthSheet = true
                            } label: {
                                HStack(spacing: narrow ? 5 : 8) {
                                    MoriMiniDepthWave(
                                        depthIndex: depthIndex,
                                        totalLevels: companionCap.supported.count,
                                        accent: store.accent.color,
                                        compact: narrow
                                    )
                                    Text(depthLabel)
                                        .font(.system(size: 12, weight: .regular))
                                        .foregroundStyle(store.accent.textColor)
                                        .fixedSize()
                                }
                                .frame(minHeight: 44)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(MoriSettingsPressStyle())
                            .accessibilityLabel(zh ? "思考深度：\(depthLabel)" : "Thinking depth: \(depthLabel)")
                        } else {
                            HStack(spacing: 6) {
                                Text(zh ? "无思考档位" : "Not supported")
                                    .font(.system(size: 12, weight: .regular))
                                    .foregroundStyle(MoriStyle.quiet)
                                    .fixedSize()
                                Image(systemName: "chevron.right")
                                    .font(.system(size: 12, weight: .regular))
                                    .foregroundStyle(MoriStyle.dim)
                            }
                        }
                    }
                    .frame(minHeight: 79)

                    // Remaining 6 airy rows in exact iPhone 05 order (whitespace-grouped before 通知)
                    airyHomeRow(.memory, summary: memorySummary, narrow: narrow)
                    airyHomeRow(.appearance, summary: appearanceSummary, narrow: narrow, showSwatch: true)
                    airyHomeRow(.general, summary: zh ? "对话、输入与吉祥物" : "Chat, input & mascot", narrow: narrow)

                    airyHomeRow(.notifications, summary: notificationSummary, narrow: narrow)
                        .padding(.top, 14)
                    airyHomeRow(.devices, summary: deviceSummary, narrow: narrow)
                    airyHomeRow(.privacy, summary: zh ? "访问范围与操作确认" : "Access scope & approvals", narrow: narrow)
                }
                .padding(.horizontal, inset)
                .padding(.bottom, 24)
            }
        }
        .background(MoriStyle.canvas)
    }

    private func airyHomeRow(
        _ category: MoriIOSSettingsCategory,
        summary: String,
        narrow: Bool,
        showSwatch: Bool = false
    ) -> some View {
        Button {
            ChromaticHaptics.soft()
            path.append(.category(category))
        } label: {
            HStack(spacing: narrow ? 10 : 14) {
                Image(systemName: category.symbol)
                    .font(.system(size: 19, weight: .light))
                    .foregroundStyle(MoriStyle.secondary)
                    .frame(width: 24)
                    .offset(y: -11)

                VStack(alignment: .leading, spacing: 4) {
                    Text(category.title(zh))
                        .font(.system(size: narrow ? 15.5 : 16, weight: .medium))
                        .foregroundStyle(MoriStyle.ink)
                    Text(summary)
                        .font(.system(size: narrow ? 12 : 12.5))
                        .foregroundStyle(MoriStyle.mixed(0.62))
                        .lineLimit(1)
                        .truncationMode(.tail)
                }

                Spacer(minLength: 8)

                if showSwatch {
                    Circle()
                        .fill(store.accent.color)
                        .frame(width: 10, height: 10)
                        .padding(.trailing, -3)
                }

                Image(systemName: "chevron.right")
                    .font(.system(size: 12, weight: .regular))
                    .foregroundStyle(MoriStyle.dim)
            }
            .padding(.vertical, 9)
            .frame(minHeight: 79, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(MoriSettingsPressStyle())
    }

    private var memorySummary: String {
        let pendingEvo = store.evolutionProposals.filter { $0.status == "awaiting_approval" }.count
        if pendingEvo > 0 {
            return zh ? "档案与记忆 · \(pendingEvo) 条进化待审批" : "Profiles & memory · \(pendingEvo) awaiting approval"
        }
        return zh ? "档案、长期记忆与自主进化" : "Profiles, memory & self-evolution"
    }

    private var appearanceSummary: String {
        let colorName = zh ? store.accent.displayNameZh : store.accent.displayNameEn
        let cardName = minimal ? (zh ? "简约卡片" : "Minimal cards") : (zh ? "标准卡片" : "Standard cards")
        return "\(colorName) · \(cardName)"
    }

    private var notificationSummary: String {
        guard let bark = store.barkSettings else {
            return store.connectionState.isConnected
                ? (zh ? "提醒、推送与安静时段" : "Push & quiet hours")
                : (zh ? "服务未连接" : "Service offline")
        }
        let start = (bark.quietHoursStart ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let end = (bark.quietHoursEnd ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !start.isEmpty && !end.isEmpty {
            return zh ? "静音时段 \(start) – \(end)" : "Quiet \(start) – \(end)"
        }
        if bark.enabled {
            return zh ? "Bark 推送已启用" : "Bark push enabled"
        }
        return zh ? "提醒、推送与安静时段" : "Push & quiet hours"
    }

    private var deviceSummary: String {
        switch store.connectionState {
        case .connected:
            if store.isLocalBackend {
                return zh ? "已连接 · 本地" : "Connected · Local"
            }
            if let count = store.syncStatus?.connectedDevices.count, count > 1 {
                return zh ? "已连接 · \(count) 台在线" : "Connected · \(count) online"
            }
            return zh ? "已连接" : "Connected"
        case .connecting:
            return zh ? "连接中…" : "Connecting…"
        case .offline:
            return zh ? "已离线" : "Offline"
        }
    }

    private func triggerHeaderWink() {
        ChromaticHaptics.soft()
        winkTask?.cancel()
        winkActive = true
        guard !still else {
            winkTask = Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(900))
                if !Task.isCancelled { winkActive = false }
            }
            return
        }
        winkTask = Task { @MainActor in
            withAnimation(.easeOut(duration: 0.205)) {
                winkAngle = -18
                winkLift = -7
            }
            try? await Task.sleep(for: .milliseconds(205))
            guard !Task.isCancelled else { return }
            withAnimation(.easeInOut(duration: 0.205)) {
                winkAngle = -7
                winkLift = 0
            }
            try? await Task.sleep(for: .milliseconds(945))
            guard !Task.isCancelled else { return }
            winkActive = false
            winkTask = nil
        }
    }

    // MARK: - Destination Router

    @ViewBuilder
    private func destinationView(for route: MoriSettingsRoute) -> some View {
        switch route {
        case .category(let category):
            switch category {
            case .models:
                MoriIOSModelsSettingsView(store: store, onBack: popOneLevel)
            case .memory:
                MoriIOSMemorySettingsView(
                    store: store,
                    onBack: popOneLevel,
                    onOpenProfile: { path.append(.profile($0)) },
                    onOpenChanges: { path.append(.memoryChanges) },
                    onReturnToChat: {
                        router.closeDrawers()
                        router.dismissOverlays()
                        router.closeSettings()
                        router.page = .chat
                    }
                )
            case .appearance:
                MoriIOSAppearanceSettingsView(
                    store: store,
                    onBack: popOneLevel,
                    onOpenThinkingMotion: { path.append(.thinkingMotion) }
                )
            case .general:
                MoriIOSGeneralSettingsView(store: store, onBack: popOneLevel)
            case .notifications:
                MoriIOSNotificationsSettingsView(store: store, onBack: popOneLevel)
            case .devices:
                MoriIOSDeviceSettingsView(
                    store: store,
                    onBack: popOneLevel,
                    captureSection: captureSection
                )
            case .privacy:
                MoriIOSPrivacySettingsView(
                    store: store,
                    onBack: popOneLevel,
                    onOpenToolPolicies: { path.append(.toolPolicies) }
                )
            }
        case .profile(let doc):
            MoriIOSProfileReaderView(
                store: store,
                profile: doc,
                onBack: popOneLevel,
                onEdit: { path.append(.editProfile(doc)) }
            )
        case .editProfile(let doc):
            MoriIOSProfileEditorView(store: store, profile: doc, onBack: popOneLevel)
        case .memoryChanges:
            MoriIOSMemoryChangesSubpage(store: store, onBack: popOneLevel)
        case .thinkingMotion:
            MoriIOSThinkingMotionSubpage(store: store, onBack: popOneLevel)
        case .toolPolicies:
            MoriIOSToolPoliciesSubpage(store: store, onBack: popOneLevel)
        }
    }
}

// MARK: - Category 2 · 人格与记忆

private struct MoriIOSMemorySettingsView: View {
    @ObservedObject var store: CompanionStore
    let onBack: () -> Void
    let onOpenProfile: (MoriProfile) -> Void
    let onOpenChanges: () -> Void
    let onReturnToChat: () -> Void

    @Environment(\.moriSettingsInset) private var inset
    private var zh: Bool { store.language == .zh }

    var body: some View {
        VStack(spacing: 0) {
            MoriSettingsHeader(backTitle: zh ? "设置" : "Settings", onBack: onBack)

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 0) {
                    MoriSettingsChapterTitle(text: MoriIOSSettingsCategory.memory.title(zh))

                    MoriSettingsGroup(title: zh ? "个人档案" : "Profiles") {
                        ForEach(MoriProfile.allCases) { doc in
                            MoriSettingsNavRow(
                                title: doc.title(zh),
                                value: doc.rawValue
                            ) {
                                onOpenProfile(doc)
                            }
                        }
                    }

                    MoriSettingsGroup(title: zh ? "记忆与成长" : "Memory & Growth", topSpacing: 35) {
                        MoriSettingsToggleRow(
                            title: zh ? "自动学习（长期记忆提炼）" : "Auto-learning & memory distillation",
                            subtitle: store.learningOutboxPending > 0
                                ? (zh ? "待整理事件：\(store.learningOutboxPending) 条 · 关闭期间新对话不会加入学习队列" : "\(store.learningOutboxPending) pending · messages while off are not queued")
                                : (zh ? "关闭期间新对话不加入学习队列；已有规则与记忆保持生效" : "Messages while off are never queued; existing memory remains active"),
                            isOn: Binding(
                                get: { store.autoLearningEnabled },
                                set: { next in Task { await store.setAutoLearning(enabled: next) } }
                            ),
                            accent: store.accent.color,
                            disabled: !store.connectionState.isConnected || store.isSavingLearningSettings
                        )

                        MoriSettingsToggleRow(
                            title: zh ? "允许主动关怀" : "Proactive outreach",
                            subtitle: zh ? "允许 Alcor 在合适时机主动发起关怀（预留偏好）" : "Allow Alcor to initiate thoughtful check-ins",
                            isOn: Binding(
                                get: { store.proactiveOutreachEnabled },
                                set: { next in Task { await store.updateModelPreferences(proactiveOutreachEnabled: next) } }
                            ),
                            accent: store.accent.color,
                            disabled: !store.connectionState.isConnected || store.isSavingModelPreferences
                        )

                        if store.proactiveOutreachEnabled {
                            let cap = max(1, min(10, store.proactiveDailyCap))
                            HStack(spacing: 12) {
                                Text(zh ? "每日触达上限" : "Daily outreach limit")
                                    .font(.system(size: 16))
                                    .foregroundStyle(MoriStyle.ink)
                                Spacer()
                                HStack(spacing: 2) {
                                    Button {
                                        ChromaticHaptics.soft()
                                        let next = max(1, cap - 1)
                                        Task { await store.updateModelPreferences(proactiveDailyCap: next) }
                                    } label: {
                                        Image(systemName: "minus")
                                            .font(.system(size: 14, weight: .medium))
                                            .foregroundStyle(cap <= 1 ? MoriStyle.dim : store.accent.textColor)
                                            .frame(width: 44, height: 44)
                                            .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)
                                    .disabled(cap <= 1 || !store.connectionState.isConnected || store.isSavingModelPreferences)

                                    Text(zh ? "\(cap) 次/天" : "\(cap)/day")
                                        .font(.system(size: 14).monospacedDigit())
                                        .foregroundStyle(MoriStyle.secondary)
                                        .frame(minWidth: 52)

                                    Button {
                                        ChromaticHaptics.soft()
                                        let next = min(10, cap + 1)
                                        Task { await store.updateModelPreferences(proactiveDailyCap: next) }
                                    } label: {
                                        Image(systemName: "plus")
                                            .font(.system(size: 14, weight: .medium))
                                            .foregroundStyle(cap >= 10 ? MoriStyle.dim : store.accent.textColor)
                                            .frame(width: 44, height: 44)
                                            .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)
                                    .disabled(cap >= 10 || !store.connectionState.isConnected || store.isSavingModelPreferences)
                                }
                                .padding(.trailing, -10)
                            }
                            .frame(minHeight: 56)
                        }

                        MoriSettingsNavRow(
                            title: zh ? "记忆变化" : "Memory changes",
                            subtitle: zh ? "已纠正的记忆与档案修改记录" : "Corrections and profile revision audit log",
                            value: store.memoryCorrections.isEmpty ? nil : "\(store.memoryCorrections.count)"
                        ) {
                            onOpenChanges()
                        }
                    }

                    MoriSettingsGroup(
                        title: zh ? "自主进化与反思" : "Self-Evolution & Reflection",
                        topSpacing: 35
                    ) {
                        MoriSelfEvolutionSection(store: store, onDiagnoseSent: onReturnToChat)
                            .padding(.top, 2)
                    }
                }
                .padding(.horizontal, inset)
                .padding(.bottom, 32)
            }
        }
        .background(MoriStyle.canvas)
        .task {
            guard store.connectionState.isConnected else { return }
            try? await Task.sleep(for: .milliseconds(280))
            guard !Task.isCancelled, store.connectionState.isConnected else { return }
            await store.refreshLearningSettings()
            guard !Task.isCancelled, store.connectionState.isConnected else { return }
            await store.refreshCognitiveVault()
            guard !Task.isCancelled, store.connectionState.isConnected else { return }
            await store.refreshEvolutionProposals()
            if store.acpRoster == nil, !Task.isCancelled, store.connectionState.isConnected {
                await store.refreshExecutorRoster()
            }
        }
    }
}

// MARK: - Profile Reader, Version History & Conflict-Aware Editor

private struct MoriIOSProfileReaderView: View {
    @ObservedObject var store: CompanionStore
    let profile: MoriProfile
    let onBack: () -> Void
    let onEdit: () -> Void

    @Environment(\.moriSettingsInset) private var inset
    @State private var showingVersions = false
    @State private var versions: [IdentityVersionDTO] = []
    @State private var loadingVersions = false
    @State private var rollbackTarget: IdentityVersionDTO?
    @AppStorage("mori.appearance") private var appearance = "system"

    private var zh: Bool { store.language == .zh }
    private var doc: IdentityDocDTO? { store.identityDocs.first { $0.id == profile.id } }
    private var preferredScheme: ColorScheme? {
        appearance == "dark" ? .dark : appearance == "light" ? .light : nil
    }

    var body: some View {
        VStack(spacing: 0) {
            MoriSettingsHeader(
                backTitle: MoriIOSSettingsCategory.memory.title(zh),
                title: profile.title(zh),
                onBack: onBack
            ) {
                HStack(spacing: 2) {
                    MoriIconButton(
                        symbol: "clock.arrow.circlepath",
                        label: zh ? "历史版本" : "Version history"
                    ) {
                        showingVersions = true
                    }
                    .disabled(!store.connectionState.isConnected)

                    MoriIconButton(
                        symbol: "square.and.pencil",
                        label: zh ? "编辑档案" : "Edit profile"
                    ) {
                        onEdit()
                    }
                    .disabled(doc == nil || !store.connectionState.isConnected)
                }
            }

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 18) {
                    Text(profile.rawValue)
                        .font(.system(size: 12.5, design: .monospaced))
                        .foregroundStyle(MoriStyle.quiet)

                    if let content = doc?.content {
                        RichMarkdownView(content: content, accent: store.accent, isZh: zh)
                            .equatable()
                            .textSelection(.enabled)
                    } else {
                        Text(zh ? "暂时无法读取档案，请检查后端连接。" : "Profile unavailable. Check backend connection.")
                            .font(.system(size: 15))
                            .foregroundStyle(MoriStyle.quiet)
                            .padding(.top, 24)
                    }

                    if doc != nil && store.connectionState.isConnected {
                        MoriSettingsActionRow(
                            title: zh ? "编辑档案" : "Edit profile",
                            symbol: "square.and.pencil",
                            accent: store.accent.textColor
                        ) {
                            onEdit()
                        }
                        .padding(.top, 10)
                    }
                }
                .padding(.horizontal, inset)
                .padding(.top, 14)
                .padding(.bottom, 36)
            }
        }
        .background(MoriStyle.canvas)
        .sheet(isPresented: $showingVersions) {
            VStack(spacing: 0) {
                MoriSettingsSheetHeader(
                    title: zh ? "历史版本 · \(profile.rawValue)" : "Versions · \(profile.rawValue)",
                    doneLabel: zh ? "完成" : "Done",
                    accentText: store.accent.textColor
                ) {
                    showingVersions = false
                }

                ScrollView(.vertical, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 10) {
                        if loadingVersions {
                            ProgressView()
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 32)
                        } else if versions.isEmpty {
                            Text(zh ? "暂无历史版本记录。" : "No version history yet.")
                                .font(.system(size: 14))
                                .foregroundStyle(MoriStyle.quiet)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.vertical, 20)
                        } else {
                            ForEach(versions) { rev in
                                HStack(spacing: 12) {
                                    VStack(alignment: .leading, spacing: 4) {
                                        HStack(spacing: 8) {
                                            Text("v\(rev.version)")
                                                .font(.system(size: 15, weight: .semibold).monospacedDigit())
                                                .foregroundStyle(MoriStyle.ink)
                                            if rev.status == "active" {
                                                Text(zh ? "当前" : "Active")
                                                    .font(.system(size: 11.5, weight: .medium))
                                                    .foregroundStyle(store.accent.textColor)
                                            }
                                        }
                                        if let rationale = rev.rationale, !rationale.isEmpty {
                                            Text(rationale)
                                                .font(.system(size: 12.5))
                                                .foregroundStyle(MoriStyle.secondary)
                                                .lineLimit(2)
                                        }
                                        Text(LocalTimestampFormatter.dialogueHeader(from: rev.createdAt, isZh: zh))
                                            .font(.system(size: 12))
                                            .foregroundStyle(MoriStyle.quiet)
                                    }
                                    Spacer(minLength: 8)
                                    if rev.status != "active" {
                                        Button {
                                            ChromaticHaptics.soft()
                                            rollbackTarget = rev
                                        } label: {
                                            Text(zh ? "回滚" : "Restore")
                                                .font(.system(size: 13.5, weight: .medium))
                                                .foregroundStyle(store.accent.textColor)
                                                .frame(minWidth: 44, minHeight: 44)
                                                .contentShape(Rectangle())
                                        }
                                        .buttonStyle(.plain)
                                        .disabled(store.isSavingIdentityDoc)
                                    }
                                }
                                .padding(.horizontal, 14)
                                .padding(.vertical, 10)
                                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                            }
                        }
                    }
                    .padding(.horizontal, 24)
                    .padding(.bottom, 28)
                }
            }
            .background(MoriStyle.canvas)
            .foregroundStyle(MoriStyle.ink)
            .scrollIndicators(.hidden)
            .preferredColorScheme(preferredScheme)
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.hidden)
            .presentationCornerRadius(28)
            .task {
                await loadVersionsDeferred()
            }
            .alert(
                rollbackTarget.map { zh ? "回滚到版本 v\($0.version)？" : "Roll back to v\($0.version)?" } ?? "",
                isPresented: Binding(get: { rollbackTarget != nil }, set: { if !$0 { rollbackTarget = nil } }),
                presenting: rollbackTarget
            ) { rev in
                Button(zh ? "取消" : "Cancel", role: .cancel) {}
                Button(zh ? "确认回滚" : "Roll back", role: .destructive) {
                    Task {
                        if await store.rollbackIdentityDoc(docKey: profile.id, targetVersion: rev.version) {
                            showingVersions = false
                        }
                    }
                }
            } message: { _ in
                Text(zh ? "当前内容会自动保留在历史版本中。" : "The current text will remain in version history.")
            }
        }
    }

    private func loadVersionsDeferred() async {
        loadingVersions = true
        defer { loadingVersions = false }
        try? await Task.sleep(for: .milliseconds(280))
        guard !Task.isCancelled else { return }
        if let detail = try? await store.api.getIdentityDocDetail(baseURL: store.serverURL, docKey: profile.id),
           !Task.isCancelled {
            versions = (detail.versions ?? []).sorted { $0.version > $1.version }
        }
    }
}

private struct MoriIOSProfileEditorView: View {
    @ObservedObject var store: CompanionStore
    let profile: MoriProfile
    let onBack: () -> Void

    @Environment(\.moriSettingsInset) private var inset
    @AppStorage("mori.fontSize") private var fontSize: Double = Double(MoriStyle.replySize)
    @AppStorage("mori.fontFamily") private var fontFamily: String = "system"
    @AppStorage("mori.appearance") private var appearance = "system"

    @State private var original = ""
    @State private var draft = ""
    @State private var expectedHash: String?
    @State private var saving = false
    @State private var errorMessage: String?
    @State private var confirmDiscard = false
    @State private var conflictPayload: ConflictPayloadDTO?

    private var zh: Bool { store.language == .zh }
    private var dirty: Bool { draft != original }
    private var canSave: Bool {
        dirty && !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !saving && !store.isSavingIdentityDoc
    }
    private var preferredScheme: ColorScheme? {
        appearance == "dark" ? .dark : appearance == "light" ? .light : nil
    }

    var body: some View {
        VStack(spacing: 0) {
            MoriSettingsHeader(
                backTitle: profile.title(zh),
                title: zh ? "编辑档案" : "Edit profile",
                onBack: requestExit
            ) {
                Button {
                    Task { await save(force: false) }
                } label: {
                    HStack(spacing: 6) {
                        if saving { ProgressView().controlSize(.small) }
                        Text(zh ? "保存" : "Save")
                            .font(.system(size: 15, weight: .medium))
                            .foregroundStyle(canSave ? store.accent.textColor : MoriStyle.dim)
                    }
                    .frame(minWidth: 44, minHeight: 44, alignment: .trailing)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!canSave)
            }

            VStack(alignment: .leading, spacing: 10) {
                if let errorMessage {
                    Text(errorMessage)
                        .font(.system(size: 12.5))
                        .foregroundStyle(MoriStyle.danger)
                        .padding(.horizontal, inset)
                }

                TextEditor(text: $draft)
                    .font(MoriStyle.readingFont(size: CGFloat(max(13, min(18, Int(fontSize.rounded())))), family: fontFamily))
                    .lineSpacing(6)
                    .scrollContentBackground(.hidden)
                    .scrollIndicators(.hidden)
                    .foregroundStyle(MoriStyle.ink)
                    .padding(.horizontal, max(12, inset - 5))
                    .padding(.top, 8)
                    .disabled(saving)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(MoriStyle.canvas)
        .onAppear {
            if let doc = store.identityDocs.first(where: { $0.id == profile.id }) {
                original = doc.content
                draft = doc.content
                expectedHash = doc.contentHash
            }
        }
        .alert(zh ? "放弃修改？" : "Discard changes?", isPresented: $confirmDiscard) {
            Button(zh ? "继续编辑" : "Keep editing", role: .cancel) {}
            Button(zh ? "放弃修改" : "Discard", role: .destructive) {
                NativeKeyboard.dismiss()
                onBack()
            }
        } message: {
            Text(zh ? "尚未保存的内容会丢失。" : "Your unsaved edits will be lost.")
        }
        .sheet(isPresented: Binding(get: { conflictPayload != nil }, set: { if !$0 { conflictPayload = nil } })) {
            if let payload = conflictPayload {
                MoriIOSProfileConflictSheet(
                    title: profile.title(zh),
                    diskContent: payload.diskContent ?? "",
                    draftContent: draft,
                    accent: store.accent,
                    zh: zh,
                    onAdoptDisk: {
                        let latest = payload.diskContent ?? ""
                        original = latest
                        draft = latest
                        expectedHash = payload.diskHash
                        conflictPayload = nil
                    },
                    onForceSave: { merged in
                        draft = merged
                        conflictPayload = nil
                        Task { await save(force: true) }
                    }
                )
                .preferredColorScheme(preferredScheme)
                .presentationDragIndicator(.hidden)
                .presentationCornerRadius(28)
                .presentationBackground(MoriStyle.canvas)
            }
        }
    }

    private func requestExit() {
        if dirty {
            confirmDiscard = true
        } else {
            NativeKeyboard.dismiss()
            onBack()
        }
    }

    private func save(force: Bool) async {
        guard force || canSave else { return }
        NativeKeyboard.dismiss()
        saving = true
        errorMessage = nil
        defer { saving = false }
        let outcome = await store.saveIdentityDocChecked(
            docKey: profile.id,
            content: draft,
            expectedHash: expectedHash,
            force: force
        )
        switch outcome {
        case .saved:
            original = draft
            expectedHash = store.identityDocs.first(where: { $0.id == profile.id })?.contentHash
            onBack()
        case .conflict(let payload):
            conflictPayload = payload
        case .failed(let msg):
            errorMessage = msg.isEmpty ? (zh ? "保存失败，草稿已保留。" : "Could not save. Draft preserved.") : msg
        }
    }
}

private struct MoriIOSProfileConflictSheet: View {
    let title: String
    let diskContent: String
    let draftContent: String
    let accent: ChromaticAccent
    let zh: Bool
    let onAdoptDisk: () -> Void
    let onForceSave: (String) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var tab = 0
    @State private var merged = ""

    var body: some View {
        VStack(spacing: 0) {
            MoriSettingsSheetHeader(
                title: zh ? "外部编辑冲突 · \(title)" : "Edit conflict · \(title)",
                doneLabel: zh ? "取消" : "Cancel",
                accentText: MoriStyle.secondary
            ) {
                dismiss()
            }

            VStack(alignment: .leading, spacing: 14) {
                Text(zh ? "文件在你编辑期间已被外部更新，系统已保留双份内容。请选择要保留的版本或手工合并。" : "This document changed externally while you were editing. Choose a version or merge manually.")
                    .font(.system(size: 13))
                    .lineSpacing(4)
                    .foregroundStyle(MoriStyle.secondary)

                MoriTabs(
                    titles: zh ? ["磁盘最新", "你的草稿", "手工合并"] : ["Latest on disk", "Your draft", "Merge"],
                    index: tab,
                    accent: accent.color
                ) { next in
                    if next == 2 && merged.isEmpty {
                        merged = diskContent + "\n\n---\n\n" + draftContent
                    }
                    tab = next
                }

                if tab == 2 {
                    TextEditor(text: $merged)
                        .font(.system(size: 13.5, design: .monospaced))
                        .scrollContentBackground(.hidden)
                        .scrollIndicators(.hidden)
                        .padding(12)
                        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .frame(maxHeight: .infinity)
                } else {
                    ScrollView(.vertical, showsIndicators: false) {
                        Text(verbatim: tab == 0 ? diskContent : draftContent)
                            .font(.system(size: 13.5, design: .monospaced))
                            .foregroundStyle(MoriStyle.ink)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(12)
                    }
                    .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }

                HStack(spacing: 12) {
                    Button {
                        ChromaticHaptics.soft()
                        onAdoptDisk()
                        dismiss()
                    } label: {
                        Text(zh ? "采用磁盘版本" : "Use disk version")
                            .font(.system(size: 14, weight: .medium))
                            .foregroundStyle(MoriStyle.ink)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .background(MoriStyle.surface, in: Capsule())
                    }
                    .buttonStyle(.plain)

                    Button {
                        ChromaticHaptics.soft()
                        onForceSave(tab == 2 ? merged : draftContent)
                        dismiss()
                    } label: {
                        Text(tab == 2 ? (zh ? "保存合并结果" : "Save merged") : (zh ? "覆盖为草稿" : "Save draft"))
                            .font(.system(size: 14, weight: .medium))
                            .foregroundStyle(MoriStyle.canvas)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .background(MoriStyle.ink, in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 24)
        }
        .background(MoriStyle.canvas)
        .foregroundStyle(MoriStyle.ink)
        .scrollIndicators(.hidden)
    }
}

private struct MoriIOSMemoryChangesSubpage: View {
    @ObservedObject var store: CompanionStore
    let onBack: () -> Void

    @Environment(\.moriSettingsInset) private var inset
    @State private var identityEvents: [AuditEventDTO] = []
    @State private var loading = false

    private var zh: Bool { store.language == .zh }

    var body: some View {
        VStack(spacing: 0) {
            MoriSettingsHeader(
                backTitle: MoriIOSSettingsCategory.memory.title(zh),
                title: zh ? "记忆变化" : "Memory changes",
                onBack: onBack
            )

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 0) {
                    if !store.memoryCorrections.isEmpty {
                        MoriSettingsGroup(title: zh ? "记忆纠正与防复生" : "Corrections", topSpacing: 14) {
                            VStack(spacing: 10) {
                                ForEach(store.memoryCorrections) { item in
                                    VStack(alignment: .leading, spacing: 6) {
                                        Text(item.rejectedClaim)
                                            .font(.system(size: 13.5))
                                            .strikethrough()
                                            .foregroundStyle(MoriStyle.quiet)
                                        if let truth = item.correctedTruth, !truth.isEmpty {
                                            Text(truth)
                                                .font(.system(size: 14.5))
                                                .foregroundStyle(MoriStyle.ink)
                                        }
                                        Text(LocalTimestampFormatter.dialogueHeader(from: item.createdAt, isZh: zh))
                                            .font(.system(size: 12))
                                            .foregroundStyle(MoriStyle.quiet)
                                    }
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .padding(14)
                                    .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                                }
                            }
                        }
                    }

                    if !identityEvents.isEmpty {
                        MoriSettingsGroup(
                            title: zh ? "档案与记忆审计记录" : "Revision audit log",
                            topSpacing: store.memoryCorrections.isEmpty ? 14 : 30
                        ) {
                            VStack(spacing: 8) {
                                ForEach(identityEvents) { ev in
                                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                                        Text(eventTitle(ev))
                                            .font(.system(size: 14))
                                            .foregroundStyle(MoriStyle.ink)
                                        Spacer(minLength: 8)
                                        Text(LocalTimestampFormatter.dialogueHeader(from: ev.createdAt, isZh: zh))
                                            .font(.system(size: 12))
                                            .foregroundStyle(MoriStyle.quiet)
                                    }
                                    .padding(.horizontal, 14)
                                    .padding(.vertical, 11)
                                    .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                                }
                            }
                        }
                    }

                    if loading {
                        ProgressView()
                            .frame(maxWidth: .infinity)
                            .padding(.top, 48)
                    } else if store.memoryCorrections.isEmpty && identityEvents.isEmpty {
                        VStack(spacing: 14) {
                            MoriMark(mood: .resting, accent: store.accent.color, orbital: true)
                                .frame(width: 85, height: 64)
                            Text(zh ? "还没有记忆或档案变化记录。" : "No memory or profile changes yet.")
                                .font(.system(size: 14.5))
                                .foregroundStyle(MoriStyle.quiet)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.top, 72)
                    }
                }
                .padding(.horizontal, inset)
                .padding(.bottom, 32)
            }
        }
        .background(MoriStyle.canvas)
        .task {
            guard store.connectionState.isConnected else { return }
            loading = true
            defer { loading = false }
            try? await Task.sleep(for: .milliseconds(280))
            guard !Task.isCancelled, store.connectionState.isConnected else { return }
            if let loaded = try? await store.api.listAuditEvents(baseURL: store.serverURL, limit: 80),
               !Task.isCancelled {
                identityEvents = loaded.filter { $0.eventType.hasPrefix("identity.") || $0.eventType.hasPrefix("memory.") }
            }
        }
    }

    private func eventTitle(_ ev: AuditEventDTO) -> String {
        let doc = ev.payload?["key"]?.stringValue ?? ev.payload?["docKey"]?.stringValue
        let prefix = doc.map { "\($0) · " } ?? ""
        switch ev.eventType {
        case "identity.updated": return prefix + (zh ? "已更新档案" : "Profile updated")
        case "identity.rolled_back": return prefix + (zh ? "已回滚历史版本" : "Rolled back version")
        case "identity.proposal_approved": return prefix + (zh ? "已批准档案修订提案" : "Approved profile proposal")
        case "identity.proposal_rejected": return prefix + (zh ? "已拒绝档案修订提案" : "Rejected profile proposal")
        case "memory.corrected": return zh ? "已纠正记忆" : "Memory corrected"
        case "memory.purged": return zh ? "已隐私清除记忆" : "Memory purged"
        default: return prefix + ev.eventType
        }
    }
}

// MARK: - Category 3 · 外观

private struct MoriIOSAppearanceSettingsView: View {
    @ObservedObject var store: CompanionStore
    let onBack: () -> Void
    let onOpenThinkingMotion: () -> Void

    @Environment(\.moriSettingsInset) private var inset
    @Environment(\.moriSettingsNarrow) private var narrow

    @AppStorage("mori.appearance") private var appearance = "system"
    @AppStorage("mori.minimal") private var minimal = false
    @AppStorage("mori.multi") private var multi = true
    @AppStorage(MoriMascotStyle.storageKey) private var mascotStyleRaw = MoriMascotStyle.classicBean.rawValue
    @AppStorage("mori.fontSize") private var fontSize: Double = Double(MoriStyle.replySize)
    @AppStorage("mori.fontFamily") private var fontFamily: String = "system"
    @AppStorage("mori.reduceMotion") private var appReduceMotion = false

    @State private var activePicker: PickerKind?

    private enum PickerKind: String, Identifiable {
        case scheme, color, cards, tint, mascot, font
        var id: String { rawValue }
    }

    private var zh: Bool { store.language == .zh }
    private var sizeInt: Int { max(13, min(18, Int(fontSize.rounded()))) }

    private var schemeLabel: String {
        switch appearance {
        case "light": return zh ? "浅色" : "Light"
        case "dark": return zh ? "深色" : "Dark"
        default: return zh ? "跟随系统" : "System"
        }
    }

    private var fontLabel: String {
        fontFamily == "pingfang" ? (zh ? "苹方" : "PingFang SC") : (zh ? "系统字体" : "System")
    }

    var body: some View {
        VStack(spacing: 0) {
            MoriSettingsHeader(backTitle: zh ? "设置" : "Settings", onBack: onBack)

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 0) {
                    MoriSettingsChapterTitle(text: MoriIOSSettingsCategory.appearance.title(zh))

                    MoriSettingsGroup {
                        MoriSettingsNavRow(
                            title: zh ? "外观模式" : "Appearance",
                            value: schemeLabel,
                            minHeight: 52
                        ) { activePicker = .scheme }

                        MoriSettingsNavRow(
                            title: zh ? "主题色" : "Theme color",
                            value: zh ? store.accent.displayNameZh : store.accent.displayNameEn,
                            minHeight: 52
                        ) { activePicker = .color } accessory: {
                            Circle()
                                .fill(store.accent.color)
                                .frame(width: 12, height: 12)
                        }

                        MoriSettingsNavRow(
                            title: zh ? "卡片样式" : "Card style",
                            value: minimal ? (zh ? "简约" : "Minimal") : (zh ? "标准" : "Standard"),
                            minHeight: 52
                        ) { activePicker = .cards }

                        MoriSettingsNavRow(
                            title: zh ? "细节用色" : "Detail tint",
                            value: multi ? (zh ? "多色" : "Multicolor") : (zh ? "单色" : "Monochrome"),
                            minHeight: 52
                        ) { activePicker = .tint }

                        MoriSettingsNavRow(
                            title: zh ? "吉祥物" : "Mascot",
                            value: MoriMascotStyle.resolve(mascotStyleRaw).displayName(zh: zh),
                            minHeight: 52
                        ) { activePicker = .mascot } accessory: {
                            MoriMark(accent: store.accent.color)
                                .environment(\.moriSurfaceVisible, activePicker == nil)
                                .frame(width: 18, height: 18)
                        }
                    }

                    MoriSettingsGroup(title: zh ? "文字" : "Typography", topSpacing: 25) {
                        HStack(alignment: .center, spacing: narrow ? 5 : 13) {
                            Text(zh ? "傍晚六点，面包店把灯打开了。" : "At six in the evening, the bakery turned on its lights.")
                                .font(MoriStyle.readingFont(size: CGFloat(sizeInt), family: fontFamily))
                                .lineSpacing(CGFloat(sizeInt) * 0.42)
                                .foregroundStyle(MoriStyle.ink)
                                .frame(maxWidth: .infinity, alignment: .leading)

                            HStack(spacing: 0) {
                                Button {
                                    ChromaticHaptics.soft()
                                    fontSize = Double(max(13, sizeInt - 1))
                                } label: {
                                    Image(systemName: "minus")
                                        .font(.system(size: 14, weight: .medium))
                                        .foregroundStyle(sizeInt <= 13 ? MoriStyle.dim : store.accent.textColor)
                                        .frame(width: 44, height: 44)
                                        .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .disabled(sizeInt <= 13)
                                .accessibilityLabel(zh ? "缩小字号" : "Smaller text")

                                Text("\(sizeInt)")
                                    .font(.system(size: 14).monospacedDigit())
                                    .foregroundStyle(MoriStyle.ink)
                                    .frame(minWidth: 20)

                                Button {
                                    ChromaticHaptics.soft()
                                    fontSize = Double(min(18, sizeInt + 1))
                                } label: {
                                    Image(systemName: "plus")
                                        .font(.system(size: 14, weight: .medium))
                                        .foregroundStyle(sizeInt >= 18 ? MoriStyle.dim : store.accent.textColor)
                                        .frame(width: 44, height: 44)
                                        .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .disabled(sizeInt >= 18)
                                .accessibilityLabel(zh ? "放大字号" : "Larger text")
                            }
                            .padding(.trailing, -10)
                        }
                        .frame(minHeight: 60)

                        MoriSettingsNavRow(
                            title: zh ? "阅读字体" : "Reading font",
                            value: fontLabel,
                            minHeight: 52
                        ) { activePicker = .font }
                    }

                    MoriSettingsGroup(title: zh ? "动效" : "Motion", topSpacing: 25) {
                        MoriSettingsToggleRow(
                            title: zh ? "减弱动态效果" : "Reduce motion",
                            isOn: $appReduceMotion,
                            accent: store.accent.color
                        )

                        MoriSettingsNavRow(
                            title: zh ? "思考动效" : "Thinking motion",
                            value: zh ? "随机播放" : "Shuffle",
                            minHeight: 52
                        ) {
                            onOpenThinkingMotion()
                        }
                    }

                    MoriSettingsGroup(topSpacing: 28) {
                        MoriSettingsActionRow(
                            title: zh ? "恢复默认外观" : "Reset appearance",
                            symbol: "arrow.counterclockwise",
                            accent: store.accent.textColor
                        ) {
                            appearance = "system"
                            store.accent = .iris
                            minimal = false
                            multi = true
                            mascotStyleRaw = MoriMascotStyle.classicBean.rawValue
                            fontSize = Double(MoriStyle.replySize)
                            fontFamily = "system"
                            appReduceMotion = false
                        }
                    }
                }
                .padding(.horizontal, inset)
                .padding(.bottom, 32)
            }
        }
        .background(MoriStyle.canvas)
        .sheet(item: $activePicker) { kind in
            pickerSheet(for: kind)
                .presentationDetents([detent(for: kind)])
                .presentationDragIndicator(.hidden)
                .presentationCornerRadius(28)
                .presentationBackground(MoriStyle.canvas)
        }
    }

    private func detent(for kind: PickerKind) -> PresentationDetent {
        switch kind {
        case .color: return .height(455)
        case .mascot: return .height(255)
        case .scheme: return .height(275)
        case .cards, .tint, .font: return .height(225)
        }
    }

    @ViewBuilder
    private func pickerSheet(for kind: PickerKind) -> some View {
        switch kind {
        case .scheme:
            MoriSettingsPickerSheet(
                title: zh ? "外观模式" : "Appearance",
                options: [
                    MoriPickerOption(id: "system", title: zh ? "跟随系统" : "System"),
                    MoriPickerOption(id: "light", title: zh ? "浅色" : "Light"),
                    MoriPickerOption(id: "dark", title: zh ? "深色" : "Dark"),
                ],
                selectedId: appearance,
                accent: store.accent,
                zh: zh
            ) { appearance = $0 }

        case .color:
            MoriSettingsPickerSheet(
                title: zh ? "主题色" : "Theme color",
                options: ChromaticAccent.allCases.map { color in
                    MoriPickerOption(
                        id: color.rawValue,
                        title: zh ? color.displayNameZh : color.displayNameEn,
                        swatch: color.color
                    )
                },
                selectedId: store.accent.rawValue,
                accent: store.accent,
                zh: zh,
                showMarkOnSelectedColor: true
            ) { raw in
                if let next = ChromaticAccent(rawValue: raw) {
                    store.accent = next
                }
            }

        case .cards:
            MoriSettingsPickerSheet(
                title: zh ? "卡片样式" : "Card style",
                options: [
                    MoriPickerOption(id: "minimal", title: zh ? "简约" : "Minimal", subtitle: zh ? "去掉大底面，保留轻量图标与文字" : "Light inline rows without heavy containers"),
                    MoriPickerOption(id: "standard", title: zh ? "标准" : "Standard", subtitle: zh ? "浅中性底面与纸页缩略预览" : "Soft neutral surfaces and layered previews"),
                ],
                selectedId: minimal ? "minimal" : "standard",
                accent: store.accent,
                zh: zh
            ) { minimal = ($0 == "minimal") }

        case .tint:
            MoriSettingsPickerSheet(
                title: zh ? "细节用色" : "Detail tint",
                options: [
                    MoriPickerOption(id: "mono", title: zh ? "单色" : "Monochrome", subtitle: zh ? "仅使用当前主题色" : "Use current theme color only"),
                    MoriPickerOption(id: "multi", title: zh ? "多色" : "Multicolor", subtitle: zh ? "思考粒子与星轨点缀多色过渡" : "Multicolor highlights on particles and orbits"),
                ],
                selectedId: multi ? "multi" : "mono",
                accent: store.accent,
                zh: zh
            ) { multi = ($0 == "multi") }

        case .mascot:
            MoriSettingsPickerSheet(
                title: zh ? "吉祥物" : "Mascot",
                options: MoriMascotStyle.allCases.map { style in
                    MoriPickerOption(
                        id: style.rawValue,
                        title: style.displayName(zh: zh),
                        subtitle: style.subtitle(zh: zh),
                        mascotStyle: style
                    )
                },
                selectedId: MoriMascotStyle.resolve(mascotStyleRaw).rawValue,
                accent: store.accent,
                zh: zh
            ) { mascotStyleRaw = $0 }

        case .font:
            MoriSettingsPickerSheet(
                title: zh ? "阅读字体" : "Reading font",
                options: [
                    MoriPickerOption(id: "system", title: zh ? "系统字体" : "System"),
                    MoriPickerOption(id: "pingfang", title: zh ? "苹方" : "PingFang SC"),
                ],
                selectedId: fontFamily,
                accent: store.accent,
                zh: zh
            ) { fontFamily = $0 }
        }
    }
}

private struct MoriIOSThinkingMotionSubpage: View {
    @ObservedObject var store: CompanionStore
    let onBack: () -> Void

    @Environment(\.moriSettingsInset) private var inset
    @State private var selectedStyle: Int = 0

    private var zh: Bool { store.language == .zh }
    private var styleNames: [String] { zh ? ["流动", "生长", "共振"] : ["Flow", "Growth", "Resonance"] }
    private var styleDescriptions: [String] {
        zh
            ? ["高光与粒子从图标轻缓传入字形。", "笔画处错落绽放小花，随后安静收回。", "图标与字形依次柔和起伏，不改变行高。"]
            : ["Highlights and ink particles drift from the icon through the letters.", "Tiny blossoms bloom from letter strokes and fold calmly back.", "Icon and glyphs resonate in sequence without shifting line height."]
    }

    var body: some View {
        VStack(spacing: 0) {
            MoriSettingsHeader(
                backTitle: MoriIOSSettingsCategory.appearance.title(zh),
                title: zh ? "思考动效" : "Thinking motion",
                onBack: onBack
            )

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 20) {
                    ZStack {
                        RoundedRectangle(cornerRadius: 18, style: .continuous)
                            .fill(MoriStyle.surface)
                        MoriThinking(style: selectedStyle, accent: store.accent.color, file: nil)
                            .id(selectedStyle)
                    }
                    .frame(height: 124)
                    .contentShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                    .onTapGesture {
                        ChromaticHaptics.soft()
                        selectedStyle = (selectedStyle + 1) % 3
                    }

                    HStack(spacing: 10) {
                        ForEach(0..<3, id: \.self) { idx in
                            let active = selectedStyle == idx
                            Button {
                                ChromaticHaptics.soft()
                                selectedStyle = idx
                            } label: {
                                Text(styleNames[idx])
                                    .font(.system(size: 14.5, weight: active ? .semibold : .regular))
                                    .foregroundStyle(active ? store.accent.textColor : MoriStyle.secondary)
                                    .frame(maxWidth: .infinity, minHeight: 44)
                                    .background(
                                        Capsule().fill(active ? store.accent.soft : MoriStyle.surface)
                                    )
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(active ? .isSelected : [])
                        }
                    }

                    Text(styleDescriptions[selectedStyle])
                        .font(.system(size: 13.5))
                        .lineSpacing(4)
                        .foregroundStyle(MoriStyle.secondary)

                    Text(zh ? "每轮对话随机出现一种效果，不连续重复；开启「减弱动态效果」时保持静止清晰。" : "One style is picked at random per turn without repeating consecutively. Stays calm when Reduce Motion is enabled.")
                        .font(.system(size: 12.5))
                        .lineSpacing(4.5)
                        .foregroundStyle(MoriStyle.quiet)
                }
                .padding(.horizontal, inset)
                .padding(.top, 18)
                .padding(.bottom, 32)
            }
        }
        .background(MoriStyle.canvas)
    }
}

// MARK: - Category 4 · 通用

private struct MoriIOSGeneralSettingsView: View {
    @ObservedObject var store: CompanionStore
    let onBack: () -> Void

    @Environment(\.moriSettingsInset) private var inset

    @AppStorage("mori.showTimestamps") private var showTimestamps = true
    @AppStorage("mori.sendMode") private var sendMode = "enterSend"
    @AppStorage("mori.fixedMood") private var fixedMood = "idle"
    @AppStorage("mori.followMood") private var followMood = true

    @State private var activePicker: PickerKind?

    private enum PickerKind: String, Identifiable {
        case language, sendMode, mood
        var id: String { rawValue }
    }

    private var zh: Bool { store.language == .zh }
    private var currentMoodOption: MoriMascotMoodCatalog.Option {
        MoriMascotMoodCatalog.option(for: fixedMood)
    }

    var body: some View {
        VStack(spacing: 0) {
            MoriSettingsHeader(backTitle: zh ? "设置" : "Settings", onBack: onBack)

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 0) {
                    MoriSettingsChapterTitle(text: MoriIOSSettingsCategory.general.title(zh))

                    MoriSettingsGroup(
                        title: zh ? "对话" : "Conversation",
                        caption: zh ? "使用屏幕键盘时，也可以点发送按钮。" : "You can also tap the send button on the on-screen keyboard."
                    ) {
                        MoriSettingsNavRow(
                            title: zh ? "语言" : "Language",
                            value: store.language == .zh ? "中文" : "English"
                        ) { activePicker = .language }

                        MoriSettingsToggleRow(
                            title: zh ? "显示对话时间" : "Show timestamps",
                            isOn: $showTimestamps,
                            accent: store.accent.color
                        )

                        MoriSettingsNavRow(
                            title: zh ? "发送方式" : "Return key",
                            value: sendMode == "enterNewline"
                                ? (zh ? "回车换行" : "Return inserts newline")
                                : (zh ? "回车发送" : "Return sends")
                        ) { activePicker = .sendMode }
                    }

                    MoriSettingsGroup(title: zh ? "吉祥物" : "Mascot", topSpacing: 35) {
                        HStack {
                            Spacer()
                            MoriMark(mood: currentMoodOption.mood, accent: store.accent.color, orbital: true)
                                .environment(\.moriSurfaceVisible, activePicker == nil)
                                .frame(width: 121, height: 90)
                            Spacer()
                        }
                        .frame(height: 126)

                        MoriSettingsNavRow(
                            title: zh ? "吉祥物状态" : "Mascot mood",
                            value: currentMoodOption.title(zh)
                        ) { activePicker = .mood }

                        MoriSettingsToggleRow(
                            title: zh ? "跟随任务切换状态" : "Follow task status",
                            subtitle: zh ? "任务结束后恢复你选择的状态" : "Returns to your chosen mood after tasks finish",
                            isOn: $followMood,
                            accent: store.accent.color
                        )
                    }

                    MoriSettingsGroup(title: zh ? "运行控制" : "Runtime control", topSpacing: 35) {
                        MoriSettingsToggleRow(
                            title: zh ? "全局暂停后台任务" : "Pause all background tasks",
                            subtitle: zh ? "开启后立即暂停运行中的 Worker 并阻止新任务启动" : "Pauses active workers and blocks new tasks from starting",
                            isOn: Binding(
                                get: { store.backgroundPaused },
                                set: { _ in Task { await store.toggleBackgroundPause() } }
                            ),
                            accent: store.accent.color,
                            disabled: !store.connectionState.isConnected || store.isUpdatingSystemState
                        )

                        if store.restorePaused {
                            VStack(alignment: .leading, spacing: 10) {
                                Text(store.restorePausedReason ?? (zh ? "数据恢复后，后台任务已默认暂停等待你核实。" : "Background tasks are paused after restore until verified."))
                                    .font(.system(size: 13))
                                    .lineSpacing(3.5)
                                    .foregroundStyle(MoriStyle.secondary)

                                Button {
                                    ChromaticHaptics.soft()
                                    Task { await store.clearRestorePause() }
                                } label: {
                                    Text(zh ? "解除恢复暂停" : "Resume background tasks")
                                        .font(.system(size: 14, weight: .medium))
                                        .foregroundStyle(store.accent.textColor)
                                        .frame(minHeight: 36)
                                }
                                .buttonStyle(.plain)
                                .disabled(store.isUpdatingSystemState)
                            }
                            .padding(14)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                            .padding(.top, 6)
                        }
                    }
                }
                .padding(.horizontal, inset)
                .padding(.bottom, 32)
            }
        }
        .background(MoriStyle.canvas)
        .sheet(item: $activePicker) { kind in
            pickerSheet(for: kind)
                .presentationDetents([kind == .mood ? .height(460) : .height(225)])
                .presentationDragIndicator(.hidden)
                .presentationCornerRadius(28)
                .presentationBackground(MoriStyle.canvas)
        }
    }

    @ViewBuilder
    private func pickerSheet(for kind: PickerKind) -> some View {
        switch kind {
        case .language:
            MoriSettingsPickerSheet(
                title: zh ? "语言" : "Language",
                options: [
                    MoriPickerOption(id: "zh", title: "中文"),
                    MoriPickerOption(id: "en", title: "English"),
                ],
                selectedId: store.language.rawValue,
                accent: store.accent,
                zh: zh
            ) { raw in
                if let next = AppLanguage(rawValue: raw) {
                    store.language = next
                }
            }

        case .sendMode:
            MoriSettingsPickerSheet(
                title: zh ? "发送方式" : "Return key",
                options: [
                    MoriPickerOption(id: "enterSend", title: zh ? "回车发送" : "Return sends"),
                    MoriPickerOption(id: "enterNewline", title: zh ? "回车换行" : "Return inserts newline"),
                ],
                selectedId: sendMode,
                accent: store.accent,
                zh: zh
            ) { sendMode = $0 }

        case .mood:
            MoriSettingsPickerSheet(
                title: zh ? "吉祥物状态" : "Mascot mood",
                options: MoriMascotMoodCatalog.all.map { opt in
                    MoriPickerOption(id: opt.key, title: opt.title(zh), mood: opt.mood)
                },
                selectedId: fixedMood,
                accent: store.accent,
                zh: zh
            ) { fixedMood = $0 }
        }
    }
}

// MARK: - Category 5 · 通知 (Real Bark Backend Settings)

private struct MoriIOSNotificationsSettingsView: View {
    @ObservedObject var store: CompanionStore
    let onBack: () -> Void

    @Environment(\.moriSettingsInset) private var inset
    @State private var draft: BarkSettingsDTO?
    @State private var deviceKeyDraft = ""
    @State private var clearKey = false
    @State private var quietEnabled = false
    @State private var feedback: String?
    @State private var feedbackIsError = false
    @State private var testingLocal = false
    @State private var loading = false

    private var zh: Bool { store.language == .zh }
    private var busy: Bool { store.isSavingNotifications || store.isTestingBark || testingLocal }

    var body: some View {
        VStack(spacing: 0) {
            MoriSettingsHeader(backTitle: zh ? "设置" : "Settings", onBack: onBack)

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 0) {
                    MoriSettingsChapterTitle(text: MoriIOSSettingsCategory.notifications.title(zh))

                    if let draft {
                        barkContent(draft)
                    } else if loading {
                        ProgressView()
                            .frame(maxWidth: .infinity)
                            .padding(.top, 48)
                    } else {
                        MoriSettingsGroup(
                            caption: zh ? "连接后端服务后，可配置 Bark 移动端推送、事件分类与安静时段。" : "Connect to the backend to configure Bark push alerts and quiet hours."
                        ) {
                            MoriSettingsInfoRow(
                                title: zh ? "Bark 推送配置" : "Bark push settings",
                                value: zh ? "暂不可用" : "Unavailable"
                            )
                            MoriSettingsActionRow(
                                title: zh ? "重新获取配置" : "Reload settings",
                                symbol: "arrow.clockwise",
                                accent: store.accent.textColor
                            ) {
                                Task { await reloadBark() }
                            }
                        }
                    }
                }
                .padding(.horizontal, inset)
                .padding(.bottom, 36)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .background(MoriStyle.canvas)
        .onAppear { syncDraftFromStore() }
        .task(id: store.serverURL) {
            guard draft == nil, store.barkSettings == nil, store.connectionState.isConnected else { return }
            try? await Task.sleep(for: .milliseconds(280))
            guard !Task.isCancelled, draft == nil, store.connectionState.isConnected else { return }
            await reloadBark()
        }
        .onChange(of: store.barkSettings) { _, _ in
            if draft == nil { syncDraftFromStore() }
        }
        .onChange(of: store.serverURL) { _, _ in
            draft = nil
            deviceKeyDraft = ""
            clearKey = false
            feedback = nil
            syncDraftFromStore()
        }
    }

    @ViewBuilder
    private func barkContent(_ current: BarkSettingsDTO) -> some View {
        let hasUnsavedEndpoint = !deviceKeyDraft.isEmpty || current.serverUrl != store.barkSettings?.serverUrl || clearKey
        let canSendTest = current.deviceKeyPresent && !hasUnsavedEndpoint && !busy && store.connectionState.isConnected

        MoriSettingsGroup(title: zh ? "Bark 移动端推送" : "Bark mobile push") {
            MoriSettingsToggleRow(
                title: zh ? "启用 Bark 推送" : "Enable Bark push",
                subtitle: zh ? "通过官方或自建 Bark 服务器推送到本机" : "Deliver alerts to iPhone via Bark server",
                isOn: binding(\.enabled, fallback: current.enabled),
                accent: store.accent.color,
                disabled: busy
            )

            MoriSettingsField(label: zh ? "服务器地址" : "Server URL") {
                TextField("https://api.day.app", text: binding(\.serverUrl, fallback: current.serverUrl))
                    .textFieldStyle(.plain)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
            }

            MoriSettingsField(label: zh ? "通知分组" : "Group") {
                TextField("Alcor", text: binding(\.group, fallback: current.group))
                    .textFieldStyle(.plain)
                    .autocorrectionDisabled()
            }

            MoriSettingsField(
                label: zh ? "设备密钥 (Device Key)" : "Device key",
                subtitle: deviceKeySubtitle(current)
            ) {
                HStack(spacing: 8) {
                    SecureField(
                        current.deviceKeyPresent && !clearKey
                            ? (current.deviceKeyMasked ?? "••••••••")
                            : (zh ? "输入设备密钥（存入钥匙串）" : "Enter device key (stored in Keychain)"),
                        text: $deviceKeyDraft
                    )
                    .textFieldStyle(.plain)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .disabled(clearKey)

                    if current.deviceKeyPresent && !clearKey && current.deviceKeySource != "env" {
                        Button(zh ? "清除" : "Clear") {
                            ChromaticHaptics.soft()
                            deviceKeyDraft = ""
                            clearKey = true
                        }
                        .font(.system(size: 13))
                        .foregroundStyle(MoriStyle.quiet)
                        .buttonStyle(.plain)
                    } else if clearKey {
                        Button(zh ? "撤销" : "Undo") {
                            ChromaticHaptics.soft()
                            clearKey = false
                        }
                        .font(.system(size: 13))
                        .foregroundStyle(store.accent.textColor)
                        .buttonStyle(.plain)
                    }
                }
            }
        }

        MoriSettingsGroup(title: zh ? "提醒我" : "Notify me", topSpacing: 32) {
            MoriSettingsToggleRow(
                title: zh ? "任务完成" : "Task completed",
                isOn: binding(\.notifyOnWorkCompleted, fallback: current.notifyOnWorkCompleted),
                accent: store.accent.color,
                disabled: busy
            )
            MoriSettingsToggleRow(
                title: zh ? "任务暂停或异常" : "Task paused or failed",
                isOn: binding(\.notifyOnWorkPaused, fallback: current.notifyOnWorkPaused),
                accent: store.accent.color,
                disabled: busy
            )
            MoriSettingsToggleRow(
                title: zh ? "待审批与确认" : "Approval required",
                isOn: binding(\.notifyOnApprovalRequired, fallback: current.notifyOnApprovalRequired),
                accent: store.accent.color,
                disabled: busy
            )
            MoriSettingsToggleRow(
                title: zh ? "需要澄清回复" : "Clarification needed",
                isOn: binding(\.notifyOnClarification, fallback: current.notifyOnClarification),
                accent: store.accent.color,
                disabled: busy
            )
        }

        MoriSettingsGroup(
            title: zh ? "安静时段" : "Quiet hours",
            caption: zh ? "支持跨午夜时段（如 22:00 – 08:00）；到点提醒不受安静时段影响，并内置发送冷却防打扰。" : "Cross-midnight ranges supported (e.g. 22:00 – 08:00). Scheduled to-the-minute reminders always come through; server cooldown prevents alert bursts.",
            topSpacing: 32
        ) {
            MoriSettingsToggleRow(
                title: zh ? "定时静音" : "Scheduled mute",
                subtitle: zh ? "到点提醒除外" : "Except scheduled reminders",
                isOn: Binding(
                    get: { quietEnabled },
                    set: { next in
                        quietEnabled = next
                        if next {
                            if (draft?.quietHoursStart ?? "").isEmpty { draft?.quietHoursStart = "22:00" }
                            if (draft?.quietHoursEnd ?? "").isEmpty { draft?.quietHoursEnd = "08:00" }
                        } else {
                            draft?.quietHoursStart = ""
                            draft?.quietHoursEnd = ""
                        }
                    }
                ),
                accent: store.accent.color,
                disabled: busy
            )

            if quietEnabled {
                quietTimeRow(
                    title: zh ? "开始时间" : "From",
                    hhmm: Binding(
                        get: { draft?.quietHoursStart ?? "22:00" },
                        set: { draft?.quietHoursStart = $0 }
                    )
                )
                quietTimeRow(
                    title: zh ? "结束时间" : "Until",
                    hhmm: Binding(
                        get: { draft?.quietHoursEnd ?? "08:00" },
                        set: { draft?.quietHoursEnd = $0 }
                    )
                )
            }
        }

        VStack(alignment: .leading, spacing: 12) {
            if let feedback {
                Text(feedback)
                    .font(.system(size: 13))
                    .foregroundStyle(feedbackIsError ? MoriStyle.danger : store.accent.textColor)
            } else if hasUnsavedEndpoint {
                Text(zh ? "修改服务器地址或设备密钥后，请先保存再发送测试推送。" : "Save URL or key changes before sending a test push.")
                    .font(.system(size: 12.5))
                    .foregroundStyle(MoriStyle.quiet)
            }

            HStack(spacing: 12) {
                Button {
                    NativeKeyboard.dismiss()
                    feedback = nil
                    feedbackIsError = false
                    Task {
                        guard var payload = draft else { return }
                        if !quietEnabled {
                            payload.quietHoursStart = ""
                            payload.quietHoursEnd = ""
                        }
                        if await store.saveBarkSettings(payload, deviceKey: deviceKeyDraft, clearDeviceKey: clearKey) {
                            draft = store.barkSettings ?? payload
                            deviceKeyDraft = ""
                            clearKey = false
                            syncQuietState()
                            feedback = zh ? "已保存推送设置" : "Settings saved"
                            feedbackIsError = false
                        } else {
                            feedback = store.toastMessage ?? (zh ? "保存失败，请重试。" : "Failed to save settings.")
                            feedbackIsError = true
                        }
                    }
                } label: {
                    HStack(spacing: 6) {
                        if store.isSavingNotifications {
                            ProgressView().controlSize(.small).tint(MoriStyle.canvas)
                        }
                        Text(zh ? "保存设置" : "Save")
                            .font(.system(size: 15, weight: .medium))
                    }
                    .foregroundStyle(MoriStyle.canvas)
                    .frame(maxWidth: .infinity, minHeight: 46)
                    .background(MoriStyle.ink, in: Capsule())
                }
                .buttonStyle(MoriSettingsPressStyle())
                .disabled(busy || !store.connectionState.isConnected)
                .opacity((busy || !store.connectionState.isConnected) ? 0.5 : 1)

                Button {
                    NativeKeyboard.dismiss()
                    feedback = nil
                    feedbackIsError = false
                    Task {
                        guard !busy else { return }
                        testingLocal = true
                        defer { testingLocal = false }
                        do {
                            let res = try await store.api.sendTestNotification(baseURL: store.serverURL)
                            if res.ok {
                                feedback = zh ? "测试推送已发送" : "Test push sent"
                                feedbackIsError = false
                            } else {
                                feedback = zh ? "测试推送未成功，请检查配置。" : "Test push failed. Check settings."
                                feedbackIsError = true
                            }
                        } catch {
                            feedback = error.localizedDescription
                            feedbackIsError = true
                        }
                    }
                } label: {
                    HStack(spacing: 6) {
                        if store.isTestingBark || testingLocal { ProgressView().controlSize(.small) }
                        Text(zh ? "发送测试推送" : "Send test")
                            .font(.system(size: 15, weight: .medium))
                    }
                    .foregroundStyle(canSendTest ? MoriStyle.ink : MoriStyle.dim)
                    .frame(maxWidth: .infinity, minHeight: 46)
                    .background(MoriStyle.surface, in: Capsule())
                }
                .buttonStyle(MoriSettingsPressStyle())
                .disabled(!canSendTest)
            }
        }
        .padding(.top, 26)
    }

    private func quietTimeRow(title: String, hhmm: Binding<String>) -> some View {
        HStack {
            Text(title)
                .font(.system(size: 16))
                .foregroundStyle(MoriStyle.ink)
            Spacer()
            DatePicker(
                title,
                selection: Binding(
                    get: { Self.parseHHMM(hhmm.wrappedValue) },
                    set: { hhmm.wrappedValue = Self.formatHHMM($0) }
                ),
                displayedComponents: .hourAndMinute
            )
            .labelsHidden()
            .tint(store.accent.color)
        }
        .frame(minHeight: 54)
    }

    private func deviceKeySubtitle(_ current: BarkSettingsDTO) -> String {
        if clearKey {
            return zh ? "保存后将清除已保存密钥" : "Saved key will be cleared on save"
        }
        if current.deviceKeyPresent {
            let source = current.deviceKeySource == "keychain" ? "Keychain" : current.deviceKeySource
            let masked = current.deviceKeyMasked ?? "••••"
            return zh ? "已安全保存（\(source) · \(masked)），留空保持不变" : "Saved (\(source) · \(masked)). Leave blank to keep."
        }
        return zh ? "密钥保存在钥匙串中，不写入明文配置" : "Stored in Keychain, never written as plaintext"
    }

    private func binding<T>(_ keyPath: WritableKeyPath<BarkSettingsDTO, T>, fallback: T) -> Binding<T> {
        Binding(
            get: { draft?[keyPath: keyPath] ?? fallback },
            set: { draft?[keyPath: keyPath] = $0 }
        )
    }

    private func syncDraftFromStore() {
        if let existing = store.barkSettings {
            draft = existing
            syncQuietState()
        }
    }

    private func syncQuietState() {
        let start = (draft?.quietHoursStart ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let end = (draft?.quietHoursEnd ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        quietEnabled = !start.isEmpty && !end.isEmpty
    }

    private func reloadBark() async {
        loading = true
        defer { loading = false }
        if let fetched = try? await store.api.getNotificationSettings(baseURL: store.serverURL) {
            store.barkSettings = fetched
            draft = fetched
            syncQuietState()
        }
    }

    private static func parseHHMM(_ raw: String) -> Date {
        let parts = raw.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: ":")
        let hour = parts.count == 2 ? (Int(parts[0]) ?? 22) : 22
        let minute = parts.count == 2 ? (Int(parts[1]) ?? 0) : 0
        var comps = Calendar.current.dateComponents([.year, .month, .day], from: Date())
        comps.hour = max(0, min(23, hour))
        comps.minute = max(0, min(59, minute))
        return Calendar.current.date(from: comps) ?? Date()
    }

    private static func formatHHMM(_ date: Date) -> String {
        let comps = Calendar.current.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", comps.hour ?? 0, comps.minute ?? 0)
    }
}

// MARK: - Category 7 · 隐私与权限 (Airy iPhone 05 Layout + Clean Tool Policy Catalog)

private enum MoriToolPolicyCatalog {
    static let excludedFromMatrix: Set<String> = ["browser_read", "browser_act"]

    static let localGroupOrder = [
        "workspace_read", "workspace_write",
        "calendar_list_events", "calendar_create_event", "reminder_agent_inbox",
    ]

    static let webMemoryGroupOrder = [
        "web_search", "web_fetch",
        "memory_search", "memory_write",
        "identity_write", "rule_write", "rule_revoke",
    ]

    static let systemGroupOrder = [
        "work_session", "work_request_clarification",
        "conversation_history", "runtime_audit_inspect", "spill_read",
    ]

    static let knownGroupNames: Set<String> = Set(
        localGroupOrder + webMemoryGroupOrder + systemGroupOrder
    )

    static func title(for name: String, zh: Bool) -> String {
        switch name {
        case "browser_read": return zh ? "网页读取" : "Read web pages"
        case "browser_act": return zh ? "网页操作" : "Interact with pages"
        case "workspace_read": return zh ? "读取工作区文件" : "Read workspace files"
        case "workspace_write": return zh ? "修改工作区文件" : "Write workspace files"
        case "calendar_list_events": return zh ? "查看本机日历" : "Read calendar"
        case "calendar_create_event": return zh ? "创建日历日程" : "Create calendar events"
        case "reminder_agent_inbox": return zh ? "管理提醒事项" : "Manage reminders"
        case "web_search": return zh ? "联网搜索" : "Web search"
        case "web_fetch": return zh ? "抓取网页正文" : "Fetch web pages"
        case "memory_search": return zh ? "检索长期记忆" : "Search memory"
        case "memory_write": return zh ? "写入长期记忆" : "Write memory"
        case "identity_write": return zh ? "修订人格档案" : "Update profiles"
        case "rule_write": return zh ? "记录协作规则" : "Save rules"
        case "rule_revoke": return zh ? "撤回协作规则" : "Revoke rules"
        case "work_session": return zh ? "管理后台任务" : "Background tasks"
        case "work_request_clarification": return zh ? "任务发起澄清" : "Ask clarification"
        case "conversation_history": return zh ? "查阅历史对话" : "Search chat history"
        case "runtime_audit_inspect": return zh ? "查看运行日志" : "Inspect runtime log"
        case "spill_read": return zh ? "读取长结果分段" : "Read long output"
        default:
            let friendly = ToolDisplayHelper.friendlyTitle(for: name)
            if friendly == name {
                return name.replacingOccurrences(of: "_", with: " ").capitalized
            }
            return friendly
        }
    }

    static func summary(for name: String, zh: Bool) -> String {
        switch name {
        case "browser_read": return zh ? "查看网页正文与截图" : "View page text and snapshots"
        case "browser_act": return zh ? "点击与填写网页内容" : "Click and fill page elements"
        case "workspace_read": return zh ? "浏览与读取工作区文档" : "Browse and read workspace docs"
        case "workspace_write": return zh ? "新建或修改工作区文件" : "Create or edit workspace files"
        case "calendar_list_events": return zh ? "查看近期日历安排" : "View upcoming schedule"
        case "calendar_create_event": return zh ? "在日历中添加新日程" : "Add new calendar events"
        case "reminder_agent_inbox": return zh ? "增删专属提醒收件箱" : "Manage Alcor reminder inbox"
        case "web_search": return zh ? "检索公开网页信息" : "Search public web pages"
        case "web_fetch": return zh ? "提取指定链接正文" : "Fetch public webpage text"
        case "memory_search": return zh ? "查阅已保存的记忆" : "Look up saved memories"
        case "memory_write": return zh ? "沉淀新的个人记忆" : "Save new long-term memories"
        case "identity_write": return zh ? "提议修改档案并待确认" : "Propose profile updates"
        case "rule_write": return zh ? "新增偏好或协作约定" : "Add preferences or rules"
        case "rule_revoke": return zh ? "停用已失效的规则" : "Disable outdated rules"
        case "work_session": return zh ? "启动或暂停后台事务" : "Start or pause background work"
        case "work_request_clarification": return zh ? "遇到模糊点时询问你" : "Pause and ask when unclear"
        case "conversation_history": return zh ? "回溯过往对话记录" : "Recall past messages"
        case "runtime_audit_inspect": return zh ? "检查调度与审计状态" : "Inspect runtime diagnostics"
        case "spill_read": return zh ? "分段查看超长输出" : "Read paginated tool output"
        default: return zh ? "控制该工具的调用权限" : "Control tool permission"
        }
    }

    static func modeLabel(_ mode: String, zh: Bool) -> String {
        switch mode {
        case "auto_allow": return zh ? "自动允许" : "Auto"
        case "scoped": return zh ? "范围授权" : "Scoped"
        case "single_approval": return zh ? "每次询问" : "Ask"
        case "deny": return zh ? "已禁用" : "Off"
        default: return mode
        }
    }

    static func modeOptions(allowScoped: Bool, zh: Bool) -> [MoriPickerOption] {
        var list = [
            MoriPickerOption(
                id: "auto_allow",
                title: zh ? "自动允许" : "Auto allow",
                subtitle: zh ? "无需逐次确认" : "Run without prompting"
            ),
            MoriPickerOption(
                id: "single_approval",
                title: zh ? "每次询问" : "Ask every time",
                subtitle: zh ? "调用前向你确认" : "Ask before each call"
            ),
            MoriPickerOption(
                id: "deny",
                title: zh ? "已禁用" : "Deny",
                subtitle: zh ? "不允许模型调用" : "Block tool calls"
            ),
        ]
        if allowScoped {
            list.insert(
                MoriPickerOption(
                    id: "scoped",
                    title: zh ? "范围授权" : "Scoped",
                    subtitle: zh ? "限定范围内自动执行" : "Auto-allow within scope"
                ),
                at: 1
            )
        }
        return list
    }

    static func matrixTools(from all: [ToolDescriptorSummaryDTO]) -> [ToolDescriptorSummaryDTO] {
        all.filter { !excludedFromMatrix.contains($0.name) }
    }

    static func matrixToolCount(from all: [ToolDescriptorSummaryDTO]) -> Int {
        all.reduce(0) { $0 + (excludedFromMatrix.contains($1.name) ? 0 : 1) }
    }
}

private struct MoriIOSPrivacySettingsView: View {
    @ObservedObject var store: CompanionStore
    let onBack: () -> Void
    let onOpenToolPolicies: () -> Void

    @Environment(\.moriSettingsInset) private var inset
    @State private var editingTool: ToolDescriptorSummaryDTO?

    private var zh: Bool { store.language == .zh }
    private var matrixCount: Int { MoriToolPolicyCatalog.matrixToolCount(from: store.allToolPolicies) }

    var body: some View {
        VStack(spacing: 0) {
            MoriSettingsHeader(backTitle: zh ? "设置" : "Settings", onBack: onBack)

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 0) {
                    MoriSettingsChapterTitle(text: MoriIOSSettingsCategory.privacy.title(zh))

                    // Group 0: Permission Policy v2 (Trust Mode & Remembered Rules)
                    MoriSettingsGroup(
                        title: zh ? "授权默契模式" : "Permission Trust Mode",
                        caption: zh ? "控制日常操作自动放行程度；删除、支付、登录与密钥路径始终需要你确认。" : "Controls automatic approvals; delete, payment, login, and secrets always ask."
                    ) {
                        let currentProfile = store.permissionPolicy?.profile ?? "balanced"
                        HStack(spacing: 8) {
                            ForEach([
                                ("strict", zh ? "谨慎" : "Strict"),
                                ("balanced", zh ? "平衡" : "Balanced"),
                                ("autonomous", zh ? "自主" : "Autonomous")
                            ], id: \.0) { item in
                                let selected = currentProfile == item.0
                                Button {
                                    Task { await store.updatePermissionProfile(item.0) }
                                } label: {
                                    Text(item.1)
                                        .font(.system(size: 13.5, weight: selected ? .semibold : .regular))
                                        .foregroundStyle(selected ? MoriStyle.canvas : MoriStyle.ink)
                                        .frame(maxWidth: .infinity)
                                        .frame(height: 36)
                                        .background(selected ? store.accent.color : MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                }
                                .buttonStyle(.plain)
                                .disabled(store.isUpdatingPermissionProfile || !store.connectionState.isConnected)
                            }
                        }
                        .padding(.vertical, 8)

                        let rules = store.permissionPolicy?.rules ?? []
                        if !rules.isEmpty {
                            VStack(alignment: .leading, spacing: 8) {
                                Text(zh ? "已记住的规则（\(rules.count)）" : "Remembered rules (\(rules.count))")
                                    .font(.system(size: 12.5, weight: .medium))
                                    .foregroundStyle(MoriStyle.quiet)
                                ForEach(rules) { rule in
                                    let busy = store.busyPermissionRuleIds.contains(rule.id)
                                    HStack(spacing: 8) {
                                        Text(rule.decision == "deny" ? (zh ? "拒绝" : "Deny") : (rule.decision == "allow" ? (zh ? "允许" : "Allow") : (zh ? "询问" : "Ask")))
                                            .font(.system(size: 11, weight: .semibold))
                                            .foregroundStyle(rule.decision == "deny" ? MoriStyle.danger : store.accent.textColor)
                                        Text(rule.pattern)
                                            .font(.system(size: 12.5, design: .monospaced))
                                            .foregroundStyle(MoriStyle.ink)
                                            .lineLimit(1)
                                            .truncationMode(.middle)
                                        Spacer(minLength: 4)
                                        if busy {
                                            ProgressView().controlSize(.mini)
                                        } else {
                                            Button(zh ? "撤销" : "Revoke") {
                                                Task { await store.deletePermissionRule(id: rule.id) }
                                            }
                                            .buttonStyle(.plain)
                                            .font(.system(size: 12.5, weight: .medium))
                                            .foregroundStyle(MoriStyle.danger)
                                        }
                                    }
                                    .padding(.vertical, 4)
                                }
                            }
                            .padding(.top, 4)
                        }
                    }

                    // Group 1: 浏览器控制
                    MoriSettingsGroup(
                        title: zh ? "浏览器控制" : "Browser control",
                        caption: zh ? "登录、验证码与支付始终由你在浏览器中完成。" : "Sign-in, CAPTCHA, and payments are always handled by you in the browser.",
                        topSpacing: 34
                    ) {
                        HStack(spacing: 10) {
                            let available = store.browserStatus?.available == true
                            let adapterName = store.browserStatus?.adapter == "ego_lite"
                                ? "Ego Lite"
                                : (store.browserStatus?.adapter ?? "Ego Lite")
                            VStack(alignment: .leading, spacing: 3) {
                                Text(adapterName)
                                    .font(.system(size: 16))
                                    .foregroundStyle(MoriStyle.ink)
                                Text(browserStatusSubtitle)
                                    .font(.system(size: 12.5))
                                    .foregroundStyle(MoriStyle.quiet)
                                    .lineLimit(1)
                            }
                            Spacer(minLength: 8)
                            Circle()
                                .fill(available ? store.accent.color : MoriStyle.quiet)
                                .frame(width: 7, height: 7)
                            MoriIconButton(
                                symbol: "arrow.clockwise",
                                label: zh ? "刷新浏览器状态" : "Refresh browser status"
                            ) {
                                Task { await store.refreshBrowserSettings() }
                            }
                        }
                        .frame(minHeight: 56)

                        browserPolicyRow(
                            title: zh ? "网页读取" : "Read web pages",
                            tool: store.browserReadPolicy
                        )

                        browserPolicyRow(
                            title: zh ? "网页操作" : "Interact with pages",
                            tool: store.browserActPolicy
                        )
                    }

                    // Group 2: 工具与访问权限 (Single airy entry pushing dedicated subpage)
                    MoriSettingsGroup(title: zh ? "工具与访问权限" : "Tools & Access", topSpacing: 34) {
                        MoriSettingsNavRow(
                            title: zh ? "工具访问权限" : "Tool permissions",
                            subtitle: zh ? "工作区、日历、提醒与联网" : "Workspace, calendar, reminders & web",
                            value: toolMatrixBadge
                        ) {
                            onOpenToolPolicies()
                        }
                    }

                    // Group 3: 操作确认与旁聊
                    MoriSettingsGroup(title: zh ? "操作确认与旁聊" : "Confirmations & Side chats", topSpacing: 34) {
                        MoriSettingsInfoRow(
                            title: zh ? "重要操作" : "Sensitive actions",
                            value: zh ? "始终询问" : "Always ask",
                            subtitle: zh ? "发送消息、删除或覆盖文件前确认" : "Confirms before sending, deleting, or overwriting"
                        )
                        MoriSettingsInfoRow(
                            title: zh ? "旁聊带回" : "Side-chat takeaway",
                            value: zh ? "手动确认" : "Manual only",
                            subtitle: zh ? "仅带回你选中的内容" : "Only brings back what you select"
                        )
                    }
                }
                .padding(.horizontal, inset)
                .padding(.bottom, 36)
            }
        }
        .background(MoriStyle.canvas)
        .disabled(store.isUpdatingBrowserPolicy)
        .task {
            guard store.connectionState.isConnected else { return }
            try? await Task.sleep(for: .milliseconds(280))
            guard !Task.isCancelled, store.connectionState.isConnected else { return }
            await store.refreshBrowserSettings()
        }
        .sheet(item: $editingTool) { tool in
            let currentMode = tool.enabled ? tool.effectiveMode : "deny"
            let allowScoped = tool.defaultPermission == "scoped" || currentMode == "scoped"
            MoriSettingsPickerSheet(
                title: MoriToolPolicyCatalog.title(for: tool.name, zh: zh),
                options: MoriToolPolicyCatalog.modeOptions(allowScoped: allowScoped, zh: zh),
                selectedId: currentMode,
                accent: store.accent,
                zh: zh
            ) { mode in
                guard mode != currentMode else { return }
                Task { await store.updateToolPolicy(toolName: tool.name, mode: mode) }
            }
            .presentationDetents([.height(allowScoped ? 350 : 290)])
            .presentationDragIndicator(.hidden)
            .presentationCornerRadius(28)
            .presentationBackground(MoriStyle.canvas)
        }
    }

    private var toolMatrixBadge: String {
        if !store.connectionState.isConnected {
            return zh ? "离线" : "Offline"
        }
        return matrixCount > 0 ? (zh ? "\(matrixCount) 项" : "\(matrixCount)") : (zh ? "加载中" : "Loading")
    }

    private var browserStatusSubtitle: String {
        guard let st = store.browserStatus else {
            return store.connectionState.isConnected
                ? (zh ? "正在检测" : "Checking")
                : (zh ? "服务未连接" : "Offline")
        }
        if st.available {
            return st.version.map { (zh ? "已就绪 · " : "Ready · ") + $0 } ?? (zh ? "已就绪" : "Ready")
        }
        return zh ? "未就绪" : "Not ready"
    }

    @ViewBuilder
    private func browserPolicyRow(title: String, tool: ToolDescriptorSummaryDTO?) -> some View {
        if let tool {
            let mode = tool.enabled ? tool.effectiveMode : "deny"
            MoriSettingsNavRow(
                title: title,
                value: MoriToolPolicyCatalog.modeLabel(mode, zh: zh),
                disabled: !store.connectionState.isConnected || store.isUpdatingBrowserPolicy
            ) {
                editingTool = tool
            }
        } else {
            MoriSettingsInfoRow(
                title: title,
                value: zh ? "不可用" : "Unavailable"
            )
        }
    }
}

private struct MoriIOSToolPoliciesSubpage: View {
    @ObservedObject var store: CompanionStore
    let onBack: () -> Void

    @Environment(\.moriSettingsInset) private var inset
    @State private var editingTool: ToolDescriptorSummaryDTO?

    private struct ToolGroupSection: Identifiable {
        let id: String
        let title: String
        let tools: [ToolDescriptorSummaryDTO]
    }

    private var zh: Bool { store.language == .zh }

    private var groupedTools: [ToolGroupSection] {
        let available = MoriToolPolicyCatalog.matrixTools(from: store.allToolPolicies)
        guard !available.isEmpty else { return [] }
        let byName = Dictionary(uniqueKeysWithValues: available.map { ($0.name, $0) })

        let local = MoriToolPolicyCatalog.localGroupOrder.compactMap { byName[$0] }
        let webMem = MoriToolPolicyCatalog.webMemoryGroupOrder.compactMap { byName[$0] }
        let sys = MoriToolPolicyCatalog.systemGroupOrder.compactMap { byName[$0] }
        let others = available
            .filter { !MoriToolPolicyCatalog.knownGroupNames.contains($0.name) }
            .sorted { $0.name < $1.name }
        let systemGroup = others.isEmpty ? sys : (sys + others)

        var groups: [ToolGroupSection] = []
        groups.reserveCapacity(3)
        if !local.isEmpty {
            groups.append(ToolGroupSection(id: "local", title: zh ? "文件与日程" : "Files & Schedule", tools: local))
        }
        if !webMem.isEmpty {
            groups.append(ToolGroupSection(id: "webMem", title: zh ? "联网与记忆" : "Web & Memory", tools: webMem))
        }
        if !systemGroup.isEmpty {
            groups.append(ToolGroupSection(id: "system", title: zh ? "任务与系统" : "Tasks & System", tools: systemGroup))
        }
        return groups
    }

    var body: some View {
        let groups = groupedTools
        let firstGroupId = groups.first?.id

        VStack(spacing: 0) {
            MoriSettingsHeader(
                backTitle: MoriIOSSettingsCategory.privacy.title(zh),
                title: zh ? "工具访问权限" : "Tool permissions",
                onBack: onBack
            )

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 0) {
                    if groups.isEmpty {
                        MoriSettingsGroup(topSpacing: 14) {
                            MoriSettingsInfoRow(
                                title: zh ? "工具策略" : "Tool policies",
                                value: store.connectionState.isConnected
                                    ? (zh ? "加载中…" : "Loading…")
                                    : (zh ? "离线不可用" : "Unavailable offline")
                            )
                        }
                    } else {
                        ForEach(groups) { group in
                            MoriSettingsGroup(title: group.title, topSpacing: group.id == firstGroupId ? 14 : 32) {
                                ForEach(group.tools) { tool in
                                    let mode = tool.enabled ? tool.effectiveMode : "deny"
                                    MoriSettingsNavRow(
                                        title: MoriToolPolicyCatalog.title(for: tool.name, zh: zh),
                                        subtitle: MoriToolPolicyCatalog.summary(for: tool.name, zh: zh),
                                        value: MoriToolPolicyCatalog.modeLabel(mode, zh: zh),
                                        disabled: !store.connectionState.isConnected || store.isUpdatingBrowserPolicy
                                    ) {
                                        editingTool = tool
                                    }
                                }
                            }
                        }
                    }
                }
                .padding(.horizontal, inset)
                .padding(.bottom, 36)
            }
        }
        .background(MoriStyle.canvas)
        .disabled(store.isUpdatingBrowserPolicy)
        .task {
            guard store.connectionState.isConnected && store.allToolPolicies.isEmpty else { return }
            try? await Task.sleep(for: .milliseconds(280))
            guard !Task.isCancelled, store.connectionState.isConnected, store.allToolPolicies.isEmpty else { return }
            await store.refreshBrowserSettings()
        }
        .sheet(item: $editingTool) { tool in
            let currentMode = tool.enabled ? tool.effectiveMode : "deny"
            let allowScoped = tool.defaultPermission == "scoped" || currentMode == "scoped"
            MoriSettingsPickerSheet(
                title: MoriToolPolicyCatalog.title(for: tool.name, zh: zh),
                options: MoriToolPolicyCatalog.modeOptions(allowScoped: allowScoped, zh: zh),
                selectedId: currentMode,
                accent: store.accent,
                zh: zh
            ) { mode in
                guard mode != currentMode else { return }
                Task { await store.updateToolPolicy(toolName: tool.name, mode: mode) }
            }
            .presentationDetents([.height(allowScoped ? 350 : 290)])
            .presentationDragIndicator(.hidden)
            .presentationCornerRadius(28)
            .presentationBackground(MoriStyle.canvas)
        }
    }
}
#endif

import SwiftUI
#if os(iOS)
import UIKit
#endif

// MARK: - Accent preferences

public enum ChromaticAccent: String, CaseIterable, Identifiable, Sendable {
    #if os(macOS)
    case iris = "smoked-iris", sky = "cobalt", jade, coral = "terracotta", berry, graphite
    public var id: String { rawValue }
    private var swatch: (zh: String, en: String, deco: UInt32, lightText: UInt32, dark: UInt32) {
        switch self {
        case .iris: return ("鸢尾紫", "Iris", 0x785CEF, 0x6547CF, 0xB9AAFA)
        case .sky: return ("晴空蓝", "Sky", 0x377CE8, 0x2254AD, 0x97BBF3)
        case .jade: return ("松石绿", "Jade", 0x199570, 0x14674E, 0x87C8B5)
        case .coral: return ("珊瑚橙", "Coral", 0xED6941, 0xAA371B, 0xF6B19C)
        case .berry: return ("莓果粉", "Berry", 0xD95184, 0xAD305E, 0xEBA4BF)
        case .graphite: return ("石墨灰", "Graphite", 0x616371, 0x474A57, 0xADAEB5)
        }
    }
    public var displayNameZh: String { swatch.zh }
    public var displayNameEn: String { swatch.en }
    public var hex: UInt32 { swatch.deco }
    public var color: Color { MoriStyle.adaptive(swatch.deco, swatch.dark) }
    public var textColor: Color { MoriStyle.adaptive(swatch.lightText, swatch.dark) }
    public var sparkColors: [Color] { [color, MoriStyle.adaptive(0x5AA9F5, 0x97BBF3), MoriStyle.adaptive(0xE872A8, 0xEBA4BF)] }
    static var saved: Self {
        let key = UserDefaults.standard.string(forKey: "pa.beta.accent") ?? ""
        if key == "misty-indigo" { return .sky }
        if key == "espresso" { return .graphite }
        return Self(rawValue: key) ?? .iris
    }
    #else
    static var saved: Self { UserDefaults.standard.string(forKey: "pa.beta.accent").flatMap(Self.init(rawValue:)) ?? .terracotta }
    case mistyIndigo = "misty-indigo"
    case cobalt = "cobalt"
    case smokedIris = "smoked-iris"
    case terracotta = "terracotta"
    case espresso = "espresso"
    case graphite = "graphite"

    public var id: String { rawValue }

    public var displayNameZh: String {
        switch self {
        case .mistyIndigo: return "晴雾靛蓝"
        case .cobalt: return "画廊暮蓝"
        case .smokedIris: return "烟熏灰紫"
        case .terracotta: return "温润赤陶"
        case .espresso: return "沉静褐墨"
        case .graphite: return "冷调石墨"
        }
    }

    public var hex: UInt32 {
        switch self {
        case .mistyIndigo: return 0x3B5482
        case .cobalt: return 0x284A99
        case .smokedIris: return 0x594B7A
        case .terracotta: return 0xA85540
        case .espresso: return 0x473C35
        case .graphite: return 0x333B48
        }
    }

    public var color: Color { Color(hex: hex) }
    public var textColor: Color { color }
    public var displayNameEn: String { rawValue }
    public var sparkColors: [Color] { [color, color, color] }
    #endif
    public var soft: Color { color.opacity(0.10) }
    public var halo: Color { color.opacity(0.075) }
    public var bubbleShadow: Color { color.opacity(0.22) }
}

// MARK: - Palette Tokens (Snow-White Gallery + Neutral Precision)

public enum ChromaticPalette {
    #if os(macOS)
    public static let bgDialogue = MoriStyle.canvas
    public static let bgCanvas = MoriStyle.canvas
    public static let bgPorcelain = MoriStyle.canvas
    public static let bgWhite = MoriStyle.canvas
    public static let bgWell = MoriStyle.adaptive(0xF5F5F6, 0x2B2B31)
    public static let bgWellHover = MoriStyle.adaptive(0xEDEDF0, 0x34343A)
    public static let bgHover = MoriStyle.surface
    public static let bgDiff = bgWell
    public static let fgPrimary = MoriStyle.ink
    public static let fgSecondary = MoriStyle.secondary
    public static let fgMuted = MoriStyle.quiet
    public static let fgOnAccent = MoriStyle.canvas
    public static let hairline = MoriStyle.line
    public static let hairlineStrong = MoriStyle.ink.opacity(0.13)
    public static let diffDelBg = Color.red.opacity(0.10)
    public static let diffDelFg = MoriStyle.adaptive(0x9C2B38, 0xFF9CA6)
    public static let diffAddBg = Color.blue.opacity(0.10)
    public static let diffAddFg = MoriStyle.adaptive(0x26468F, 0x9BB9FF)
    #else
    public static let bgDialogue = Color.white
    public static let bgCanvas = Color(hex: 0xFAFAFA)
    public static let bgPorcelain = Color(hex: 0xFCFCFD)
    public static let bgWhite = Color.white
    public static let bgWell = Color(hex: 0xF3F3F5)
    public static let bgWellHover = Color(hex: 0xEAEAEF)
    public static let bgHover = Color(hex: 0xF6F6F8)
    public static let bgDiff = Color(hex: 0xFAFBFC)

    public static let fgPrimary = Color(hex: 0x16181D)
    public static let fgSecondary = Color(hex: 0x555B68)
    public static let fgMuted = Color(hex: 0x9096A4)
    public static let fgOnAccent = Color(hex: 0xFBFCFD)

    public static let hairline = Color(hex: 0x16181D).opacity(0.065)
    public static let hairlineStrong = Color(hex: 0x16181D).opacity(0.13)

    public static let diffDelBg = Color(hex: 0xC4444E).opacity(0.085)
    public static let diffDelFg = Color(hex: 0x9C2B38)
    public static let diffAddBg = Color(hex: 0x34569E).opacity(0.09)
    public static let diffAddFg = Color(hex: 0x26468F)

    #endif
    public static let radiusCard: CGFloat = 20
    public static let radiusInner: CGFloat = 13
    public static let radiusHub: CGFloat = 26
    public static let desktopColumnMax: CGFloat = 500
}

public extension Color {
    init(hex: UInt32, alpha: Double = 1.0) {
        let r = Double((hex >> 16) & 0xFF) / 255.0
        let g = Double((hex >> 8) & 0xFF) / 255.0
        let b = Double(hex & 0xFF) / 255.0
        self.init(.sRGB, red: r, green: g, blue: b, opacity: alpha)
    }
}

// MARK: - Multi-Layer Porcelain Light Elevation Modifiers

public struct PorcelainElevationModifier: ViewModifier {
    public enum Level { case tactile, card, floating }
    let level: Level
    let radius: CGFloat
    let accent: ChromaticAccent
    let fill: Color

    public func body(content: Content) -> some View {
        content
            .background(
                RoundedRectangle(cornerRadius: radius, style: .continuous)
                    .fill(fill)
            )
            .overlay(
                RoundedRectangle(cornerRadius: radius, style: .continuous)
                    .strokeBorder(Color(hex: 0x141822).opacity(level == .floating ? 0.065 : 0.055), lineWidth: 1)
            )
            .shadow(
                color: Color(hex: 0x141822).opacity(level == .floating ? 0.07 : 0.04),
                radius: level == .floating ? 12 : (level == .card ? 4 : 2),
                x: 0,
                y: level == .floating ? 8 : (level == .card ? 2 : 1)
            )
            .shadow(
                color: accent.color.opacity(level == .floating ? 0.11 : (level == .card ? 0.065 : 0.055)),
                radius: level == .floating ? 30 : (level == .card ? 14 : 6),
                x: 0,
                y: level == .floating ? 16 : (level == .card ? 6 : 3)
            )
    }
}

public extension View {
    func porcelainSurface(
        _ level: PorcelainElevationModifier.Level = .tactile,
        radius: CGFloat = ChromaticPalette.radiusCard,
        accent: ChromaticAccent,
        fill: Color = ChromaticPalette.bgWhite
    ) -> some View {
        modifier(PorcelainElevationModifier(level: level, radius: radius, accent: accent, fill: fill))
    }
}

// MARK: - Subtle Native Haptics (iOS only)

public enum ChromaticHaptics {
    public static func light() {
        #if os(iOS)
        let gen = UIImpactFeedbackGenerator(style: .light)
        gen.impactOccurred()
        #endif
    }

    public static func soft() {
        #if os(iOS)
        let gen = UIImpactFeedbackGenerator(style: .soft)
        gen.impactOccurred()
        #endif
    }
}

// MARK: - Sculptural Orbital Line Seal Avatar (Muse Portrait Ready)

public struct OrbitalSealAvatar: View {
    public let size: CGFloat
    public let accent: ChromaticAccent
    public let colorKey: String
    public let showNoticeDot: Bool
    public let elevated: Bool

    public init(
        size: CGFloat = 40,
        accent: ChromaticAccent,
        colorKey: String = "terracotta",
        showNoticeDot: Bool = false,
        elevated: Bool = true
    ) {
        self.size = size
        self.accent = accent
        self.colorKey = colorKey
        self.showNoticeDot = showNoticeDot
        self.elevated = elevated
    }

    public var body: some View {
        ZStack(alignment: .topTrailing) {
            ZStack {
                Circle()
                    .fill(Color.white)
                    .overlay(
                        Circle().strokeBorder(Color(hex: 0x141822).opacity(0.055), lineWidth: 1)
                    )
                    .shadow(
                        color: elevated ? Color(hex: 0x141822).opacity(0.045) : .clear,
                        radius: elevated ? 3 : 0,
                        x: 0,
                        y: elevated ? 1 : 0
                    )
                    .shadow(
                        color: elevated ? accent.color.opacity(0.075) : .clear,
                        radius: elevated ? 8 : 0,
                        x: 0,
                        y: elevated ? 4 : 0
                    )

                Canvas { ctx, canvasSize in
                    let s = min(canvasSize.width, canvasSize.height)
                    let scale = s / 32.0
                    let strokeColor: Color = {
                        switch colorKey {
                        case "cobalt", "misty-indigo": return Color(hex: 0x3B5482)
                        case "plum", "smoked-iris": return Color(hex: 0x594B7A)
                        case "ink", "graphite": return Color(hex: 0x333B48)
                        case "espresso": return Color(hex: 0x473C35)
                        default: return accent.color
                        }
                    }()

                    if colorKey == "cobalt" {
                        let e1 = Path(ellipseIn: CGRect(x: 6.5 * scale, y: 11.5 * scale, width: 19 * scale, height: 9 * scale))
                        ctx.drawLayer { layer in
                            layer.translateBy(x: s / 2, y: s / 2)
                            layer.rotate(by: .degrees(-32))
                            layer.translateBy(x: -s / 2, y: -s / 2)
                            layer.stroke(e1, with: .color(strokeColor), lineWidth: max(1.15, 1.45 * scale))
                        }
                        ctx.drawLayer { layer in
                            layer.translateBy(x: s / 2, y: s / 2)
                            layer.rotate(by: .degrees(32))
                            layer.translateBy(x: -s / 2, y: -s / 2)
                            layer.stroke(e1, with: .color(strokeColor.opacity(0.42)), lineWidth: max(1.05, 1.35 * scale))
                        }
                        let dot = Path(ellipseIn: CGRect(x: 13.9 * scale, y: 13.9 * scale, width: 4.2 * scale, height: 4.2 * scale))
                        ctx.fill(dot, with: .color(strokeColor))
                    } else {
                        let outer = Path(ellipseIn: CGRect(x: 7.4 * scale, y: 7.4 * scale, width: 17.2 * scale, height: 17.2 * scale))
                        ctx.stroke(outer, with: .color(strokeColor), lineWidth: max(1.15, 1.45 * scale))

                        var curve = Path()
                        curve.move(to: CGPoint(x: 11.8 * scale, y: 18.8 * scale))
                        curve.addCurve(
                            to: CGPoint(x: 18.0 * scale, y: 11.4 * scale),
                            control1: CGPoint(x: 12.9 * scale, y: 14.0 * scale),
                            control2: CGPoint(x: 14.9 * scale, y: 11.4 * scale)
                        )
                        curve.addCurve(
                            to: CGPoint(x: 20.8 * scale, y: 15.0 * scale),
                            control1: CGPoint(x: 20.2 * scale, y: 11.4 * scale),
                            control2: CGPoint(x: 21.3 * scale, y: 12.9 * scale)
                        )
                        curve.addCurve(
                            to: CGPoint(x: 14.4 * scale, y: 19.4 * scale),
                            control1: CGPoint(x: 20.2 * scale, y: 17.5 * scale),
                            control2: CGPoint(x: 17.7 * scale, y: 19.4 * scale)
                        )
                        ctx.stroke(
                            curve,
                            with: .color(strokeColor),
                            style: StrokeStyle(lineWidth: max(1.15, 1.45 * scale), lineCap: .round)
                        )

                        let pearl = Path(ellipseIn: CGRect(x: 18.9 * scale, y: 9.7 * scale, width: 3.0 * scale, height: 3.0 * scale))
                        ctx.fill(pearl, with: .color(strokeColor))
                    }
                }
                .frame(width: size * 0.72, height: size * 0.72)
            }
            .frame(width: size, height: size)

            if showNoticeDot {
                let dotSize: CGFloat = size >= 48 ? 8.5 : 7.5
                Circle()
                    .fill(accent.color)
                    .frame(width: dotSize, height: dotSize)
                    .overlay(Circle().stroke(Color.white, lineWidth: 2))
                    .offset(x: -1, y: 1)
            }
        }
    }
}

// MARK: - Bespoke Circular Monochrome Checkbox (Zero System Blue!)

public struct CircularCheckbox: View {
    public let isChecked: Bool
    public let accent: ChromaticAccent
    public let action: () -> Void

    @State private var isHovering = false

    public init(isChecked: Bool, accent: ChromaticAccent, action: @escaping () -> Void) {
        self.isChecked = isChecked
        self.accent = accent
        self.action = action
    }

    public var body: some View {
        Button {
            ChromaticHaptics.light()
            action()
        } label: {
            ZStack {
                Circle()
                    .fill(isChecked ? accent.color : Color.white)
                    .overlay(
                        Circle()
                            .strokeBorder(
                                isChecked ? accent.color : (isHovering ? accent.color : ChromaticPalette.hairlineStrong),
                                lineWidth: 1.5
                            )
                    )
                    .frame(width: 16, height: 16)

                if isChecked {
                    Image(systemName: "checkmark")
                        .font(.system(size: 8.5, weight: .bold))
                        .foregroundStyle(Color.white)
                        .transition(.scale(scale: 0.45).combined(with: .opacity))
                }
            }
            .scaleEffect(isChecked ? 1.03 : 1.0)
            .animation(.spring(response: 0.24, dampingFraction: 0.68), value: isChecked)
        }
        .buttonStyle(.plain)
        .onHover { isHovering = $0 }
    }
}

// MARK: - Native iOS Keyboard Dismissal

public enum NativeKeyboard {
    @MainActor
    public static func dismiss() {
        #if os(iOS)
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        #endif
    }
}

public extension View {
    /// Tracks bottom proximity and user scroll interaction so streaming never fights manual scrolling.
    @ViewBuilder
    func streamingScrollTracking(autoFollow: Binding<Bool>, isUserScrolling: Binding<Bool>) -> some View {
        if #available(iOS 18.0, macOS 15.0, *) {
            self
                .onScrollPhaseChange { _, newPhase in
                    let active = (newPhase == .interacting || newPhase == .decelerating)
                    if isUserScrolling.wrappedValue != active { isUserScrolling.wrappedValue = active }
                }
                .onScrollGeometryChange(for: CGFloat.self, of: { geo in
                    max(0, geo.contentSize.height - geo.visibleRect.maxY)
                }, action: { _, newDistance in
                    if newDistance <= 32 {
                        if !autoFollow.wrappedValue { autoFollow.wrappedValue = true }
                    } else if isUserScrolling.wrappedValue && newDistance > 40 {
                        if autoFollow.wrappedValue { autoFollow.wrappedValue = false }
                    }
                })
        } else {
            self
        }
    }
}

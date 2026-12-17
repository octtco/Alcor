import SwiftUI

// Semantic colors resolve in the host's appearance using true opaque sRGB mixing.
enum MoriStyle {
    static let canvas = adaptive(0xFFFFFF, desktop ? 0x1B1B1F : 0x1A1A1E)
    static let elevated = adaptive(0xFFFFFF, desktop ? 0x25252B : 0x24242A)
    static let ink = adaptive(0x1D1D24, desktop ? 0xF5F5F9 : 0xF7F7FA)
    static let secondary = mixed(desktop ? 0.69 : 0.71)
    static let quiet = mixed(desktop ? 0.62 : 0.61)
    static let dim = mixed(0.37)
    static let line = mixed(0.085)
    static let hair = mixed(0.09)
    static let soft = mixed(0.06)
    static let bubble = mixed(desktop ? 0.0425 : 0.04)
    static let composer = mixed(desktop ? 0.035 : 0.04)
    static let surface = mixed(desktop ? 0.03 : 0.0315)
    static let hover = mixed(0.048)
    static let selected = mixed(0.066)
    static let leaf = adaptive(0xFFFFFF, 0x3A393E)
    static let fold = adaptive(srgbMix(lightInk, 0xFFFFFF, ratio: 0.09), srgbMix(darkInk, 0x3A393E, ratio: 0.09))
    static let danger = adaptive(0xA43844, 0xF39AA4)
    static let replySize: CGFloat = desktop ? 15 : 16
    static let messageSize: CGFloat = desktop ? 14.5 : 15.5
    static let bubbleRadius: CGFloat = desktop ? 17 : 19
    static let composerRadius: CGFloat = 20
    static let readingWidth: CGFloat = 692
    static let floatPeriod: Double = desktop ? 5.6 : 4
    static let blinkPeriod: Double = 6

    #if os(macOS)
    private static let desktop = true
    private static let lightCanvas: UInt32 = 0xFFFFFF
    private static let darkCanvas: UInt32 = 0x1B1B1F
    private static let lightInk: UInt32 = 0x1D1D24
    private static let darkInk: UInt32 = 0xF5F5F9
    #else
    private static let desktop = false
    private static let lightCanvas: UInt32 = 0xFFFFFF
    private static let darkCanvas: UInt32 = 0x1A1A1E
    private static let lightInk: UInt32 = 0x1D1D24
    private static let darkInk: UInt32 = 0xF7F7FA
    #endif

    static func srgbMix(_ fg: UInt32, _ bg: UInt32, ratio: Double) -> UInt32 {
        let t = max(0, min(1, ratio))
        let r = UInt32((Double((fg >> 16) & 0xFF) * t + Double((bg >> 16) & 0xFF) * (1 - t)).rounded())
        let g = UInt32((Double((fg >> 8) & 0xFF) * t + Double((bg >> 8) & 0xFF) * (1 - t)).rounded())
        let b = UInt32((Double(fg & 0xFF) * t + Double(bg & 0xFF) * (1 - t)).rounded())
        return (r << 16) | (g << 8) | b
    }

    static func mixed(_ ratio: Double) -> Color {
        adaptive(srgbMix(lightInk, lightCanvas, ratio: ratio), srgbMix(darkInk, darkCanvas, ratio: ratio))
    }

    static func readingFont(size: CGFloat, weight: Font.Weight = .regular, family: String = "system") -> Font {
        if family == "pingfang" {
            let name: String
            switch weight {
            case .bold, .heavy, .black: name = "PingFangSC-Semibold"
            case .semibold, .medium: name = "PingFangSC-Medium"
            default: name = "PingFangSC-Regular"
            }
            return .custom(name, size: size)
        }
        return .system(size: size, weight: weight)
    }

    static func adaptive(_ light: UInt32, _ dark: UInt32) -> Color {
        #if os(macOS)
        let day = NSColor(Color(hex: light)), night = NSColor(Color(hex: dark))
        return Color(nsColor: NSColor(name: nil) { appearance in
            appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? night : day
        })
        #else
        let day = UIColor(Color(hex: light)), night = UIColor(Color(hex: dark))
        return Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? night : day })
        #endif
    }
}

// Detail pages report visits to their window, not to the conversation or its context.
enum MoriVisit: Hashable {
    case file(String), side(String), work(String), memory(String)
}

private struct MoriVisitKey: EnvironmentKey {
    static let defaultValue: (MoriVisit) -> Void = { _ in }
}

private struct MoriSurfaceVisibleKey: EnvironmentKey {
    static let defaultValue: Bool = true
}

extension EnvironmentValues {
    var recordMoriVisit: (MoriVisit) -> Void {
        get { self[MoriVisitKey.self] }
        set { self[MoriVisitKey.self] = newValue }
    }
    var moriSurfaceVisible: Bool {
        get { self[MoriSurfaceVisibleKey.self] }
        set { self[MoriSurfaceVisibleKey.self] = newValue }
    }
}

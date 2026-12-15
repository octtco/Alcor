import SwiftUI

// Semantic colors resolve in the host's appearance, including native sheets.
enum MoriStyle {
    static let canvas = adaptive(0xFFFFFF, desktop ? 0x1B1B1F : 0x1A1A1E)
    static let ink = adaptive(0x1D1D24, desktop ? 0xF5F5F9 : 0xF7F7FA)
    static let secondary = ink.opacity(desktop ? 0.69 : 0.71)
    static let quiet = ink.opacity(desktop ? 0.62 : 0.61)
    static let line = ink.opacity(0.085)
    static let bubble = ink.opacity(desktop ? 0.0425 : 0.04)
    static let composer = ink.opacity(desktop ? 0.035 : 0.04)
    static let surface = ink.opacity(desktop ? 0.03 : 0.0315)
    static let replySize: CGFloat = desktop ? 15 : 16
    static let messageSize: CGFloat = desktop ? 14.5 : 15.5
    static let bubbleRadius: CGFloat = desktop ? 17 : 19
    static let composerRadius: CGFloat = 20
    static let readingWidth: CGFloat = 692
    static let floatPeriod: Double = desktop ? 5.6 : 4
    static let blinkPeriod: Double = 6

    #if os(macOS)
    private static let desktop = true
    #else
    private static let desktop = false
    #endif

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

extension EnvironmentValues {
    var recordMoriVisit: (MoriVisit) -> Void {
        get { self[MoriVisitKey.self] }
        set { self[MoriVisitKey.self] = newValue }
    }
}

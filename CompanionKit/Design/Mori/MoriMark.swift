import SwiftUI

enum MoriMascotStyle: String, CaseIterable {
    case classicBean
    case cs1

    static let storageKey = "mori.mascotStyle"

    static func resolve(_ raw: String) -> MoriMascotStyle {
        switch raw {
        case Self.cs1.rawValue: return .cs1
        default: return .classicBean
        }
    }

    func displayName(zh: Bool) -> String {
        switch self {
        case .classicBean: return zh ? "原版豆豆眼" : "Classic Bean"
        case .cs1: return zh ? "柔圆星环 (CS-1)" : "Soft Ring (CS-1)"
        }
    }

    func subtitle(zh: Bool) -> String {
        switch self {
        case .classicBean: return zh ? "原版 8 瓣圆润轮廓 · 豆豆眼 · 纤细星环" : "Original 8-lobe silhouette with round bean eyes & fine orbit"
        case .cs1: return zh ? "饱满圆润八芒星 · 豆豆眼 · 纤细星环" : "Fuller rounded 8-ray star with bean eyes & fine orbit"
        }
    }
}

struct MoriMark: View {
    enum Mood { case idle, thinking, working, waiting, happy, resting }

    var mood: Mood = .idle
    var accent: Color = MoriStyle.ink
    var orbital = false
    var animateWhenIdle = false
    var styleOverride: MoriMascotStyle? = nil
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @AppStorage("mori.reduceMotion") private var appReduceMotion = false
    @AppStorage("mori.multi") private var multi = true
    @AppStorage(MoriMascotStyle.storageKey) private var mascotStyleRaw = MoriMascotStyle.classicBean.rawValue
    @Environment(\.scenePhase) private var phase
    @Environment(\.moriSurfaceVisible) private var surfaceVisible
    #if os(macOS)
    @Environment(\.controlActiveState) private var controlActiveState
    #endif
    private var still: Bool { reduceMotion || appReduceMotion }
    private var activeStyle: MoriMascotStyle { styleOverride ?? MoriMascotStyle.resolve(mascotStyleRaw) }
    private var isWindowActive: Bool {
        #if os(macOS)
        return controlActiveState == .key || controlActiveState == .active
        #else
        return phase == .active
        #endif
    }
    private var isActiveMood: Bool {
        switch mood {
        case .thinking, .working, .waiting, .happy: return true
        case .idle, .resting: return animateWhenIdle
        }
    }

    var body: some View {
        Group {
            if orbital && !still && phase == .active && isWindowActive && surfaceVisible && isActiveMood {
                TimelineView(.animation(minimumInterval: 1 / 30)) { tick in
                    drawing(at: tick.date.timeIntervalSinceReferenceDate)
                }
            } else {
                drawing(at: 0)
            }
        }
        .aspectRatio(orbital ? 240.0 / 177.0 : 1, contentMode: .fit)
        .accessibilityHidden(true)
    }

    // Shared contours centered at (0, 0) in [-50, 50] logical units.
    private static let classicContour: Path = harmonicContour(base: 44, amp8: 5, amp4: 0, xScale: 1, yScale: 1)
    private static let cs1Contour: Path = harmonicContour(base: 38.6, amp8: 6.0, amp4: 5.2, xScale: 1.00, yScale: 1.00)

    private static func harmonicContour(base: Double, amp8: Double, amp4: Double, xScale: Double, yScale: Double) -> Path {
        var path = Path()
        let steps = 160
        for i in 0..<steps {
            let a = Double(i) * (2 * .pi) / Double(steps)
            let radius = base + amp8 * cos(8 * a) + amp4 * cos(4 * a)
            let point = CGPoint(x: radius * cos(a) * xScale, y: radius * sin(a) * yScale)
            if i == 0 { path.move(to: point) } else { path.addLine(to: point) }
        }
        path.closeSubpath()
        return path
    }

    static func contourPath(for style: MoriMascotStyle) -> Path {
        switch style {
        case .classicBean: return classicContour
        case .cs1: return cs1Contour
        }
    }

    static func drawEyes(
        in face: inout GraphicsContext,
        style: MoriMascotStyle,
        mood: Mood,
        blink: Double,
        orbital: Bool,
        small: Bool
    ) {
        let clampedBlink = max(0.14, min(1, blink))

        // Classic Bean & CS-1: crisp round bean eyes (豆豆眼) with soft curved expressions.
        let eyeOffsetX: CGFloat = style == .classicBean ? 9.8 : 9.0
        let arcWidth: CGFloat = small ? 5.2 : 4.2
        if mood == .happy || mood == .resting {
            var arcs = Path()
            for x: CGFloat in [-eyeOffsetX, eyeOffsetX] {
                let yBase: CGFloat = mood == .happy ? 1.2 : -0.6
                let ctrlY: CGFloat = mood == .happy ? -7.2 : 6.2
                arcs.move(to: CGPoint(x: x - 4.5, y: yBase))
                arcs.addQuadCurve(to: CGPoint(x: x + 4.5, y: yBase), control: CGPoint(x: x, y: ctrlY))
            }
            face.stroke(arcs, with: .color(MoriStyle.canvas), style: StrokeStyle(lineWidth: arcWidth, lineCap: .round))
            return
        }

        let baseR: CGFloat = style == .classicBean
            ? (small ? 5.6 : 5.0)
            : (small ? 5.8 : 4.9)
        let rx = baseR
        let ry = baseR * CGFloat(clampedBlink)

        let leftRect = CGRect(x: -eyeOffsetX - rx, y: 0.3 - ry, width: rx * 2, height: ry * 2)
        face.fill(Path(ellipseIn: leftRect), with: .color(MoriStyle.canvas))

        if orbital && mood == .idle {
            var wink = Path()
            wink.move(to: CGPoint(x: eyeOffsetX - 4.4, y: 0.9))
            wink.addQuadCurve(to: CGPoint(x: eyeOffsetX + 5.0, y: 0.9), control: CGPoint(x: eyeOffsetX + 0.3, y: -5.8))
            face.stroke(wink, with: .color(MoriStyle.canvas), style: StrokeStyle(lineWidth: 4.1, lineCap: .round))
        } else {
            let rightRect = CGRect(x: eyeOffsetX - rx, y: -0.3 - ry, width: rx * 2, height: ry * 2)
            face.fill(Path(ellipseIn: rightRect), with: .color(MoriStyle.canvas))
        }
    }

    private func drawing(at time: Double) -> some View {
        let style = activeStyle
        return Canvas { context, size in
            let scale = size.width / (orbital ? 240 : 100)
            let small = !orbital && size.width < 24
            context.scaleBy(x: scale, y: scale)
            if orbital { orbit(&context, front: false) }
            let lift = 3 * (cos(2 * .pi * time / MoriStyle.floatPeriod) - 1)
            var face = context
            face.translateBy(x: orbital ? 120 : 50, y: orbital ? 88 + lift : 50)
            if orbital {
                let angle: Double
                switch style {
                case .classicBean:
                    switch mood {
                    case .waiting: angle = -10
                    case .thinking: angle = -6
                    case .working, .resting: angle = 0
                    case .idle, .happy: angle = 6
                    }
                case .cs1:
                    switch mood {
                    case .waiting: angle = -10
                    case .thinking: angle = -6
                    case .working, .resting: angle = 0
                    case .idle: angle = 3
                    case .happy: angle = 4
                    }
                }
                let heroScale: CGFloat = style == .cs1 ? 1.40 : 1.27
                face.rotate(by: .degrees(angle))
                face.scaleBy(x: heroScale, y: heroScale)
            }
            face.fill(Self.contourPath(for: style), with: .color(orbital ? MoriStyle.ink : accent))
            switch mood {
            case .waiting:
                face.translateBy(x: style == .classicBean ? 7.5 : 6.5, y: style == .classicBean ? -3.5 : -3.0)
            case .thinking:
                face.translateBy(x: style == .classicBean ? 5.0 : 4.5, y: style == .classicBean ? -6.5 : -5.5)
            case .working:
                face.translateBy(x: style == .classicBean ? 4.0 : 3.5, y: 0)
            case .idle, .happy, .resting:
                break
            }
            let blink = min(1, abs(time.truncatingRemainder(dividingBy: MoriStyle.blinkPeriod) - 5.7) * 10)
            Self.drawEyes(in: &face, style: style, mood: mood, blink: blink, orbital: orbital, small: small)
            if orbital { orbit(&context, front: true, width: size.width) }
        }
    }

    private static let backOrbitPath: Path = {
        var arc = Path()
        arc.move(to: CGPoint(x: 30, y: 75))
        arc.addCurve(to: CGPoint(x: 211, y: 124), control1: CGPoint(x: 41, y: 38), control2: CGPoint(x: 228, y: 101))
        return arc
    }()

    private static let frontOrbitPath: Path = {
        var arc = Path()
        arc.move(to: CGPoint(x: 30, y: 75))
        arc.addCurve(to: CGPoint(x: 211, y: 124), control1: CGPoint(x: 16, y: 105), control2: CGPoint(x: 200, y: 166))
        return arc
    }()

    private static let sparkPaths: [Path] = [
        (CGFloat(34), CGFloat(88), CGFloat(6)),
        (CGFloat(55), CGFloat(50), CGFloat(13)),
        (CGFloat(182), CGFloat(142), CGFloat(6)),
        (CGFloat(201), CGFloat(128), CGFloat(11)),
    ].map { makeSparkPath(at: CGPoint(x: $0.0, y: $0.1), radius: $0.2) }

    private static let dot1Path = Path(ellipseIn: CGRect(x: 146, y: 15, width: 6, height: 6))
    private static let dot2Path = Path(ellipseIn: CGRect(x: 175, y: 132, width: 10, height: 10))

    private static func makeSparkPath(at center: CGPoint, radius: CGFloat) -> Path {
        var spark = Path()
        spark.move(to: CGPoint(x: center.x, y: center.y - radius))
        for point in [
            CGPoint(x: center.x + radius, y: center.y),
            CGPoint(x: center.x, y: center.y + radius),
            CGPoint(x: center.x - radius, y: center.y),
            CGPoint(x: center.x, y: center.y - radius),
        ] {
            spark.addQuadCurve(to: point, control: center)
        }
        return spark
    }

    private func orbit(_ context: inout GraphicsContext, front: Bool, width: CGFloat = 90) {
        context.stroke(front ? Self.frontOrbitPath : Self.backOrbitPath, with: .color(accent.opacity(front ? 1 : 0.68)), lineWidth: front ? 2 : 1.65)
        guard front else { return }
        let sparkColors: [Color] = multi
            ? [accent, MoriStyle.adaptive(0x5AA9F5, 0x97BBF3), MoriStyle.adaptive(0xE872A8, 0xEBA4BF)]
            : [accent, accent, accent]
        for (idx, sparkPath) in Self.sparkPaths.enumerated() {
            context.fill(sparkPath, with: .color(sparkColors[idx % sparkColors.count]))
        }
        context.fill(Self.dot1Path, with: .color(sparkColors[2]))
        context.fill(Self.dot2Path, with: .color(sparkColors[0]))
        drawMoodGlyph(&context, width: width, at: CGPoint(x: 183, y: 39))
    }

    private func drawMoodGlyph(_ context: inout GraphicsContext, width: CGFloat, at point: CGPoint) {
        let glyph: String
        switch mood {
        case .idle, .happy: glyph = "✦"
        case .thinking: glyph = "···"
        case .working: glyph = "↗"
        case .waiting: glyph = "?"
        case .resting: glyph = "z"
        }
        let glyphSize: CGFloat = width < 64 ? 32 : 25
        context.draw(Text(glyph).font(.system(size: glyphSize, weight: .bold)).foregroundColor(accent), at: point)
    }
}

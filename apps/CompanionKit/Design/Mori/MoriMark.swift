import SwiftUI

struct MoriMark: View {
    enum Mood { case idle, thinking, working, waiting, happy, resting }

    var mood: Mood = .idle
    var accent: Color = MoriStyle.ink
    var orbital = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @AppStorage("mori.reduceMotion") private var appReduceMotion = false
    @AppStorage("mori.multi") private var multi = true
    @Environment(\.scenePhase) private var phase
    @Environment(\.moriSurfaceVisible) private var surfaceVisible
    private var still: Bool { reduceMotion || appReduceMotion }

    var body: some View {
        Group {
            if orbital && !still && phase == .active && surfaceVisible {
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

    // One contour for the navigation marker, signature and large orbiting character.
    private static let contour: Path = {
        var path = Path()
        for i in 0..<160 {
            let a = Double(i) * .pi / 80
            let radius = 44 + 5 * cos(8 * a)
            let point = CGPoint(x: radius * cos(a), y: radius * sin(a))
            if i == 0 { path.move(to: point) } else { path.addLine(to: point) }
        }
        path.closeSubpath()
        return path
    }()

    private func drawing(at time: Double) -> some View {
        Canvas { context, size in
            let scale = size.width / (orbital ? 240 : 100)
            context.scaleBy(x: scale, y: scale)
            if orbital { orbit(&context, front: false) }
            let lift = 3 * (cos(2 * .pi * time / MoriStyle.floatPeriod) - 1)
            var face = context
            face.translateBy(x: orbital ? 120 : 50, y: orbital ? 88 + lift : 50)
            if orbital {
                face.rotate(by: .degrees(mood == .waiting ? -13 : mood == .working ? 0 : 12))
                face.scaleBy(x: 1.27, y: 1.27)
            }
            face.fill(Self.contour, with: .color(orbital ? MoriStyle.ink : accent))
            if mood == .waiting { face.translateBy(x: 10, y: -5) }
            if mood == .thinking { face.translateBy(x: 5, y: -10) }
            if mood == .working { face.translateBy(x: 5, y: 0) }
            let blink = min(1, abs(time.truncatingRemainder(dividingBy: MoriStyle.blinkPeriod) - 5.7) * 10)
            var eyes = Path()
            for x: CGFloat in [-9, 9] {
                if mood == .resting || mood == .happy {
                    eyes.move(to: CGPoint(x: x - 4, y: 0))
                    eyes.addQuadCurve(to: CGPoint(x: x + 4, y: 0), control: CGPoint(x: x, y: mood == .resting ? 5 : -9))
                } else if orbital && mood == .idle && x > 0 {
                    eyes.move(to: CGPoint(x: 8, y: 0))
                    eyes.addLine(to: CGPoint(x: 15, y: 0))
                } else {
                    eyes.move(to: CGPoint(x: x, y: -7 * blink))
                    eyes.addLine(to: CGPoint(x: x, y: 7 * blink))
                }
            }
            face.stroke(eyes, with: .color(MoriStyle.canvas), style: StrokeStyle(lineWidth: mood == .happy || mood == .resting ? 4 : 7, lineCap: .round))
            if orbital { orbit(&context, front: true, width: size.width) }
        }
    }

    private func orbit(_ context: inout GraphicsContext, front: Bool, width: CGFloat = 90) {
        var arc = Path()
        arc.move(to: CGPoint(x: 30, y: 75))
        arc.addCurve(to: CGPoint(x: 211, y: 124),
                     control1: front ? CGPoint(x: 16, y: 105) : CGPoint(x: 41, y: 38),
                     control2: front ? CGPoint(x: 200, y: 166) : CGPoint(x: 228, y: 101))
        context.stroke(arc, with: .color(accent.opacity(front ? 1 : 0.68)), lineWidth: front ? 2 : 1.65)
        guard front else { return }
        let sparkColors: [Color] = multi
            ? [accent, MoriStyle.adaptive(0x5AA9F5, 0x97BBF3), MoriStyle.adaptive(0xE872A8, 0xEBA4BF)]
            : [accent, accent, accent]
        let sparks: [(CGFloat, CGFloat, CGFloat)] = [(34, 88, 6), (55, 50, 13), (182, 142, 6), (201, 128, 11)]
        for (idx, item) in sparks.enumerated() {
            let (x, y, radius) = item
            var spark = Path()
            let center = CGPoint(x: x, y: y)
            spark.move(to: CGPoint(x: x, y: y - radius))
            for point in [CGPoint(x: x + radius, y: y), CGPoint(x: x, y: y + radius), CGPoint(x: x - radius, y: y), CGPoint(x: x, y: y - radius)] {
                spark.addQuadCurve(to: point, control: center)
            }
            context.fill(spark, with: .color(sparkColors[idx % sparkColors.count]))
        }
        context.fill(Path(ellipseIn: CGRect(x: 146, y: 15, width: 6, height: 6)), with: .color(sparkColors[2]))
        context.fill(Path(ellipseIn: CGRect(x: 175, y: 132, width: 10, height: 10)), with: .color(sparkColors[0]))
        let glyph: String
        switch mood {
        case .idle, .happy: glyph = "✦"
        case .thinking: glyph = "···"
        case .working: glyph = "↗"
        case .waiting: glyph = "?"
        case .resting: glyph = "z"
        }
        let glyphSize: CGFloat = width < 64 ? 36 : 28
        context.draw(Text(glyph).font(.system(size: glyphSize, weight: .bold)).foregroundColor(accent), at: CGPoint(x: 183, y: 39))
    }
}

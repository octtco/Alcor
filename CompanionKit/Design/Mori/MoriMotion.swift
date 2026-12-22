import SwiftUI
import CoreText
#if os(iOS)
import UIKit
import QuartzCore
#elseif os(macOS)
import AppKit
#endif

/// VSync-aligned animation clock (120Hz ProMotion CADisplayLink on iOS, 8ms cadence on macOS).
@MainActor
final class MoriDisplayClock {
    static func now() -> Double {
        #if os(iOS)
        return CACurrentMediaTime()
        #else
        return ProcessInfo.processInfo.systemUptime
        #endif
    }

    var isRunning: Bool {
        #if os(iOS)
        return link != nil
        #else
        return task != nil
        #endif
    }

    #if os(iOS)
    nonisolated(unsafe) private var link: CADisplayLink?
    private var proxy: DisplayLinkProxy?
    private var onTick: ((Double) -> Bool)?

    private final class DisplayLinkProxy: NSObject {
        weak var owner: MoriDisplayClock?
        init(owner: MoriDisplayClock) { self.owner = owner }
        @objc func step(_ displayLink: CADisplayLink) {
            MainActor.assumeIsolated {
                owner?.handleTick(CACurrentMediaTime())
            }
        }
    }

    func start(tick: @escaping (Double) -> Bool) {
        stop()
        onTick = tick
        let p = DisplayLinkProxy(owner: self)
        let dl = CADisplayLink(target: p, selector: #selector(DisplayLinkProxy.step(_:)))
        dl.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        dl.add(to: .main, forMode: .common)
        proxy = p
        link = dl
    }

    private func handleTick(_ timestamp: Double) {
        guard let onTick else { stop(); return }
        if !onTick(timestamp) {
            stop()
        }
    }

    func stop() {
        link?.invalidate()
        link = nil
        proxy = nil
        onTick = nil
    }

    deinit {
        link?.invalidate()
    }
    #else
    nonisolated(unsafe) private var task: Task<Void, Never>?

    func start(tick: @escaping (Double) -> Bool) {
        stop()
        task = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                let keepGoing = tick(Self.now())
                if !keepGoing {
                    self?.task = nil
                    return
                }
                try? await Task.sleep(for: .milliseconds(16))
            }
        }
    }

    func stop() {
        task?.cancel()
        task = nil
    }

    deinit {
        task?.cancel()
    }
    #endif
}

private func unit(_ x: Double) -> Double { min(1, max(0, x)) }
private func smooth(_ x: Double) -> Double { let t = unit(x); return t * t * (3 - 2 * t) }
private func pulse(_ x: Double) -> Double { pow(sin(Double.pi * unit(x)), 2) }

private func rgbFromHex(_ hex: UInt32) -> (Double, Double, Double) {
    (Double((hex >> 16) & 0xFF) / 255.0, Double((hex >> 8) & 0xFF) / 255.0, Double(hex & 0xFF) / 255.0)
}

private func mixRGB(_ a: (Double, Double, Double), _ b: (Double, Double, Double), _ t: Double) -> (Double, Double, Double) {
    let k = unit(t)
    return (a.0 + (b.0 - a.0) * k, a.1 + (b.1 - a.1) * k, a.2 + (b.2 - a.2) * k)
}

private func colorFromRGB(_ c: (Double, Double, Double)) -> Color {
    Color(.sRGB, red: c.0, green: c.1, blue: c.2, opacity: 1)
}

private func resolveColorRGB(_ color: Color, isDark: Bool) -> (Double, Double, Double) {
    #if os(iOS)
    let trait = UITraitCollection(userInterfaceStyle: isDark ? .dark : .light)
    let resolved = UIColor(color).resolvedColor(with: trait)
    var r: CGFloat = 0.47, g: CGFloat = 0.36, b: CGFloat = 0.94, a: CGFloat = 1
    resolved.getRed(&r, green: &g, blue: &b, alpha: &a)
    return (Double(r), Double(g), Double(b))
    #else
    var out: (Double, Double, Double) = (0.47, 0.36, 0.94)
    let appearance = NSAppearance(named: isDark ? .darkAqua : .aqua)
    appearance?.performAsCurrentDrawingAppearance {
        if let rgb = NSColor(color).usingColorSpace(.sRGB) {
            out = (Double(rgb.redComponent), Double(rgb.greenComponent), Double(rgb.blueComponent))
        }
    }
    return out
    #endif
}

/// Exact `mori-iphone-05` `verify.js` (`hues`/`hourColor`/`star`) + `ruler.js` (`paintRuler35`) sky-wave palette.
enum MoriSkyWavePalette {
    private static let huesRGB: [(Double, Double, Double)] = [
        0x5345A8, 0x654DCE, 0x9369EA,
        0x644CEC, 0x6286FC, 0x95CAFF,
        0x59AFED, 0x52C6BA, 0xFFCC58,
        0xFFB947, 0xFF745E, 0xFF6894,
        0xFF6894, 0x9876FF, 0x454EE5,
        0x454EE5, 0x34349D, 0x5345A8,
    ].map(rgbFromHex)

    private static let unitStarPath: Path = {
        var p = Path()
        p.move(to: CGPoint(x: -1, y: 0))
        p.addQuadCurve(to: CGPoint(x: 0, y: -1), control: .zero)
        p.addQuadCurve(to: CGPoint(x: 1, y: 0), control: .zero)
        p.addQuadCurve(to: CGPoint(x: 0, y: 1), control: .zero)
        p.addQuadCurve(to: CGPoint(x: -1, y: 0), control: .zero)
        p.closeSubpath()
        return p
    }()

    private static func rampRGB(_ list: [(Double, Double, Double)], _ f: Double) -> (Double, Double, Double) {
        guard !list.isEmpty else { return (0.47, 0.36, 0.94) }
        if list.count == 1 { return list[0] }
        let clamped = min(0.99999, max(0.0, f))
        let x = clamped * Double(list.count - 1)
        let k = Int(floor(x))
        let next = min(list.count - 1, k + 1)
        return mixRGB(list[k], list[next], smooth(x - Double(k)))
    }

    static func monoRamp(accent: Color, isDark: Bool) -> [(Double, Double, Double)] {
        let c = resolveColorRGB(accent, isDark: isDark)
        return [
            mixRGB(c, (1, 1, 1), 0.51),
            mixRGB(c, (1, 1, 1), 0.28),
            c,
            mixRGB(c, (0, 0, 0), 0.09),
            mixRGB(c, (0, 0, 0), 0.26),
        ]
    }

    private static let darkFgRGB = rgbFromHex(0xF3F2F8)
    private static let multiBarColorLock = NSLock()
    private static var multiBarColorCache: [String: [(upper: Color, alt: Color)]] = [:]

    static func hourColorRGB(_ t: Double) -> (Double, Double, Double) {
        let day = 1440.0
        let mod = (t.truncatingRemainder(dividingBy: day) + day).truncatingRemainder(dividingBy: day)
        let f = (mod / day + 0.977).truncatingRemainder(dividingBy: 1.0)
        return rampRGB(huesRGB, f)
    }

    static func ink(
        time t: Double,
        u: Double,
        multi: Bool,
        mono: [(Double, Double, Double)],
        isDark: Bool
    ) -> Color {
        let base = multi ? hourColorRGB(t) : rampRGB(mono, u)
        return colorFromRGB(isDark ? mixRGB(base, darkFgRGB, 0.24) : base)
    }

    static func fixedBarColors(
        count: Int,
        multi: Bool,
        mono: [(Double, Double, Double)],
        isDark: Bool
    ) -> [(upper: Color, alt: Color)] {
        guard count > 0 else { return [] }
        if multi {
            let key = "\(count)|\(isDark ? 1 : 0)"
            multiBarColorLock.lock()
            if let hit = multiBarColorCache[key] {
                multiBarColorLock.unlock()
                return hit
            }
            multiBarColorLock.unlock()
            let built = buildFixedBarColors(count: count, multi: true, mono: [], isDark: isDark)
            multiBarColorLock.lock()
            multiBarColorCache[key] = built
            multiBarColorLock.unlock()
            return built
        }
        return buildFixedBarColors(count: count, multi: false, mono: mono, isDark: isDark)
    }

    private static func buildFixedBarColors(
        count: Int,
        multi: Bool,
        mono: [(Double, Double, Double)],
        isDark: Bool
    ) -> [(upper: Color, alt: Color)] {
        let denom = Double(max(1, count - 1))
        var out: [(upper: Color, alt: Color)] = []
        out.reserveCapacity(count)
        for j in 0..<count {
            let p = Double(j) / denom
            let barTime = fixedBarTime(at: p)
            let upper = ink(time: barTime, u: p, multi: multi, mono: mono, isDark: isDark)
            let alt = ink(time: barTime + 94.0, u: min(1.0, p + 0.14), multi: multi, mono: mono, isDark: isDark)
            out.append((upper, alt))
        }
        return out
    }

    static func drawStar(_ ctx: inout GraphicsContext, at pt: CGPoint, radius: Double, color: Color, opacity: Double = 1.0) {
        guard radius > 0.1, opacity > 0.005 else { return }
        var s = ctx
        s.opacity *= opacity
        s.translateBy(x: pt.x, y: pt.y)
        s.scaleBy(x: radius, y: radius)
        s.fill(unitStarPath, with: .color(color))
    }

    /// Spatially fixed pre-arranged sky time across normalized horizontal bar position `p ∈ [0, 1]`.
    static func fixedBarTime(at p: Double) -> Double {
        380.0 + unit(p) * 760.0
    }
}

#if os(macOS)
// Leave clicks and drags to SwiftUI. Only the wheel belongs to this small surface.
struct MoriWheel: NSViewRepresentable {
    let move: (Double) -> Void
    func makeNSView(context: Context) -> Wheel { Wheel() }
    func updateNSView(_ view: Wheel, context: Context) { view.move = move }
    final class Wheel: NSView {
        var move: ((Double) -> Void)?
        override func hitTest(_ point: NSPoint) -> NSView? {
            NSApp.currentEvent?.type == .scrollWheel ? super.hitTest(point) : nil
        }
        override func scrollWheel(with event: NSEvent) {
            let delta = abs(event.scrollingDeltaX) > abs(event.scrollingDeltaY) ? event.scrollingDeltaX : event.scrollingDeltaY
            if delta != 0 { move?(-Double(delta) * (event.hasPreciseScrollingDeltas ? 1 : 12)) }
        }
    }
}
#endif

#if os(iOS)
/// Horizontal-dominant touch recognizer overlay that yields vertical drags to ScrollView/Sheets
/// while capturing horizontal scrubs cleanly and reporting system cancellations.
struct MoriHorizontalTouchOverlay: UIViewRepresentable {
    let onTap: (CGPoint) -> Void
    let onDragBegan: (CGPoint) -> Void
    let onDragChanged: (_ location: CGPoint, _ translation: CGSize) -> Void
    let onDragEnded: (_ location: CGPoint, _ translation: CGSize) -> Void
    let onDragCancelled: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    func makeUIView(context: Context) -> UIView {
        let view = UIView(frame: .zero)
        view.backgroundColor = .clear
        view.isMultipleTouchEnabled = false

        let pan = UIPanGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.handlePan(_:)))
        pan.maximumNumberOfTouches = 1
        pan.cancelsTouchesInView = false
        pan.delaysTouchesBegan = false
        pan.delegate = context.coordinator

        let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.handleTap(_:)))
        tap.numberOfTapsRequired = 1
        tap.cancelsTouchesInView = false
        tap.require(toFail: pan)

        view.addGestureRecognizer(pan)
        view.addGestureRecognizer(tap)
        return view
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        context.coordinator.parent = self
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var parent: MoriHorizontalTouchOverlay
        private var startLocation: CGPoint = .zero

        init(parent: MoriHorizontalTouchOverlay) {
            self.parent = parent
        }

        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard let pan = gestureRecognizer as? UIPanGestureRecognizer, let view = pan.view else { return true }
            let t = pan.translation(in: view)
            if abs(t.x) > 0.1 || abs(t.y) > 0.1 {
                return abs(t.x) >= abs(t.y)
            }
            let v = pan.velocity(in: view)
            return abs(v.x) >= abs(v.y)
        }

        @objc func handleTap(_ tap: UITapGestureRecognizer) {
            guard tap.state == .ended, let view = tap.view else { return }
            parent.onTap(tap.location(in: view))
        }

        @objc func handlePan(_ pan: UIPanGestureRecognizer) {
            guard let view = pan.view else { return }
            let loc = pan.location(in: view)
            let t = pan.translation(in: view)
            let size = CGSize(width: t.x, height: t.y)
            switch pan.state {
            case .began:
                startLocation = CGPoint(x: loc.x - t.x, y: loc.y - t.y)
                parent.onDragBegan(startLocation)
                parent.onDragChanged(loc, size)
            case .changed:
                parent.onDragChanged(loc, size)
            case .ended:
                parent.onDragEnded(loc, size)
            case .cancelled, .failed:
                parent.onDragCancelled()
            default:
                break
            }
        }
    }
}
#endif

struct MoriDepthWave: View {
    let labels: [String]
    let accent: Color
    @Binding var selected: Int
    var zh: Bool = true
    var labelColor: Color? = nil
    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @Environment(\.colorScheme) private var colorScheme
    @AppStorage("mori.reduceMotion") private var appReduce = false
    @AppStorage("mori.multi") private var multi = true
    @AppStorage("mori.minimal") private var simple = false
    @State private var pose: Pose
    @State private var motionClock = MoriDisplayClock()
    @State private var contact: Int?
    @State private var wheelAt = 0.0
    @State private var barCount: Int
    @State private var lastDragStop: Int?
    @State private var dragged = false
    #if os(macOS)
    @GestureState private var touching = false
    @FocusState private var isFocused: Bool
    #endif
    private var still: Bool { sysReduce || appReduce }
    private var isDark: Bool { colorScheme == .dark }
    private static let pad = 8.0

    #if os(macOS)
    private static let defaultBarCount: Int = 48
    private static let readoutOffsetY: CGFloat = 4
    private static let readoutHeight: CGFloat = 18
    private static let readoutFontSize: CGFloat = 12.5
    private static let faceSize: CGFloat = 18
    private static let faceRestY: Double = 39
    private static let baselineY: Double = 80
    private static let maxBarH: Double = 26
    private static let barMinH: Double = 3.5
    private static let barWidth: Double = 2.4
    private static let barTickOpacity: Double = 0.10
    private static let markerOffsetY: CGFloat = 89
    private static let markerHeight: CGFloat = 12
    private static let dotSize: CGFloat = 3
    private static let activePillWidth: CGFloat = 10
    private static let totalHeight: CGFloat = 102
    private static let dragLift: Double = 3
    #else
    private static let defaultBarCount: Int = 58
    private static let readoutOffsetY: CGFloat = 12
    private static let readoutHeight: CGFloat = 22
    private static let readoutFontSize: CGFloat = 16
    private static let faceSize: CGFloat = 21
    private static let faceRestY: Double = 64
    private static let baselineY: Double = 122
    private static let maxBarH: Double = 38
    private static let barMinH: Double = 4.5
    private static let barWidth: Double = 3.0
    private static let barTickOpacity: Double = 0.15
    private static let markerOffsetY: CGFloat = 136
    private static let markerHeight: CGFloat = 14
    private static let dotSize: CGFloat = 3.5
    private static let activePillWidth: CGFloat = 12
    private static let totalHeight: CGFloat = 158
    private static let dragLift: Double = 9
    #endif

    private struct Pose {
        var x = 0.0, lift = 0.0, tilt = 0.0, press = 0.0, velocity = 0.0
        var bars: [Double] = []
        var tones: [Double] = []
    }

    init(labels: [String], accent: Color, selected: Binding<Int>, zh: Bool = true, labelColor: Color? = nil) {
        self.labels = labels
        self.accent = accent
        self._selected = selected
        self.zh = zh
        self.labelColor = labelColor
        let initialIndex = labels.isEmpty ? 0 : min(labels.count - 1, max(0, selected.wrappedValue))
        let count = Self.defaultBarCount
        self._barCount = State(initialValue: count)
        self._pose = State(initialValue: Self.restPose(Double(initialIndex), count: count, labelCount: labels.count))
    }

    private func targetBarCount(for width: CGFloat) -> Int {
        #if os(macOS)
        return 48
        #else
        return max(52, min(68, Int((width / 5.8).rounded())))
        #endif
    }

    var body: some View {
        let base = GeometryReader { geo in
            let width = max(1, geo.size.width)
            let pad = Self.pad
            let usable = max(1, width - pad * 2)
            let step = usable / Double(max(1, labels.count))
            let activeIndex = labels.isEmpty ? 0 : min(labels.count - 1, max(0, Int(pose.x.rounded())))
            let peakX = pad + (pose.x + 0.5) * step
            let mono = multi ? [] : MoriSkyWavePalette.monoRamp(accent: accent, isDark: isDark)
            let barColors = MoriSkyWavePalette.fixedBarColors(
                count: pose.bars.count,
                multi: multi,
                mono: mono,
                isDark: isDark
            )

            ZStack(alignment: .topLeading) {
                // Layer 1: Single centered active-level readout in upper open space (never covered by thumb)
                if labels.indices.contains(activeIndex) {
                    Text(labels[activeIndex])
                        .font(.system(size: Self.readoutFontSize, weight: .semibold))
                        .foregroundStyle(MoriStyle.ink)
                        .lineLimit(1)
                        .contentTransition(.numericText())
                        .animation(still ? nil : .easeOut(duration: 0.16), value: activeIndex)
                        .frame(width: width, height: Self.readoutHeight, alignment: .center)
                        .offset(y: Self.readoutOffsetY)
                        .allowsHitTesting(false)
                }

                // Layer 2: Fixed pre-arranged two-tone sky spectrum revealed strictly by Mori's active lantern
                Canvas { ctx, size in
                    let inner = max(1, size.width - pad * 2)
                    let count = pose.bars.count
                    guard count > 0 else { return }
                    let denom = Double(max(1, count - 1))
                    let ww = simple ? min(2.2, Self.barWidth) : Self.barWidth

                    for (j, rawH) in pose.bars.enumerated() {
                        let p = Double(j) / denom
                        let x = pad + inner * p
                        let ht = max(Self.barMinH * 0.75, rawH)
                        let top = Self.baselineY - ht
                        let tone = j < pose.tones.count ? pose.tones[j] : 0.0
                        let barPath = Path(roundedRect: CGRect(x: x - ww / 2, y: top, width: ww, height: ht), cornerRadius: ww / 2)

                        // Calm neutral tick smoothly recedes as the lantern reveals the fixed sky bar
                        ctx.fill(barPath, with: .color(MoriStyle.ink.opacity(Self.barTickOpacity * (1.0 - tone))))

                        guard tone > 0.008 else { continue }
                        let barTime = MoriSkyWavePalette.fixedBarTime(at: p)
                        let upperColor = barColors[j].upper
                        ctx.fill(barPath, with: .color(upperColor.opacity(tone)))

                        if !simple {
                            let altColor = barColors[j].alt
                            var clipped = ctx
                            clipped.clip(to: barPath)
                            let h1 = ht * (0.35 + 0.22 * cos(barTime * 0.037))
                            clipped.fill(
                                Path(CGRect(x: x - ww / 2, y: Self.baselineY - h1, width: ww, height: h1 + 1)),
                                with: .color(altColor.opacity(tone))
                            )
                            let h2 = ht * (0.15 + 0.10 * cos(barTime * 0.064))
                            clipped.fill(
                                Path(CGRect(x: x - ww / 2, y: Self.baselineY - h2, width: ww, height: h2 + 1)),
                                with: .color(altColor.opacity(tone * 0.58))
                            )

                            // Delicate ultra-fine micro-glints ONLY over illuminated flanking bars
                            let distFromPeak = abs(x - peakX)
                            #if os(macOS)
                            let minGlintDist = 14.0, maxGlintDist = 66.0
                            #else
                            let minGlintDist = 17.0, maxGlintDist = 88.0
                            #endif
                            if tone > 0.22 && distFromPeak > minGlintDist && distFromPeak < maxGlintDist {
                                for a in 1...3 {
                                    let rVal = (sin(Double(j) * 27.11 + Double(a) * 91.5) + 1.0) * 0.5
                                    guard rVal >= 0.34 else { continue }
                                    let sq = 1.0 + rVal * 0.5
                                    let py = top - Double(a) * (2.6 + rVal * 3.4)
                                    let alpha = tone * (0.78 - 0.18 * Double(a))
                                    ctx.fill(
                                        Path(CGRect(x: x - sq / 2, y: py - sq / 2, width: sq, height: sq)),
                                        with: .color(upperColor.opacity(alpha))
                                    )
                                }
                            }
                        }
                    }

                    // 3 petite delicate concave 4-point stars flanking Mori's active illuminated crest
                    if !simple {
                        #if os(macOS)
                        let starSpecs: [(Double, Double, Double)] = [
                            (-36.0, 0.40, 2.6),
                            (-18.0, 0.18, 2.2),
                            (26.0, 0.24, 3.0),
                        ]
                        #else
                        let starSpecs: [(Double, Double, Double)] = [
                            (-48.0, 0.42, 3.4),
                            (-24.0, 0.18, 2.7),
                            (34.0, 0.24, 3.9),
                        ]
                        #endif
                        let minX = pad + 8.0
                        let maxX = size.width - pad - 8.0
                        let skyTop = Self.baselineY - Self.maxBarH - 8.0
                        for (dx, yFrac, r) in starSpecs {
                            let sx = peakX + dx
                            guard sx >= minX && sx <= maxX else { continue }
                            let edgeDist = min(sx - minX, maxX - sx)
                            let starAlpha = unit(edgeDist / 16.0)
                            guard starAlpha > 0.05 else { continue }
                            let sp = unit((sx - pad) / inner)
                            let starTime = MoriSkyWavePalette.fixedBarTime(at: sp)
                            let col = MoriSkyWavePalette.ink(
                                time: starTime,
                                u: sp,
                                multi: multi,
                                mono: mono,
                                isDark: isDark
                            )
                            MoriSkyWavePalette.drawStar(
                                &ctx,
                                at: CGPoint(x: sx, y: skyTop + yFrac * Self.maxBarH),
                                radius: r,
                                color: col,
                                opacity: starAlpha
                            )
                        }
                    }
                }
                .allowsHitTesting(false)

                // Crisp dark ink Mori mascot riding the illuminated crest
                MoriMark().frame(width: Self.faceSize, height: Self.faceSize)
                    .scaleEffect(x: 1 + pose.press, y: 1 - pose.press, anchor: .bottom)
                    .rotationEffect(.degrees(6.0 + pose.tilt))
                    .position(x: peakX, y: Self.faceRestY - pose.lift)
                    .transaction { $0.animation = nil }
                    .allowsHitTesting(false)

                // Layer 3: Minimalist stop-position markers directly beneath each stop crest
                HStack(spacing: 0) {
                    ForEach(labels.indices, id: \.self) { i in
                        let current = i == activeIndex
                        Capsule()
                            .fill(current ? MoriStyle.ink : MoriStyle.ink.opacity(0.20))
                            .frame(width: current ? Self.activePillWidth : Self.dotSize, height: Self.dotSize)
                            .frame(width: step, height: Self.markerHeight)
                    }
                }
                .padding(.horizontal, pad)
                .offset(y: Self.markerOffsetY)
                .animation(still ? nil : .spring(response: 0.28, dampingFraction: 0.82), value: activeIndex)
                .allowsHitTesting(false)
            }
            .contentShape(Rectangle())
            #if os(macOS)
            .gesture(DragGesture(minimumDistance: 0).updating($touching) { _, state, _ in state = true }
                .onChanged { g in
                    isFocused = true
                    guard abs(g.translation.width) >= 3 || contact != nil else { return }
                    if contact == nil { contact = selected; motionClock.stop() }
                    let x = min(Double(max(0, labels.count - 1)), max(0, (g.location.x - pad) / step - 0.5))
                    pose = rest(x, count: barCount); pose.lift = still ? 0 : Self.dragLift
                }
                .onEnded { g in
                    let snap = contact != nil
                    let x = snap ? pose.x : (g.location.x - pad) / step - 0.5
                    contact = nil
                    choose(Int(x.rounded()), snap: snap)
                })
            .overlay(MoriWheel { delta in
                let now = ProcessInfo.processInfo.systemUptime
                guard now - wheelAt > 0.16 else { return }
                wheelAt = now; choose(selected + (delta > 0 ? 1 : -1))
            })
            #else
            .overlay {
                MoriHorizontalTouchOverlay(
                    onTap: { pt in
                        let x = min(Double(max(0, labels.count - 1)), max(0, (pt.x - pad) / step - 0.5))
                        choose(Int(x.rounded()), snap: false)
                    },
                    onDragBegan: { _ in
                        contact = selected
                        lastDragStop = selected
                        dragged = false
                    },
                    onDragChanged: { loc, translation in
                        guard dragged || abs(translation.width) >= max(3, abs(translation.height)) else { return }
                        dragged = true
                        if motionClock.isRunning { motionClock.stop() }
                        let x = min(Double(max(0, labels.count - 1)), max(0, (loc.x - pad) / step - 0.5))
                        let nearest = Int(x.rounded())
                        if nearest != lastDragStop {
                            lastDragStop = nearest
                            ChromaticHaptics.soft()
                        }
                        pose = rest(x, count: barCount)
                        pose.lift = still ? 0 : Self.dragLift
                    },
                    onDragEnded: { loc, _ in
                        let didDrag = dragged
                        let x = didDrag ? pose.x : min(Double(max(0, labels.count - 1)), max(0, (loc.x - pad) / step - 0.5))
                        contact = nil
                        lastDragStop = nil
                        dragged = false
                        choose(Int(x.rounded()), snap: didDrag)
                    },
                    onDragCancelled: {
                        let original = contact ?? selected
                        contact = nil
                        lastDragStop = nil
                        dragged = false
                        choose(original, snap: true)
                    }
                )
            }
            #endif
            .onAppear {
                let n = targetBarCount(for: width)
                syncPoseWithoutAnimation(Double(selected), count: n)
            }
            .onChange(of: width) { _, nextWidth in
                let n = targetBarCount(for: nextWidth)
                guard n != barCount else { return }
                if contact == nil && !motionClock.isRunning {
                    syncPoseWithoutAnimation(Double(selected), count: n)
                } else {
                    var tx = Transaction()
                    tx.disablesAnimations = true
                    withTransaction(tx) {
                        barCount = n
                    }
                }
            }
        }
        .frame(height: Self.totalHeight)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(zh ? "思考深度" : "Thinking depth")
        .accessibilityValue(labels.indices.contains(selected) ? labels[selected] : "")
        .accessibilityAdjustableAction { choose(selected + ($0 == .increment ? 1 : -1)) }
        .onChange(of: selected) { _, value in
            if contact == nil && !motionClock.isRunning {
                syncPoseWithoutAnimation(Double(value), count: barCount)
            }
        }
        .onChange(of: labels.count) { _, _ in
            motionClock.stop()
            syncPoseWithoutAnimation(Double(selected), count: barCount)
        }
        .onDisappear { motionClock.stop() }

        #if os(macOS)
        base
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(accent.opacity(isFocused ? 0.42 : 0), lineWidth: 1.4))
            .focusable().focused($isFocused).focusEffectDisabled()
            .onMoveCommand { direction in choose(selected + (direction == .left || direction == .down ? -1 : 1)) }
            .onChange(of: touching) { _, down in
                guard !down else { return }
                DispatchQueue.main.async {
                    if !touching, let original = contact { contact = nil; choose(original, snap: true) }
                }
            }
        #else
        base
        #endif
    }

    private func floorHeight(_ j: Int) -> Double {
        let scale = Self.maxBarH / 26.5
        return max(Self.barMinH * 0.8, (3.6 + 1.4 * pow(sin(Double(j) * 0.82), 2)) * scale)
    }

    private func syncPoseWithoutAnimation(_ targetX: Double, count n: Int) {
        var tx = Transaction()
        tx.disablesAnimations = true
        withTransaction(tx) {
            barCount = n
            pose = rest(targetX, count: n)
        }
    }

    private func rest(_ x: Double, count n: Int) -> Pose {
        Self.restPose(x, count: n, labelCount: labels.count)
    }

    private static func restPose(_ x: Double, count n: Int, labelCount: Int) -> Pose {
        let total = max(2, n)
        let maxIdx = Double(max(0, labelCount - 1))
        let safeX = min(maxIdx, max(0, x))
        let scaledX = labelCount > 1 ? (safeX / Double(labelCount - 1)) * 3.0 : 1.5
        let center = (safeX + 0.5) / Double(max(1, labelCount))
        let scale = Self.maxBarH / 26.5
        var bars: [Double] = []
        var tones: [Double] = []
        bars.reserveCapacity(total)
        tones.reserveCapacity(total)
        for j in 0..<total {
            let p = Double(j) / Double(total - 1)
            let d = abs(p - center)
            let peak = exp(-90 * d * d)
            let ring = pow(0.5 + 0.5 * cos(d * 29), 2)
            let ripple = (4.0 + scaledX * 2.1) * ring * exp(-d * 3.0)
            let rawH = 3.2 + ripple + 13.5 * peak + 1.8 * pow(sin(Double(j) * 0.82 + scaledX), 2)
            let h = max(Self.barMinH, rawH * scale)
            let tone = unit(0.90 * peak + 0.10 * ring + 0.20 * exp(-d * 5.0) * (1.0 - peak))
            bars.append(h)
            tones.append(tone)
        }
        return Pose(x: safeX, bars: bars, tones: tones)
    }

    private func choose(_ index: Int, snap: Bool = false) {
        guard !labels.isEmpty else { return }
        let target = min(labels.count - 1, max(0, index))
        guard snap || target != selected else { return }
        let count = max(2, barCount)
        let start = pose, end = rest(Double(target), count: count), redirect = motionClock.isRunning
        motionClock.stop()
        let changed = target != selected
        selected = target
        #if os(iOS)
        if snap || changed { ChromaticHaptics.soft() }
        #endif
        guard !still, start.bars.count == count, start.tones.count == count else { pose = end; return }
        let dx = end.x - start.x, distance = abs(dx)
        if !redirect && distance < 0.001 { pose = end; return }
        let prep = redirect ? 0.0 : 44.0, flight = 185 + 36 * (distance - 1)
        let hop = min(12, 10 * (0.88 + 0.12 * distance)) * min(1, distance * 1.6)
        let tangent = dx * start.velocity > 0 ? min(1.7, start.velocity * flight / dx) : 0
        let began = MoriDisplayClock.now()
        let hScale = Self.maxBarH / 26.5
        motionClock.start { now in
            let ms = max(0, now - began) * 1000
            let land = ms - prep - flight
            if snap ? ms >= 125 : land >= 192 {
                pose = rest(Double(selected), count: barCount)
                return false
            }
            if snap {
                let t = ms / 125
                let r = pow(1 - t, 3)
                pose = rest(end.x - dx * r, count: count)
                pose.lift = start.lift * r
                pose.tilt = start.tilt * r
                pose.press = start.press * r + 0.038 * pulse((t - 0.75) * 4)
            } else {
                let t = unit((ms - prep) / flight), r = 1 - t
                let load = prep > 0 ? smooth(ms / prep) * (1 - smooth(t / 0.16)) : 0
                let fall = pow(max(0, sin(.pi * unit(land / 95))), 1.5), spring = pulse((land - 79) / 103)
                let impact = 6 * fall - 1.7 * spring, arc = 4 * t * r, carry = start.lift * r * r
                var next = end
                next.x = min(Double(max(0, labels.count - 1)), max(0, start.x + dx * (0.38 * t + 0.62 * smooth(t) + tangent * t * r * r)))
                next.velocity = (t > 0 && t < 1) ? dx * (0.38 + 3.72 * t * r + tangent * r * (1 - 3 * t)) / flight : 0
                next.lift = carry + arc * max(0, hop - max(0, carry)) - 2.7 * load - impact
                next.tilt = start.tilt * r * r + (dx > 0 ? 11 : -11) * arc
                next.press = start.press * r * r + 0.11 * load - 0.047 * arc + 0.135 * fall - 0.04 * spring
                let release = 1 - smooth(t / 0.59), rise = smooth((t - 0.42) / 0.55)
                let catchUp = rise * (1 - smooth((land - 48) / 122)), wave = unit((land - 18) / 165)
                for j in next.bars.indices {
                    let p = Double(j) / Double(count - 1), base = floorHeight(j)
                    let d = abs(p - (end.x + 0.5) / Double(labels.count))
                    let gap = p - (start.x + 0.5) / Double(labels.count)
                    let old = start.bars[j] - base - 2.7 * hScale * load * exp(-gap * gap * 170)
                    let cushion = ((Self.maxBarH - end.bars[j]) * catchUp - impact * hScale) * exp(-d * d * 240)
                    let echo = 3.6 * hScale * pulse(wave) * exp(-465 * pow(d - 0.04 - 0.31 * wave, 2))
                    next.bars[j] = max(Self.barMinH * 0.75, base + old * release + (end.bars[j] - base) * rise + cushion + echo)
                    next.tones[j] = unit(start.tones[j] * release + end.tones[j] * rise + echo * 0.06)
                }
                pose = next
            }
            return true
        }
    }
}

#if DEBUG
private enum MoriThinkingDebugClock {
    static let fixedElapsed: Double? = {
        let args = ProcessInfo.processInfo.arguments
        guard let idx = args.firstIndex(of: "-mori-thinking-t"),
              idx + 1 < args.count,
              let value = Double(args[idx + 1]),
              value.isFinite, value >= 0 else {
            return nil
        }
        return value
    }()
}
#endif

private struct MoriThinkingBud: Sendable {
    let x: Double
    let y: Double
    let u: Double
    let tip: Bool
    let turn: Double
    let r: Double
    let radius: Double
    let delay: Double
    let colorIndex: Int
    let centerVariant: Int
}

private struct MoriThinkingLayout: @unchecked Sendable {
    let boxSize: CGSize
    let textWidth: CGFloat
    let padX: CGFloat
    let baselineFromTop: CGFloat
    let visualCenterY: CGFloat
    let maskScale: CGFloat
    let maskImage: CGImage?
    let maskSwiftUIImage: Image?
    let buds: [MoriThinkingBud]
}

@MainActor
private enum MoriThinkingGlyphCache {
    private static var cache: [Bool: MoriThinkingLayout] = [:]

    static func layout(compact: Bool) -> MoriThinkingLayout {
        if let existing = cache[compact] { return existing }
        let built = build(compact: compact)
        cache[compact] = built
        return built
    }

    private static func makeFont(size: CGFloat) -> CTFont {
        #if os(iOS)
        return UIFont.systemFont(ofSize: size, weight: .semibold) as CTFont
        #else
        return NSFont.systemFont(ofSize: size, weight: .semibold) as CTFont
        #endif
    }

    private static func build(compact: Bool) -> MoriThinkingLayout {
        let word = "Thinking..."
        let fontSize: CGFloat = compact ? 12.5 : 13.5
        let font = makeFont(size: fontSize)
        let padX: CGFloat = 5.0
        let boxHeight: CGFloat = 32.0
        let scale: CGFloat = 4.0

        let blackColor = CGColor(colorSpace: CGColorSpaceCreateDeviceRGB(), components: [0, 0, 0, 1])!
        let attrs: [CFString: Any] = [
            kCTFontAttributeName: font,
            kCTForegroundColorAttributeName: blackColor,
        ]
        let attrStr = CFAttributedStringCreate(nil, word as CFString, attrs as CFDictionary)!
        let line = CTLineCreateWithAttributedString(attrStr)

        var ascent: CGFloat = 0
        var descent: CGFloat = 0
        var leading: CGFloat = 0
        let rawTextWidth = CGFloat(CTLineGetTypographicBounds(line, &ascent, &descent, &leading))
        let textWidth = ceil(rawTextWidth)
        let boxWidth = textWidth + padX * 2
        let capHeight = max(CTFontGetCapHeight(font), ascent * 0.72)
        let xHeight = max(CTFontGetXHeight(font), capHeight * 0.72)
        let baselineFromTop: CGFloat = 21.5
        let visualCenterY = baselineFromTop - capHeight * 0.5

        let pw = max(1, Int(ceil(boxWidth * scale)))
        let ph = max(1, Int(ceil(boxHeight * scale)))
        var bytes = [UInt8](repeating: 0, count: pw * ph * 4)
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue

        var cgImage: CGImage?
        bytes.withUnsafeMutableBytes { rawBuf in
            guard let base = rawBuf.baseAddress,
                  let ctx = CGContext(
                      data: base,
                      width: pw,
                      height: ph,
                      bitsPerComponent: 8,
                      bytesPerRow: pw * 4,
                      space: colorSpace,
                      bitmapInfo: bitmapInfo
                  ) else { return }
            ctx.setAllowsAntialiasing(true)
            ctx.setShouldAntialias(true)
            ctx.setAllowsFontSmoothing(false)
            ctx.setAllowsFontSubpixelPositioning(true)
            ctx.setShouldSubpixelPositionFonts(true)
            ctx.scaleBy(x: scale, y: scale)
            ctx.textMatrix = .identity
            ctx.textPosition = CGPoint(x: padX, y: boxHeight - baselineFromTop)
            CTLineDraw(line, ctx)
            cgImage = ctx.makeImage()
        }

        // Deterministic LCG PRNG (seed = 169 matching verify.js)
        var seed: UInt32 = 169
        func rand() -> Double {
            seed = seed &* 1664525 &+ 1013904223
            return Double(seed) / 4294967296.0
        }

        @inline(__always)
        func alphaAt(_ px: Int, _ py: Int) -> Int {
            guard px >= 0 && px < pw && py >= 0 && py < ph else { return 0 }
            return Int(bytes[(py * pw + px) * 4 + 3])
        }

        struct SamplePoint {
            let x: Double
            let y: Double
            let weight: Double
        }

        var points: [SamplePoint] = []
        points.reserveCapacity(pw * ph / 6)
        for py in 0..<ph {
            for px in 0..<pw {
                if alphaAt(px, py) < 180 { continue }
                var weight = 0
                for j in -2...2 {
                    for i in -2...2 where i * i + j * j <= 5 {
                        weight += alphaAt(px + i, py + j)
                    }
                }
                points.append(SamplePoint(
                    x: (Double(px) + 0.5) / Double(scale),
                    y: (Double(py) + 0.5) / Double(scale),
                    weight: Double(weight) + rand() * 36.0
                ))
            }
        }
        points.sort { $0.weight > $1.weight }

        @inline(__always)
        func distSq(_ ax: Double, _ ay: Double, _ bx: Double, _ by: Double) -> Double {
            let dx = ax - bx, dy = ay - by
            return dx * dx + dy * dy
        }

        struct RawBud {
            let x: Double
            let y: Double
            let tip: Bool
        }

        var rawBuds: [RawBud] = []
        rawBuds.reserveCapacity(180)
        let compactRatio = compact ? (12.5 / 13.5) : 1.0
        let compactRatioSq = compactRatio * compactRatio

        if !points.isEmpty {
            // Terminal and corner hero landmarks across every letter in "Thinking..."
            let topCapY = Double(baselineFromTop - capHeight * 0.92)
            let topXY = Double(baselineFromTop - xHeight * 0.88)
            let footY = Double(baselineFromTop - 1.0)
            let descY = Double(baselineFromTop + max(descent * 0.72, 2.2))

            let landmarks: [(Int, Double, Double)] = [
                (0, 0.14, topCapY),  // T top-left
                (0, 0.86, topCapY),  // T top-right
                (0, 0.50, footY),    // T foot
                (1, 0.18, topCapY),  // h ascender
                (1, 0.82, topXY),    // h arch
                (1, 0.82, footY),    // h foot
                (2, 0.50, topCapY),  // i dot
                (3, 0.78, topXY),    // n arch
                (3, 0.20, footY),    // n foot
                (4, 0.18, topCapY),  // k ascender
                (4, 0.84, topXY),    // k upper arm
                (4, 0.86, footY),    // k leg foot
                (5, 0.50, topCapY),  // i dot
                (6, 0.52, topXY),    // 2nd n arch
                (6, 0.82, footY),    // 2nd n foot
                (7, 0.50, topXY),    // g bowl top
                (7, 0.45, descY),    // g descender
                (8, 0.50, footY),    // . 1
                (9, 0.50, footY),    // . 2
                (10, 0.50, footY),   // . 3
            ]

            let tipMinDistSq = 6.6 * compactRatioSq
            for (charIdx, ratio, targetY) in landmarks {
                let left = Double(padX) + Double(CTLineGetOffsetForStringIndex(line, charIdx, nil))
                let right = Double(padX) + Double(CTLineGetOffsetForStringIndex(line, charIdx + 1, nil))
                let targetX = left + (right - left) * ratio
                var best = points[0]
                var bestD = distSq(best.x, best.y, targetX, targetY)
                for p in points {
                    let d = distSq(p.x, p.y, targetX, targetY)
                    if d < bestD {
                        bestD = d
                        best = p
                    }
                }
                if bestD < 24.0 && rawBuds.allSatisfy({ distSq(best.x, best.y, $0.x, $0.y) > tipMinDistSq }) {
                    rawBuds.append(RawBud(x: best.x, y: best.y, tip: true))
                }
            }

            // Densely pack 120–180 overlapping florets along the entire body of every stroke
            let nearTipSq = 1.75 * compactRatioSq
            let bodyMinSq = 1.05 * compactRatioSq
            for p in points {
                if rawBuds.count >= 180 { break }
                var ok = true
                for b in rawBuds {
                    if distSq(p.x, p.y, b.x, b.y) <= (b.tip ? nearTipSq : bodyMinSq) {
                        ok = false
                        break
                    }
                }
                if ok {
                    rawBuds.append(RawBud(x: p.x, y: p.y, tip: false))
                }
            }
        }

        // Assign organic radii, delays, and neighbor-contrasting floral colors
        let usableWidth = max(1.0, Double(boxWidth) - Double(padX) * 2.0)
        let midY = Double(visualCenterY)
        var buds: [MoriThinkingBud] = []
        buds.reserveCapacity(rawBuds.count)

        for raw in rawBuds {
            let u = unit((raw.x - Double(padX)) / usableWidth)
            let turn = rand() * Double.pi * 2.0
            let r = rand()
            let radius = compactRatio * (raw.tip ? (1.68 + 0.56 * r) : (0.94 + 0.64 * r))
            let delay = 490.0 + 2180.0 * u + abs(midY - raw.y) * 8.5 + rand() * 44.0

            // Collect immediate neighbors' colors so adjacent flowers contrast vividly
            var blocked = Set<Int>()
            for prev in buds {
                if distSq(raw.x, raw.y, prev.x, prev.y) < 7.8 {
                    blocked.insert(prev.colorIndex)
                    if blocked.count >= 3 { break }
                }
            }
            // Weighted 7-color floral wheel (allow crisp white mostly on medium/hero blooms)
            let allowWhite = radius >= 1.24
            var chosenColor = Int(rand() * Double(allowWhite ? 7 : 6)) % (allowWhite ? 7 : 6)
            if blocked.contains(chosenColor) {
                let candidates = (0..<(allowWhite ? 7 : 6)).filter { !blocked.contains($0) }
                if !candidates.isEmpty {
                    chosenColor = candidates[Int(rand() * Double(candidates.count)) % candidates.count]
                }
            }
            let centerVariant = Int(rand() * 3.0) % 3

            buds.append(MoriThinkingBud(
                x: raw.x,
                y: raw.y,
                u: u,
                tip: raw.tip,
                turn: turn,
                r: r,
                radius: radius,
                delay: delay,
                colorIndex: chosenColor,
                centerVariant: centerVariant
            ))
        }

        return MoriThinkingLayout(
            boxSize: CGSize(width: boxWidth, height: boxHeight),
            textWidth: textWidth,
            padX: padX,
            baselineFromTop: baselineFromTop,
            visualCenterY: visualCenterY,
            maskScale: scale,
            maskImage: cgImage,
            maskSwiftUIImage: cgImage.map { Image(decorative: $0, scale: scale) },
            buds: buds
        )
    }
}

struct MoriThinking: View {
    let style: Int
    let accent: Color
    let file: String?
    var compact: Bool = false
    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @AppStorage("mori.reduceMotion") private var appReduce = false
    @Environment(\.scenePhase) private var phase
    @Environment(\.moriSurfaceVisible) private var surfaceVisible
    @Environment(\.colorScheme) private var colorScheme
    @AppStorage("mori.multi") private var multi = true
    @State private var began = Date()

    private var still: Bool { sysReduce || appReduce }
    private var iconSize: CGFloat { compact ? 16 : 19 }
    private var isDark: Bool { colorScheme == .dark }

    private static let unitFlowerPath: Path = {
        var path = Path()
        for i in 0..<5 {
            let a = Double(i) * (2.0 * .pi / 5.0)
            let cx = cos(a) * 0.54
            let cy = sin(a) * 0.54
            let petal = Path(ellipseIn: CGRect(x: -0.50, y: -0.36, width: 1.00, height: 0.72))
            let t = CGAffineTransform(translationX: cx, y: cy).rotated(by: a)
            path.addPath(petal, transform: t)
        }
        return path
    }()

    private static let unitCenterPath = Path(ellipseIn: CGRect(x: -0.30, y: -0.30, width: 0.60, height: 0.60))
    private static let unitCirclePath = Path(ellipseIn: CGRect(x: -1, y: -1, width: 2, height: 2))
    private static let unitSquarePath = Path(CGRect(x: -0.5, y: -0.5, width: 1, height: 1))
    private static let unitShedPetalPath = Path(ellipseIn: CGRect(x: -0.48, y: -0.94, width: 0.96, height: 1.88))

    private static let unitStarPath: Path = {
        var p = Path()
        p.move(to: CGPoint(x: -1, y: 0))
        p.addQuadCurve(to: CGPoint(x: 0, y: -1), control: .zero)
        p.addQuadCurve(to: CGPoint(x: 1, y: 0), control: .zero)
        p.addQuadCurve(to: CGPoint(x: 0, y: 1), control: .zero)
        p.addQuadCurve(to: CGPoint(x: -1, y: 0), control: .zero)
        p.closeSubpath()
        return p
    }()

    #if os(macOS)
    @Environment(\.controlActiveState) private var controlActiveState
    #endif

    private var isWindowActive: Bool {
        #if os(macOS)
        return controlActiveState == .key || controlActiveState == .active
        #else
        return phase == .active
        #endif
    }

    var body: some View {
        let running = file == nil && !still && phase == .active && isWindowActive && surfaceVisible
        Group {
            if running {
                let layout = MoriThinkingGlyphCache.layout(compact: compact)
                let tones = resolveTones()
                let floral = resolveFloralPalette(tones: tones)
                #if DEBUG
                if let fixed = MoriThinkingDebugClock.fixedElapsed {
                    animatedStage(layout: layout, elapsed: fixed, tones: tones, floral: floral)
                } else {
                    TimelineView(.animation(minimumInterval: 1 / 30)) { tick in
                        animatedStage(layout: layout, elapsed: max(0, tick.date.timeIntervalSince(began)), tones: tones, floral: floral)
                    }
                }
                #else
                TimelineView(.animation(minimumInterval: 1 / 30)) { tick in
                    animatedStage(layout: layout, elapsed: max(0, tick.date.timeIntervalSince(began)), tones: tones, floral: floral)
                }
                #endif
            } else {
                HStack(spacing: 7) {
                    MoriMark(mood: .thinking).frame(width: iconSize, height: iconSize)
                    if let file {
                        Text(file).lineLimit(1).truncationMode(.middle).transition(.opacity)
                    } else {
                        Text("Thinking...")
                    }
                }
            }
        }
        .font(.system(size: compact ? 12.5 : 13.5, weight: .medium))
        .foregroundStyle(MoriStyle.secondary)
        .animation(still ? nil : .easeInOut(duration: 0.26), value: file)
    }

    private func animatedStage(layout: MoriThinkingLayout, elapsed: Double, tones: [Color], floral: [Color]) -> some View {
        let kind = min(2, max(0, style))
        let iconLift = kind == 2 ? resonanceIconLift(elapsed: elapsed) : 0
        let gap: CGFloat = 7
        let extraWordBreathing: CGFloat = 4
        let wordSlotWidth = layout.textWidth + extraWordBreathing
        let baseWidth = iconSize + gap + wordSlotWidth
        let baseHeight = iconSize
        let padH: CGFloat = 26
        let padV: CGFloat = 24
        let canvasSize = CGSize(width: baseWidth + padH * 2, height: baseHeight + padV * 2)
        let iconCenter = CGPoint(x: padH + iconSize / 2, y: padV + iconSize / 2 - iconLift)
        let wordOrigin = CGPoint(
            x: padH + iconSize + gap + extraWordBreathing - layout.padX,
            y: padV + iconSize / 2 - layout.visualCenterY
        )

        return HStack(spacing: gap) {
            MoriMark(mood: .thinking)
                .frame(width: iconSize, height: iconSize)
                .scaleEffect(1 + (iconLift > 0 ? iconLift * 0.025 : 0))
                .offset(y: -iconLift)
            Color.clear
                .frame(width: wordSlotWidth, height: iconSize)
        }
        .frame(width: baseWidth, height: baseHeight)
        .background {
            if kind != 1 {
                Canvas { ctx, _ in
                    paintHalo(
                        &ctx,
                        center: iconCenter,
                        elapsed: elapsed,
                        haloStrength: kind == 0 ? 0.65 : 0.87,
                        tones: tones
                    )
                }
                .frame(width: canvasSize.width, height: canvasSize.height)
                .allowsHitTesting(false)
            }
        }
        .overlay {
            Canvas { ctx, _ in
                paintForeground(
                    &ctx,
                    kind: kind,
                    layout: layout,
                    iconCenter: iconCenter,
                    wordOrigin: wordOrigin,
                    elapsed: elapsed,
                    tones: tones,
                    floral: floral
                )
            }
            .frame(width: canvasSize.width, height: canvasSize.height)
            .allowsHitTesting(false)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Thinking...")
    }

    private func resonanceIconLift(elapsed: Double) -> Double {
        let period = 3.1
        let u = elapsed.truncatingRemainder(dividingBy: period) / period
        let wave = (1 - cos(2 * .pi * u)) / 2
        let strength = exp(-42 * pow(-0.08 - wave, 2))
        return 2.4 * strength
    }

    // MARK: - Palette Resolution

    /// 5-tone palette matching verify.js `pal()` + dark-mode lift (`mix(col, #ffffff, 0.34)`).
    private func resolveTones() -> [Color] {
        let raw: [(Double, Double, Double)]
        if multi {
            raw = [0xF58455, 0xFA6B94, 0xAF82FB, 0x6757EE, 0x315CE0].map(rgbFromHex)
        } else {
            let c = resolveColorRGB(accent, isDark: isDark)
            raw = [
                mixRGB(c, (1, 1, 1), 0.51),
                mixRGB(c, (1, 1, 1), 0.28),
                c,
                mixRGB(c, (0, 0, 0), 0.09),
                mixRGB(c, (0, 0, 0), 0.26),
            ]
        }
        return raw.map { col in
            colorFromRGB(isDark ? mixRGB(col, (1, 1, 1), 0.34) : col)
        }
    }

    /// 7-color joyful floral palette matching the Growth bloom target screenshot (or 5 mono shades).
    private func resolveFloralPalette(tones: [Color]) -> [Color] {
        guard multi else { return tones }
        if isDark {
            return [
                Color(hex: 0x52A0FF), // Sky Blue
                Color(hex: 0x47D8AD), // Fresh Mint / Teal
                Color(hex: 0xFF9E5E), // Warm Tangerine / Coral
                Color(hex: 0xFFB4D4), // Sakura Pink
                Color(hex: 0xFFD860), // Sunny Gold
                Color(hex: 0xB39DFF), // Iris Lavender
                Color(hex: 0xF4F0FF), // Crisp Petal White (dark-adapted)
            ]
        }
        return [
            Color(hex: 0x3988F5), // Sky Blue
            Color(hex: 0x34C49A), // Fresh Mint / Teal
            Color(hex: 0xF68C48), // Warm Tangerine / Coral
            Color(hex: 0xF9A8C9), // Sakura Pink
            Color(hex: 0xFFCF48), // Sunny Gold
            Color(hex: 0x9D84FA), // Iris Lavender
            Color(hex: 0xFFFFFF), // Crisp Petal White
        ]
    }

    private func centerColor(for colorIndex: Int, variant: Int) -> Color {
        guard multi else { return .white }
        let gold = Color(hex: 0xFFE169)
        let coral = Color(hex: 0xF68449)
        let sakura = Color(hex: 0xF9A8C9)
        switch colorIndex {
        case 2: // Tangerine
            return variant == 0 ? gold : (variant == 1 ? .white : sakura)
        case 4: // Sunny Gold
            return variant == 0 ? coral : .white
        case 6: // Crisp White
            return variant == 0 ? coral : gold
        default: // Sky Blue, Mint, Sakura, Iris
            return variant == 2 ? .white : gold
        }
    }

    // MARK: - Primitive Drawing

    private func drawStar(_ ctx: inout GraphicsContext, at pt: CGPoint, radius: Double, color: Color, opacity: Double) {
        guard opacity > 0.005, radius > 0.05 else { return }
        var s = ctx
        s.opacity *= opacity
        s.translateBy(x: pt.x, y: pt.y)
        s.scaleBy(x: radius, y: radius)
        s.fill(Self.unitStarPath, with: .color(color))
    }

    private func drawDot(_ ctx: inout GraphicsContext, at pt: CGPoint, radius: Double, color: Color, opacity: Double) {
        guard opacity > 0.005, radius > 0.05 else { return }
        var d = ctx
        d.opacity *= opacity
        d.translateBy(x: pt.x, y: pt.y)
        d.scaleBy(x: radius, y: radius)
        d.fill(Self.unitCirclePath, with: .color(color))
    }

    private func drawFlower(
        _ ctx: inout GraphicsContext,
        at pt: CGPoint,
        size: Double,
        angle: Double,
        petalColor: Color,
        centerColor: Color,
        isWhitePetal: Bool
    ) {
        guard size > 0.04 else { return }
        var f = ctx
        f.translateBy(x: pt.x, y: pt.y)
        f.rotate(by: .radians(angle))
        f.scaleBy(x: size, y: size)
        f.fill(Self.unitFlowerPath, with: .color(petalColor))
        if isWhitePetal && !isDark {
            f.stroke(
                Self.unitFlowerPath,
                with: .color(Color(hex: 0xC8D0E4).opacity(0.45)),
                lineWidth: 0.24 / max(size, 0.5)
            )
        }
        if size > 0.68 {
            f.fill(Self.unitCenterPath, with: .color(centerColor))
        }
    }

    // MARK: - Background Orbiting Halo (Modes 0 & 2)

    private func paintHalo(
        _ ctx: inout GraphicsContext,
        center: CGPoint,
        elapsed: Double,
        haloStrength: Double,
        tones: [Color]
    ) {
        let haloScale = Double(iconSize) / 21.0
        let rightCutoff = Double(iconSize) * 0.86
        let count = 23
        for i in 0..<count {
            let fi = Double(i)
            let a = fi * 2.4 + elapsed * (1.12 + 0.18 * sin(fi * 7.0))
            let p = (1.0 + cos(elapsed * 5.0 + fi * 4.0)) * 0.5
            let r = (12.2 + 4.4 * p + 1.8 * sin(fi * 3.0 + elapsed * 3.5) + (1.0 - smooth(elapsed / 0.55)) * 5.0) * haloScale
            let dx = cos(a) * r
            let dy = sin(a) * r
            let rightFade = unit((rightCutoff - dx) / 4.0)
            let alpha = haloStrength * (0.45 + 0.55 * p) * rightFade
            guard alpha > 0.01 else { continue }
            let col = tones[i % tones.count]
            let pt = CGPoint(x: center.x + dx, y: center.y + dy)
            if i % 6 == 0 {
                drawStar(&ctx, at: pt, radius: (2.6 + p * 1.55) * haloScale, color: col, opacity: alpha)
            } else {
                let sz = (1.35 + 1.35 * p) * haloScale
                var sq = ctx
                sq.opacity *= alpha
                sq.translateBy(x: pt.x, y: pt.y)
                sq.scaleBy(x: sz, y: sz)
                sq.fill(Self.unitSquarePath, with: .color(col))
            }
        }
    }

    // MARK: - Foreground Canvas (All 3 Modes)

    private func paintForeground(
        _ ctx: inout GraphicsContext,
        kind: Int,
        layout: MoriThinkingLayout,
        iconCenter: CGPoint,
        wordOrigin: CGPoint,
        elapsed: Double,
        tones: [Color],
        floral: [Color]
    ) {
        let timeMs = elapsed * 1000.0
        let wordRect = CGRect(origin: wordOrigin, size: layout.boxSize)
        let launchPt = CGPoint(x: iconCenter.x + Double(iconSize) * 0.38, y: iconCenter.y)
        let rootBud = layout.buds.first
        let rootPt = CGPoint(
            x: wordOrigin.x + (rootBud?.x ?? Double(layout.padX) + 2),
            y: wordOrigin.y + (rootBud?.y ?? Double(layout.visualCenterY))
        )

        if kind == 1 {
            paintGrowth(
                &ctx,
                layout: layout,
                wordRect: wordRect,
                wordOrigin: wordOrigin,
                launchPt: CGPoint(x: iconCenter.x + Double(iconSize) * 0.32, y: iconCenter.y - 1.5),
                rootPt: rootPt,
                timeMs: timeMs,
                tones: tones,
                floral: floral
            )
            return
        }

        // Modes 0 (Flow) & 2 (Resonate): sweeping 5-stop sourceIn gradient over glyph mask
        let w = Double(layout.boxSize.width)
        let phase = timeMs.truncatingRemainder(dividingBy: 2180.0) / 2180.0
        let head = kind == 0
            ? (-12.0 + phase * (w + 24.0))
            : (5.0 + (w - 10.0) * (0.5 - 0.5 * cos(timeMs / 3100.0 * .pi * 2.0)))

        if let maskImg = layout.maskSwiftUIImage {
            let baseText = MoriStyle.secondary
            let gradient = Gradient(stops: [
                .init(color: baseText, location: 0.0),
                .init(color: tones[3], location: 0.25),
                .init(color: tones[2], location: 0.50),
                .init(color: tones[3], location: 0.75),
                .init(color: baseText, location: 1.0),
            ])
            ctx.drawLayer { layer in
                layer.draw(maskImg, in: wordRect)
                layer.blendMode = .sourceIn
                layer.fill(
                    Path(wordRect),
                    with: .linearGradient(
                        gradient,
                        startPoint: CGPoint(x: wordOrigin.x + head - 19, y: wordOrigin.y),
                        endPoint: CGPoint(x: wordOrigin.x + head + 19, y: wordOrigin.y)
                    )
                )
            }
        }

        // Arcing sparks between Mori and "Thinking..."
        if kind == 0 {
            for i in 0..<9 {
                let u = (timeMs / 720.0 + Double(i) * 0.618).truncatingRemainder(dividingBy: 1.0)
                let arc = sin(.pi * u)
                let side: Double = (i % 2 == 1) ? 1.0 : -1.0
                let targetX = rootPt.x + Double(i % 3) * 3.2
                let x = launchPt.x + (targetX - launchPt.x) * u
                let y = launchPt.y + (rootPt.y - launchPt.y) * u + side * arc * (2.6 + Double(i % 4))
                let power = pow(max(0, arc), 0.65)
                if i == 0 {
                    drawStar(&ctx, at: CGPoint(x: x, y: y), radius: 2.9, color: tones[2], opacity: power)
                } else {
                    drawDot(&ctx, at: CGPoint(x: x, y: y), radius: 0.64 + 0.42 * power, color: tones[i % tones.count], opacity: power * 0.93)
                }
            }
        } else if !layout.buds.isEmpty {
            for i in 0..<14 {
                let b = layout.buds[(i * 13 + 2) % layout.buds.count]
                let u = (timeMs / 3100.0 + Double(i) / 14.0).truncatingRemainder(dividingBy: 1.0)
                let outward = u < 0.5
                let p = 0.5 - 0.5 * cos(u * .pi * 2.0)
                let lift = sin(u * .pi * 2.0)
                let bx = wordOrigin.x + b.x
                let by = wordOrigin.y + b.y
                let x = launchPt.x + (bx - launchPt.x) * p
                let y = launchPt.y + (by - launchPt.y) * p - lift * (5.4 + 4.0 * b.r)
                let power = pow(abs(lift), 0.8)
                let color = tones[outward ? (i % 3) : (2 + i % 3)]
                if i % 5 == 0 {
                    drawStar(&ctx, at: CGPoint(x: x, y: y), radius: 2.4, color: color, opacity: power)
                } else {
                    drawDot(&ctx, at: CGPoint(x: x, y: y), radius: 0.68 + b.r * 0.45, color: color, opacity: power * 0.88)
                }
            }
        }

        // Sparkling glyph-stroke dots near the highlight wave head
        for b in layout.buds {
            let d = (b.x - head) / 16.0
            let power = max(0.0, 1.0 - d * d)
            guard power > 0.01 else { continue }
            let a = b.turn + phase * .pi * 2.0
            let dx = kind == 0 ? (-4.0 * (1.0 - power)) : sin(a)
            let dy = kind == 0 ? (sin(a) * 1.35) : (cos(a) * 2.1)
            let col = tones[min(tones.count - 1, Int(b.r * Double(tones.count)))]
            drawDot(
                &ctx,
                at: CGPoint(x: wordOrigin.x + b.x + dx, y: wordOrigin.y + b.y + dy),
                radius: 0.46 + 0.34 * b.r,
                color: col,
                opacity: power * 0.88
            )
        }
    }

    // MARK: - Mode 1 · Growth (seed26 comet + stroke-erasing dense floral tapestry)

    private func paintGrowth(
        _ ctx: inout GraphicsContext,
        layout: MoriThinkingLayout,
        wordRect: CGRect,
        wordOrigin: CGPoint,
        launchPt: CGPoint,
        rootPt: CGPoint,
        timeMs: Double,
        tones: [Color],
        floral: [Color]
    ) {
        let t = timeMs.truncatingRemainder(dividingBy: 4840.0)

        // 0..820ms: seed26 comet arc from Mori's icon right into 'T'
        if t <= 820.0 {
            for i in stride(from: 5, through: 0, by: -1) {
                let u = unit((t - Double(i) * 28.0) / 510.0)
                let p = smooth(u)
                let arc = sin(.pi * p)
                let x = launchPt.x + (rootPt.x - launchPt.x) * p
                let y = launchPt.y + (rootPt.y - launchPt.y) * p - 5.5 * arc
                let power = smooth(u * 5.0) * (1.0 - smooth((t - 500.0) / 260.0))
                if i > 0 {
                    drawDot(
                        &ctx,
                        at: CGPoint(x: x, y: y),
                        radius: 1.35 - Double(i) * 0.17,
                        color: tones[i % tones.count],
                        opacity: power * (0.84 - 0.11 * Double(i))
                    )
                } else {
                    drawStar(&ctx, at: CGPoint(x: x, y: y), radius: 3.5 + 1.3 * arc, color: tones[3], opacity: power)
                    drawDot(&ctx, at: CGPoint(x: x, y: y), radius: 0.8, color: tones[1], opacity: power)
                }
            }
        }

        // Compute bloom wave per bud once
        let count = layout.buds.count
        var rises = [Double](repeating: 0, count: count)
        var falls = [Double](repeating: 0, count: count)
        var opens = [Double](repeating: 0, count: count)
        for i in 0..<count {
            let age = t - layout.buds[i].delay
            let rise = smooth(age / 480.0)
            let fall = smooth((age - 1750.0) / 440.0)
            rises[i] = rise
            falls[i] = fall
            opens[i] = rise * (1.0 - fall)
        }

        if let maskImg = layout.maskSwiftUIImage {
            // 1. Delicate low-opacity tinted trace strictly beneath open blooms
            ctx.drawLayer { stem in
                stem.draw(maskImg, in: wordRect)
                stem.blendMode = .sourceIn
                stem.fill(Path(wordRect), with: .color(tones[3].opacity(0.18)))
                stem.blendMode = .destinationOut
                for i in 0..<count {
                    let open = opens[i]
                    guard open < 0.995 else { continue }
                    let b = layout.buds[i]
                    let r = max(1.55, b.radius * 0.98)
                    var stamp = stem
                    stamp.opacity = 1.0 - open
                    stamp.translateBy(x: wordOrigin.x + b.x, y: wordOrigin.y + b.y)
                    stamp.scaleBy(x: r, y: r)
                    stamp.fill(Self.unitCirclePath, with: .color(.black))
                }
            }

            // 2. Crisp ink strokes erased via destinationOut wherever buds bloom
            ctx.drawLayer { ink in
                ink.draw(maskImg, in: wordRect)
                ink.blendMode = .sourceIn
                ink.fill(Path(wordRect), with: .color(MoriStyle.ink))
                ink.blendMode = .destinationOut
                for i in 0..<count {
                    let open = opens[i]
                    guard open > 0.004 else { continue }
                    let b = layout.buds[i]
                    let r = max(1.52, b.radius * 0.96)
                    var stamp = ink
                    stamp.opacity = smooth(open * 1.38)
                    stamp.translateBy(x: wordOrigin.x + b.x, y: wordOrigin.y + b.y)
                    stamp.scaleBy(x: r, y: r)
                    stamp.fill(Self.unitCirclePath, with: .color(.black))
                }
            }
        }

        // 3. Draw overlapping 5-petal flowers back-to-front so hero `tip` blooms render on top
        for i in stride(from: count - 1, through: 0, by: -1) {
            let open = opens[i]
            let b = layout.buds[i]
            let rise = rises[i]
            let fall = falls[i]
            let colorIdx = multi ? (b.colorIndex % floral.count) : min(floral.count - 1, Int(b.u * 4.0 + b.r * 1.5))
            let petalColor = floral[colorIdx]
            let angle = b.turn + 1.18 * rise + 0.7 * fall
            let pt = CGPoint(x: wordOrigin.x + b.x, y: wordOrigin.y + b.y)

            if open > 0.004 {
                let size = b.radius * open * (1.0 + 0.14 * sin(.pi * rise))
                drawFlower(
                    &ctx,
                    at: pt,
                    size: size,
                    angle: angle,
                    petalColor: petalColor,
                    centerColor: centerColor(for: colorIdx, variant: b.centerVariant),
                    isWhitePetal: multi && colorIdx == 6
                )
            }

            // Detached shedding petals on hero blooms as strokes re-emerge
            if b.tip && fall > 0.004 && fall < 0.996 {
                let shedAlpha = sin(.pi * fall) * 0.74
                let drift = 1.6 + 3.0 * fall
                for k in 0..<3 {
                    let a = angle + Double(k) * 2.094
                    let px = pt.x + cos(a) * drift
                    let py = pt.y + sin(a) * drift + 6.0 * fall * fall
                    var sp = ctx
                    sp.opacity *= shedAlpha
                    sp.translateBy(x: px, y: py)
                    sp.rotate(by: .radians(a + fall * 3.0))
                    sp.fill(Self.unitShedPetalPath, with: .color(petalColor))
                }
            }
        }
    }
}

// Resolve the landing point from the actual label, including localized or compact layouts.
private struct MoriLanding: PreferenceKey {
    static let defaultValue: Anchor<CGPoint>? = nil
    static func reduce(value: inout Anchor<CGPoint>?, nextValue: () -> Anchor<CGPoint>?) {
        value = nextValue() ?? value
    }
}

struct MoriTabStop: View {
    let active: Bool
    var body: some View {
        Color.clear.frame(width: 13, height: 13)
            .anchorPreference(key: MoriLanding.self, value: .center) { active ? $0 : nil }
    }
}

extension View {
    func moriJump(accent: Color, vertical: Bool = false) -> some View {
        overlayPreferenceValue(MoriLanding.self) { anchor in
            GeometryReader { proxy in
                if let anchor {
                    MoriJump(target: proxy[anchor], vertical: vertical, accent: accent)
                }
            }.allowsHitTesting(false).accessibilityHidden(true)
        }
    }
}

struct MoriTabs: View {
    let titles: [String]
    let index: Int
    let accent: Color
    var badgeIndices: Set<Int> = []
    let select: (Int) -> Void
    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @AppStorage("mori.reduceMotion") private var appReduce = false
    private var still: Bool { sysReduce || appReduce }

    var body: some View {
        HStack(spacing: 16) {
            ForEach(titles.indices, id: \.self) { i in
                let active = i == index
                Button { select(i) } label: {
                    HStack(spacing: 0) {
                        Color.clear
                            .frame(width: active ? 18 : 0, height: 13)
                            .overlay(alignment: .leading) {
                                Color.clear
                                    .frame(width: 13, height: 13)
                                    .anchorPreference(key: MoriLanding.self, value: .center) { active ? $0 : nil }
                            }
                        Text(titles[i]).font(.system(size: 13, weight: active ? .medium : .regular))
                            .lineLimit(1).foregroundStyle(active ? MoriStyle.ink : MoriStyle.secondary)
                        if badgeIndices.contains(i) {
                            Circle().fill(Color.orange).frame(width: 5, height: 5).padding(.leading, 4)
                        }
                    }.frame(height: 32, alignment: .leading).contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityAddTraits(active ? .isSelected : [])
            }
        }
        .animation(still ? nil : .timingCurve(0.24, 0.84, 0.23, 1.0, duration: 0.30), value: index)
        .moriJump(accent: accent)
    }
}

private struct MoriJump: View {
    let target: CGPoint
    let vertical: Bool
    let accent: Color
    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @AppStorage("mori.reduceMotion") private var appReduce = false
    @State private var point: CGPoint?
    @State private var press = 0.0
    @State private var clock = MoriDisplayClock()
    private var still: Bool { sysReduce || appReduce }

    var body: some View {
        MoriMark(accent: accent).frame(width: 13, height: 13)
            .scaleEffect(x: 1 + press, y: 1 - press * 1.33, anchor: .bottom)
            .position(still ? target : point ?? target)
            .transaction { $0.animation = nil }
            .onChange(of: target, initial: true) { _, nextTarget in
                jump(to: nextTarget)
            }
            .onDisappear { clock.stop() }
    }

    private func jump(to target: CGPoint) {
        clock.stop()
        guard !still, let start = point else { point = target; press = 0; return }
        let dx = target.x - start.x, dy = target.y - start.y
        let distance = abs(vertical ? dy : dx)
        guard distance > 2 else { point = target; press = 0; return }
        let duration = min(535, max(365, 300 + 0.78 * distance))
        let height = 1.32 * (vertical ? min(7, max(4, distance * 0.062)) : min(26, max(11, distance * 0.18)))
        let carry = vertical ? dx : dy
        let redirect = abs(carry) > 0.5
        let initialPress = press
        let began = MoriDisplayClock.now()
        clock.start { now in
            let t = unit(max(0, now - began) * 1000 / duration)
            let u = redirect ? unit(t / 0.83) : unit((t - 0.1) / 0.73)
            let travel = smooth(u)
            let arc = 4 * u * (1 - u) * max(0, height - max(0, carry) * (1 - travel))
            point = CGPoint(x: start.x + dx * travel - (vertical ? arc : 0),
                            y: start.y + dy * travel - (vertical ? 0 : arc))
            let preparation = redirect ? 0 : 0.12 * pulse(t / 0.24)
            press = initialPress * (1 - smooth(t / 0.2)) + preparation + 0.12 * pulse((t - 0.73) / 0.16) - 0.04 * pulse((t - 0.82) / 0.18)
            return t < 1
        }
    }
}

import SwiftUI

private func unit(_ x: Double) -> Double { min(1, max(0, x)) }
private func smooth(_ x: Double) -> Double { let t = unit(x); return t * t * (3 - 2 * t) }
private func pulse(_ x: Double) -> Double { pow(sin(Double.pi * unit(x)), 2) }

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

struct MoriDepthWave: View {
    let labels: [String]
    let accent: Color
    @Binding var selected: Int
    var zh: Bool = true
    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @AppStorage("mori.reduceMotion") private var appReduce = false
    @AppStorage("mori.multi") private var multi = true
    @State private var pose = Pose()
    @State private var motion: Task<Void, Never>?
    @State private var contact: Int?
    @State private var wheelAt = 0.0
    @GestureState private var touching = false
    @FocusState private var isFocused: Bool
    private var still: Bool { sysReduce || appReduce }
    private static let count = 54
    private static let pad = 8.0
    private struct Pose {
        var x = 0.0, lift = 0.0, tilt = 0.0, press = 0.0, velocity = 0.0
        var bars: [Double] = []
    }

    var body: some View {
        GeometryReader { geo in
            let width = max(1, geo.size.width)
            let pad = Self.pad
            let usable = max(1, width - pad * 2)
            let step = usable / Double(max(1, labels.count))
            let palette: [Color] = [accent, Color(hex: 0x8774FA), Color(hex: 0x529BFF), Color(hex: 0xE674A8), Color(hex: 0xF69962)]
            ZStack(alignment: .topLeading) {
                Canvas { ctx, size in
                    let inner = max(1, size.width - pad * 2)
                    for (j, h) in pose.bars.enumerated() {
                        let x = pad + inner * Double(j) / Double(Self.count - 1)
                        let rect = CGRect(x: x - 1.25, y: 55 - h, width: 2.5, height: h)
                        let bar = Path(roundedRect: rect, cornerRadius: 1.25)
                        let tone = multi ? palette[(j / 11) % palette.count] : accent
                        ctx.fill(bar, with: .color(MoriStyle.ink.opacity(0.09)))
                        ctx.fill(bar, with: .color(tone.opacity(unit((h - 4) / 19))))
                    }
                }
                MoriMark(accent: accent).frame(width: 19, height: 19)
                    .scaleEffect(x: 1 + pose.press, y: 1 - pose.press, anchor: .bottom)
                    .rotationEffect(.degrees(pose.tilt))
                    .position(x: pad + (pose.x + 0.5) * step, y: 18 - pose.lift)
                HStack(spacing: 0) {
                    ForEach(labels.indices, id: \.self) { i in
                        let current = Int(pose.x.rounded()) == i
                        Text(labels[i]).font(.system(size: 12, weight: current ? .semibold : .regular))
                            .foregroundStyle(current ? MoriStyle.ink : MoriStyle.quiet).frame(width: step, height: 28)
                    }
                }.padding(.horizontal, pad).offset(y: 60)
            }
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 0).updating($touching) { _, state, _ in state = true }
                .onChanged { g in
                    isFocused = true
                    guard abs(g.translation.width) >= 3 || contact != nil else { return }
                    if contact == nil { contact = selected; motion?.cancel() }
                    let x = min(Double(labels.count - 1), max(0, (g.location.x - pad) / step - 0.5))
                    pose = rest(x); pose.lift = still ? 0 : 3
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
        }
        .frame(height: 88)
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(accent.opacity(isFocused ? 0.42 : 0), lineWidth: 1.4))
        .focusable().focused($isFocused).focusEffectDisabled()
        .onMoveCommand { direction in choose(selected + (direction == .left || direction == .down ? -1 : 1)) }
        .accessibilityElement(children: .ignore).accessibilityLabel(zh ? "思考深度" : "Thinking depth").accessibilityValue(labels.indices.contains(selected) ? labels[selected] : "")
        .accessibilityAdjustableAction { choose(selected + ($0 == .increment ? 1 : -1)) }
        .onAppear { pose = rest(Double(selected)) }
        .onChange(of: selected) { _, value in
            if contact == nil && motion == nil { pose = rest(Double(value)) }
        }
        .onChange(of: touching) { _, down in
            guard !down else { return }
            DispatchQueue.main.async {
                if !touching, let original = contact { contact = nil; choose(original, snap: true) }
            }
        }
        .onDisappear { motion?.cancel() }
    }

    private func floorHeight(_ j: Int) -> Double { 3.6 + 1.4 * pow(sin(Double(j) * 0.82), 2) }
    private func rest(_ x: Double) -> Pose {
        let center = (x + 0.5) / Double(labels.count)
        let bars = (0..<Self.count).map { j -> Double in
            let d = abs(Double(j) / Double(Self.count - 1) - center)
            let ring = pow(0.5 + 0.5 * cos(d * 29), 2)
            let ripple = (4 + x * 2.1) * ring * exp(-d * 3)
            return 3 + ripple + 12 * exp(-90 * d * d) + 2 * pow(sin(Double(j) * 0.82 + x), 2)
        }
        return Pose(x: x, bars: bars)
    }

    private func choose(_ index: Int, snap: Bool = false) {
        let target = min(labels.count - 1, max(0, index))
        guard snap || target != selected else { return }
        let start = pose, end = rest(Double(target)), redirect = motion != nil
        motion?.cancel(); motion = nil
        selected = target
        guard !still, start.bars.count == Self.count else { pose = end; return }
        let dx = end.x - start.x, distance = abs(dx)
        let prep = redirect ? 0.0 : 44.0, flight = 185 + 36 * (distance - 1)
        let hop = min(12, 10 * (0.88 + 0.12 * distance)) * min(1, distance * 1.6)
        let tangent = dx * start.velocity > 0 ? min(1.7, start.velocity * flight / dx) : 0
        let began = ProcessInfo.processInfo.systemUptime
        motion = Task { @MainActor in
            while !Task.isCancelled {
                let ms = (ProcessInfo.processInfo.systemUptime - began) * 1000
                let land = ms - prep - flight
                if snap ? ms >= 125 : land >= 192 { pose = rest(Double(selected)); motion = nil; return }
                if snap {
                    let r = pow(1 - ms / 125, 3)
                    pose = rest(end.x - dx * r); pose.lift = start.lift * r
                } else {
                    let t = unit((ms - prep) / flight), r = 1 - t
                    let load = prep > 0 ? smooth(ms / prep) * (1 - smooth(t / 0.16)) : 0
                    let fall = pow(max(0, sin(.pi * unit(land / 95))), 1.5), spring = pulse((land - 79) / 103)
                    let impact = 6 * fall - 1.7 * spring, arc = 4 * t * r, carry = start.lift * r * r
                    var next = end
                    next.x = start.x + dx * (0.38 * t + 0.62 * smooth(t) + tangent * t * r * r)
                    next.velocity = dx * (0.38 + 3.72 * t * r + tangent * r * (1 - 3 * t)) / flight
                    next.lift = carry + arc * max(0, hop - max(0, carry)) - 2.7 * load - impact
                    next.tilt = start.tilt * r * r + (dx > 0 ? 11 : -11) * arc
                    next.press = start.press * r * r + 0.11 * load - 0.047 * arc + 0.135 * fall - 0.04 * spring
                    let release = 1 - smooth(t / 0.59), rise = smooth((t - 0.42) / 0.55)
                    let catchUp = rise * (1 - smooth((land - 48) / 122)), wave = unit((land - 18) / 165)
                    for j in next.bars.indices {
                        let p = Double(j) / Double(Self.count - 1), base = floorHeight(j)
                        let d = abs(p - (end.x + 0.5) / Double(labels.count))
                        let gap = p - (start.x + 0.5) / Double(labels.count)
                        let old = start.bars[j] - base - 2.7 * load * exp(-gap * gap * 170)
                        let cushion = ((28.5 - end.bars[j]) * catchUp - impact) * exp(-d * d * 240)
                        let echo = 3.6 * pulse(wave) * exp(-465 * pow(d - 0.04 - 0.31 * wave, 2))
                        next.bars[j] = base + old * release + (end.bars[j] - base) * rise + cushion + echo
                    }
                    pose = next
                }
                try? await Task.sleep(for: .milliseconds(12))
            }
        }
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
    @AppStorage("mori.multi") private var multi = true
    @State private var began = Date()
    private var still: Bool { sysReduce || appReduce }
    private var iconSize: CGFloat { compact ? 16 : 19 }

    var body: some View {
        let running = file == nil && !still && phase == .active && surfaceVisible
        Group {
            if running {
                TimelineView(.animation(minimumInterval: 1 / 40)) { tick in
                    let elapsed = max(0, tick.date.timeIntervalSince(began))
                    let iconLift = resonanceIconLift(elapsed: elapsed)
                    HStack(spacing: 6) {
                        MoriMark(mood: .thinking)
                            .frame(width: iconSize)
                            .scaleEffect(1 + (iconLift > 0 ? iconLift * 0.025 : 0))
                            .offset(y: -iconLift)
                        Canvas { ctx, _ in paint(&ctx, elapsed: elapsed) }
                            .frame(width: 102, height: 44).offset(x: -15)
                            .frame(height: iconSize)
                    }
                }.accessibilityLabel("Thinking...")
            } else {
                HStack(spacing: 6) {
                    MoriMark(mood: .thinking).frame(width: iconSize)
                    if let file {
                        Text(file).lineLimit(1).truncationMode(.middle).transition(.opacity)
                    } else {
                        Text("Thinking...")
                    }
                }
            }
        }
        .font(.system(size: compact ? 12.5 : 13)).foregroundStyle(MoriStyle.secondary)
        .animation(still ? nil : .easeInOut(duration: 0.26), value: file)
    }

    private func resonanceIconLift(elapsed: Double) -> Double {
        guard style == 2 else { return 0 }
        let period = 3.1
        let u = elapsed.truncatingRemainder(dividingBy: period) / period
        let wave = (1 - cos(2 * .pi * u)) / 2
        let strength = exp(-42 * pow(-0.08 - wave, 2))
        return 2.4 * strength
    }

    private func paint(_ ctx: inout GraphicsContext, elapsed: Double) {
        let kind = min(2, max(0, style))
        let period = [2.18, 4.84, 3.1][kind]
        let t = elapsed.truncatingRemainder(dividingBy: period)
        let u = t / period
        let colors = [accent, Color(hex: 0x9C79F8), Color(hex: 0xF981AA), Color(hex: 0x5899FA)]
        let wave = kind == 2 ? (1 - cos(2 * .pi * u)) / 2 : u * 1.4 - 0.18
        var x = 15.0
        for (i, char) in "Thinking...".enumerated() {
            let letter = Text(String(char)).font(.system(size: compact ? 12.5 : 13))
            let w = ctx.resolve(letter).measure(in: CGSize(width: 30, height: 24)).width
            let hue = multi ? colors[i % 4] : accent
            if kind == 1 {
                // Growth: calm steady letters with blooming stroke flowers — zero Flow wave bobbing.
                let age = t - 0.20 - Double(i) * 0.215
                let bloom = smooth(age / 0.46) * (1 - smooth((age - 1.92) / 0.54))
                let y = 22.0
                ctx.draw(letter.foregroundColor(MoriStyle.secondary), at: CGPoint(x: x, y: y), anchor: .leading)
                if bloom > 0.01 {
                    var glow = ctx; glow.opacity = bloom * 0.55
                    glow.draw(letter.foregroundColor(hue), at: CGPoint(x: x, y: y), anchor: .leading)
                }
                if [0, 2, 4, 6, 8].contains(i), bloom > 0 {
                    let root = CGPoint(x: x + w / 2, y: y - (i == 8 ? -4 : 4))
                    let tip = CGPoint(x: root.x + (i % 4 == 0 ? 2 : -2) * bloom, y: root.y - (i == 8 ? 14 : 8) * bloom)
                    var stem = Path(); stem.move(to: root); stem.addQuadCurve(to: tip, control: CGPoint(x: root.x, y: tip.y))
                    ctx.stroke(stem, with: .color(hue.opacity(bloom)), lineWidth: 0.85)
                    var blossom = ctx; blossom.translateBy(x: tip.x, y: tip.y)
                    blossom.scaleBy(x: bloom, y: bloom); blossom.rotate(by: .radians(bloom * 0.8))
                    for _ in 0..<5 {
                        blossom.rotate(by: .degrees(72))
                        blossom.fill(Path(ellipseIn: CGRect(x: -1.45, y: -4, width: 2.9, height: 4.3)), with: .color(hue))
                    }
                    blossom.fill(Path(ellipseIn: CGRect(x: -1, y: -1, width: 2, height: 2)), with: .color(MoriStyle.canvas))
                }
            } else {
                let strength = exp(-80 * pow(Double(i) / 10 - wave, 2))
                let y = 22 - (kind == 2 ? 2.4 : 0.7) * strength
                ctx.draw(letter.foregroundColor(MoriStyle.secondary), at: CGPoint(x: x, y: y), anchor: .leading)
                var glow = ctx; glow.opacity = strength
                glow.draw(letter.foregroundColor(hue), at: CGPoint(x: x, y: y), anchor: .leading)
            }
            x += w
        }
        // Only Flow (style 0) emits drifting ink particles.
        if kind == 0 {
            for i in 0..<12 {
                let f = (t - Double(i) * 0.085) / 0.72
                guard f > 0 && f < 1 else { continue }
                let px = 1 + (x - 2) * f, py = 22 + sin(Double(i) * 4.7) * sin(f * .pi) * 10
                let hue = multi ? colors[i % 4] : accent
                ctx.fill(Path(ellipseIn: CGRect(x: px, y: py, width: 2, height: 2)), with: .color(hue.opacity(sin(f * .pi))))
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
    let select: (Int) -> Void

    var body: some View {
        HStack(spacing: 16) {
            ForEach(titles.indices, id: \.self) { i in
                let active = i == index
                Button { select(i) } label: {
                    HStack(spacing: 5) {
                        if active { MoriTabStop(active: true) }
                        Text(titles[i]).font(.system(size: 13, weight: active ? .medium : .regular))
                            .lineLimit(1).foregroundStyle(active ? MoriStyle.ink : MoriStyle.secondary)
                    }.frame(height: 32).contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityAddTraits(active ? .isSelected : [])
            }
        }.moriJump(accent: accent)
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
    private var still: Bool { sysReduce || appReduce }

    var body: some View {
        MoriMark(accent: accent).frame(width: 13, height: 13)
            .scaleEffect(x: 1 + press, y: 1 - press * 1.33, anchor: .bottom)
            .position(still ? target : point ?? target)
            .transaction { $0.animation = nil }
            .task(id: target) {
                guard !still, let start = point else { point = target; press = 0; return }
                let dx = target.x - start.x, dy = target.y - start.y
                let distance = abs(vertical ? dy : dx)
                guard distance > 2 else { point = target; press = 0; return }
                let duration = min(535, max(365, 300 + 0.78 * distance))
                let height = 1.32 * (vertical ? min(7, max(4, distance * 0.062)) : min(26, max(11, distance * 0.18)))
                let carry = vertical ? dx : dy
                let redirect = abs(carry) > 0.5
                let initialPress = press
                let began = ProcessInfo.processInfo.systemUptime
                while !Task.isCancelled {
                    let t = unit((ProcessInfo.processInfo.systemUptime - began) * 1000 / duration)
                    let u = redirect ? unit(t / 0.83) : unit((t - 0.1) / 0.73)
                    let travel = smooth(u)
                    let arc = 4 * u * (1 - u) * max(0, height - max(0, carry) * (1 - travel))
                    point = CGPoint(x: start.x + dx * travel - (vertical ? arc : 0),
                                    y: start.y + dy * travel - (vertical ? 0 : arc))
                    let preparation = redirect ? 0 : 0.12 * pulse(t / 0.24)
                    press = initialPress * (1 - smooth(t / 0.2)) + preparation + 0.12 * pulse((t - 0.73) / 0.16) - 0.04 * pulse((t - 0.82) / 0.18)
                    if t == 1 { break }
                    try? await Task.sleep(for: .milliseconds(12))
                }
            }
    }
}

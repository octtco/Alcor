#if os(iOS)
import SwiftUI
import UIKit

// MARK: - Focused Shell Sub-States (Eliminate Modal/Drawer Cross-Invalidation)

@MainActor
final class MoriIOSPageHostState: ObservableObject {
    @Published var page: MoriIOSPage = .chat
    @Published var modalCoversBase: Bool = false
}

@MainActor
final class MoriIOSCelebrationState: ObservableObject {
    @Published var celebrating: Bool = false
}

@MainActor
final class MoriIOSRecentStore: ObservableObject {
    @Published var order = MoriRecentOrder()

    func visit(_ visit: MoriVisit) {
        order.visit(visit)
    }

    func reset() {
        order = MoriRecentOrder()
    }
}

@MainActor
final class MoriIOSModalState: ObservableObject {
    @Published var isMoodSheetPresented: Bool = false
    #if DEBUG
    @Published var debugThinkingPreviewStyle: Int? = nil
    @Published var showDebugDepthModes: Bool = false
    @Published var showDebugMascotCompare: Bool = false
    #endif
}

// MARK: - Drawer Physics Controller (120fps Native CoreAnimation, Exact `mechanics.js` Spec)

enum MoriIOSDrawerSide: CGFloat, Equatable {
    case left = 1
    case right = -1
}

/// Isolated motion observable so 120fps drag/snap updates ONLY touch GPU offset/opacity leaf views.
@MainActor
final class MoriIOSDrawerMotion: ObservableObject {
    @Published var fraction: CGFloat = 0
}

@MainActor
final class MoriIOSDrawerController: ObservableObject {
    @Published var activeSide: MoriIOSDrawerSide? = nil
    var isDragging: Bool = false

    let motion = MoriIOSDrawerMotion()

    private(set) var isTargetOpen: Bool = false
    private var isSnapping: Bool = false
    private var snapStartFraction: CGFloat = 0
    private var snapTargetFraction: CGFloat = 0
    private var snapStartTime: Double = 0
    private var snapDurationSec: Double = 0.22
    private var cleanupTask: Task<Void, Never>?
    private var openAnimWorkItem: DispatchWorkItem?
    private var snapToken: Int = 0

    var fraction: CGFloat { motion.fraction }
    var isOpen: Bool { activeSide != nil }

    func drawerWidth(for side: MoriIOSDrawerSide, containerWidth: CGFloat) -> CGFloat {
        side == .left ? containerWidth * 0.79 : containerWidth * 0.86
    }

    /// Main content horizontal follow offset (max 19pt, 0 when Reduce Motion is enabled).
    func contentOffset(reduceMotion: Bool) -> CGFloat {
        guard !reduceMotion, let side = activeSide else { return 0 }
        return side.rawValue * motion.fraction * 19.0
    }

    private func setFractionWithoutAnimation(_ value: CGFloat) {
        var tx = Transaction()
        tx.disablesAnimations = true
        withTransaction(tx) {
            motion.fraction = value
        }
    }

    func open(_ side: MoriIOSDrawerSide, reduceMotion: Bool, router: MoriIOSRouter) {
        NativeKeyboard.dismiss()
        cleanupTask?.cancel()
        cleanupTask = nil
        openAnimWorkItem?.cancel()
        openAnimWorkItem = nil
        snapToken &+= 1
        let token = snapToken

        let needsMount = (activeSide != side)
        if needsMount {
            isSnapping = false
            setFractionWithoutAnimation(reduceMotion ? 1 : 0)
            activeSide = side
        }
        isTargetOpen = true
        syncRouterFlags(side: side, open: true, router: router)

        if reduceMotion {
            isSnapping = false
            setFractionWithoutAnimation(1)
            return
        }

        if needsMount {
            // Let SwiftUI mount the drawer panel at offscreen fraction=0 on frame 0,
            // then glide smoothly 0 -> 1 via native CoreAnimation on frame 1.
            let work = DispatchWorkItem { [weak self] in
                guard let self, self.snapToken == token, self.activeSide == side, !self.isDragging else { return }
                self.openAnimWorkItem = nil
                self.snap(toOpen: true, velocity: 0, reduceMotion: false, router: router)
            }
            openAnimWorkItem = work
            DispatchQueue.main.async(execute: work)
        } else {
            snap(toOpen: true, velocity: 0, reduceMotion: false, router: router)
        }
    }

    func close(reduceMotion: Bool, router: MoriIOSRouter) {
        guard activeSide != nil else {
            isTargetOpen = false
            router.closeDrawers()
            return
        }
        isTargetOpen = false
        syncRouterFlags(side: activeSide, open: false, router: router)
        snap(toOpen: false, velocity: 0, reduceMotion: reduceMotion, router: router)
    }

    /// Instantly resets drawer state with zero animation (e.g. after fullScreenCover Settings hides the background).
    func resetSilently(router: MoriIOSRouter) {
        cleanupTask?.cancel()
        cleanupTask = nil
        openAnimWorkItem?.cancel()
        openAnimWorkItem = nil
        snapToken &+= 1
        isSnapping = false
        isDragging = false
        isTargetOpen = false
        setFractionWithoutAnimation(0)
        if activeSide != nil {
            activeSide = nil
        }
        router.closeDrawers()
    }

    func cancelSnapForRetouch() {
        cleanupTask?.cancel()
        cleanupTask = nil
        openAnimWorkItem?.cancel()
        openAnimWorkItem = nil
        snapToken &+= 1

        if isSnapping {
            let elapsed = max(0, CACurrentMediaTime() - snapStartTime)
            let u = min(1.0, elapsed / max(0.001, snapDurationSec))
            let eased = 1.0 - pow(1.0 - u, 3.0)
            let live = snapStartFraction + (snapTargetFraction - snapStartFraction) * CGFloat(eased)
            isSnapping = false
            setFractionWithoutAnimation(min(1, max(0, live)))
        }
    }

    func beginInteractiveDrag(side: MoriIOSDrawerSide) {
        cancelSnapForRetouch()
        NativeKeyboard.dismiss()
        if activeSide != side {
            setFractionWithoutAnimation(0)
            activeSide = side
        }
        isDragging = true
    }

    func updateInteractiveDrag(fraction next: CGFloat) {
        setFractionWithoutAnimation(min(1, max(0, next)))
    }

    func finishInteractiveDrag(
        wasOpen: Bool,
        cancelled: Bool,
        velocityPtPerMs: CGFloat,
        drawerWidth: CGFloat,
        reduceMotion: Bool,
        router: MoriIOSRouter
    ) {
        isDragging = false
        let clampedV = min(1.7, max(-1.7, velocityPtPerMs))
        let projected = motion.fraction + (125.0 * clampedV) / max(1, drawerWidth)
        let targetOpen: Bool = cancelled ? wasOpen : (projected > (wasOpen ? 0.60 : 0.40))
        isTargetOpen = targetOpen
        syncRouterFlags(side: activeSide, open: targetOpen, router: router)
        snap(toOpen: targetOpen, velocity: clampedV, reduceMotion: reduceMotion, router: router)
    }

    private func syncRouterFlags(side: MoriIOSDrawerSide?, open: Bool, router: MoriIOSRouter) {
        if !open {
            if router.leftDrawerOpen { router.leftDrawerOpen = false }
            if router.rightDrawerOpen { router.rightDrawerOpen = false }
            return
        }
        if side == .left {
            if !router.leftDrawerOpen { router.leftDrawerOpen = true }
            if router.rightDrawerOpen { router.rightDrawerOpen = false }
        } else if side == .right {
            if !router.rightDrawerOpen { router.rightDrawerOpen = true }
            if router.leftDrawerOpen { router.leftDrawerOpen = false }
        }
    }

    private func snap(toOpen: Bool, velocity: CGFloat, reduceMotion: Bool, router: MoriIOSRouter) {
        cleanupTask?.cancel()
        cleanupTask = nil
        openAnimWorkItem?.cancel()
        openAnimWorkItem = nil
        snapToken &+= 1
        let token = snapToken
        let target: CGFloat = toOpen ? 1 : 0
        let start = motion.fraction
        let delta = abs(start - target)

        if reduceMotion || delta < 0.002 {
            isSnapping = false
            setFractionWithoutAnimation(target)
            if !toOpen {
                activeSide = nil
                router.closeDrawers()
            }
            return
        }

        // Exact spec: clamp(135, 160 + 190 * delta - 45 * abs(v), 345) ms
        let durationSec = min(0.345, max(0.135, 0.160 + 0.190 * Double(delta) - 0.045 * abs(Double(velocity))))
        snapStartFraction = start
        snapTargetFraction = target
        snapStartTime = CACurrentMediaTime()
        snapDurationSec = durationSec
        isSnapping = true

        withAnimation(.timingCurve(0.24, 0.84, 0.23, 1.0, duration: durationSec)) {
            motion.fraction = target
        }

        let settleMs = Int((durationSec * 1000.0).rounded()) + 24
        cleanupTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(settleMs))
            guard let self, !Task.isCancelled, self.snapToken == token else { return }
            self.isSnapping = false
            if !toOpen {
                self.activeSide = nil
                router.closeDrawers()
            }
            self.cleanupTask = nil
        }
    }
}

// MARK: - Isolated 120fps Drawer Stage (Zero Re-Evaluation of Primary Content or Drawers Per Frame)

struct MoriIOSDrawerStage<Primary: View>: View {
    @ObservedObject var controller: MoriIOSDrawerController
    let store: CompanionStore
    let router: MoriIOSRouter
    let recentStore: MoriIOSRecentStore
    let celebrationState: MoriIOSCelebrationState
    let pageState: MoriIOSPageHostState
    let containerWidth: CGFloat
    let safeAreaInsets: EdgeInsets
    let still: Bool
    let onOpenMoodSheet: () -> Void
    let onOpenSettings: () -> Void
    let primaryContent: Primary

    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        let drawerOpen = controller.activeSide != nil
        ZStack {
            MoriIOSPrimaryOffset(
                motion: controller.motion,
                activeSide: controller.activeSide,
                reduceMotion: still,
                content: primaryContent
            )
            .allowsHitTesting(!drawerOpen)

            if let activeSide = controller.activeSide {
                MoriIOSDrawerShade(
                    motion: controller.motion,
                    isDark: colorScheme == .dark,
                    onTap: { controller.close(reduceMotion: still, router: router) }
                )
                .zIndex(10)

                if activeSide == .left {
                    let leftW = controller.drawerWidth(for: .left, containerWidth: containerWidth)
                    MoriIOSDrawerPanelOffset(
                        motion: controller.motion,
                        side: .left,
                        drawerWidth: leftW,
                        content: MoriIOSLeftDrawer(
                            store: store,
                            router: router,
                            celebrationState: celebrationState,
                            pageState: pageState,
                            containerWidth: containerWidth,
                            safeAreaInsets: safeAreaInsets,
                            onOpenMoodSheet: onOpenMoodSheet,
                            onOpenSettings: onOpenSettings,
                            onClose: { controller.close(reduceMotion: still, router: router) }
                        )
                        .frame(width: leftW)
                    )
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .ignoresSafeArea(.container, edges: .vertical)
                    .zIndex(11)
                } else {
                    let rightW = controller.drawerWidth(for: .right, containerWidth: containerWidth)
                    MoriIOSDrawerPanelOffset(
                        motion: controller.motion,
                        side: .right,
                        drawerWidth: rightW,
                        content: MoriIOSRecentsDrawerHost(
                            store: store,
                            router: router,
                            recentStore: recentStore,
                            containerWidth: containerWidth,
                            safeAreaInsets: safeAreaInsets,
                            onClose: { controller.close(reduceMotion: still, router: router) }
                        )
                        .frame(width: rightW)
                    )
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .ignoresSafeArea(.container, edges: .vertical)
                    .zIndex(11)
                }
            }
        }
    }
}

private struct MoriIOSRecentsDrawerHost: View {
    let store: CompanionStore
    let router: MoriIOSRouter
    @ObservedObject var recentStore: MoriIOSRecentStore
    let containerWidth: CGFloat
    let safeAreaInsets: EdgeInsets
    let onClose: () -> Void

    var body: some View {
        MoriIOSRecentsDrawer(
            store: store,
            router: router,
            order: $recentStore.order,
            containerWidth: containerWidth,
            safeAreaInsets: safeAreaInsets,
            onClose: onClose
        )
    }
}

private struct MoriIOSPrimaryOffset<Content: View>: View {
    @ObservedObject var motion: MoriIOSDrawerMotion
    let activeSide: MoriIOSDrawerSide?
    let reduceMotion: Bool
    let content: Content

    var body: some View {
        let shift: CGFloat = (!reduceMotion && activeSide != nil)
            ? (activeSide?.rawValue ?? 0) * motion.fraction * 19.0
            : 0
        content.offset(x: shift)
    }
}

private struct MoriIOSDrawerShade: View {
    @ObservedObject var motion: MoriIOSDrawerMotion
    let isDark: Bool
    let onTap: () -> Void

    var body: some View {
        let shadeColor = isDark
            ? Color(hex: 0x08070C, alpha: 0.50)
            : Color(hex: 0x191725, alpha: 0.17)
        shadeColor
            .opacity(Double(motion.fraction))
            .ignoresSafeArea()
            .contentShape(Rectangle())
            .onTapGesture(perform: onTap)
    }
}

private struct MoriIOSDrawerPanelOffset<Content: View>: View {
    @ObservedObject var motion: MoriIOSDrawerMotion
    let side: MoriIOSDrawerSide
    let drawerWidth: CGFloat
    let content: Content

    var body: some View {
        let dx: CGFloat = side == .left
            ? (motion.fraction - 1) * drawerWidth
            : (1 - motion.fraction) * drawerWidth
        content.offset(x: dx)
    }
}

// MARK: - Non-Interfering Horizontal Drawer Swipe Recognizer

struct MoriIOSDrawerSwipeHost: UIViewRepresentable {
    let controller: MoriIOSDrawerController
    let router: MoriIOSRouter
    let isEnabled: () -> Bool
    let reduceMotion: Bool

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> UIView {
        let view = MoriDrawerAnchorView(frame: .zero)
        view.backgroundColor = .clear
        view.isUserInteractionEnabled = false
        view.onWindowMove = { [weak coordinator = context.coordinator] hostView in
            coordinator?.installIfNeeded(from: hostView)
        }
        return view
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        context.coordinator.parent = self
        context.coordinator.installIfNeeded(from: uiView)
    }

    static func dismantleUIView(_ uiView: UIView, coordinator: Coordinator) {
        coordinator.uninstall()
    }

    private final class MoriDrawerAnchorView: UIView {
        var onWindowMove: ((UIView) -> Void)?
        override func didMoveToWindow() {
            super.didMoveToWindow()
            onWindowMove?(self)
        }
        override func didMoveToSuperview() {
            super.didMoveToSuperview()
            onWindowMove?(self)
        }
    }

    @MainActor
    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var parent: MoriIOSDrawerSwipeHost
        private weak var attachedView: UIView?
        private var panGesture: UIPanGestureRecognizer?
        private var keyboardVisible = false
        private var observingKeyboard = false

        private var trackingActive = false
        private var lockedSide: MoriIOSDrawerSide?
        private var wasOpenAtStart = false
        private var startFraction: CGFloat = 0
        private var startX: CGFloat = 0
        private var startY: CGFloat = 0
        private var lastX: CGFloat = 0
        private var lastTimeMs: Double = 0
        private var velocityPtPerMs: CGFloat = 0

        init(parent: MoriIOSDrawerSwipeHost) {
            self.parent = parent
        }

        deinit {
            NotificationCenter.default.removeObserver(self)
        }

        func installIfNeeded(from anchor: UIView) {
            guard let host = anchor.superview else { return }
            if attachedView === host, panGesture != nil { return }
            uninstall()
            let pan = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
            pan.maximumNumberOfTouches = 1
            pan.cancelsTouchesInView = true
            pan.delaysTouchesBegan = false
            pan.delegate = self
            host.addGestureRecognizer(pan)
            attachedView = host
            panGesture = pan
            if !observingKeyboard {
                let nc = NotificationCenter.default
                nc.addObserver(self, selector: #selector(handleKeyboardWillShow), name: UIResponder.keyboardWillShowNotification, object: nil)
                nc.addObserver(self, selector: #selector(handleKeyboardDidHide), name: UIResponder.keyboardDidHideNotification, object: nil)
                observingKeyboard = true
            }
        }

        func uninstall() {
            if let pan = panGesture, let view = attachedView {
                view.removeGestureRecognizer(pan)
            }
            panGesture = nil
            attachedView = nil
            if observingKeyboard {
                NotificationCenter.default.removeObserver(self)
                observingKeyboard = false
                keyboardVisible = false
            }
        }

        @objc private func handleKeyboardWillShow() {
            keyboardVisible = true
        }

        @objc private func handleKeyboardDidHide() {
            keyboardVisible = false
        }

        private func isActiveTextInputPresent(in root: UIView?) -> Bool {
            guard keyboardVisible, let window = root?.window else { return false }
            return findFirstResponder(in: window) != nil
        }

        private func findFirstResponder(in view: UIView) -> UIView? {
            if view.isFirstResponder && (view is UITextView || view is UITextField) {
                return view
            }
            for sub in view.subviews {
                if let found = findFirstResponder(in: sub) { return found }
            }
            return nil
        }

        private func touchBelongsToProtectedControl(_ touch: UITouch) -> Bool {
            var cursor: UIView? = touch.view
            while let v = cursor {
                if v === attachedView { break }
                if v is UITextView || v is UITextField || v is UISlider || v is UISwitch {
                    return true
                }
                if let scroll = v as? UIScrollView, scroll.contentSize.width > scroll.bounds.width + 2 {
                    return true
                }
                // Yield to MoriHorizontalTouchOverlay (MoriRuler / MoriDepthWave)
                if let recognizers = v.gestureRecognizers,
                   !(v is UIScrollView),
                   recognizers.contains(where: { $0 is UIPanGestureRecognizer && $0 !== panGesture }) {
                    return true
                }
                cursor = v.superview
            }
            return false
        }

        nonisolated func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            MainActor.assumeIsolated {
                guard parent.isEnabled() else { return false }
                // Yield to active text editing unless a drawer is already open
                if parent.controller.activeSide == nil && isActiveTextInputPresent(in: attachedView) {
                    return false
                }
                if touchBelongsToProtectedControl(touch) {
                    return false
                }
                return true
            }
        }

        nonisolated func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            MainActor.assumeIsolated {
                guard parent.isEnabled(), let pan = gestureRecognizer as? UIPanGestureRecognizer, let view = pan.view else {
                    return false
                }
                let t = pan.translation(in: view)
                let dist = hypot(t.x, t.y)
                if dist >= 1 {
                    guard abs(t.x) > 1.25 * abs(t.y) else { return false }
                } else {
                    let v = pan.velocity(in: view)
                    guard abs(v.x) > 1.25 * abs(v.y) else { return false }
                }
                return true
            }
        }

        @objc func handlePan(_ pan: UIPanGestureRecognizer) {
            guard let view = pan.view else { return }
            let loc = pan.location(in: view)
            let t = pan.translation(in: view)
            let nowMs = CACurrentMediaTime() * 1000.0
            let containerWidth = max(1, view.bounds.width)

            switch pan.state {
            case .began:
                trackingActive = false
                lockedSide = nil
                // Preserve UIKit's pan hysteresis translation so the true threshold stays 8pt, not ~18pt.
                startX = loc.x - t.x
                startY = loc.y - t.y
                lastX = loc.x
                lastTimeMs = nowMs
                velocityPtPerMs = 0
                let routerWantsOpen = parent.router.leftDrawerOpen || parent.router.rightDrawerOpen
                wasOpenAtStart = routerWantsOpen || (parent.controller.activeSide != nil && parent.controller.fraction >= 0.5)
                if parent.controller.activeSide != nil {
                    // Mid-animation retouch: stop current snap and hold exact live fraction
                    parent.controller.cancelSnapForRetouch()
                    startFraction = parent.controller.fraction
                } else {
                    startFraction = 0
                }
                tryLockOrUpdate(loc: loc, nowMs: nowMs, containerWidth: containerWidth, pan: pan)

            case .changed:
                tryLockOrUpdate(loc: loc, nowMs: nowMs, containerWidth: containerWidth, pan: pan)

            case .ended, .cancelled, .failed:
                guard trackingActive, let side = lockedSide else {
                    trackingActive = false
                    lockedSide = nil
                    // If `.began` interrupted a mid-flight snap and the touch ended/cancelled before 8pt,
                    // settle cleanly instead of leaving the drawer frozen half-open.
                    if let existing = parent.controller.activeSide,
                       parent.controller.fraction > 0 && parent.controller.fraction < 1 {
                        let width = parent.controller.drawerWidth(for: existing, containerWidth: containerWidth)
                        parent.controller.finishInteractiveDrag(
                            wasOpen: wasOpenAtStart,
                            cancelled: true,
                            velocityPtPerMs: 0,
                            drawerWidth: width,
                            reduceMotion: parent.reduceMotion,
                            router: parent.router
                        )
                    }
                    return
                }
                let cancelled = pan.state != .ended
                let stale = (nowMs - lastTimeMs) >= 90.0
                let v: CGFloat = stale ? 0 : velocityPtPerMs
                let width = parent.controller.drawerWidth(for: side, containerWidth: containerWidth)
                trackingActive = false
                lockedSide = nil
                parent.controller.finishInteractiveDrag(
                    wasOpen: wasOpenAtStart,
                    cancelled: cancelled,
                    velocityPtPerMs: v,
                    drawerWidth: width,
                    reduceMotion: parent.reduceMotion,
                    router: parent.router
                )

            default:
                break
            }
        }

        private func tryLockOrUpdate(loc: CGPoint, nowMs: Double, containerWidth: CGFloat, pan: UIPanGestureRecognizer) {
            let dx = loc.x - startX
            let dy = loc.y - startY

            if !trackingActive {
                guard hypot(dx, dy) >= 8 else { return }
                guard abs(dx) > 1.25 * abs(dy) else {
                    pan.isEnabled = false
                    pan.isEnabled = true
                    return
                }
                let side: MoriIOSDrawerSide
                if let existing = parent.controller.activeSide {
                    side = existing
                } else {
                    side = dx > 0 ? .left : .right
                }
                lockedSide = side
                trackingActive = true
                parent.controller.beginInteractiveDrag(side: side)
                startFraction = parent.controller.fraction
                startX = loc.x
                lastX = loc.x
                lastTimeMs = nowMs
                return
            }

            guard let side = lockedSide else { return }
            let width = parent.controller.drawerWidth(for: side, containerWidth: containerWidth)
            let dt = nowMs - lastTimeMs
            if dt > 0.5 {
                velocityPtPerMs = ((loc.x - lastX) * side.rawValue) / CGFloat(dt)
                lastX = loc.x
                lastTimeMs = nowMs
            }
            let dragDx = loc.x - startX
            let nextFraction = startFraction + (dragDx * side.rawValue) / max(1, width)
            parent.controller.updateInteractiveDrag(fraction: nextFraction)
        }
    }
}

// MARK: - Left Navigation Drawer (79% width, 32pt trailing corners — Compact Nav + Live Routines & Tasks)

struct MoriIOSLeftDrawer: View {
    @ObservedObject var store: CompanionStore
    let router: MoriIOSRouter
    @ObservedObject var celebrationState: MoriIOSCelebrationState
    @ObservedObject var pageState: MoriIOSPageHostState
    let containerWidth: CGFloat
    let safeAreaInsets: EdgeInsets
    let onOpenMoodSheet: () -> Void
    let onOpenSettings: () -> Void
    let onClose: () -> Void

    @Environment(\.colorScheme) private var colorScheme
    @AppStorage("mori.followMood") private var followMood = true
    @AppStorage("mori.fixedMood") private var fixedMood = "idle"

    private var zh: Bool { store.language == .zh }
    private var narrow: Bool { containerWidth < 375 }
    private var horizontalPadding: CGFloat { narrow ? 14 : 16 }
    private var rowLeadingPadding: CGFloat { narrow ? 6 : 8 }
    private var sectionLeadingPadding: CGFloat { rowLeadingPadding + 4 }

    private var resolvedMood: (mood: MoriMark.Mood, label: String) {
        MoriMoodResolver.resolve(
            store: store,
            followMood: followMood,
            fixedMood: fixedMood,
            celebrating: celebrationState.celebrating,
            zh: zh
        )
    }

    private var connectionLabel: String {
        switch store.connectionState {
        case .connecting: return zh ? "连接中" : "Connecting"
        case .offline: return zh ? "已离线" : "Offline"
        case .connected: return store.isLocalBackend ? (zh ? "本地运行" : "Local") : (zh ? "已连接" : "Connected")
        }
    }

    private var footerStatusText: String {
        guard store.connectionState.isConnected else { return connectionLabel }
        let model = store.primaryModelName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !model.isEmpty else { return connectionLabel }
        return "\(connectionLabel) · \(model)"
    }

    private enum LiveActivityItem: Identifiable {
        case approval(ApprovalDTO)
        case work(SessionDTO)

        var id: String {
            switch self {
            case .approval(let app): return "approval:\(app.id)"
            case .work(let work): return "work:\(work.id)"
            }
        }
    }

    private var liveActivityItems: [LiveActivityItem] {
        let pending = store.approvals
            .filter { $0.status == "pending" }
            .sorted { lhs, rhs in
                let lhsReminder = lhs.reminderDraft != nil
                let rhsReminder = rhs.reminderDraft != nil
                if lhsReminder != rhsReminder { return lhsReminder }
                return (lhs.createdAt ?? "") > (rhs.createdAt ?? "")
            }
        let running = store.workSessions
            .filter { ["active", "running", "paused"].contains($0.status) }
            .sorted { ($0.updatedAt ?? $0.createdAt ?? "") > ($1.updatedAt ?? $1.createdAt ?? "") }

        var items: [LiveActivityItem] = []
        let approvalLimit = running.isEmpty ? 3 : 2
        for app in pending.prefix(approvalLimit) {
            items.append(.approval(app))
        }
        let remaining = max(0, 3 - items.count)
        for work in running.prefix(remaining) {
            items.append(.work(work))
        }
        return items
    }

    private var orderedRoutines: [RoutineDTO] {
        store.routines
            .sorted { lhs, rhs in
                if lhs.enabled != rhs.enabled { return lhs.enabled }
                return lhs.updatedAt > rhs.updatedAt
            }
            .prefix(4)
            .map { $0 }
    }

    private var hasPendingApproval: Bool {
        store.approvals.contains { $0.status == "pending" }
    }

    var body: some View {
        let state = resolvedMood
        let liveItems = liveActivityItems
        let routines = orderedRoutines
        let shape = UnevenRoundedRectangle(
            topLeadingRadius: 0,
            bottomLeadingRadius: 0,
            bottomTrailingRadius: 32,
            topTrailingRadius: 32,
            style: .continuous
        )

        VStack(alignment: .leading, spacing: 0) {
            // 1. Compact Borderless Alcor Header — opens Mood Sheet on tap
            Button {
                ChromaticHaptics.soft()
                onOpenMoodSheet()
            } label: {
                HStack(spacing: 3) {
                    MoriMark(mood: state.mood, accent: store.accent.color, orbital: true)
                        .frame(width: narrow ? 66 : 74)
                        .padding(.leading, -5)
                    VStack(alignment: .leading, spacing: 3.5) {
                        Text("Alcor")
                            .font(.system(size: narrow ? 20 : 21.5, weight: .semibold))
                            .tracking(-0.6)
                            .foregroundStyle(MoriStyle.ink)
                        HStack(spacing: 5) {
                            Circle()
                                .fill(state.mood == .resting ? MoriStyle.quiet : store.accent.color)
                                .frame(width: 4, height: 4)
                            Text(state.label)
                                .font(.system(size: 12, weight: .regular))
                                .foregroundStyle(MoriStyle.quiet)
                                .lineLimit(1)
                        }
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(MoriIOSQuietPressStyle())
            .accessibilityLabel("Alcor · \(state.label)")
            .accessibilityHint(zh ? "轻点查看或切换 Alcor 状态" : "Tap to choose Alcor mood")
            .padding(.top, safeAreaInsets.top + 14)
            .padding(.bottom, 16)

            // 2. Compact Primary Navigation (44pt height, 2pt spacing, vertical jumping MoriMark)
            VStack(spacing: 2) {
                ForEach(MoriIOSPage.allCases) { target in
                    navItem(target)
                }
            }
            .moriJump(accent: store.accent.color, vertical: true)

            // 3. Lower Live Zone: In-Progress / Pending Reminders & Scheduled Routines (Pure Mori Typography)
            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 20) {
                    if !liveItems.isEmpty {
                        VStack(alignment: .leading, spacing: 2) {
                            drawerSectionHeader(
                                title: hasPendingApproval
                                    ? (zh ? "待处理" : "Up Next")
                                    : (zh ? "进行中" : "In Progress"),
                                actionLabel: zh ? "全部" : "All"
                            ) {
                                pageState.page = .workspace
                                router.switchPage(.workspace)
                                onClose()
                            }

                            ForEach(liveItems) { item in
                                liveActivityRow(item)
                            }
                        }
                    }

                    VStack(alignment: .leading, spacing: 2) {
                        drawerSectionHeader(
                            title: zh ? "定时例行" : "Routines",
                            actionLabel: zh ? "管理" : "Manage"
                        ) {
                            onClose()
                            router.presentSheet(.routines)
                        }

                        if routines.isEmpty {
                            quietActionRow(
                                symbol: "clock",
                                title: zh ? "新建定时例行" : "Add a routine"
                            ) {
                                onClose()
                                router.presentSheet(.routines)
                            }
                            if liveItems.isEmpty {
                                quietActionRow(
                                    symbol: "bell",
                                    title: zh ? "设一个提醒" : "Set a reminder"
                                ) {
                                    onClose()
                                    router.presentSheet(.newReminder)
                                }
                            }
                        } else {
                            ForEach(routines) { routine in
                                routineRow(routine)
                            }
                        }
                    }
                }
                .padding(.top, 22)
                .padding(.bottom, 12)
            }
            .scrollIndicators(.hidden)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)

            // 4. Grounded Footer: Quiet Single-Line Status (Left) & Borderless Gear Icon Only (Bottom-Right)
            HStack(spacing: 10) {
                HStack(spacing: 6) {
                    Circle()
                        .fill(store.connectionState.isConnected ? store.accent.color : MoriStyle.quiet)
                        .frame(width: 5, height: 5)
                    Text(footerStatusText)
                        .font(.system(size: 12))
                        .foregroundStyle(MoriStyle.quiet)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                .padding(.leading, sectionLeadingPadding)

                Spacer(minLength: 8)

                MoriIconButton(symbol: "gearshape", label: zh ? "设置" : "Settings") {
                    onOpenSettings()
                }
                .padding(.trailing, 2)
            }
            .padding(.top, 6)
            .padding(.bottom, max(safeAreaInsets.bottom, 14) + 6)
        }
        .padding(.horizontal, horizontalPadding)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .environment(\.moriSurfaceVisible, !pageState.modalCoversBase)
        .clipShape(shape)
        .background(
            shape
                .fill(MoriStyle.canvas)
                .shadow(color: Color.black.opacity(colorScheme == .dark ? 0.42 : 0.09), radius: 18, x: 7, y: 0)
        )
        .task(id: "\(store.serverURL)|\(store.connectionState.isConnected)") {
            guard store.connectionState.isConnected else { return }
            guard store.routines.isEmpty else { return }
            try? await Task.sleep(for: .milliseconds(320))
            guard !Task.isCancelled else { return }
            await store.refreshRoutines()
        }
    }

    private func navItem(_ target: MoriIOSPage) -> some View {
        let active = pageState.page == target
        return Button {
            ChromaticHaptics.soft()
            if pageState.page != target {
                pageState.page = target
                router.switchPage(target)
            }
            onClose()
        } label: {
            HStack(spacing: 0) {
                MoriTabStop(active: active)
                Image(systemName: target.symbol)
                    .font(.system(size: 16.5, weight: .light))
                    .foregroundStyle(active ? MoriStyle.ink : MoriStyle.secondary)
                    .frame(width: 26)
                Text(target.title(zh))
                    .font(.system(size: 15, weight: active ? .medium : .regular))
                    .foregroundStyle(active ? MoriStyle.ink : MoriStyle.secondary)
                    .padding(.leading, 6)
                Spacer(minLength: 8)
                if target == .workspace && store.inboxBadgeCount > 0 {
                    Text("\(store.inboxBadgeCount)")
                        .font(.system(size: 13, weight: .medium))
                        .monospacedDigit()
                        .foregroundStyle(store.accent.textColor)
                }
            }
            .padding(.leading, rowLeadingPadding)
            .padding(.trailing, 14)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
        .buttonStyle(MoriIOSDrawerRowStyle(active: active, cornerRadius: 12))
        .accessibilityAddTraits(active ? .isSelected : [])
    }

    private func drawerSectionHeader(
        title: String,
        actionLabel: String,
        action: @escaping () -> Void
    ) -> some View {
        HStack(spacing: 6) {
            Text(title)
                .font(.system(size: 12, weight: .regular))
                .foregroundStyle(MoriStyle.quiet)
            Spacer(minLength: 8)
            Button {
                ChromaticHaptics.soft()
                action()
            } label: {
                HStack(spacing: 2.5) {
                    Text(actionLabel)
                        .font(.system(size: 12, weight: .regular))
                    Image(systemName: "chevron.right")
                        .font(.system(size: 10, weight: .medium))
                }
                .foregroundStyle(MoriStyle.quiet)
                .padding(.vertical, 4)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
        .padding(.leading, sectionLeadingPadding)
        .padding(.trailing, 14)
        .padding(.bottom, 4)
    }

    private func liveActivityRow(_ item: LiveActivityItem) -> some View {
        Button {
            ChromaticHaptics.soft()
            onClose()
            switch item {
            case .approval(let app):
                if app.reminderDraft != nil {
                    router.presentSheet(.reminderDetail(approvalId: app.id))
                } else {
                    router.presentSheet(.approval(id: app.id))
                }
            case .work(let work):
                router.presentSheet(.workTask(id: work.id))
            }
        } label: {
            HStack(spacing: 10) {
                liveActivityLeadingIcon(item)
                Text(liveActivityTitle(item))
                    .font(.system(size: 14, weight: .regular))
                    .foregroundStyle(MoriStyle.ink)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Spacer(minLength: 8)
                liveActivityTrailingLabel(item)
            }
            .padding(.leading, sectionLeadingPadding)
            .padding(.trailing, 14)
            .frame(maxWidth: .infinity, minHeight: 38, alignment: .leading)
            .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .buttonStyle(MoriRowStyle())
    }

    @ViewBuilder
    private func liveActivityLeadingIcon(_ item: LiveActivityItem) -> some View {
        switch item {
        case .approval(let app) where app.reminderDraft != nil:
            Image(systemName: "bell")
                .font(.system(size: 14.5, weight: .light))
                .foregroundStyle(store.accent.color)
                .frame(width: 18)
        case .approval:
            Image(systemName: "exclamationmark.circle")
                .font(.system(size: 14.5, weight: .light))
                .foregroundStyle(store.accent.color)
                .frame(width: 18)
        case .work(let work) where work.waitingDeviceStatusLabel(zh) != nil:
            Image(systemName: "laptopcomputer")
                .font(.system(size: 14, weight: .light))
                .foregroundStyle(Color.orange)
                .frame(width: 18)
        case .work(let work):
            ZStack {
                Circle()
                    .stroke(MoriStyle.line, lineWidth: 1.75)
                Circle()
                    .trim(from: 0, to: work.status == "paused" ? 0.35 : 0.72)
                    .stroke(
                        work.status == "paused" ? MoriStyle.quiet : store.accent.color,
                        style: StrokeStyle(lineWidth: 1.75, lineCap: .round)
                    )
                    .rotationEffect(.degrees(-90))
            }
            .frame(width: 14.5, height: 14.5)
            .frame(width: 18)
        }
    }

    private func liveActivityTitle(_ item: LiveActivityItem) -> String {
        switch item {
        case .approval(let app):
            let primary = app.reminderDraft != nil ? app.summary : app.title
            let clean = primary.trimmingCharacters(in: .whitespacesAndNewlines)
            return clean.isEmpty ? (zh ? "待确认事项" : "Pending item") : clean
        case .work(let work):
            let clean = (work.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return clean.isEmpty ? (zh ? "后台任务" : "Background task") : clean
        }
    }

    @ViewBuilder
    private func liveActivityTrailingLabel(_ item: LiveActivityItem) -> some View {
        switch item {
        case .approval(let app):
            Text(shortApprovalDueOrStatus(app))
                .font(.system(size: 11.5, weight: .medium))
                .monospacedDigit()
                .foregroundStyle(store.accent.textColor)
                .lineLimit(1)
        case .work(let work):
            let waitLabel = work.waitingDeviceStatusLabel(zh)
            Text(waitLabel ?? workStatus(work.status, zh))
                .font(.system(size: 11.5, weight: .regular))
                .monospacedDigit()
                .foregroundStyle(waitLabel != nil ? Color.orange : MoriStyle.quiet)
                .lineLimit(1)
        }
    }

    private func shortApprovalDueOrStatus(_ app: ApprovalDTO) -> String {
        if let draft = app.reminderDraft,
           let due = store.reminderDates[app.id] ?? LocalTimestampFormatter.parse(draft["dueIso"]?.stringValue) {
            let cal = Calendar.current
            let hhmm = LocalTimestampFormatter.clockHHMM(from: due)
            if cal.isDateInToday(due) {
                return hhmm
            }
            if cal.isDateInTomorrow(due) {
                return zh ? "明天 \(hhmm)" : "Tmr \(hhmm)"
            }
        }
        return zh ? "待确认" : "Review"
    }

    private func routineRow(_ routine: RoutineDTO) -> some View {
        Button {
            ChromaticHaptics.soft()
            onClose()
            router.presentSheet(.routines)
        } label: {
            HStack(spacing: 10) {
                Image(systemName: routine.enabled ? "clock" : "pause.circle")
                    .font(.system(size: 14.5, weight: .light))
                    .foregroundStyle(routine.enabled ? MoriStyle.secondary : MoriStyle.dim)
                    .frame(width: 18)
                Text(routine.title)
                    .font(.system(size: 14, weight: .regular))
                    .foregroundStyle(routine.enabled ? MoriStyle.ink : MoriStyle.quiet)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Spacer(minLength: 8)
                Text(routine.schedule.summary(zh))
                    .font(.system(size: 11.5, weight: .regular))
                    .monospacedDigit()
                    .foregroundStyle(routine.enabled ? MoriStyle.quiet : MoriStyle.dim)
                    .lineLimit(1)
            }
            .padding(.leading, sectionLeadingPadding)
            .padding(.trailing, 14)
            .frame(maxWidth: .infinity, minHeight: 38, alignment: .leading)
            .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .buttonStyle(MoriRowStyle())
    }

    private func quietActionRow(
        symbol: String,
        title: String,
        action: @escaping () -> Void
    ) -> some View {
        Button {
            ChromaticHaptics.soft()
            action()
        } label: {
            HStack(spacing: 10) {
                Image(systemName: symbol)
                    .font(.system(size: 14.5, weight: .light))
                    .foregroundStyle(MoriStyle.quiet)
                    .frame(width: 18)
                Text(title)
                    .font(.system(size: 13.5, weight: .regular))
                    .foregroundStyle(MoriStyle.secondary)
                    .lineLimit(1)
                Spacer(minLength: 8)
                Image(systemName: "chevron.right")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(MoriStyle.dim)
            }
            .padding(.leading, sectionLeadingPadding)
            .padding(.trailing, 14)
            .frame(maxWidth: .infinity, minHeight: 38, alignment: .leading)
            .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .buttonStyle(MoriRowStyle())
    }
}

private struct MoriIOSDrawerRowStyle: ButtonStyle {
    let active: Bool
    let cornerRadius: CGFloat

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        configuration.label
            .background {
                if configuration.isPressed {
                    shape.fill(MoriStyle.ink.opacity(0.065))
                } else if active {
                    shape.fill(MoriStyle.bubble)
                }
            }
            .scaleEffect(configuration.isPressed ? 0.988 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

private struct MoriIOSQuietPressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(configuration.isPressed ? 0.72 : 1)
            .scaleEffect(configuration.isPressed ? 0.988 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

// MARK: - Compact Mori Mood Picker Sheet (Follow Task Status + 6 Fixed Moods)

struct MoriIOSMoodSheetContent: View {
    @ObservedObject var store: CompanionStore
    let celebrating: Bool
    let onDismiss: () -> Void

    @AppStorage("mori.followMood") private var followMood = true
    @AppStorage("mori.fixedMood") private var fixedMood = "idle"

    private var zh: Bool { store.language == .zh }

    private var liveState: (mood: MoriMark.Mood, label: String) {
        MoriMoodResolver.resolve(
            store: store,
            followMood: true,
            fixedMood: fixedMood,
            celebrating: celebrating,
            zh: zh
        )
    }

    var body: some View {
        let live = liveState
        let columns = [
            GridItem(.flexible(), spacing: 10),
            GridItem(.flexible(), spacing: 10),
        ]

        VStack(alignment: .leading, spacing: 14) {
            // Header
            HStack(spacing: 8) {
                Text(zh ? "Alcor 状态" : "Alcor Mood")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(MoriStyle.ink)
                Spacer(minLength: 0)
                Button {
                    ChromaticHaptics.soft()
                    onDismiss()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(MoriStyle.secondary)
                        .frame(width: 29, height: 29)
                        .background(MoriStyle.bubble, in: Circle())
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.trailing, -7)
                .accessibilityLabel(zh ? "关闭" : "Close")
            }
            .padding(.leading, 20)
            .padding(.trailing, 15)
            .frame(height: 52)

            // Follow Task Status Toggle Row
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(zh ? "跟随任务状态" : "Follow task status")
                        .font(.system(size: 15, weight: .medium))
                        .foregroundStyle(MoriStyle.ink)
                    Text(
                        followMood
                            ? (zh ? "当前实时：\(live.label)" : "Live now: \(live.label)")
                            : (zh ? "开启后自动同步思考、执行与审批状态" : "Auto-sync with thinking, work, and approvals")
                    )
                    .font(.system(size: 12))
                    .foregroundStyle(followMood ? store.accent.textColor : MoriStyle.quiet)
                    .lineLimit(1)
                }
                Spacer(minLength: 8)
                Toggle("", isOn: $followMood)
                    .labelsHidden()
                    .tint(store.accent.color)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 15, style: .continuous))
            .padding(.horizontal, 18)

            // 6 Mood Tiles (selecting any switches to fixed mode; toggling Follow back ON restores live sync)
            LazyVGrid(columns: columns, spacing: 10) {
                ForEach(MoriMoodResolver.allFixedMoods, id: \.key) { entry in
                    let isFixedSelected = !followMood && fixedMood == entry.key
                    let isLiveCurrent = followMood && live.mood == entry.mood
                    let title = MoriMoodResolver.label(for: entry.mood, zh: zh)
                    let tileShape = RoundedRectangle(cornerRadius: 15, style: .continuous)

                    Button {
                        ChromaticHaptics.soft()
                        followMood = false
                        fixedMood = entry.key
                    } label: {
                        HStack(spacing: 10) {
                            MoriMark(
                                mood: entry.mood,
                                accent: (isFixedSelected || isLiveCurrent) ? store.accent.color : MoriStyle.ink,
                                orbital: true
                            )
                            .frame(width: 40, height: 30)
                            Text(title)
                                .font(.system(size: 14, weight: (isFixedSelected || isLiveCurrent) ? .medium : .regular))
                                .foregroundStyle((isFixedSelected || isLiveCurrent) ? MoriStyle.ink : MoriStyle.secondary)
                                .lineLimit(1)
                            Spacer(minLength: 0)
                            if isFixedSelected {
                                Image(systemName: "checkmark")
                                    .font(.system(size: 12, weight: .semibold))
                                    .foregroundStyle(store.accent.textColor)
                            } else if isLiveCurrent {
                                Circle()
                                    .fill(store.accent.color)
                                    .frame(width: 6, height: 6)
                            }
                        }
                        .padding(.horizontal, 12)
                        .frame(minHeight: 54)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background {
                            if isFixedSelected {
                                tileShape.fill(MoriStyle.canvas)
                                    .overlay(tileShape.fill(store.accent.color.opacity(0.08)))
                            } else if isLiveCurrent {
                                tileShape.fill(MoriStyle.bubble)
                            } else {
                                tileShape.fill(MoriStyle.surface)
                            }
                        }
                        .contentShape(tileShape)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(title)
                    .accessibilityAddTraits(isFixedSelected ? .isSelected : [])
                }
            }
            .padding(.horizontal, 18)
            .padding(.bottom, 8)
        }
    }
}

// MARK: - Right 「旁聊 / 最近 / 上下文」 Drawer (86% width, 32pt leading corners)

struct MoriIOSRecentsDrawer: View {
    @ObservedObject var store: CompanionStore
    let router: MoriIOSRouter
    @Binding var order: MoriRecentOrder
    let containerWidth: CGFloat
    let safeAreaInsets: EdgeInsets
    let onClose: () -> Void

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @AppStorage("mori.reduceMotion") private var appReduce = false
    @AppStorage("mori.ios.rightDrawerTab") private var savedTabRaw = RightDrawerTab.sides.rawValue

    @State private var files: [WorkspaceFileItemDTO] = []
    @State private var loadFailed = false
    @State private var refreshNonce = 0
    @State private var groupCache = RecentsGroupCache()
    @State private var isSearchingSides = false
    @State private var sideQuery = ""
    @State private var showDistilledSides = true
    @FocusState private var sideSearchFocused: Bool

    private enum RightDrawerTab: String, CaseIterable {
        case sides
        case recent
        case context

        func title(_ zh: Bool) -> String {
            switch self {
            case .sides: return zh ? "旁聊" : "Chats"
            case .recent: return zh ? "最近" : "Recent"
            case .context: return zh ? "上下文" : "Context"
            }
        }
    }

    private var activeTab: RightDrawerTab {
        RightDrawerTab(rawValue: savedTabRaw) ?? .sides
    }

    private var activeTabIndex: Int {
        RightDrawerTab.allCases.firstIndex(of: activeTab) ?? 0
    }

    private var activeTabSelection: Binding<Int> {
        Binding(
            get: { activeTabIndex },
            set: { nextIndex in
                guard RightDrawerTab.allCases.indices.contains(nextIndex) else { return }
                let next = RightDrawerTab.allCases[nextIndex]
                if next != .sides && isSearchingSides {
                    sideQuery = ""
                    isSearchingSides = false
                    sideSearchFocused = false
                }
                savedTabRaw = next.rawValue
            }
        )
    }

    private var still: Bool { sysReduce || appReduce }
    private var zh: Bool { store.language == .zh }
    private var narrow: Bool { containerWidth < 375 }
    private var veryNarrow: Bool { containerWidth < 360 }
    private var inset: CGFloat { narrow ? 17 : 21 }

    private enum RecentItem: Identifiable, Equatable {
        case file(WorkspaceFileItemDTO)
        case side(SideChatDTO)
        case approval(ApprovalDTO)
        case work(SessionDTO)
        case cognitiveDoc(CognitiveDocDTO)
        case memory(MemoryDTO)

        var id: String { stableObjectId }

        var visitKey: MoriVisit? {
            switch self {
            case .file(let f): return .file(f.path)
            case .side(let s): return .side(s.sessionId)
            case .work(let w): return .work(w.id)
            case .memory(let m): return .memory(m.id)
            case .approval, .cognitiveDoc: return nil
            }
        }

        var stableObjectId: String {
            switch self {
            case .file(let f): return f.objectId ?? "file:\(f.path)"
            case .side(let s): return "side_chat:\(s.sessionId)"
            case .approval(let a): return "approval:\(a.id)"
            case .work(let w): return "work:\(w.id)"
            case .cognitiveDoc(let d): return "cognitive:\(d.id)"
            case .memory(let m): return "memory:\(m.id)"
            }
        }

        var registryMeta: (kind: String, stableKey: String, path: String?)? {
            switch self {
            case .file(let f): return ("file", f.path, f.path)
            case .side(let s): return ("side_chat", s.sessionId, nil)
            case .work(let w): return ("work", w.id, nil)
            case .memory(let m): return ("memory", m.id, nil)
            case .approval, .cognitiveDoc: return nil
            }
        }

        var title: String {
            switch self {
            case .file(let f): return f.basename
            case .side(let s): return s.topic
            case .approval(let a): return a.reminderDraft != nil ? a.summary : a.title
            case .work(let w): return w.title
            case .cognitiveDoc(let d): return d.title
            case .memory(let m): return m.content
            }
        }

        var date: String {
            switch self {
            case .file(let f): return f.updatedAt
            case .side(let s): return s.updatedAt ?? s.createdAt ?? ""
            case .approval(let a): return a.createdAt ?? ""
            case .work(let w): return w.updatedAt ?? w.createdAt ?? ""
            case .cognitiveDoc(let d): return d.updatedAt
            case .memory(let m): return m.createdAt ?? ""
            }
        }

        var symbol: String {
            switch self {
            case .file(let f): return f.symbol
            case .side: return "arrow.triangle.branch"
            case .approval(let a):
                if a.reminderDraft != nil { return "bell" }
                return a.isSelfEvolutionMerge ? "arrow.triangle.merge" : "hand.raised"
            case .work(let w):
                if w.isWaitingForDevice { return "wifi.slash" }
                switch w.status {
                case "active", "running": return "circle.dotted"
                case "paused": return "pause.circle"
                case "completed": return "checkmark.circle"
                default: return "circle"
                }
            case .cognitiveDoc, .memory: return "fanblades"
            }
        }

        var isActiveWork: Bool {
            if case .work(let w) = self {
                return ["active", "running", "paused", "awaiting_approval", "unknown"].contains(w.status)
            }
            if case .approval(let a) = self {
                return a.status == "pending"
            }
            return false
        }
    }

    private struct GroupedRecents: Equatable {
        var pins: [RecentItem] = []
        var files: [RecentItem] = []
        var pinnedSides: [SideChatDTO] = []
        var activeSides: [SideChatDTO] = []
        var distilledSides: [SideChatDTO] = []
        var tasks: [RecentItem] = []
        var memories: [RecentItem] = []
        var isRecentEmpty: Bool {
            pins.isEmpty && files.isEmpty && tasks.isEmpty && memories.isEmpty
        }
        var totalSideCount: Int {
            pinnedSides.count + activeSides.count + distilledSides.count
        }
    }

    private struct RecentsCacheKey: Equatable {
        let sourceFiles: [WorkspaceFileItemDTO]
        let sideChats: [SideChatDTO]
        let approvals: [ApprovalDTO]
        let workSessions: [SessionDTO]
        let cognitiveDocs: [CognitiveDocDTO]
        let memories: [MemoryDTO]
        let order: MoriRecentOrder
    }

    private final class RecentsGroupCache {
        var key: RecentsCacheKey?
        var value = GroupedRecents()
    }

    private func cachedGroups() -> GroupedRecents {
        let sourceFiles = files.isEmpty ? store.workspaceFiles : files
        let key = RecentsCacheKey(
            sourceFiles: sourceFiles,
            sideChats: store.sideChats,
            approvals: store.approvals,
            workSessions: store.workSessions,
            cognitiveDocs: store.cognitiveDocs,
            memories: store.memories,
            order: order
        )
        if groupCache.key == key {
            return groupCache.value
        }
        let computed = computeGroups(sourceFiles: sourceFiles)
        groupCache.key = key
        groupCache.value = computed
        return computed
    }

    var body: some View {
        let grouped = cachedGroups()
        let shape = UnevenRoundedRectangle(
            topLeadingRadius: 32,
            bottomLeadingRadius: 32,
            bottomTrailingRadius: 0,
            topTrailingRadius: 0,
            style: .continuous
        )

        let highOccupancy = (store.mainContextOutline?.occupancyRatio ?? 0) >= 0.80
        VStack(spacing: 0) {
            // Canonical Mori jumping tab bar (360ms MoriMark arc + smooth 300ms return slide + veil)
            MoriIOSJumpTabs(
                titles: RightDrawerTab.allCases.map { $0.title(zh) },
                selection: activeTabSelection,
                accent: store.accent.color,
                compactSpacing: true,
                gutter: inset,
                narrow: narrow,
                veryNarrow: veryNarrow,
                badgeIndices: highOccupancy ? [2] : []
            ) {
                Button {
                    ChromaticHaptics.soft()
                    onClose()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(MoriStyle.secondary)
                        .frame(width: 29, height: 29)
                        .background(MoriStyle.bubble, in: Circle())
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.trailing, -9)
                .accessibilityLabel(zh ? "关闭右栏" : "Close drawer")
            }
            .padding(.top, safeAreaInsets.top + 6)

            if activeTab == .sides && isSearchingSides {
                sideChatSearchBar
            }

            ScrollView(.vertical, showsIndicators: false) {
                Group {
                    switch activeTab {
                    case .sides:
                        sideChatsTabContent(grouped: grouped)
                            .padding(.horizontal, inset)
                            .padding(.top, 4)
                            .padding(.bottom, max(safeAreaInsets.bottom, 16) + 16)
                    case .context:
                        if let mainId = store.mainSession?.id {
                            MoriContextWorkspaceView(store: store, sessionId: mainId)
                                .padding(.horizontal, inset)
                                .padding(.top, 10)
                                .padding(.bottom, max(safeAreaInsets.bottom, 16) + 16)
                        } else {
                            Text(zh ? "暂无主对话上下文" : "No active context yet")
                                .font(.system(size: 14))
                                .foregroundStyle(MoriStyle.quiet)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, inset)
                                .padding(.top, 20)
                        }
                    case .recent:
                        recentOverviewTabContent(grouped: grouped)
                            .padding(.horizontal, inset)
                            .padding(.top, 4)
                            .padding(.bottom, max(safeAreaInsets.bottom, 16) + 16)
                    }
                }
                .moriIOSFolioShift(tab: activeTabIndex)
            }
            .scrollIndicators(.hidden)
            .scrollDismissesKeyboard(.interactively)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .clipShape(shape)
        .background(
            shape
                .fill(MoriStyle.canvas)
                .shadow(color: Color.black.opacity(colorScheme == .dark ? 0.42 : 0.09), radius: 18, x: -7, y: 0)
        )
        .onChange(of: store.railPrefs, initial: true) { _, prefs in
            if !prefs.isEmpty || !order.pinnedObjectIds.isEmpty || !order.hiddenObjectIds.isEmpty {
                order.syncFromBackend(prefs: prefs)
            }
        }
        .task(id: "\(store.serverURL)|\(store.connectionState.isConnected)|\(refreshNonce)") {
            guard store.connectionState.isConnected else { return }
            // Avoid layout/network churn during the opening slide animation when cached files already exist.
            if !store.workspaceFiles.isEmpty {
                try? await Task.sleep(for: .milliseconds(350))
                guard !Task.isCancelled else { return }
            }
            do {
                let res = try await store.api.listWorkspaceFiles(baseURL: store.serverURL)
                guard !Task.isCancelled else { return }
                let incomingKeys = res.files.map { "\($0.path)|\($0.updatedAt)" }
                let existingKeys = files.map { "\($0.path)|\($0.updatedAt)" }
                if incomingKeys != existingKeys {
                    files = res.files
                }
                loadFailed = false
            } catch {
                if !Task.isCancelled && files.isEmpty && store.workspaceFiles.isEmpty {
                    loadFailed = true
                }
            }
        }
    }

    // MARK: - Tab 1: Complete Uncapped Side Chats (Pure Mori Typography & Icon-Only Actions)

    private var sideChatSearchBar: some View {
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 14.5, weight: .light))
                .foregroundStyle(store.accent.textColor)

            TextField(
                zh ? "筛选旁聊…" : "Filter side chats…",
                text: $sideQuery,
                prompt: Text(zh ? "筛选旁聊…" : "Filter side chats…").foregroundStyle(MoriStyle.quiet)
            )
            .textFieldStyle(.plain)
            .font(.system(size: 15))
            .foregroundStyle(MoriStyle.ink)
            .focused($sideSearchFocused)
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)

            if !sideQuery.isEmpty {
                Button {
                    sideQuery = ""
                    sideSearchFocused = true
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 15))
                        .foregroundStyle(MoriStyle.dim)
                        .frame(width: 30, height: 30)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(zh ? "清空筛选" : "Clear filter")
            }

            Button(zh ? "取消" : "Cancel") {
                sideQuery = ""
                isSearchingSides = false
                sideSearchFocused = false
            }
            .buttonStyle(.plain)
            .font(.system(size: 13.5))
            .foregroundStyle(MoriStyle.secondary)
            .frame(minHeight: 38)
        }
        .padding(.horizontal, inset)
        .frame(height: 44)
        .overlay(alignment: .bottom) {
            Rectangle().fill(MoriStyle.line).frame(height: 0.5)
                .padding(.horizontal, inset)
        }
    }

    private var sideChatIconActions: some View {
        HStack(spacing: 0) {
            MoriIconButton(
                symbol: isSearchingSides ? "xmark" : "magnifyingglass",
                label: zh ? "筛选旁聊" : "Filter side chats"
            ) {
                if isSearchingSides {
                    sideQuery = ""
                    isSearchingSides = false
                    sideSearchFocused = false
                } else {
                    isSearchingSides = true
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) { sideSearchFocused = true }
                }
            }
            MoriIconButton(
                symbol: "plus",
                label: zh ? "新建旁聊" : "New side chat"
            ) {
                onClose()
                MoriIOSSideChatHelper.startDirect(in: store, router: router)
            }
            .disabled(store.isCreatingSideChat)
        }
        .padding(.trailing, -10)
    }

    @ViewBuilder
    private func sideChatsTabContent(grouped: GroupedRecents) -> some View {
        let trimmedQuery = sideQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        let matches: (SideChatDTO) -> Bool = { side in
            guard !trimmedQuery.isEmpty else { return true }
            let draft = store.sideDraftTextBySession[side.sessionId] ?? ""
            let lastMsg = store.sideMessagesBySession[side.sessionId]?.last?.content ?? ""
            let haystack = "\(side.topic) \(side.distilledSummary ?? "") \(draft) \(lastMsg)"
            return haystack.localizedCaseInsensitiveContains(trimmedQuery)
        }
        let pinnedSides = grouped.pinnedSides.filter(matches)
        let activeSides = grouped.activeSides.filter(matches)
        let distilledSides = grouped.distilledSides.filter(matches)
        let visibleCount = pinnedSides.count + activeSides.count + distilledSides.count

        VStack(alignment: .leading, spacing: 0) {
            if grouped.totalSideCount == 0 {
                MoriIOSSectionHeader(title: zh ? "旁聊" : "Side chats", isFirst: true) {
                    sideChatIconActions
                }
                VStack(alignment: .leading, spacing: 8) {
                    Text(zh ? "还没有旁聊分支" : "No side chats yet")
                        .font(.system(size: 14.5))
                        .foregroundStyle(MoriStyle.quiet)
                    Text(zh ? "从主对话随时分叉探讨，聊完可一键带回主线。" : "Branch off freely from main chat and bring key takeaways back.")
                        .font(.system(size: 12.5))
                        .lineSpacing(3.5)
                        .foregroundStyle(MoriStyle.quiet)
                    Button {
                        ChromaticHaptics.soft()
                        onClose()
                        MoriIOSSideChatHelper.startDirect(in: store, router: router)
                    } label: {
                        Text(zh ? "开启第一个旁聊" : "Start first side chat")
                            .font(.system(size: 13.5, weight: .medium))
                            .foregroundStyle(store.accent.textColor)
                            .padding(.top, 4)
                    }
                    .buttonStyle(.plain)
                    .disabled(store.isCreatingSideChat)
                }
                .padding(.top, 10)
            } else if visibleCount == 0 {
                MoriIOSSectionHeader(title: zh ? "筛选结果" : "Matches", count: 0, isFirst: true) {
                    sideChatIconActions
                }
                VStack(alignment: .leading, spacing: 10) {
                    Text(zh ? "没有匹配的旁聊标题" : "No matching side chats")
                        .font(.system(size: 14))
                        .foregroundStyle(MoriStyle.quiet)
                    Button {
                        ChromaticHaptics.soft()
                        onClose()
                        router.push(.search(sideOnly: true))
                    } label: {
                        HStack(spacing: 5) {
                            Image(systemName: "magnifyingglass")
                                .font(.system(size: 12.5, weight: .light))
                            Text(zh ? "搜旁聊消息全文" : "Search inside side-chat messages")
                                .font(.system(size: 13.5, weight: .medium))
                        }
                        .foregroundStyle(store.accent.textColor)
                    }
                    .buttonStyle(.plain)
                }
                .padding(.top, 12)
            } else {
                let firstIsActive = pinnedSides.isEmpty && !activeSides.isEmpty
                let firstIsDistilled = pinnedSides.isEmpty && activeSides.isEmpty

                if !pinnedSides.isEmpty {
                    MoriIOSSectionHeader(title: zh ? "已固定" : "Pinned", count: pinnedSides.count, isFirst: true) {
                        sideChatIconActions
                    }
                    ForEach(pinnedSides) { side in
                        sideChatRow(side, isPinned: true)
                    }
                }

                if !activeSides.isEmpty {
                    MoriIOSSectionHeader(
                        title: zh ? "进行中" : "Active",
                        count: activeSides.count,
                        isFirst: firstIsActive
                    ) {
                        if firstIsActive {
                            sideChatIconActions
                        }
                    }
                    ForEach(activeSides) { side in
                        sideChatRow(side, isPinned: false)
                    }
                }

                if !distilledSides.isEmpty {
                    MoriIOSSectionHeader(
                        title: zh ? "已带回主对话" : "Brought back",
                        count: distilledSides.count,
                        isFirst: firstIsDistilled
                    ) {
                        HStack(spacing: 0) {
                            if firstIsDistilled {
                                sideChatIconActions
                            }
                            Button {
                                ChromaticHaptics.soft()
                                if still {
                                    showDistilledSides.toggle()
                                } else {
                                    withAnimation(.easeOut(duration: 0.18)) {
                                        showDistilledSides.toggle()
                                    }
                                }
                            } label: {
                                Image(systemName: showDistilledSides ? "chevron.down" : "chevron.right")
                                    .font(.system(size: 11.5, weight: .medium))
                                    .foregroundStyle(MoriStyle.quiet)
                                    .frame(width: 34, height: 34)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .padding(.trailing, firstIsDistilled ? 0 : -8)
                        }
                    }

                    if showDistilledSides {
                        ForEach(distilledSides) { side in
                            sideChatRow(side, isPinned: false)
                        }
                    }
                }

                if trimmedQuery.isEmpty && grouped.totalSideCount >= 6 {
                    Button {
                        ChromaticHaptics.soft()
                        onClose()
                        router.push(.search(sideOnly: true))
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "magnifyingglass")
                                .font(.system(size: 12, weight: .light))
                            Text(zh ? "全文搜索全部旁聊" : "Full-text search all side chats")
                                .font(.system(size: 12.5))
                        }
                        .foregroundStyle(MoriStyle.quiet)
                        .frame(minHeight: 40)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .padding(.top, 8)
                }
            }
        }
    }

    private func sideChatRow(_ side: SideChatDTO, isPinned: Bool) -> some View {
        let item = RecentItem.side(side)
        let isStreaming = store.sendingSideSessionIds.contains(side.sessionId)
        let draft = (store.sideDraftTextBySession[side.sessionId] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let titleText: String = {
            let raw = side.topic.trimmingCharacters(in: .whitespacesAndNewlines)
            if raw.isEmpty || raw == "新旁聊" {
                return zh ? "新旁聊" : "New Side Chat"
            }
            return raw
        }()
        let subtitle: (prefix: String?, text: String)? = {
            if !draft.isEmpty {
                return (zh ? "草稿" : "Draft", draft)
            }
            if let summary = side.distilledSummary?.trimmingCharacters(in: .whitespacesAndNewlines), !summary.isEmpty {
                return (nil, summary)
            }
            if let last = store.sideMessagesBySession[side.sessionId]?.last?.content.trimmingCharacters(in: .whitespacesAndNewlines), !last.isEmpty {
                return (nil, last.replacingOccurrences(of: "\n", with: " "))
            }
            if let anchorId = side.anchorMessageId,
               let anchor = store.mainMessages.first(where: { $0.id == anchorId }) {
                let clean = anchor.content.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "\n", with: " ")
                if !clean.isEmpty {
                    return (zh ? "引用" : "From", clean)
                }
            }
            return nil
        }()

        return Button {
            ChromaticHaptics.soft()
            openItem(item)
        } label: {
            HStack(alignment: .top, spacing: narrow ? 9 : 11) {
                Group {
                    if isStreaming {
                        Circle()
                            .fill(store.accent.color)
                            .frame(width: 7, height: 7)
                            .padding(.top, 7)
                    } else if side.isDistilled {
                        Image(systemName: "checkmark.seal")
                            .font(.system(size: 14, weight: .light))
                            .foregroundStyle(MoriStyle.quiet)
                            .padding(.top, 3)
                    } else {
                        Image(systemName: isPinned ? "pin.fill" : "arrow.triangle.branch")
                            .font(.system(size: isPinned ? 12 : 14, weight: .light))
                            .foregroundStyle(isPinned ? store.accent.textColor : MoriStyle.secondary)
                            .padding(.top, isPinned ? 4 : 3)
                    }
                }
                .frame(width: 18, alignment: .center)

                VStack(alignment: .leading, spacing: 3) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(titleText)
                            .font(.system(size: containerWidth < 337 ? 14 : 14.5, weight: side.isDistilled ? .regular : .medium))
                            .foregroundStyle(side.isDistilled ? MoriStyle.secondary : MoriStyle.ink)
                            .lineLimit(1)
                            .frame(maxWidth: .infinity, alignment: .leading)

                        Text(shortTimeLabel(side.updatedAt ?? side.createdAt))
                            .font(.system(size: 11.5))
                            .monospacedDigit()
                            .foregroundStyle(MoriStyle.quiet)
                            .lineLimit(1)
                    }

                    if let subtitle {
                        HStack(spacing: 4) {
                            if let prefix = subtitle.prefix {
                                Text(prefix)
                                    .font(.system(size: 12, weight: .medium))
                                    .foregroundStyle(draft.isEmpty ? MoriStyle.secondary : store.accent.textColor)
                                Text("·")
                                    .font(.system(size: 12))
                                    .foregroundStyle(MoriStyle.quiet)
                            }
                            Text(subtitle.text)
                                .font(.system(size: 12.5))
                                .foregroundStyle(MoriStyle.quiet)
                                .lineLimit(1)
                        }
                    }
                }
            }
            .padding(.vertical, 9)
            .frame(minHeight: subtitle == nil ? 44 : 56, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(MoriIOSRowButtonStyle())
        .contextMenu { itemContextMenu(item) }
    }

    // MARK: - Tab 2: Clean Recent Workspace Overview

    @ViewBuilder
    private func recentOverviewTabContent(grouped: GroupedRecents) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if !grouped.pins.isEmpty {
                groupHeader(zh ? "已固定" : "Pinned", first: true)
                ForEach(grouped.pins) { item in
                    recentRow(item, isPinnedSection: true)
                }
            }

            if !grouped.files.isEmpty {
                groupHeader(zh ? "文件" : "Files", first: grouped.pins.isEmpty) {
                    allLink(zh ? "全部" : "All") {
                        onClose()
                        router.filesTab = 0
                        router.switchPage(.files)
                    }
                }
                fileFan(grouped.files)
                    .padding(.top, 10)
                    .padding(.bottom, 19)
            } else if loadFailed {
                Button(zh ? "文件加载失败 · 重试" : "Retry loading files") {
                    refreshNonce &+= 1
                }
                .buttonStyle(.plain)
                .font(.system(size: 13))
                .foregroundStyle(store.accent.textColor)
                .padding(.vertical, 8)
            }

            if !grouped.tasks.isEmpty {
                groupHeader(zh ? "任务" : "Tasks", first: grouped.pins.isEmpty && grouped.files.isEmpty) {
                    allLink(zh ? "全部" : "All") {
                        onClose()
                        router.workspaceTab = 0
                        router.switchPage(.workspace)
                    }
                }
                ForEach(grouped.tasks) { item in
                    recentRow(item)
                }
            }

            if !grouped.memories.isEmpty {
                groupHeader(zh ? "记忆" : "Memory", first: grouped.pins.isEmpty && grouped.files.isEmpty && grouped.tasks.isEmpty) {
                    allLink(zh ? "全部" : "All") {
                        onClose()
                        router.memoryTab = 2
                        router.switchPage(.memory)
                    }
                }
                ForEach(grouped.memories) { item in
                    recentRow(item)
                }
            }

            if grouped.isRecentEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    Text(zh ? "暂无最近使用" : "Nothing recent yet")
                        .font(.system(size: 14))
                        .foregroundStyle(MoriStyle.quiet)
                    if store.connectionState.isConnected {
                        Button(zh ? "浏览文件" : "Browse files") {
                            onClose()
                            router.switchPage(.files)
                        }
                        .buttonStyle(.plain)
                        .font(.system(size: 13.5, weight: .medium))
                        .foregroundStyle(store.accent.textColor)
                    }
                }
                .padding(.top, 20)
            }
        }
    }

    private func computeGroups(sourceFiles: [WorkspaceFileItemDTO]) -> GroupedRecents {
        let visitRank = Dictionary(uniqueKeysWithValues: order.visits.enumerated().map { ($1, $0) })
        let pinSet = Set(order.pinnedObjectIds)
        var pinnedById: [String: RecentItem] = [:]
        var globalSeen: Set<String> = []

        func filterAndSort(_ raw: [RecentItem], limit: Int?) -> [RecentItem] {
            var local: [RecentItem] = []
            for item in raw {
                guard globalSeen.insert(item.stableObjectId).inserted else { continue }
                if pinSet.contains(item.stableObjectId) {
                    pinnedById[item.stableObjectId] = item
                    continue
                }
                if !item.isActiveWork && order.isHidden(item.stableObjectId) {
                    continue
                }
                local.append(item)
            }
            local.sort { a, b in
                let la = a.visitKey.flatMap { visitRank[$0] } ?? .max
                let lb = b.visitKey.flatMap { visitRank[$0] } ?? .max
                return la == lb ? a.date > b.date : la < lb
            }
            if let limit {
                return Array(local.prefix(limit))
            }
            return local
        }

        var out = GroupedRecents()
        out.files = filterAndSort(sourceFiles.map(RecentItem.file), limit: 4)

        // All side chats (uncapped!): separate pinned, active, and brought-back while keeping recent order.
        var seenSideIds: Set<String> = []
        var pinnedSideById: [String: SideChatDTO] = [:]
        var unpinnedSides: [SideChatDTO] = []
        for side in store.sideChats {
            let oid = "side_chat:\(side.sessionId)"
            guard seenSideIds.insert(oid).inserted else { continue }
            if pinSet.contains(oid) {
                pinnedSideById[oid] = side
                pinnedById[oid] = .side(side)
                continue
            }
            if order.isHidden(oid) { continue }
            unpinnedSides.append(side)
        }
        unpinnedSides.sort { a, b in
            let la = visitRank[.side(a.sessionId)] ?? .max
            let lb = visitRank[.side(b.sessionId)] ?? .max
            let da = a.updatedAt ?? a.createdAt ?? ""
            let db = b.updatedAt ?? b.createdAt ?? ""
            return la == lb ? da > db : la < lb
        }
        out.pinnedSides = order.pinnedObjectIds.compactMap { pinnedSideById[$0] }
        out.activeSides = unpinnedSides.filter { !$0.isDistilled }
        out.distilledSides = unpinnedSides.filter { $0.isDistilled }

        // Tasks: pending approvals first, then active/paused work, max 3 total
        let pendingApprovals = store.approvals.filter { $0.status == "pending" }.map(RecentItem.approval)
        let activeWork = store.workSessions
            .filter { ["active", "running", "paused", "awaiting_approval", "unknown"].contains($0.status) }
            .map(RecentItem.work)
        let otherWork = store.workSessions
            .filter { !["active", "running", "paused", "awaiting_approval", "unknown"].contains($0.status) }
            .map(RecentItem.work)

        var taskCandidates: [RecentItem] = []
        for item in pendingApprovals + activeWork + otherWork {
            guard globalSeen.insert(item.stableObjectId).inserted else { continue }
            if pinSet.contains(item.stableObjectId) {
                pinnedById[item.stableObjectId] = item
                continue
            }
            if !item.isActiveWork && order.isHidden(item.stableObjectId) { continue }
            taskCandidates.append(item)
        }
        out.tasks = Array(taskCandidates.prefix(3))

        // Memories: cognitiveDocs + memories deduplicated, top 2
        let memoryPool: [RecentItem] = store.cognitiveDocs.map(RecentItem.cognitiveDoc) + store.memories.map(RecentItem.memory)
        out.memories = filterAndSort(memoryPool, limit: 2)

        out.pins = order.pinnedObjectIds.compactMap { pinnedById[$0] }
        return out
    }

    // MARK: - Section Headers & Links

    @ViewBuilder
    private func groupHeader<Trailing: View>(_ title: String, first: Bool, @ViewBuilder trailing: () -> Trailing = { EmptyView() }) -> some View {
        HStack(spacing: 8) {
            Text(title)
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(MoriStyle.quiet)
            Spacer(minLength: 0)
            trailing()
        }
        .frame(minHeight: 42)
        .padding(.top, first ? 0 : 12)
    }

    private func allLink(_ label: String, action: @escaping () -> Void) -> some View {
        Button {
            ChromaticHaptics.soft()
            action()
        } label: {
            HStack(spacing: 3) {
                Text(label)
                Image(systemName: "chevron.right")
                    .font(.system(size: 10.5, weight: .medium))
            }
            .font(.system(size: 12.5))
            .foregroundStyle(MoriStyle.secondary)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    // MARK: - 4-Card Overlapping File Fan (`iphone-05.png` screen 2)

    private func fileFan(_ items: [RecentItem]) -> some View {
        let angles: [Double] = [-10, -3.5, 3.5, 10]
        let yOffsets: [CGFloat] = [6, 0, 0, 6]
        let cardWidth = min(76, max(58, (containerWidth * 0.86 - inset * 2 - 14) * 0.255))
        let cardHeight = cardWidth / 0.8

        return HStack(spacing: -6) {
            ForEach(Array(items.prefix(4).enumerated()), id: \.element.id) { idx, item in
                if case .file(let file) = item {
                    let angle = items.count == 1 ? 0 : angles[min(idx, angles.count - 1)]
                    let yOff = items.count == 1 ? 0 : yOffsets[min(idx, yOffsets.count - 1)]
                    Button {
                        ChromaticHaptics.soft()
                        openItem(item)
                    } label: {
                        fanPaperCard(file: file, isFirst: idx == 0, width: cardWidth, height: cardHeight)
                            .rotationEffect(.degrees(still ? 0 : angle), anchor: UnitPoint(x: 0.5, y: 0.9))
                            .offset(y: still ? 0 : yOff)
                    }
                    .buttonStyle(.plain)
                    .zIndex(idx == 0 ? 4 : Double(4 - idx))
                    .accessibilityLabel(file.basename)
                    .contextMenu { itemContextMenu(item) }
                }
            }
        }
        .frame(maxWidth: .infinity)
        .frame(height: cardHeight + 14)
    }

    private func fanPaperCard(file: WorkspaceFileItemDTO, isFirst: Bool, width: CGFloat, height: CGFloat) -> some View {
        let ext = file.suffix
        let shortTitle = (file.basename as NSString).deletingPathExtension
        let shape = RoundedRectangle(cornerRadius: 5, style: .continuous)

        return Group {
            if file.isImage {
                WorkspaceAsyncThumbnail(
                    workspacePath: file.path,
                    serverURL: store.serverURL,
                    width: width,
                    height: height,
                    cornerRadius: 5
                )
            } else {
                VStack(alignment: .leading, spacing: 4) {
                    Text(shortTitle)
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(MoriStyle.ink)
                        .lineLimit(1)
                    MoriPaperText(store: store, file: file, ext: ext)
                        .id(file.updatedAt)
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 8)
                .frame(width: width, height: height, alignment: .topLeading)
                .background(MoriStyle.leaf, in: shape)
            }
        }
        .overlay(shape.strokeBorder(MoriStyle.line, lineWidth: 0.75))
        .shadow(color: Color.black.opacity(colorScheme == .dark ? 0.30 : 0.06), radius: 4, x: 0, y: 3)
        .shadow(color: Color.black.opacity(colorScheme == .dark ? 0.25 : 0.05), radius: 8, x: 0, y: 6)
        .overlay(alignment: .topTrailing) {
            if isFirst {
                Image(systemName: "paperclip")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(store.accent.color)
                    .rotationEffect(.degrees(10))
                    .offset(x: -5, y: -6)
            }
        }
    }

    // MARK: - Recent Item Row (`minHeight: 44pt`)

    private func recentRow(_ item: RecentItem, isPinnedSection: Bool = false) -> some View {
        Button {
            ChromaticHaptics.soft()
            openItem(item)
        } label: {
            HStack(spacing: narrow ? 9 : 11) {
                leadingGlyph(for: item)
                Text(item.title)
                    .font(.system(size: containerWidth < 337 ? 13.5 : 14.5, weight: .regular))
                    .foregroundStyle(MoriStyle.ink)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                trailingLabel(for: item, isPinnedSection: isPinnedSection)
            }
            .padding(.horizontal, 8)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(MoriRowStyle())
        .padding(.horizontal, -8)
        .contextMenu { itemContextMenu(item) }
    }

    @ViewBuilder
    private func leadingGlyph(for item: RecentItem) -> some View {
        switch item {
        case .work(let work) where work.isWaitingForDevice:
            Image(systemName: "wifi.slash")
                .font(.system(size: 15, weight: .light))
                .foregroundStyle(Color.orange)
                .frame(width: 18)
        case .work(let work) where ["active", "running", "paused"].contains(work.status):
            // Subtle progress / active ring matching iphone-05.png screen 2
            ZStack {
                Circle()
                    .stroke(MoriStyle.line, lineWidth: 2)
                Circle()
                    .trim(from: 0, to: work.status == "paused" ? 0.35 : 0.72)
                    .stroke(work.status == "paused" ? MoriStyle.quiet : store.accent.color, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                    .rotationEffect(.degrees(-90))
            }
            .frame(width: 16, height: 16)
            .frame(width: 18)
        case .approval(let app) where app.reminderDraft != nil:
            Image(systemName: "bell")
                .font(.system(size: 15.5, weight: .light))
                .foregroundStyle(store.accent.color)
                .frame(width: 18)
        default:
            Image(systemName: item.symbol)
                .font(.system(size: 15.5, weight: .light))
                .foregroundStyle(MoriStyle.secondary)
                .frame(width: 18)
        }
    }

    @ViewBuilder
    private func trailingLabel(for item: RecentItem, isPinnedSection: Bool) -> some View {
        switch item {
        case .side(let side):
            let hasDraft = !(store.sideDraftTextBySession[side.sessionId] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            if hasDraft {
                Text(zh ? "草稿" : "Draft")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(store.accent.textColor)
            } else {
                Text(shortTimeLabel(side.updatedAt ?? side.createdAt))
                    .font(.system(size: 12))
                    .monospacedDigit()
                    .foregroundStyle(MoriStyle.quiet)
            }
        case .approval(let app):
            Text(MoriWorkItem.approval(app).status(zh))
                .font(.system(size: 12))
                .foregroundStyle(MoriStyle.quiet)
        case .work(let work):
            let waitLabel = work.waitingDeviceStatusLabel(zh)
            Text(waitLabel ?? workStatus(work.status, zh))
                .font(.system(size: 12))
                .monospacedDigit()
                .foregroundStyle(waitLabel != nil ? Color.orange : MoriStyle.quiet)
                .lineLimit(1)
        case .file, .memory, .cognitiveDoc:
            if isPinnedSection {
                Image(systemName: "pin.fill")
                    .font(.system(size: 11))
                    .foregroundStyle(store.accent.textColor)
            } else {
                Image(systemName: "chevron.right")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(MoriStyle.dim)
            }
        }
    }

    private func shortTimeLabel(_ iso: String?) -> String {
        guard let iso, !iso.isEmpty else { return "" }
        if let date = LocalTimestampFormatter.parse(iso) {
            if Calendar.current.isDateInToday(date) {
                return LocalTimestampFormatter.timeOnly(from: iso)
            }
            return LocalTimestampFormatter.dialogueHeader(from: iso, isZh: zh)
        }
        return LocalTimestampFormatter.timeOnly(from: iso)
    }

    // MARK: - Actions & Durable Pin/Hide Sync

    private func openItem(_ item: RecentItem) {
        if let visit = item.visitKey {
            order.visit(visit)
        }
        onClose()
        switch item {
        case .file(let file):
            router.push(file.isImage ? .photo(path: file.path) : .file(path: file.path))
        case .side(let side):
            router.openSideChat(id: side.sessionId, in: store)
        case .approval(let app):
            if app.reminderDraft != nil {
                router.presentSheet(.reminderDetail(approvalId: app.id))
            } else {
                router.presentSheet(.approval(id: app.id))
            }
        case .work(let work):
            router.presentSheet(.workTask(id: work.id))
        case .cognitiveDoc(let doc):
            router.push(.cognitiveDoc(path: doc.relPath))
        case .memory(let memory):
            router.push(.memory(id: memory.id))
        }
    }

    @ViewBuilder
    private func itemContextMenu(_ item: RecentItem) -> some View {
        Button {
            openItem(item)
        } label: {
            Label(zh ? "打开" : "Open", systemImage: "arrow.up.right")
        }

        if let meta = item.registryMeta {
            let oid = item.stableObjectId
            let pinned = order.isPinned(oid)
            Button {
                let nextPinned = order.togglePin(oid)
                Task {
                    await store.updateRailPref(
                        objectId: oid.hasPrefix("obj_") ? oid : nil,
                        kind: meta.kind,
                        stableKey: meta.stableKey,
                        currentPath: meta.path,
                        title: item.title,
                        pinned: nextPinned
                    )
                }
            } label: {
                Label(
                    pinned ? (zh ? "取消固定" : "Unpin") : (zh ? "固定到顶部" : "Pin to top"),
                    systemImage: pinned ? "pin.slash" : "pin"
                )
            }

            if !pinned && !item.isActiveWork {
                Button {
                    let nextHidden = order.toggleHidden(oid)
                    Task {
                        await store.updateRailPref(
                            objectId: oid.hasPrefix("obj_") ? oid : nil,
                            kind: meta.kind,
                            stableKey: meta.stableKey,
                            currentPath: meta.path,
                            title: item.title,
                            hidden: nextHidden
                        )
                    }
                } label: {
                    Label(zh ? "移出最近使用" : "Remove from Recent", systemImage: "minus.circle")
                }
            }
        }
    }
}
#endif

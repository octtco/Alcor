#if os(iOS)
import SwiftUI

private struct MoriIOSShellMetrics: Equatable {
    var width: CGFloat = 393
    var height: CGFloat = 852
    var safeInsets: EdgeInsets = EdgeInsets()
}

struct MoriIOSShell<CaptureSection: View>: View {
    let store: CompanionStore
    @ViewBuilder let captureSection: () -> CaptureSection

    // Held via @State (non-subscribing) so modal, sheet, overlay, and drawer changes
    // NEVER re-evaluate MoriIOSShell or DialogueStreamView on Frame 0!
    @State private var router = MoriIOSRouter()
    @State private var drawerController = MoriIOSDrawerController()
    @State private var composerSheetHub = MoriIOSComposerSheetHub()
    @State private var recentStore = MoriIOSRecentStore()
    @State private var celebrationState = MoriIOSCelebrationState()
    @State private var modalState = MoriIOSModalState()
    @State private var pageState = MoriIOSPageHostState()
    @State private var shellMetrics = MoriIOSShellMetrics()

    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @AppStorage("mori.reduceMotion") private var appReduce = false

    private var still: Bool { sysReduce || appReduce }

    var body: some View {
        let width = shellMetrics.width
        let height = shellMetrics.height
        let safeInsets = shellMetrics.safeInsets

        ZStack {
            // 1 & 2. Isolated 120fps Drawer Stage + Primary Shell
            MoriIOSDrawerStage(
                controller: drawerController,
                store: store,
                router: router,
                recentStore: recentStore,
                celebrationState: celebrationState,
                pageState: pageState,
                containerWidth: width,
                safeAreaInsets: safeInsets,
                still: still,
                onOpenMoodSheet: { modalState.isMoodSheetPresented = true },
                onOpenSettings: {
                    // Open Settings directly without a competing 300ms drawer-close animation;
                    // MoriIOSSettingsHost silently resets the drawer once the cover is presented.
                    router.openSettings()
                },
                primaryContent: MoriIOSPrimaryShellView(
                    store: store,
                    router: router,
                    drawerController: drawerController,
                    composerSheetHub: composerSheetHub,
                    pageState: pageState,
                    celebrationState: celebrationState,
                    containerWidth: width,
                    still: still
                )
            )

            // 3, 4, 5, 6. Fully Isolated Sibling Modal Layer
            MoriIOSModalLayer(
                store: store,
                router: router,
                drawerController: drawerController,
                composerSheetHub: composerSheetHub,
                recentStore: recentStore,
                celebrationState: celebrationState,
                modalState: modalState,
                containerWidth: width,
                containerHeight: height,
                safeBottom: safeInsets.bottom,
                still: still,
                captureSection: captureSection
            )
            .zIndex(20)

            // 7. Zero-Size Sibling Store/Router Bridge (never re-evaluates DialogueStreamView!)
            MoriIOSShellBridgeHost(
                store: store,
                router: router,
                drawerController: drawerController,
                composerSheetHub: composerSheetHub,
                recentStore: recentStore,
                celebrationState: celebrationState,
                modalState: modalState,
                pageState: pageState,
                still: still
            )
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(
            MoriIOSDrawerSwipeHost(
                controller: drawerController,
                router: router,
                isEnabled: {
                    router.overlayStack.isEmpty
                        && router.activeSheet == nil
                        && composerSheetHub.attachMenu == nil
                        && !modalState.isMoodSheetPresented
                        && !router.isSettingsPresented
                },
                reduceMotion: still
            )
        )
        .background {
            // Measure screen dimensions IGNORING the keyboard safe area so interactive
            // keyboard swipe-to-dismiss never triggers 120Hz full-shell SwiftUI rebuilds.
            GeometryReader { geo in
                let next = MoriIOSShellMetrics(
                    width: geo.size.width > 0 ? geo.size.width : shellMetrics.width,
                    height: geo.size.height > 0 ? geo.size.height : shellMetrics.height,
                    safeInsets: geo.safeAreaInsets
                )
                Color.clear
                    .onAppear {
                        if shellMetrics != next { shellMetrics = next }
                    }
                    .onChange(of: next) { _, updated in
                        if shellMetrics != updated { shellMetrics = updated }
                    }
            }
            .ignoresSafeArea(.keyboard)
        }
        .background(MoriStyle.canvas.ignoresSafeArea())
        .foregroundStyle(MoriStyle.ink)
        .tint(store.accent.color)
        .scrollIndicators(.hidden)
        .environment(\.recordMoriVisit) { visit in
            recentStore.visit(visit)
        }
    }
}

// MARK: - Isolated Primary Shell (Top Bar + 4 Real Pages — Zero Modal Subscriptions)

private struct MoriIOSPrimaryShellView: View {
    let store: CompanionStore
    let router: MoriIOSRouter
    let drawerController: MoriIOSDrawerController
    let composerSheetHub: MoriIOSComposerSheetHub
    @ObservedObject var pageState: MoriIOSPageHostState
    let celebrationState: MoriIOSCelebrationState
    let containerWidth: CGFloat
    let still: Bool

    var body: some View {
        let baseVisible = !pageState.modalCoversBase
        VStack(spacing: 0) {
            MoriIOSTopBarView(
                store: store,
                router: router,
                drawerController: drawerController,
                pageState: pageState,
                celebrationState: celebrationState,
                containerWidth: containerWidth,
                still: still
            )
            .environment(\.moriSurfaceVisible, baseVisible)

            MoriIOSPagesHost(
                store: store,
                router: router,
                composerSheetHub: composerSheetHub,
                page: pageState.page,
                baseSurfaceVisible: baseVisible,
                still: still
            )
        }
        .background(MoriStyle.canvas.ignoresSafeArea())
    }
}

// MARK: - Top Navigation Bar (52pt Chat / 60pt Other Pages + Subtle Bottom Veil)

private struct MoriIOSTopBarView: View {
    @ObservedObject var store: CompanionStore
    let router: MoriIOSRouter
    let drawerController: MoriIOSDrawerController
    @ObservedObject var pageState: MoriIOSPageHostState
    @ObservedObject var celebrationState: MoriIOSCelebrationState
    let containerWidth: CGFloat
    let still: Bool

    @AppStorage("mori.followMood") private var followMood = true
    @AppStorage("mori.fixedMood") private var fixedMood = "idle"

    private var zh: Bool { store.language == .zh }

    private var activeMood: MoriMark.Mood {
        MoriMoodResolver.resolve(
            store: store,
            followMood: followMood,
            fixedMood: fixedMood,
            celebrating: celebrationState.celebrating,
            zh: zh
        ).mood
    }

    var body: some View {
        MoriIOSTopBarContent(
            page: pageState.page,
            zh: zh,
            activeMood: activeMood,
            accent: store.accent,
            contextHighOccupancy: (store.mainContextOutline?.occupancyRatio ?? 0) >= 0.80,
            containerWidth: containerWidth,
            onOpenLeft: {
                ChromaticHaptics.soft()
                drawerController.open(.left, reduceMotion: still, router: router)
            },
            onOpenSearch: {
                NativeKeyboard.dismiss()
                router.push(.search(sideOnly: false))
            },
            onOpenRight: {
                drawerController.open(.right, reduceMotion: still, router: router)
            }
        )
        .equatable()
    }
}

private struct MoriIOSTopBarContent: View, Equatable {
    let page: MoriIOSPage
    let zh: Bool
    let activeMood: MoriMark.Mood
    let accent: ChromaticAccent
    let contextHighOccupancy: Bool
    let containerWidth: CGFloat
    let onOpenLeft: () -> Void
    let onOpenSearch: () -> Void
    let onOpenRight: () -> Void

    static func == (lhs: MoriIOSTopBarContent, rhs: MoriIOSTopBarContent) -> Bool {
        lhs.page == rhs.page
            && lhs.zh == rhs.zh
            && lhs.activeMood == rhs.activeMood
            && lhs.accent == rhs.accent
            && lhs.contextHighOccupancy == rhs.contextHighOccupancy
            && lhs.containerWidth == rhs.containerWidth
    }

    var body: some View {
        let narrow = containerWidth < 357
        let isChat = page == .chat
        let barHeight: CGFloat = isChat ? 52 : 60
        let veilHeight: CGFloat = isChat ? 9 : 6

        ZStack {
            HStack(spacing: isChat ? 0 : (narrow ? 4 : 7)) {
                Button(action: onOpenLeft) {
                    MoriMenuGlyph()
                        .foregroundStyle(MoriStyle.ink)
                        .frame(width: 22, height: 22)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(MoriRowStyle())
                .accessibilityLabel(zh ? "打开导航" : "Open navigation")

                if !isChat {
                    Text(page.title(zh))
                        .font(.system(size: narrow ? 21 : 23, weight: .semibold))
                        .tracking(-0.55)
                        .foregroundStyle(MoriStyle.ink)
                        .lineLimit(1)
                }

                Spacer(minLength: 4)

                HStack(spacing: 0) {
                    MoriIconButton(
                        symbol: "magnifyingglass",
                        label: zh ? "全局搜索" : "Search",
                        size: narrow ? 39 : 44,
                        action: onOpenSearch
                    )

                    MoriIconButton(
                        symbol: "sidebar.right",
                        label: zh ? "旁聊与最近" : "Side chats & recent",
                        size: narrow ? 39 : 44,
                        action: onOpenRight
                    )
                    .overlay(alignment: .topTrailing) {
                        if isChat && contextHighOccupancy {
                            Circle()
                                .fill(Color.orange)
                                .frame(width: 6.5, height: 6.5)
                                .offset(x: -7, y: 8)
                                .allowsHitTesting(false)
                        }
                    }
                }
            }
            .padding(.leading, isChat ? (narrow ? 5 : 11) : (narrow ? 5 : 12))
            .padding(.trailing, narrow ? 5 : 11)

            // Centered MoriMark + "Alcor" on Main Chat
            if isChat {
                Button(action: onOpenLeft) {
                    HStack(spacing: 3) {
                        MoriMark(mood: activeMood, accent: accent.color, orbital: true)
                            .frame(width: narrow ? 40 : 48, height: 44)
                        Text("Alcor")
                            .font(.system(size: narrow ? 17 : 19, weight: .semibold))
                            .tracking(-0.5)
                            .foregroundStyle(MoriStyle.ink)
                            .lineLimit(1)
                    }
                    .padding(.leading, -6)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(zh ? "查看 Alcor 状态" : "View Alcor status")
            }
        }
        .frame(height: barHeight)
        .background(MoriStyle.canvas)
        .overlay(alignment: .bottom) {
            LinearGradient(
                colors: [MoriStyle.canvas, MoriStyle.canvas.opacity(0)],
                startPoint: .top,
                endPoint: .bottom
            )
            .frame(height: veilHeight)
            .offset(y: veilHeight)
            .allowsHitTesting(false)
        }
        .zIndex(2)
    }
}

// MARK: - 4 Real Pages Host

private struct MoriIOSPagesHost: View {
    let store: CompanionStore
    let router: MoriIOSRouter
    let composerSheetHub: MoriIOSComposerSheetHub
    let page: MoriIOSPage
    let baseSurfaceVisible: Bool
    let still: Bool

    var body: some View {
        let chatVisible = page == .chat && baseSurfaceVisible
        ZStack {
            // Keep DialogueStreamView mounted so draft, scroll position, and state persist across tabs
            DialogueStreamView(store: store, router: router, sheetHub: composerSheetHub, topPadding: 9, horizontalInset: 20)
                .environment(\.moriSurfaceVisible, chatVisible)
                .opacity(page == .chat ? 1 : 0)
                .allowsHitTesting(page == .chat)
                .accessibilityHidden(page != .chat)

            if page == .workspace {
                MoriIOSWorkspaceView(store: store, router: router)
                    .environment(\.moriSurfaceVisible, baseSurfaceVisible)
                    .transition(still ? .identity : .opacity)
            } else if page == .files {
                MoriIOSFilesView(store: store, router: router)
                    .environment(\.moriSurfaceVisible, baseSurfaceVisible)
                    .transition(still ? .identity : .opacity)
            } else if page == .memory {
                MoriIOSMemoryView(store: store, router: router)
                    .environment(\.moriSurfaceVisible, baseSurfaceVisible)
                    .transition(still ? .identity : .opacity)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .animation(still ? nil : .easeOut(duration: 0.16), value: page)
    }
}

// MARK: - Isolated Sibling Modal Layer (Each Modal Subscribes Independently!)

private struct MoriIOSModalLayer<CaptureSection: View>: View {
    let store: CompanionStore
    let router: MoriIOSRouter
    let drawerController: MoriIOSDrawerController
    let composerSheetHub: MoriIOSComposerSheetHub
    let recentStore: MoriIOSRecentStore
    let celebrationState: MoriIOSCelebrationState
    let modalState: MoriIOSModalState
    let containerWidth: CGFloat
    let containerHeight: CGFloat
    let safeBottom: CGFloat
    let still: Bool
    @ViewBuilder let captureSection: () -> CaptureSection

    var body: some View {
        ZStack {
            MoriIOSOverlayHost(
                store: store,
                router: router,
                composerSheetHub: composerSheetHub,
                recentStore: recentStore,
                still: still
            )
            .zIndex(20)

            MoriIOSActiveSheetHost(
                store: store,
                router: router,
                composerSheetHub: composerSheetHub,
                containerWidth: containerWidth,
                containerHeight: containerHeight,
                safeBottom: safeBottom,
                still: still
            )
            .zIndex(30)

            MoriIOSAttachMenuHost(
                store: store,
                composerSheetHub: composerSheetHub,
                containerHeight: containerHeight,
                safeBottom: safeBottom,
                still: still
            )
            .zIndex(35)

            MoriIOSMoodSheetHost(
                store: store,
                celebrationState: celebrationState,
                modalState: modalState,
                containerHeight: containerHeight,
                safeBottom: safeBottom,
                still: still
            )
            .zIndex(36)

            MoriIOSSettingsHost(
                store: store,
                router: router,
                drawerController: drawerController,
                captureSection: captureSection
            )

            #if DEBUG
            MoriIOSDebugThinkingPreviewHost(
                store: store,
                modalState: modalState
            )
            .zIndex(40)

            MoriIOSDebugDepthModesHost(
                store: store,
                modalState: modalState
            )
            .zIndex(41)

            MoriIOSDebugMascotCompareHost(
                store: store,
                modalState: modalState
            )
            .zIndex(42)
            #endif
        }
    }
}

#if DEBUG
private struct MoriIOSDebugThinkingPreviewHost: View {
    let store: CompanionStore
    @ObservedObject var modalState: MoriIOSModalState

    var body: some View {
        if let style = modalState.debugThinkingPreviewStyle {
            MoriIOSDebugThinkingPreviewBody(store: store, style: style)
        }
    }
}

private struct MoriIOSDebugThinkingPreviewBody: View {
    @ObservedObject var store: CompanionStore
    let style: Int

    var body: some View {
        let modeLabel: String = {
            switch style {
            case 0: return "流动 · Flow (style 0)"
            case 1: return "生长 · Grow (style 1)"
            default: return "共振 · Resonate (style 2)"
            }
        }()
        ZStack {
            MoriStyle.canvas.ignoresSafeArea()
            VStack(spacing: 38) {
                VStack(spacing: 18) {
                    Text("1× CHAT SCALE · \(modeLabel)")
                        .font(.system(size: 11, weight: .medium, design: .monospaced))
                        .foregroundStyle(MoriStyle.quiet)
                    MoriThinking(style: style, accent: store.accent.color, file: nil, compact: false)
                        .id("dbg-1x-\(style)")
                        .frame(height: 54)
                }

                VStack(spacing: 24) {
                    Text("2.4× CLOSE-UP INSPECTION")
                        .font(.system(size: 11, weight: .medium, design: .monospaced))
                        .foregroundStyle(MoriStyle.quiet)
                    MoriThinking(style: style, accent: store.accent.color, file: nil, compact: false)
                        .id("dbg-24x-\(style)")
                        .scaleEffect(2.4)
                        .frame(maxWidth: .infinity)
                        .frame(height: 150)
                }
            }
            .padding(.horizontal, 24)
        }
        .environment(\.moriSurfaceVisible, true)
    }
}

private struct MoriIOSDebugDepthModesHost: View {
    let store: CompanionStore
    @ObservedObject var modalState: MoriIOSModalState

    var body: some View {
        if modalState.showDebugDepthModes {
            MoriIOSDebugDepthModesBody(store: store)
        }
    }
}

private struct MoriIOSDebugDepthModesBody: View {
    @ObservedObject var store: CompanionStore

    @State private var minimalSelection = 1
    @State private var noOffLowSelection = 0
    @State private var xhighSelection = 5

    private var zh: Bool { store.language == .zh }

    var body: some View {
        let noOffCap = MoriReasoningCapability(
            mode: "levels",
            supported: ["low", "medium", "high"],
            defaultEffort: "medium",
            source: "inferred"
        )
        let sixStopCap = MoriReasoningCapability(
            mode: "levels",
            supported: ["off", "minimal", "low", "medium", "high", "xhigh"],
            defaultEffort: "medium",
            source: "inferred"
        )

        ZStack {
            MoriStyle.canvas.ignoresSafeArea()
            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 20) {
                    Text(zh ? "思考深度 · 多档位预览" : "Thinking Depth · Multi-Stop Modes")
                        .font(.system(size: 20, weight: .semibold))
                        .tracking(-0.5)
                        .foregroundStyle(MoriStyle.ink)
                        .padding(.top, 8)

                    previewBlock(
                        title: zh ? "6 档 · minimal" : "6-Stop · minimal",
                        subtitle: nil
                    ) {
                        MoriDepthWave(
                            labels: MoriEffortCatalog.labels(for: sixStopCap, zh: zh),
                            accent: store.accent.color,
                            selected: $minimalSelection,
                            zh: zh,
                            labelColor: store.accent.textColor
                        )
                    }

                    previewBlock(
                        title: zh ? "3 档无关闭 · low" : "3-Stop Always-On · low",
                        subtitle: zh ? "当前模型不支持关闭思考" : "This model always uses thinking"
                    ) {
                        MoriDepthWave(
                            labels: MoriEffortCatalog.labels(for: noOffCap, zh: zh),
                            accent: store.accent.color,
                            selected: $noOffLowSelection,
                            zh: zh,
                            labelColor: store.accent.textColor
                        )
                    }

                    previewBlock(
                        title: zh ? "6 档 · xhigh" : "6-Stop · xhigh",
                        subtitle: nil
                    ) {
                        MoriDepthWave(
                            labels: MoriEffortCatalog.labels(for: sixStopCap, zh: zh),
                            accent: store.accent.color,
                            selected: $xhighSelection,
                            zh: zh,
                            labelColor: store.accent.textColor
                        )
                    }
                }
                .padding(.horizontal, 18)
                .padding(.bottom, 24)
            }
            .scrollIndicators(.hidden)
        }
        .environment(\.moriSurfaceVisible, true)
    }

    private func previewBlock<Content: View>(
        title: String,
        subtitle: String?,
        @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title)
                .font(.system(size: 12.5, weight: .medium))
                .foregroundStyle(MoriStyle.secondary)
                .padding(.horizontal, 4)

            VStack(spacing: 8) {
                content()
                if let subtitle {
                    Text(subtitle)
                        .font(.system(size: 12))
                        .foregroundStyle(MoriStyle.quiet)
                        .frame(maxWidth: .infinity, alignment: .center)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 14)
            .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        }
    }
}

private struct MoriIOSDebugMascotCompareHost: View {
    let store: CompanionStore
    @ObservedObject var modalState: MoriIOSModalState

    var body: some View {
        if modalState.showDebugMascotCompare {
            MoriIOSDebugMascotCompareBody(store: store)
        }
    }
}

private struct MoriIOSDebugMascotCompareBody: View {
    @ObservedObject var store: CompanionStore

    private var zh: Bool { store.language == .zh }

    private static let previewMoods: [(MoriMark.Mood, String)] = [
        (.idle, "idle"),
        (.thinking, "think"),
        (.happy, "happy"),
        (.resting, "rest"),
    ]

    var body: some View {
        ZStack {
            MoriStyle.canvas.ignoresSafeArea()
            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 10) {
                    Text(zh ? "Alcor 形象对照" : "Alcor Mascot Styles")
                        .font(.system(size: 18, weight: .semibold))
                        .tracking(-0.4)
                        .foregroundStyle(MoriStyle.ink)
                        .padding(.top, 4)
                        .padding(.horizontal, 2)

                    ForEach(MoriMascotStyle.allCases, id: \.rawValue) { style in
                        styleCard(style)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 18)
            }
            .scrollIndicators(.hidden)
        }
        .environment(\.moriSurfaceVisible, true)
    }

    private func styleCard(_ style: MoriMascotStyle) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(style.displayName(zh: zh))
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(MoriStyle.ink)
                    .lineLimit(1)
                Text(style.subtitle(zh: zh))
                    .font(.system(size: 11))
                    .foregroundStyle(MoriStyle.quiet)
                    .lineLimit(1)
            }

            HStack(spacing: 4) {
                ForEach(Self.previewMoods, id: \.1) { mood, tag in
                    VStack(spacing: 2) {
                        MoriMark(mood: mood, accent: store.accent.color, orbital: true, styleOverride: style)
                            .frame(height: 58)
                        Text(tag)
                            .font(.system(size: 9.5, design: .monospaced))
                            .foregroundStyle(MoriStyle.quiet)
                    }
                    .frame(maxWidth: .infinity)
                }
            }

            HStack(spacing: 14) {
                HStack(spacing: 6) {
                    MoriMark(mood: .idle, accent: MoriStyle.ink, orbital: false, styleOverride: style)
                        .frame(width: 24, height: 24)
                    Text("Alcor")
                        .font(.system(size: 15.5, weight: .semibold))
                        .tracking(-0.3)
                        .foregroundStyle(MoriStyle.ink)
                    Text("24")
                        .font(.system(size: 10, design: .monospaced))
                        .foregroundStyle(MoriStyle.quiet)
                }

                Spacer(minLength: 4)

                HStack(spacing: 5) {
                    MoriMark(mood: .idle, accent: MoriStyle.ink, orbital: false, styleOverride: style)
                        .frame(width: 18, height: 18)
                    Text("18")
                        .font(.system(size: 10, design: .monospaced))
                        .foregroundStyle(MoriStyle.quiet)
                }

                HStack(spacing: 5) {
                    MoriMark(mood: .idle, accent: store.accent.color, orbital: false, styleOverride: style)
                        .frame(width: 13, height: 13)
                    Text("13")
                        .font(.system(size: 10, design: .monospaced))
                        .foregroundStyle(MoriStyle.quiet)
                }
            }
            .padding(.top, 1)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    }
}
#endif

// MARK: - Settings FullScreenCover Host (Silently Resets Drawer After Cover Presents)

private struct MoriIOSSettingsHost<CaptureSection: View>: View {
    let store: CompanionStore
    @ObservedObject var router: MoriIOSRouter
    let drawerController: MoriIOSDrawerController
    @ViewBuilder let captureSection: () -> CaptureSection

    var body: some View {
        Color.clear
            .frame(width: 0, height: 0)
            .allowsHitTesting(false)
            .fullScreenCover(isPresented: $router.isSettingsPresented) {
                MoriIOSSettingsCoverContent(
                    store: store,
                    router: router,
                    captureSection: captureSection
                )
            }
            .onChange(of: router.isSettingsPresented) { _, presented in
                guard presented, drawerController.activeSide != nil else { return }
                Task { @MainActor in
                    try? await Task.sleep(for: .milliseconds(360))
                    guard router.isSettingsPresented else { return }
                    drawerController.resetSilently(router: router)
                }
            }
    }
}

private struct MoriIOSSettingsCoverContent<CaptureSection: View>: View {
    @ObservedObject var store: CompanionStore
    let router: MoriIOSRouter
    @ViewBuilder let captureSection: () -> CaptureSection

    private var zh: Bool { store.language == .zh }

    var body: some View {
        MoriIOSSettingsRoot(
            store: store,
            router: router,
            sourceTitle: router.page.title(zh),
            onClose: { router.closeSettings() },
            captureSection: captureSection
        )
        .overlay(alignment: .top) {
            MoriIOSToastPill(message: store.toastMessage)
        }
        .scrollIndicators(.hidden)
    }
}

// MARK: - Active Bottom Sheet Host (Model / Depth / Thinking / AttachFile / Delegated Sheets)

private struct MoriIOSActiveSheetHost: View {
    let store: CompanionStore
    @ObservedObject var router: MoriIOSRouter
    let composerSheetHub: MoriIOSComposerSheetHub
    let containerWidth: CGFloat
    let containerHeight: CGFloat
    let safeBottom: CGFloat
    let still: Bool

    var body: some View {
        Group {
            if let sheet = router.activeSheet {
                MoriIOSBottomSheetFrame(
                    containerHeight: containerHeight,
                    safeBottom: safeBottom,
                    bottomPadding: 16,
                    still: still,
                    onDismiss: {
                        NativeKeyboard.dismiss()
                        router.dismissSheet()
                    }
                ) {
                    MoriIOSActiveSheetBody(
                        store: store,
                        router: router,
                        composerSheetHub: composerSheetHub,
                        sheet: sheet,
                        containerWidth: containerWidth
                    )
                }
                .transition(.opacity)
            }
        }
        .animation(still ? nil : .timingCurve(0.24, 0.84, 0.23, 1.0, duration: router.activeSheet != nil ? 0.28 : 0.20), value: router.activeSheet?.id)
        .onChange(of: router.activeSheet?.id) { _, next in
            if next == nil {
                composerSheetHub.activeSessionID = nil
                composerSheetHub.attachFileQuoteHandler = nil
            }
        }
    }
}

private struct MoriIOSActiveSheetBody: View {
    @ObservedObject var store: CompanionStore
    let router: MoriIOSRouter
    @ObservedObject var composerSheetHub: MoriIOSComposerSheetHub
    let sheet: MoriIOSOverlay
    let containerWidth: CGFloat

    @State private var thinkingPreviewStyle = 0
    @State private var attachFiles: [WorkspaceFileItemDTO] = []
    @State private var isLoadingAttachFiles = false

    private var zh: Bool { store.language == .zh }

    private var activePickerSessionID: String {
        composerSheetHub.activeSessionID ?? store.mainSession?.id ?? ""
    }

    var body: some View {
        sheetBody(for: sheet)
    }

    @ViewBuilder
    private func sheetBody(for sheet: MoriIOSOverlay) -> some View {
        switch sheet {
        case .modelPicker:
            shellSheetHeader(title: zh ? "选择模型" : "Model")
            modelPickerSheetContent
        case .depthPicker:
            shellSheetHeader(title: zh ? "思考深度" : "Thinking Depth")
            depthPickerSheetContent
        case .thinkingPreview:
            shellSheetHeader(title: zh ? "思考动效" : "Thinking Style")
            thinkingPreviewSheetContent
        case .newSideChat(let anchorId, let anchorQuote):
            // Direct creation: never show a topic-input sheet on iOS
            Color.clear
                .frame(height: 1)
                .onAppear {
                    router.dismissSheet()
                    MoriIOSSideChatHelper.startDirect(
                        anchorMessageId: anchorId,
                        anchorQuote: anchorQuote,
                        in: store,
                        router: router
                    )
                }
        case .attachFile:
            shellSheetHeader(title: zh ? "添加文件" : "Attach File")
            attachFileSheetContent
        case .workTask, .approval, .reminderDetail, .newReminder, .routines:
            MoriIOSPageOverlayView(store: store, router: router, overlay: sheet)
        default:
            EmptyView()
        }
    }

    private func shellSheetHeader(title: String) -> some View {
        HStack(spacing: 8) {
            Text(title)
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(MoriStyle.ink)
                .lineLimit(1)
            Spacer(minLength: 0)
            Button {
                ChromaticHaptics.soft()
                NativeKeyboard.dismiss()
                router.dismissSheet()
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
    }

    private var modelPickerSheetContent: some View {
        let controls = MoriIOSChatControlsHelper(store: store, sessionID: activePickerSessionID)
        return VStack(alignment: .leading, spacing: 2) {
            ForEach(controls.availableSlots, id: \.self) { slotKey in
                let info = store.modelSlots[slotKey]
                let modelName = info?.model ?? store.primaryModelName
                let subtitle = info?.name ?? (slotKey == "companion" ? (zh ? "默认对话模型" : "Default companion") : slotKey)
                let selected = controls.activeSlot == slotKey
                Button {
                    ChromaticHaptics.soft()
                    controls.selectSlot(slotKey)
                    router.dismissSheet()
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: selected ? "checkmark" : "circle")
                            .font(.system(size: selected ? 15 : 14, weight: selected ? .semibold : .light))
                            .foregroundStyle(selected ? store.accent.textColor : MoriStyle.dim)
                            .frame(width: 20)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(modelName)
                                .font(.system(size: 15, weight: selected ? .semibold : .regular))
                                .foregroundStyle(MoriStyle.ink)
                                .lineLimit(1)
                            Text(subtitle)
                                .font(.system(size: 12.5))
                                .foregroundStyle(MoriStyle.quiet)
                                .lineLimit(1)
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 8)
                    .frame(minHeight: 50)
                    .contentShape(Rectangle())
                }
                .buttonStyle(MoriRowStyle(selected: selected))
                .disabled(!controls.ready)
                .opacity(controls.ready ? 1 : 0.5)
            }

            if controls.hasAnyOverride {
                Button {
                    ChromaticHaptics.soft()
                    controls.resetAllToDefault()
                    router.dismissSheet()
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "arrow.uturn.backward")
                            .font(.system(size: 15, weight: .light))
                            .foregroundStyle(MoriStyle.secondary)
                            .frame(width: 20)
                        Text(zh ? "恢复默认模型与深度" : "Reset model and depth")
                            .font(.system(size: 14.5))
                            .foregroundStyle(MoriStyle.secondary)
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 8)
                    .frame(minHeight: 46)
                    .contentShape(Rectangle())
                }
                .buttonStyle(MoriRowStyle())
                .padding(.top, 4)
            }

            Button {
                ChromaticHaptics.soft()
                router.dismissSheet()
                router.openSettings(.models)
            } label: {
                HStack(spacing: 12) {
                    Image(systemName: "slider.horizontal.3")
                        .font(.system(size: 15, weight: .light))
                        .foregroundStyle(store.accent.textColor)
                        .frame(width: 20)
                    Text(zh ? "管理模型与接入" : "Manage models")
                        .font(.system(size: 14.5, weight: .medium))
                        .foregroundStyle(store.accent.textColor)
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(MoriStyle.dim)
                }
                .padding(.horizontal, 8)
                .frame(minHeight: 48)
                .contentShape(Rectangle())
            }
            .buttonStyle(MoriRowStyle())
            .padding(.top, 4)
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 12)
    }

    private var depthPickerSheetContent: some View {
        let controls = MoriIOSChatControlsHelper(store: store, sessionID: activePickerSessionID)
        let cap = controls.capability
        let isNarrow = containerWidth < 375
        let compactLabels = controls.keys.count >= 6 || (controls.keys.count >= 5 && isNarrow)
        return VStack(spacing: 10) {
            if controls.ready && cap.isSupported {
                MoriDepthWave(
                    labels: controls.labels(compact: compactLabels),
                    accent: store.accent.color,
                    selected: Binding(
                        get: { controls.activeEffortIndex },
                        set: { controls.selectEffort(index: $0) }
                    ),
                    zh: zh,
                    labelColor: store.accent.textColor
                )
                .padding(.horizontal, 16)
                .padding(.top, 8)

                if !cap.supportsOff {
                    Text(zh ? "当前模型不支持关闭思考" : "This model always uses thinking")
                        .font(.system(size: 12))
                        .foregroundStyle(MoriStyle.quiet)
                        .padding(.horizontal, 20)
                }
            } else if controls.ready {
                Text(zh ? "当前模型不支持调节思考深度。" : "This model does not support adjustable thinking depth.")
                    .font(.system(size: 14))
                    .foregroundStyle(MoriStyle.secondary)
                    .padding(.horizontal, 20)
                    .padding(.vertical, 24)
            } else {
                Text(zh ? "请连接支持对话选项的服务以调节思考深度。" : "Connect to an updated server to adjust thinking depth.")
                    .font(.system(size: 14))
                    .foregroundStyle(MoriStyle.secondary)
                    .padding(.horizontal, 20)
                    .padding(.vertical, 24)
            }
        }
        .padding(.bottom, 14)
    }

    private var thinkingPreviewSheetContent: some View {
        let names = zh ? ["流动", "生长", "共振"] : ["Flow", "Growth", "Resonance"]
        return VStack(spacing: 12) {
            Button {
                ChromaticHaptics.soft()
                thinkingPreviewStyle = (thinkingPreviewStyle + 1) % 3
            } label: {
                MoriThinking(style: thinkingPreviewStyle, accent: store.accent.color, file: nil, compact: false)
                    .id(thinkingPreviewStyle)
                    .scaleEffect(1.15)
                    .frame(maxWidth: .infinity)
                    .frame(height: 99)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(zh ? "切换思考动效" : "Cycle thinking style")

            HStack(spacing: 6) {
                ForEach(0..<3, id: \.self) { idx in
                    let active = thinkingPreviewStyle == idx
                    Button {
                        ChromaticHaptics.soft()
                        thinkingPreviewStyle = idx
                    } label: {
                        Text(names[idx])
                            .font(.system(size: 14, weight: active ? .semibold : .regular))
                            .foregroundStyle(active ? store.accent.textColor : MoriStyle.secondary)
                            .frame(maxWidth: .infinity)
                            .frame(height: 44)
                            .background(active ? MoriStyle.bubble : Color.clear, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(active ? .isSelected : [])
                }
            }
            .padding(.horizontal, 20)
        }
        .padding(.bottom, 16)
    }

    private var attachFileSheetContent: some View {
        let list = attachFiles.isEmpty ? store.workspaceFiles : attachFiles
        // Synchronous single-pass height eliminates Frame-0 2-pass PreferenceKey resize jump
        let targetHeight: CGFloat = list.isEmpty ? 64 : min(380, CGFloat(list.count) * 50 + 12)
        return ScrollView(.vertical, showsIndicators: false) {
            LazyVStack(alignment: .leading, spacing: 2) {
                if list.isEmpty {
                    Text(isLoadingAttachFiles ? (zh ? "正在加载文件…" : "Loading files…") : (zh ? "工作区暂无文件" : "No workspace files yet"))
                        .font(.system(size: 14))
                        .foregroundStyle(MoriStyle.quiet)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 20)
                } else {
                    ForEach(list) { file in
                        Button {
                            ChromaticHaptics.soft()
                            let ref = zh ? "工作区文件：\(file.path)" : "Workspace file: \(file.path)"
                            if let customHandler = composerSheetHub.attachFileQuoteHandler {
                                router.dismissSheet()
                                customHandler(ref)
                            } else {
                                router.quoteAndReturnToChat(ref, in: store)
                            }
                        } label: {
                            HStack(spacing: 12) {
                                Image(systemName: file.symbol)
                                    .font(.system(size: 16.5, weight: .light))
                                    .foregroundStyle(MoriStyle.secondary)
                                    .frame(width: 20)
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(file.basename)
                                        .font(.system(size: 14.5, weight: .regular))
                                        .foregroundStyle(MoriStyle.ink)
                                        .lineLimit(1)
                                    Text(file.suffix.isEmpty ? ByteFormatHelper.format(file.sizeBytes) : "\(file.suffix.uppercased()) · \(ByteFormatHelper.format(file.sizeBytes))")
                                        .font(.system(size: 12))
                                        .foregroundStyle(MoriStyle.quiet)
                                        .lineLimit(1)
                                }
                                Spacer(minLength: 4)
                                Text(LocalTimestampFormatter.dialogueHeader(from: file.updatedAt, isZh: zh))
                                    .font(.system(size: 12))
                                    .monospacedDigit()
                                    .foregroundStyle(MoriStyle.quiet)
                            }
                            .padding(.horizontal, 8)
                            .frame(minHeight: 48)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(MoriRowStyle())
                    }
                }
            }
            .padding(.horizontal, 12)
            .padding(.bottom, 12)
        }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize)
        .frame(height: targetHeight)
        .task {
            guard store.connectionState.isConnected else { return }
            let hasCache = !attachFiles.isEmpty || !store.workspaceFiles.isEmpty
            if hasCache {
                try? await Task.sleep(for: .milliseconds(260))
                guard !Task.isCancelled else { return }
            }
            isLoadingAttachFiles = !hasCache
            defer { isLoadingAttachFiles = false }
            if let res = try? await store.api.listWorkspaceFiles(baseURL: store.serverURL), !Task.isCancelled {
                let incomingKeys = res.files.map { "\($0.path)|\($0.updatedAt)" }
                let existingKeys = attachFiles.map { "\($0.path)|\($0.updatedAt)" }
                if incomingKeys != existingKeys {
                    attachFiles = res.files
                }
            }
        }
    }
}

// MARK: - Composer `+` Action Sheet Host

private struct MoriIOSAttachMenuHost: View {
    let store: CompanionStore
    @ObservedObject var composerSheetHub: MoriIOSComposerSheetHub
    let containerHeight: CGFloat
    let safeBottom: CGFloat
    let still: Bool

    var body: some View {
        Group {
            if let menuContext = composerSheetHub.attachMenu {
                MoriIOSBottomSheetFrame(
                    containerHeight: containerHeight,
                    safeBottom: safeBottom,
                    bottomPadding: 12,
                    still: still,
                    onDismiss: { composerSheetHub.dismissAttachMenu() }
                ) {
                    MoriIOSAttachMenuSheetBody(
                        store: store,
                        composerSheetHub: composerSheetHub,
                        menuContext: menuContext
                    )
                }
                .transition(.opacity)
            }
        }
        .animation(still ? nil : .timingCurve(0.24, 0.84, 0.23, 1.0, duration: composerSheetHub.attachMenu != nil ? 0.26 : 0.19), value: composerSheetHub.attachMenu?.id)
    }
}

private struct MoriIOSAttachMenuSheetBody: View {
    @ObservedObject var store: CompanionStore
    let composerSheetHub: MoriIOSComposerSheetHub
    let menuContext: MoriIOSAttachMenuContext

    private var zh: Bool { store.language == .zh }

    var body: some View {
        HStack(spacing: 8) {
            Text(zh ? "添加内容" : "Add")
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(MoriStyle.ink)
            Spacer(minLength: 0)
            Button {
                ChromaticHaptics.soft()
                composerSheetHub.dismissAttachMenu()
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

        MoriIOSComposerActionSheetContent(
            context: menuContext,
            isCreatingSideChat: store.isCreatingSideChat,
            zh: zh,
            onDismiss: { composerSheetHub.dismissAttachMenu() }
        )
    }
}

// MARK: - Compact Mori Mood Sheet Host

private struct MoriIOSMoodSheetHost: View {
    let store: CompanionStore
    let celebrationState: MoriIOSCelebrationState
    @ObservedObject var modalState: MoriIOSModalState
    let containerHeight: CGFloat
    let safeBottom: CGFloat
    let still: Bool

    var body: some View {
        Group {
            if modalState.isMoodSheetPresented {
                MoriIOSBottomSheetFrame(
                    containerHeight: containerHeight,
                    safeBottom: safeBottom,
                    bottomPadding: 12,
                    still: still,
                    onDismiss: { modalState.isMoodSheetPresented = false }
                ) {
                    MoriIOSMoodSheetPresentedBody(
                        store: store,
                        celebrationState: celebrationState,
                        onDismiss: { modalState.isMoodSheetPresented = false }
                    )
                }
                .transition(.opacity)
            }
        }
        .animation(still ? nil : .timingCurve(0.24, 0.84, 0.23, 1.0, duration: modalState.isMoodSheetPresented ? 0.26 : 0.19), value: modalState.isMoodSheetPresented)
    }
}

private struct MoriIOSMoodSheetPresentedBody: View {
    let store: CompanionStore
    @ObservedObject var celebrationState: MoriIOSCelebrationState
    let onDismiss: () -> Void

    var body: some View {
        MoriIOSMoodSheetContent(
            store: store,
            celebrating: celebrationState.celebrating,
            onDismiss: onDismiss
        )
    }
}

// MARK: - Content-Hugging Max-Height Sheet Layout (Caps at 88% Without Expanding Short Sheets)

private struct MoriSheetCapLayout: Layout {
    let maxHeight: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let cap = max(120, maxHeight)
        let cappedProposal = ProposedViewSize(
            width: proposal.width,
            height: min(proposal.height ?? cap, cap)
        )
        let childSize = subviews.first?.sizeThatFits(cappedProposal) ?? .zero
        return CGSize(
            width: proposal.width ?? childSize.width,
            height: min(childSize.height, cap)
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

// MARK: - Isolated 120fps Overlay Host & Bottom Sheet Frame

private struct MoriIOSOverlayHost: View {
    let store: CompanionStore
    @ObservedObject var router: MoriIOSRouter
    let composerSheetHub: MoriIOSComposerSheetHub
    let recentStore: MoriIOSRecentStore
    let still: Bool

    @State private var isBackSwiping = false

    var body: some View {
        ZStack {
            ForEach(Array(router.overlayStack.enumerated()), id: \.element.id) { index, overlay in
                let isTop = index == router.overlayStack.count - 1
                let allowsBackSwipe: Bool = {
                    switch overlay {
                    case .editor, .photo: return false
                    default: return true
                    }
                }()

                MoriIOSBackSwipeContainer(
                    allowsBackSwipe: allowsBackSwipe,
                    isTop: isTop,
                    still: still,
                    onDragActiveChanged: { active in isBackSwiping = active },
                    onPop: { router.pop() },
                    content: overlayContent(for: overlay)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(MoriStyle.canvas.ignoresSafeArea())
                )
                .opacity(isTop ? 1 : (isBackSwiping && index == router.overlayStack.count - 2 ? 1 : 0))
                .allowsHitTesting(isTop)
                .accessibilityHidden(!isTop)
                .transition(still ? .identity : .asymmetric(
                    insertion: .opacity.combined(with: .offset(x: 18)),
                    removal: .opacity.combined(with: .offset(x: 18))
                ))
            }
        }
        .animation(still ? nil : .timingCurve(0.24, 0.84, 0.23, 1.0, duration: 0.24), value: router.overlayStack.map(\.id))
        .scrollIndicators(.hidden)
    }

    @ViewBuilder
    private func overlayContent(for overlay: MoriIOSOverlay) -> some View {
        switch overlay {
        case .search(let sideOnly):
            MoriIOSSearch(store: store, router: router, sideOnly: sideOnly) {
                router.pop()
            }
        case .sideChat(let id):
            SideChatSheetView(store: store, router: router, sheetHub: composerSheetHub) {
                router.pop()
            }
            .id(id)
            .onAppear {
                if store.activeSideChatId != id {
                    store.selectSideChat(id)
                }
                recentStore.visit(.side(id))
            }
        default:
            MoriIOSPageOverlayView(store: store, router: router, overlay: overlay)
        }
    }
}

private struct MoriIOSBackSwipeContainer<Content: View>: View {
    let allowsBackSwipe: Bool
    let isTop: Bool
    let still: Bool
    let onDragActiveChanged: (Bool) -> Void
    let onPop: () -> Void
    let content: Content

    @State private var offset: CGFloat = 0
    @State private var dragging = false

    var body: some View {
        content
            .offset(x: isTop ? offset : 0)
            .simultaneousGesture(
                DragGesture(minimumDistance: 10, coordinateSpace: .local)
                    .onChanged { value in
                        guard isTop && allowsBackSwipe else { return }
                        let dx = value.translation.width
                        let dy = value.translation.height
                        if !dragging {
                            guard dx > 0 && hypot(dx, dy) >= 8 && dx > 1.25 * abs(dy) else { return }
                            NativeKeyboard.dismiss()
                            dragging = true
                            onDragActiveChanged(true)
                        }
                        offset = max(0, dx)
                    }
                    .onEnded { value in
                        guard isTop && dragging else {
                            if dragging {
                                dragging = false
                                onDragActiveChanged(false)
                            }
                            offset = 0
                            return
                        }
                        let dx = value.translation.width
                        dragging = false
                        onDragActiveChanged(false)
                        if dx > 74 {
                            offset = 0
                            onPop()
                        } else if still {
                            offset = 0
                        } else {
                            withAnimation(.timingCurve(0.24, 0.84, 0.23, 1.0, duration: 0.20)) {
                                offset = 0
                            }
                        }
                    }
            )
    }
}

private struct MoriIOSBottomSheetFrame<Content: View>: View {
    let containerHeight: CGFloat
    let safeBottom: CGFloat
    let bottomPadding: CGFloat
    let still: Bool
    let onDismiss: () -> Void
    let content: Content

    init(
        containerHeight: CGFloat,
        safeBottom: CGFloat,
        bottomPadding: CGFloat,
        still: Bool,
        onDismiss: @escaping () -> Void,
        @ViewBuilder content: () -> Content
    ) {
        self.containerHeight = containerHeight
        self.safeBottom = safeBottom
        self.bottomPadding = bottomPadding
        self.still = still
        self.onDismiss = onDismiss
        self.content = content()
    }

    @Environment(\.colorScheme) private var colorScheme
    @State private var dragOffset: CGFloat = 0

    var body: some View {
        let shape = UnevenRoundedRectangle(
            topLeadingRadius: 29,
            bottomLeadingRadius: 0,
            bottomTrailingRadius: 0,
            topTrailingRadius: 29,
            style: .continuous
        )
        let shadeColor = colorScheme == .dark
            ? Color(hex: 0x08070C, alpha: 0.46)
            : Color(hex: 0x1E1A2C, alpha: 0.16)
        let maxSheetHeight = (containerHeight + safeBottom) * 0.88

        ZStack(alignment: .bottom) {
            shadeColor
                .ignoresSafeArea()
                .contentShape(Rectangle())
                .onTapGesture(perform: onDismiss)

            MoriSheetCapLayout(maxHeight: maxSheetHeight) {
                VStack(spacing: 0) {
                    ZStack {
                        Capsule()
                            .fill(MoriStyle.mixed(0.17))
                            .frame(width: 35, height: 4)
                    }
                    .frame(maxWidth: .infinity)
                    .frame(height: 19)
                    .contentShape(Rectangle())
                    .gesture(
                        DragGesture(minimumDistance: 6)
                            .onChanged { value in
                                if value.translation.height > 0 && abs(value.translation.height) > abs(value.translation.width) {
                                    dragOffset = value.translation.height * 0.78
                                }
                            }
                            .onEnded { value in
                                if value.translation.height > 58 {
                                    dragOffset = 0
                                    onDismiss()
                                } else if still {
                                    dragOffset = 0
                                } else {
                                    withAnimation(.easeOut(duration: 0.20)) {
                                        dragOffset = 0
                                    }
                                }
                            }
                    )

                    content
                }
                .padding(.bottom, safeBottom + bottomPadding)
                .frame(maxWidth: .infinity)
            }
            .clipShape(shape)
            .background(
                shape
                    .fill(MoriStyle.canvas)
                    .shadow(color: Color.black.opacity(colorScheme == .dark ? 0.45 : 0.10), radius: 24, x: 0, y: -6)
            )
            .offset(y: max(0, dragOffset))
            .transition(still ? .opacity : .move(edge: .bottom).combined(with: .opacity))
        }
        .ignoresSafeArea(.container, edges: .bottom)
        .scrollIndicators(.hidden)
    }
}

// MARK: - Zero-Size Sibling Bridge Host (Isolates Store & Router Observers from Primary Shell)

private struct MoriIOSShellBridgeHost: View {
    let store: CompanionStore
    let router: MoriIOSRouter
    let drawerController: MoriIOSDrawerController
    let composerSheetHub: MoriIOSComposerSheetHub
    let recentStore: MoriIOSRecentStore
    let celebrationState: MoriIOSCelebrationState
    let modalState: MoriIOSModalState
    let pageState: MoriIOSPageHostState
    let still: Bool

    var body: some View {
        Color.clear
            .frame(width: 0, height: 0)
            .allowsHitTesting(false)
            .modifier(MoriIOSShellStoreBridge(
                store: store,
                router: router,
                drawerController: drawerController,
                composerSheetHub: composerSheetHub,
                recentStore: recentStore,
                celebrationState: celebrationState,
                modalState: modalState,
                pageState: pageState,
                still: still
            ))
    }
}

private struct MoriIOSShellStoreBridge: ViewModifier {
    @ObservedObject var store: CompanionStore
    @ObservedObject var router: MoriIOSRouter
    let drawerController: MoriIOSDrawerController
    @ObservedObject var composerSheetHub: MoriIOSComposerSheetHub
    let recentStore: MoriIOSRecentStore
    let celebrationState: MoriIOSCelebrationState
    @ObservedObject var modalState: MoriIOSModalState
    let pageState: MoriIOSPageHostState
    let still: Bool
    #if DEBUG
    @State private var didApplyPreviewRoute = false
    #endif

    private var anyModalOpen: Bool {
        !router.overlayStack.isEmpty
            || router.activeSheet != nil
            || composerSheetHub.attachMenu != nil
            || modalState.isMoodSheetPresented
            || router.isSettingsPresented
    }

    func body(content: Content) -> some View {
        content
            #if DEBUG
            .task {
                guard !didApplyPreviewRoute else { return }
                didApplyPreviewRoute = true
                let args = ProcessInfo.processInfo.arguments
                guard let idx = args.firstIndex(of: "-mori-preview"), args.indices.contains(idx + 1) else { return }
                let route = args[idx + 1]
                try? await Task.sleep(for: .milliseconds(250))
                guard !Task.isCancelled else { return }
                switch route {
                case "depth":
                    router.presentSheet(.depthPicker)
                case "model":
                    router.presentSheet(.modelPicker)
                case "attachMenu":
                    composerSheetHub.presentAttachMenu(
                        isSideChat: false,
                        onWorkspaceFiles: { router.presentSheet(.attachFile) },
                        onLocalFile: {},
                        onPhotoLibrary: {},
                        onNewSideChat: { MoriIOSSideChatHelper.startDirect(in: store, router: router) }
                    )
                case "sideChat":
                    if let first = store.sideChats.first {
                        router.openSideChat(id: first.sessionId, in: store)
                    } else {
                        router.push(.sideChat(id: "preview-side"))
                    }
                case "moodSheet":
                    drawerController.open(.left, reduceMotion: true, router: router)
                    modalState.isMoodSheetPresented = true
                case "thinkingFlow":
                    modalState.debugThinkingPreviewStyle = 0
                case "thinkingGrow":
                    modalState.debugThinkingPreviewStyle = 1
                case "thinkingResonate":
                    modalState.debugThinkingPreviewStyle = 2
                case "depthModes":
                    modalState.showDebugDepthModes = true
                case "mascotCompare":
                    modalState.showDebugMascotCompare = true
                case "taskDetail":
                    let fmt = ISO8601DateFormatter()
                    let t0 = fmt.string(from: Date().addingTimeInterval(-140))
                    let t1 = fmt.string(from: Date().addingTimeInterval(-122))
                    let t2 = fmt.string(from: Date().addingTimeInterval(-95))
                    let t3 = fmt.string(from: Date().addingTimeInterval(-64))
                    let t4 = fmt.string(from: Date().addingTimeInterval(-28))
                    let work = SessionDTO(
                        id: "preview-work-1",
                        botId: nil,
                        kind: "work",
                        title: "Mac 系统健康体检与磁盘巡检",
                        status: "completed",
                        channel: "companion",
                        dataClass: "personal",
                        isPrimary: false,
                        taskSpecJson: nil,
                        createdAt: t0,
                        updatedAt: t4
                    )
                    let executions: [WorkExecutionDTO] = [
                        WorkExecutionDTO(
                            id: "exec-1",
                            toolName: "acp_execute",
                            status: "completed",
                            args: ["command": .string("vm_stat"), "kind": .string("execute"), "title": .string("检查内存分页状态")],
                            result: .string("Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 48291 · Pages active: 312840 · Swapouts: 0"),
                            sideEffect: false,
                            createdAt: t1,
                            updatedAt: t1
                        ),
                        WorkExecutionDTO(
                            id: "exec-2",
                            toolName: "acp_execute",
                            status: "completed",
                            args: ["command": .string("df -h /System/Volumes/Data"), "kind": .string("execute"), "title": .string("检查 APFS 磁盘余量")],
                            result: .string("Filesystem  Size  Used  Avail  Capacity\n/dev/disk3s5  460Gi  276Gi  184Gi  60%"),
                            sideEffect: false,
                            createdAt: t2,
                            updatedAt: t2
                        ),
                        WorkExecutionDTO(
                            id: "exec-3",
                            toolName: "acp_execute",
                            status: "completed",
                            args: ["command": .string("ping -c 2 -t 3 223.5.5.5"), "kind": .string("execute"), "title": .string("检测网络连通与延迟")],
                            result: .string("2 packets transmitted, 2 packets received, 0.0% packet loss\nround-trip min/avg/max = 13.8/14.1/14.4 ms"),
                            sideEffect: false,
                            createdAt: t3,
                            updatedAt: t3
                        ),
                        WorkExecutionDTO(
                            id: "exec-4",
                            toolName: "workspace_write",
                            status: "completed",
                            args: ["path": .string("reports/mac-health.md"), "kind": .string("edit")],
                            result: .string("已写入 reports/mac-health.md（36 行体检摘要）"),
                            sideEffect: true,
                            createdAt: t4,
                            updatedAt: t4
                        ),
                    ]
                    let detail = WorkSessionDetailDTO(
                        session: work,
                        spec: WorkTaskSpecDTO(
                            goal: "执行只读系统健康检查（内存、磁盘、网络连通性）并汇总至工作区报告。",
                            parentSessionId: nil,
                            profile: "acp",
                            confirmedNotes: nil,
                            pendingUpdates: nil,
                            pendingClarification: nil,
                            clarificationCount: nil,
                            pauseReason: nil
                        ),
                        messages: [],
                        artifacts: [
                            WorkArtifactDTO(
                                id: "preview-art-1",
                                sessionId: work.id,
                                title: "Mac 系统健康体检报告",
                                kind: "report",
                                content: "# Mac 系统健康体检报告\n\n内存、磁盘与网络均处于健康状态。",
                                version: 1,
                                updatedAt: t4
                            )
                        ],
                        executions: executions,
                        factCard: nil
                    )
                    store.workSessions = [work]
                    store.openWorkSessionId = work.id
                    store.activeWorkDetail = detail
                    router.presentSheet(.workTask(id: work.id))
                case "artifact":
                    let nowIso = ISO8601DateFormatter().string(from: Date())
                    store.presentedArtifact = WorkArtifactDTO(
                        id: "preview-artifact-1",
                        sessionId: "preview-work",
                        title: "Mac 系统健康体检报告",
                        kind: "report",
                        content: """
                        # Mac 系统健康体检报告

                        本次诊断已完成系统内存、磁盘与网络健康度采样，整体状态稳定。

                        ## 关键指标
                        - **内存压力**：正常（Swap 使用 `128 MB`，无明显页面抖动）
                        - **磁盘余量**：APFS 主卷剩余 `184 GB`，I/O 延迟低
                        - **网络连通性**：主接口 `en0` 正常，`ping` 延迟稳定在 `14 ms`

                        ## 建议动作
                        1. 保持自动睡眠与温控策略默认配置
                        2. 定期清理临时构建产物，维持 `15%` 以上可用空间
                        """,
                        version: 1,
                        updatedAt: nowIso
                    )
                case "spy":
                    let fmt = ISO8601DateFormatter()
                    let t1 = fmt.string(from: Date().addingTimeInterval(-120))
                    let t2 = fmt.string(from: Date().addingTimeInterval(-90))
                    store.mainMessages = [
                        MessageDTO(id: "preview-spy-1", sessionId: "preview-main", role: "user", content: "今天安排得怎么样？", status: "committed", dataClass: "personal", metadata: nil, createdAt: t1, updatedAt: t1),
                        MessageDTO(id: "preview-spy-2", sessionId: "preview-main", role: "assistant", content: "今天整体节奏挺轻松的，上午有两个待办需要收尾，下午可以留出整块时间处理深度任务。", status: "committed", dataClass: "personal", metadata: nil, createdAt: t2, updatedAt: t2)
                    ]
                    store.pendingComposerRestore = "帮我看看系统状态？"
                case "digestSeparation":
                    let fmt = ISO8601DateFormatter()
                    let t1 = fmt.string(from: Date().addingTimeInterval(-120))
                    let t2 = fmt.string(from: Date().addingTimeInterval(-105))
                    let t3 = fmt.string(from: Date().addingTimeInterval(-60))
                    let t4 = fmt.string(from: Date().addingTimeInterval(-35))
                    let t5 = fmt.string(from: Date().addingTimeInterval(-15))
                    store.mainMessages = [
                        MessageDTO(
                            id: "preview-sep-1",
                            sessionId: "preview-main",
                            role: "user",
                            content: "帮我做一次 Mac 健康体检，顺便整理成报告。",
                            status: "committed",
                            dataClass: "personal",
                            metadata: nil,
                            createdAt: t1,
                            updatedAt: t1
                        ),
                        MessageDTO(
                            id: "preview-sep-2",
                            sessionId: "preview-main",
                            role: "assistant",
                            content: "好的，我已经让后台先跑只读健康检查并汇总报告，有结果马上发你。",
                            status: "committed",
                            dataClass: "personal",
                            metadata: nil,
                            createdAt: t2,
                            updatedAt: t2
                        ),
                        MessageDTO(
                            id: "preview-sep-3",
                            sessionId: "preview-main",
                            role: "assistant",
                            content: "已完成内存、磁盘和网络连通性采样：\n- **内存压力**：正常（Swap `128 MB`）\n- **磁盘余量**：APFS 主卷剩余 `184 GB`\n- **网络延迟**：`ping` 平均 `14.1 ms`，零丢包",
                            status: "committed",
                            dataClass: "personal",
                            metadata: [
                                "workerDigest": .object([
                                    "workSessionId": .string("preview-work-1"),
                                    "finalStatus": .string("completed"),
                                    "artifactId": .string("preview-art-1")
                                ])
                            ],
                            createdAt: t3,
                            updatedAt: t3
                        ),
                        MessageDTO(
                            id: "preview-sep-4",
                            sessionId: "preview-main",
                            role: "assistant",
                            content: "温控与电池状态也一切正常，暂时不需要手动清理缓存。",
                            status: "committed",
                            dataClass: "personal",
                            metadata: nil,
                            createdAt: t4,
                            updatedAt: t4
                        ),
                        MessageDTO(
                            id: "preview-sep-5",
                            sessionId: "preview-main",
                            role: "assistant",
                            content: "如果你希望我把这类巡检改成每周自动执行，也可以直接告诉我。",
                            status: "committed",
                            dataClass: "personal",
                            metadata: nil,
                            createdAt: t5,
                            updatedAt: t5
                        ),
                    ]
                case "chatDemo":
                    let fmt = ISO8601DateFormatter()
                    let t1 = fmt.string(from: Date().addingTimeInterval(-660))
                    let t2 = fmt.string(from: Date().addingTimeInterval(-620))
                    let t3 = fmt.string(from: Date().addingTimeInterval(-45))
                    store.mainMessages = [
                        MessageDTO(id: "preview-demo-1", sessionId: "preview-main", role: "user", content: "帮我检查一下 Mac 今天的运行状态和磁盘空间。", status: "committed", dataClass: "personal", metadata: nil, createdAt: t1, updatedAt: t1),
                        MessageDTO(id: "preview-demo-2", sessionId: "preview-main", role: "assistant", content: "好的，我已经先完成了只读指标采样：内存压力正常，磁盘剩余空间充足，网络连通性稳定。", status: "committed", dataClass: "personal", metadata: nil, createdAt: t2, updatedAt: t2),
                        MessageDTO(id: "preview-demo-3", sessionId: "preview-main", role: "user", content: "顺便帮我清理一下旧的临时目录。", status: "committed", dataClass: "personal", metadata: nil, createdAt: t3, updatedAt: t3)
                    ]
                    store.approvals = [
                        ApprovalDTO(
                            id: "preview-app-1",
                            kind: "acp_permission",
                            sessionId: "preview-work-1",
                            toolExecutionId: nil,
                            title: "执行终端命令",
                            summary: "mkdir -p /tmp/mori-health-export && cp summary.md /tmp/mori-health-export/",
                            details: [
                                "acpPermission": .object([
                                    "command": .string("mkdir -p /tmp/mori-health-export && cp summary.md /tmp/mori-health-export/"),
                                    "toolKind": .string("execute"),
                                    "permissionFamilyKey": .string("execute:mkdir")
                                ])
                            ],
                            status: "pending",
                            createdAt: t3
                        ),
                        ApprovalDTO(
                            id: "preview-app-2",
                            kind: "workspace_write",
                            sessionId: "preview-main",
                            toolExecutionId: nil,
                            title: "写入工作区报告",
                            summary: "更新 reports/mac-health.md（新增 18 行诊断摘要）",
                            details: [
                                "diff": .string("@@ -1,2 +1,4 @@\n # Health\n+Memory: normal\n+Disk: 184 GB free")
                            ],
                            status: "pending",
                            createdAt: t3
                        )
                    ]
                case "leftDrawer":
                    drawerController.open(.left, reduceMotion: true, router: router)
                case "rightDrawer":
                    drawerController.open(.right, reduceMotion: true, router: router)
                case "settingsDepth":
                    router.openSettings()
                case "privacy", "toolPolicies":
                    router.openSettings(.privacy)
                default:
                    break
                }
            }
            #endif
            .task(id: anyModalOpen) {
                // Defer surface-visibility toggle until after modal transition completes so Frame 0
                // NEVER propagates an environment invalidation into DialogueStreamView!
                let covered = anyModalOpen
                guard pageState.modalCoversBase != covered else { return }
                let delayMs = covered ? 320 : 240
                try? await Task.sleep(for: .milliseconds(delayMs))
                guard !Task.isCancelled else { return }
                if pageState.modalCoversBase != covered {
                    pageState.modalCoversBase = covered
                }
            }
            .onChange(of: router.leftDrawerOpen) { _, open in
                if open && !(drawerController.activeSide == .left && drawerController.isTargetOpen) && !drawerController.isDragging {
                    drawerController.open(.left, reduceMotion: still, router: router)
                } else if !open && drawerController.activeSide == .left && drawerController.isTargetOpen && !drawerController.isDragging {
                    drawerController.close(reduceMotion: still, router: router)
                }
            }
            .onChange(of: router.rightDrawerOpen) { _, open in
                if open && !(drawerController.activeSide == .right && drawerController.isTargetOpen) && !drawerController.isDragging {
                    drawerController.open(.right, reduceMotion: still, router: router)
                } else if !open && drawerController.activeSide == .right && drawerController.isTargetOpen && !drawerController.isDragging {
                    drawerController.close(reduceMotion: still, router: router)
                }
            }
            .onChange(of: router.page) { _, next in
                if pageState.page != next {
                    pageState.page = next
                }
                handlePageChange(next)
            }
            .onChange(of: store.isHubOpen) { _, open in
                guard open else { return }
                let target = store.hubSection
                store.isHubOpen = false
                switch target {
                case .inbox: router.switchPage(.workspace)
                case .files: router.switchPage(.files)
                case .cognitive: router.switchPage(.memory)
                case .settings: router.openSettings()
                }
            }
            .onChange(of: store.isSideChatOpen) { _, open in
                guard open else { return }
                store.isSideChatOpen = false
                if store.sideHistoryVisible || store.activeSideChatId == nil {
                    store.sideHistoryVisible = false
                    router.push(.search(sideOnly: true))
                } else if let id = store.activeSideChatId {
                    recentStore.visit(.side(id))
                    router.push(.sideChat(id: id))
                }
            }
            .onChange(of: store.isSearchOpen) { _, open in
                guard open else { return }
                store.isSearchOpen = false
                router.push(.search(sideOnly: false))
            }
            .modifier(MoriIOSShellInspectorBridge(
                store: store,
                router: router,
                drawerController: drawerController,
                recentStore: recentStore,
                celebrationState: celebrationState
            ))
    }

    private func handlePageChange(_ next: MoriIOSPage) {
        switch next {
        case .chat:
            break
        case .workspace:
            store.unseenWorkNoticeIds.removeAll()
            let hasCache = !store.workSessions.isEmpty
            Task {
                if hasCache { try? await Task.sleep(for: .milliseconds(200)) }
                await store.refreshInbox()
                await store.refreshWork()
                await store.refreshRoutines()
            }
        case .files:
            if store.workspaceFiles.isEmpty && store.connectionState.isConnected {
                Task { await store.refreshWorkspaceFiles() }
            }
        case .memory:
            let hasCache = !store.memories.isEmpty || !store.cognitiveDocs.isEmpty
            Task {
                if hasCache { try? await Task.sleep(for: .milliseconds(200)) }
                await store.refreshCognitiveVault()
            }
        }
    }
}

private struct MoriIOSShellInspectorBridge: ViewModifier {
    @ObservedObject var store: CompanionStore
    let router: MoriIOSRouter
    let drawerController: MoriIOSDrawerController
    let recentStore: MoriIOSRecentStore
    let celebrationState: MoriIOSCelebrationState

    @State private var previousWorkStatuses: [String: String] = [:]
    @State private var celebratingNonce: Int = 0

    private static let activeWorkStates: Set<String> = ["active", "running", "queued", "pending", "in_progress"]

    func body(content: Content) -> some View {
        content
            .onAppear {
                previousWorkStatuses = Dictionary(uniqueKeysWithValues: store.workSessions.map { ($0.id, $0.status) })
            }
            .onChange(of: store.inspectorPath) { _, path in
                guard let path else { return }
                store.inspectorPath = nil
                recentStore.visit(.file(path))
                router.push(.file(path: path))
            }
            .onChange(of: store.inspectorMemory) { _, id in
                guard let id else { return }
                store.inspectorMemory = nil
                recentStore.visit(.memory(id))
                router.push(.memory(id: id))
            }
            .onChange(of: store.inspectorTask) { _, task in
                guard let task else { return }
                store.inspectorTask = nil
                recentStore.visit(.work(task.id))
                router.presentSheet(.workTask(id: task.id))
            }
            .onChange(of: store.showReminderPrompt) { _, show in
                guard show else { return }
                store.showReminderPrompt = false
                router.presentSheet(.newReminder)
            }
            .onChange(of: store.activeModal) { _, modal in
                guard let modal else { return }
                store.activeModal = nil
                if case .newSideChat(let mid, let quote) = modal {
                    MoriIOSSideChatHelper.startDirect(
                        anchorMessageId: mid,
                        anchorQuote: quote,
                        in: store,
                        router: router
                    )
                }
            }
            .onChange(of: store.serverURL) { _, _ in
                recentStore.reset()
                previousWorkStatuses = [:]
                drawerController.resetSilently(router: router)
                router.resetForServerChange()
            }
            .onChange(of: store.mainMessages.last?.status) { previous, current in
                if previous == "streaming" && current == "committed" {
                    celebrationState.celebrating = true
                    celebratingNonce &+= 1
                }
            }
            .onChange(of: store.workSessions) { _, sessions in
                let justCompleted = sessions.contains { session in
                    guard session.status == "completed",
                          let prev = previousWorkStatuses[session.id] else { return false }
                    return Self.activeWorkStates.contains(prev)
                }
                previousWorkStatuses = Dictionary(uniqueKeysWithValues: sessions.map { ($0.id, $0.status) })
                if justCompleted {
                    celebrationState.celebrating = true
                    celebratingNonce &+= 1
                }
            }
            .task(id: celebratingNonce) {
                guard celebrationState.celebrating else { return }
                try? await Task.sleep(for: .milliseconds(2200))
                if !Task.isCancelled { celebrationState.celebrating = false }
            }
    }
}

// MARK: - Minimal 2-Line Mori Menu Glyph (Matches `iphone-05.png` Top-Left)

private struct MoriMenuGlyph: View {
    var body: some View {
        Canvas { ctx, size in
            let w = size.width
            let h = size.height
            var path = Path()
            path.move(to: CGPoint(x: w * 0.16, y: h * 0.34))
            path.addLine(to: CGPoint(x: w * 0.84, y: h * 0.34))
            path.move(to: CGPoint(x: w * 0.16, y: h * 0.66))
            path.addLine(to: CGPoint(x: w * 0.62, y: h * 0.66))
            ctx.stroke(path, with: .foreground, style: StrokeStyle(lineWidth: 1.75, lineCap: .round))
        }
        .accessibilityHidden(true)
    }
}

// MARK: - Mori-Style Dark/Light Adaptive Toast Pill (Never Covers Composer)

struct MoriIOSToastPill: View {
    let message: String?

    var body: some View {
        VStack {
            if let message, !message.isEmpty {
                Text(message)
                    .font(.system(size: 13, weight: .regular))
                    .foregroundStyle(MoriStyle.canvas)
                    .lineLimit(2)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .background(MoriStyle.ink, in: Capsule())
                    .shadow(color: Color.black.opacity(0.14), radius: 10, x: 0, y: 4)
                    .padding(.horizontal, 20)
                    .padding(.top, 58)
                    .transition(.opacity.combined(with: .offset(y: -6)))
            }
            Spacer()
        }
        .allowsHitTesting(false)
        .animation(.easeOut(duration: 0.2), value: message)
    }
}
#endif

import SwiftUI

public struct CompanionRootView<CaptureSection: View>: View {
    @ObservedObject public var store: CompanionStore
    @ViewBuilder public let captureSection: () -> CaptureSection
    @State private var isProfileHovered = false

    public init(store: CompanionStore, @ViewBuilder captureSection: @escaping () -> CaptureSection) {
        self.store = store; self.captureSection = captureSection
    }

    private var isZh: Bool { store.language == .zh }

    public var body: some View {
        #if os(macOS)
        macOSLayout.task { await store.bootstrapAndConnect() }
        #else
        iOSLayout.task { await store.bootstrapAndConnect() }
        #endif
    }

    #if os(macOS)
    private var macOSLayout: some View {
        ZStack {
            HStack(spacing: 0) {
                GeometryReader { geo in
                    let isWide = geo.size.width >= 1060, isVeryNarrow = geo.size.width < 760
                    ZStack(alignment: .topLeading) {
                        DialogueStreamView(store: store, topPadding: isVeryNarrow ? 82 : 24, horizontalInset: 24)
                        companionAnchor(isWide: isWide).padding(.top, isWide ? 46 : 42).padding(.leading, isWide ? 24 : 18)
                        if !store.isSideChatOpen {
                            HStack { Spacer(); sideEdgeButton.padding(.top, 14).padding(.trailing, 20) }.transition(.opacity)
                        }
                    }
                    .animation(.spring(response: 0.28, dampingFraction: 0.86), value: isWide)
                }

                if store.isSideChatOpen {
                    SideChatSheetView(store: store) {
                        withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) { store.isSideChatOpen = false; store.isDistillOpen = false }
                    }
                    .frame(width: 374)
                    .transition(.move(edge: .trailing).combined(with: .opacity))
                }
            }
            .ignoresSafeArea(.container, edges: .top)
            .scaleEffect(store.isHubOpen ? 0.988 : 1.0)
            .blur(radius: store.isHubOpen ? 2.5 : 0)
            .opacity(store.isHubOpen ? 0.72 : 1.0)
            .allowsHitTesting(!store.isHubOpen && store.activeModal == nil)
            .animation(.spring(response: 0.28, dampingFraction: 0.86), value: store.isHubOpen)
            .animation(.spring(response: 0.28, dampingFraction: 0.86), value: store.isSideChatOpen)

            if store.isHubOpen {
                Color(hex: 0x0F172A).opacity(0.16).ignoresSafeArea().onTapGesture { store.isHubOpen = false }.transition(.opacity)
                CompanionHubView(store: store, onClose: { store.isHubOpen = false }, captureSection: captureSection)
                    .frame(maxWidth: 920, maxHeight: 700)
                    .clipShape(RoundedRectangle(cornerRadius: ChromaticPalette.radiusHub, style: .continuous))
                    .porcelainSurface(.floating, radius: ChromaticPalette.radiusHub, accent: store.accent, fill: ChromaticPalette.bgCanvas)
                    .padding(24)
                    .transition(.scale(scale: 0.965).combined(with: .opacity))
            }

            if let modal = store.activeModal {
                Color(hex: 0x0F172A).opacity(0.18).ignoresSafeArea().onTapGesture { store.activeModal = nil }.transition(.opacity)
                CustomPromptModalView(store: store, modal: modal) { store.activeModal = nil }
                    .padding(24).transition(.scale(scale: 0.96).combined(with: .opacity))
            }

            toastOverlay
        }
        .background(ChromaticPalette.bgDialogue)
        .onKeyPress(.escape) {
            if store.activeModal != nil { store.activeModal = nil; return .handled }
            if store.isHubOpen { store.isHubOpen = false; return .handled }
            if store.isSideChatOpen { store.isSideChatOpen = false; store.isDistillOpen = false; return .handled }
            return .ignored
        }
    }

    private func companionAnchor(isWide: Bool) -> some View {
        Button { store.openHub() } label: {
            if isWide {
                VStack(alignment: .leading, spacing: 10) {
                    OrbitalSealAvatar(size: 54, accent: store.accent, colorKey: store.accent.rawValue, showNoticeDot: store.hasUnreadNotice)
                        .scaleEffect(isProfileHovered ? 1.04 : 1.0)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(store.companionName).font(.system(size: 14.5, weight: .semibold)).foregroundStyle(ChromaticPalette.fgPrimary)
                        Text(store.companionBio).font(.system(size: 12)).lineSpacing(2.5).foregroundStyle(ChromaticPalette.fgMuted).lineLimit(2)
                    }
                }
                .padding(.horizontal, 14).padding(.vertical, 12).frame(width: 204, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(isProfileHovered ? store.accent.color.opacity(0.04) : .clear))
            } else {
                OrbitalSealAvatar(size: 38, accent: store.accent, colorKey: store.accent.rawValue, showNoticeDot: store.hasUnreadNotice)
                    .scaleEffect(isProfileHovered ? 1.05 : 1.0)
            }
        }
        .buttonStyle(.plain)
        .help("\(store.companionName) · \(store.companionBio)")
        .onHover { hovering in withAnimation(.spring(response: 0.24, dampingFraction: 0.78)) { isProfileHovered = hovering } }
    }
    #endif

    #if os(iOS)
    private var iOSLayout: some View {
        ZStack(alignment: .top) {
            DialogueStreamView(store: store, topPadding: 64, horizontalInset: 16)
            HStack {
                Button { NativeKeyboard.dismiss(); ChromaticHaptics.light(); store.openHub() } label: {
                    HStack(spacing: 9) {
                        OrbitalSealAvatar(size: 36, accent: store.accent, colorKey: store.accent.rawValue, showNoticeDot: store.hasUnreadNotice)
                        Text(store.companionName).font(.system(size: 14.5, weight: .semibold)).foregroundStyle(ChromaticPalette.fgPrimary)
                    }
                }
                .buttonStyle(.plain)
                Spacer()
                sideEdgeButton
            }
            .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 6)
            toastOverlay
        }
        .background(ChromaticPalette.bgDialogue.ignoresSafeArea())
        .sheet(isPresented: $store.isHubOpen) {
            CompanionHubView(store: store, onClose: { store.isHubOpen = false }, captureSection: captureSection)
                .overlay { toastOverlay }
                .presentationDragIndicator(.visible).presentationCornerRadius(28)
        }
        .sheet(isPresented: $store.isSideChatOpen) {
            SideChatSheetView(store: store) { store.isSideChatOpen = false; store.isDistillOpen = false }
                .overlay { toastOverlay }
                .presentationDragIndicator(.visible).presentationCornerRadius(26)
        }
        .sheet(item: $store.activeModal) { modal in
            ZStack {
                ChromaticPalette.bgCanvas.ignoresSafeArea()
                CustomPromptModalView(store: store, modal: modal) { store.activeModal = nil }.padding(16)
            }
            .presentationDetents([.medium]).presentationDragIndicator(.visible).presentationCornerRadius(28)
        }
    }
    #endif

    private var sideEdgeButton: some View {
        Button {
            ChromaticHaptics.light()
            withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) { store.openSideChat() }
        } label: {
            ZStack(alignment: .topTrailing) {
                Image(systemName: "arrow.triangle.branch").font(.system(size: 13, weight: .medium)).foregroundStyle(ChromaticPalette.fgSecondary)
                    .frame(width: 34, height: 34).porcelainSurface(.tactile, radius: 999, accent: store.accent)
                if store.activeSideChatCount > 0 {
                    Text("\(store.activeSideChatCount)").font(.system(size: 9.5, weight: .semibold, design: .rounded))
                        .foregroundStyle(ChromaticPalette.fgOnAccent).padding(.horizontal, 4.5).frame(minWidth: 16, minHeight: 16)
                        .background(Capsule().fill(store.accent.color)).overlay(Capsule().stroke(Color.white, lineWidth: 1.5)).offset(x: 4, y: -4)
                }
            }
        }
        .buttonStyle(.plain)
        .help(isZh ? "旁聊" : "Side Chats")
    }

    private var toastOverlay: some View {
        VStack {
            if let message = store.toastMessage {
                Text(message).font(.system(size: 12, weight: .medium)).foregroundStyle(ChromaticPalette.fgOnAccent)
                    .padding(.horizontal, 15).padding(.vertical, 8).background(Capsule().fill(store.accent.color))
                    .shadow(color: Color(hex: 0x141822).opacity(0.14), radius: 12, x: 0, y: 6)
                    .padding(.top, 16).transition(.move(edge: .top).combined(with: .opacity))
            }
            Spacer()
        }
        .allowsHitTesting(false)
    }
}

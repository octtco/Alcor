import SwiftUI

public struct CompanionRootView<CaptureSection: View>: View {
    @ObservedObject public var store: CompanionStore
    @ViewBuilder public let captureSection: () -> CaptureSection

    public init(store: CompanionStore, @ViewBuilder captureSection: @escaping () -> CaptureSection) {
        self.store = store; self.captureSection = captureSection
    }

    public var body: some View {
        Group {
            #if os(macOS)
            MoriMacShell(store: store)
                .overlay { toastOverlay }
                .sheet(item: $store.activeModal) { modal in
                    CustomPromptModalView(store: store, modal: modal) { store.activeModal = nil }.padding(24)
                }
            #else
            MoriIOSShell(store: store, captureSection: captureSection)
                .overlay { toastOverlay }
            #endif
        }
        .task { await store.bootstrapAndConnect() }
        .onOpenURL { url in Task { await store.handleDeepLink(url) } }
    }

    private var toastOverlay: some View {
        #if os(macOS)
        VStack {
            if let message = store.toastMessage {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    MoriMark(accent: store.accent.color).frame(width: 14, height: 14)
                    Text(message).font(.system(size: 12.5)).lineSpacing(3).foregroundStyle(MoriStyle.ink)
                }
                .padding(.horizontal, 14).padding(.vertical, 10)
                .background {
                    RoundedRectangle(cornerRadius: 14).fill(MoriStyle.adaptive(0xFFFFFF, 0x29292F))
                        .shadow(color: .black.opacity(0.06), radius: 4, y: 1)
                        .shadow(color: .black.opacity(0.075), radius: 14, y: 5)
                }
                .frame(maxWidth: 380).padding(.top, 12).transition(.opacity.combined(with: .offset(y: -4)))
            }
            Spacer()
        }
        .allowsHitTesting(false)
        #else
        MoriIOSToastPill(message: store.toastMessage)
        #endif
    }
}

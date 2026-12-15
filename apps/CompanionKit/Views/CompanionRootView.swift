import SwiftUI

public struct CompanionRootView<CaptureSection: View>: View {
    @ObservedObject public var store: CompanionStore
    @ViewBuilder public let captureSection: () -> CaptureSection
    @State private var selectedHit: MessageSearchHitDTO?

    public init(store: CompanionStore, @ViewBuilder captureSection: @escaping () -> CaptureSection) {
        self.store = store; self.captureSection = captureSection
    }

    private var isZh: Bool { store.language == .zh }

    public var body: some View {
        Group {
            #if os(macOS)
            MoriMacShell(store: store)
                .overlay { toastOverlay }
                .sheet(item: $store.activeModal) { modal in
                    CustomPromptModalView(store: store, modal: modal) { store.activeModal = nil }.padding(24)
                }
            #else
            iOSLayout
            #endif
        }
        .task { await store.bootstrapAndConnect() }
        .onOpenURL { url in Task { await store.handleDeepLink(url) } }
        #if os(iOS)
        .sheet(isPresented: $store.isSearchOpen, onDismiss: {
            // Wait for dismissal before presenting a side chat on iOS.
            guard let hit = selectedHit else { return }
            selectedHit = nil
            Task { await store.jumpToSearchHit(hit) }
        }) {
            DialogueSearchSheet(store: store) { hit in
                selectedHit = hit
                store.isSearchOpen = false
            }
            .overlay { toastOverlay }
        }
        #endif
    }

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
                dialogueButtons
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

    private var dialogueButtons: some View {
        HStack(spacing: 10) {
            searchButton
            sideEdgeButton
        }
    }

    private var searchButton: some View {
        Button { store.isSearchOpen = true } label: {
            Image(systemName: "magnifyingglass").font(.system(size: 14, weight: .medium))
                .foregroundStyle(ChromaticPalette.fgSecondary).frame(width: 34, height: 34)
                .porcelainSurface(.tactile, radius: 999, accent: store.accent)
        }
        .buttonStyle(.plain).help(isZh ? "搜索对话" : "Search conversations")
        .accessibilityLabel(isZh ? "搜索对话" : "Search conversations")
        .disabled(store.isHubOpen || store.activeModal != nil || store.mainSession == nil)
    }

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

    #endif

    private var toastOverlay: some View {
        VStack {
            if let message = store.toastMessage {
                #if os(macOS)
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
                #else
                Text(message).font(.system(size: 12, weight: .medium)).foregroundStyle(ChromaticPalette.fgOnAccent)
                    .padding(.horizontal, 15).padding(.vertical, 8).background(Capsule().fill(store.accent.color))
                    .shadow(color: Color(hex: 0x141822).opacity(0.14), radius: 12, x: 0, y: 6)
                    .padding(.top, 16).transition(.move(edge: .top).combined(with: .opacity))
                #endif
            }
            Spacer()
        }
        .allowsHitTesting(false)
    }
}

private struct DialogueSearchSheet: View {
    @ObservedObject var store: CompanionStore
    let onSelect: (MessageSearchHitDTO) -> Void
    @State private var query = ""
    @FocusState private var focused: Bool
    @Environment(\.dismiss) private var dismiss
    private var isZh: Bool { store.language == .zh }

    var body: some View {
        VStack(spacing: 14) {
            HStack(spacing: 12) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField(isZh ? "搜索主聊和旁聊" : "Search all conversations", text: $query)
                    .textFieldStyle(.plain).focused($focused)
                if store.isSearchingMessages { ProgressView().controlSize(.small) }
                Button(isZh ? "取消" : "Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
            }
            Divider()
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 12) {
                    if store.searchResults.isEmpty && !store.isSearchingMessages {
                        let empty = query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                        Text(empty ? (isZh ? "用空格分隔多个关键词" : "Separate keywords with spaces") : (isZh ? "没有匹配的消息" : "No messages found"))
                            .font(.callout).foregroundStyle(.secondary).frame(maxWidth: .infinity).padding(.top, 24)
                    }
                    ForEach(store.searchResults) { hit in
                        Button { onSelect(hit) } label: {
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    let side = hit.isSideChat == true
                                    Label(side ? (hit.sessionTitle ?? (isZh ? "旁聊" : "Side chat")) : (isZh ? "主聊" : "Main chat"),
                                          systemImage: side ? "arrow.triangle.branch" : "bubble.left").lineLimit(1).foregroundStyle(store.accent.color)
                                    Spacer()
                                    if let date = hit.message.createdAt {
                                        Text(LocalTimestampFormatter.dialogueHeader(from: date, isZh: isZh)).foregroundStyle(.secondary)
                                    }
                                }.font(.caption)
                                Text(hit.snippet ?? hit.message.content).font(.callout).lineLimit(3).multilineTextAlignment(.leading)
                            }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                        }.buttonStyle(.plain)
                        Divider()
                    }
                }
            }.scrollDismissesKeyboard(.interactively)
        }
        .padding(20).tint(store.accent.color).background(ChromaticPalette.bgCanvas)
        .onAppear { focused = true }
        .task(id: query) { await store.searchConversation(query: query) }
        #if os(macOS)
        .frame(minWidth: 460, idealWidth: 580, minHeight: 380, idealHeight: 520)
        #else
        .presentationDragIndicator(.visible)
        #endif
    }
}

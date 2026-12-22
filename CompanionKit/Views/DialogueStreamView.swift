import SwiftUI
import UniformTypeIdentifiers
#if os(iOS)
import PhotosUI
#endif

private struct TraceInspectTarget: Identifiable {
    let id: String
}

/// Zero-layout bridge observing `StreamingTurnStore`'s tick so `DialogueStreamView.body`
/// does not re-evaluate 30 times/sec while streaming, yet bottom auto-follow stays smooth.
private struct StreamingBottomFollowBridge: View {
    let streamingTurn: StreamingTurnStore
    let sideSessionId: String?
    let onTick: () -> Void

    var body: some View {
        let tick = sideSessionId.map { streamingTurn.sideStreamTickBySession[$0] ?? 0 } ?? streamingTurn.mainStreamTick
        Color.clear
            .frame(width: 0, height: 0)
            .onChange(of: tick) { _, _ in onTick() }
    }
}

public struct DialogueStreamView: View {
    @ObservedObject public var store: CompanionStore
    public let topPadding: CGFloat
    public let horizontalInset: CGFloat

    @Environment(\.accessibilityReduceMotion) private var still
    @AppStorage("mori.showTimestamps") private var showTimestamps = true
    @AppStorage("mori.fontSize") private var moriFontSize: Double = Double(MoriStyle.replySize)
    @AppStorage("mori.fontFamily") private var moriFontFamily: String = "system"
    @AppStorage("mori.hideStarterChips") private var hideStarterChips = false
    #if os(iOS)
    @Environment(\.moriSurfaceVisible) private var isSurfaceVisible
    @AppStorage("mori.reduceMotion") private var appReduceMotion = false
    private let iosRouter: MoriIOSRouter?
    private let iosSheetHub: MoriIOSComposerSheetHub?
    @State private var iosStreamWidth: CGFloat = 393
    @State private var pinnedApprovalIndex: Int = 0
    @State private var heldMessage: MoriIOSHeldMessage?
    #endif
    @State private var editingMessage: MessageDTO?
    @State private var traceInspectTarget: TraceInspectTarget?
    @State private var scrollTracker = DialogueScrollTracker()
    @State private var scrollToBottomTrigger: Int = 0
    @State private var focusComposerNonce: Int = 0
    @State private var dismissFocusNonce: Int = 0
    @State private var clearDraftNonce: Int = 0
    @State private var clearDraftMatchingPrompt: String? = nil

    public init(store: CompanionStore, topPadding: CGFloat = 22, horizontalInset: CGFloat = 24) {
        self.store = store; self.topPadding = topPadding; self.horizontalInset = horizontalInset
        #if os(iOS)
        self.iosRouter = nil
        self.iosSheetHub = nil
        #endif
    }

    #if os(iOS)
    init(store: CompanionStore, router: MoriIOSRouter?, sheetHub: MoriIOSComposerSheetHub? = nil, topPadding: CGFloat = 9, horizontalInset: CGFloat = 20) {
        self.store = store
        self.iosRouter = router
        self.iosSheetHub = sheetHub
        self.topPadding = topPadding
        self.horizontalInset = horizontalInset
    }
    #endif

    private var isZh: Bool { store.language == .zh }

    private static func groupSideChatsByAnchor(_ sideChats: [SideChatDTO]) -> [String: [SideChatDTO]] {
        guard !sideChats.isEmpty else { return [:] }
        var map: [String: [SideChatDTO]] = [:]
        map.reserveCapacity(sideChats.count)
        for side in sideChats {
            if let anchor = side.anchorMessageId {
                map[anchor, default: []].append(side)
            }
        }
        return map
    }

    private static func sideChatTopicMap(_ sideChats: [SideChatDTO]) -> [String: String] {
        guard !sideChats.isEmpty else { return [:] }
        var map: [String: String] = [:]
        map.reserveCapacity(sideChats.count)
        for side in sideChats where map[side.id] == nil {
            map[side.id] = side.topic
        }
        return map
    }

    #if os(macOS)
    private let columnWidth = MoriStyle.readingWidth
    private let messageSpacing: CGFloat = 2
    private let bottomInset: CGFloat = 0
    private let streamLayout = AnyLayout(VStackLayout(spacing: 0))
    #else
    private let columnWidth: CGFloat = MoriStyle.readingWidth
    private let messageSpacing: CGFloat = 0
    private let bottomInset: CGFloat = 12
    private let streamLayout = AnyLayout(VStackLayout(spacing: 0))
    #endif

    public var body: some View {
        #if os(iOS)
        iosBody
            .overlay {
                MoriIOSMessageActionsOverlay(
                    held: $heldMessage,
                    accent: store.accent,
                    isZh: isZh,
                    isSending: store.isSendingMain,
                    callbacks: iosMessageActionCallbacks
                )
            }
            .onAppear {
                scrollTracker.onUserScrollBegan = {
                    if heldMessage != nil { heldMessage = nil }
                }
            }
            .onDisappear {
                scrollTracker.onUserScrollBegan = nil
                heldMessage = nil
            }
            .sheet(item: $editingMessage) { message in
                MessageEditSheet(store: store, message: message, isSide: false)
            }
            .sheet(item: $store.presentedArtifact) { artifact in
                WorkArtifactSheet(artifact: artifact, accent: store.accent, isZh: isZh)
            }
            .sheet(item: $traceInspectTarget) { target in
                MessageTraceDrawerSheet(store: store, messageId: target.id)
            }
        #else
        macOSBody
            .onAppear {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { focusComposerNonce &+= 1 }
            }
            .onChange(of: store.focusComposerNonce) { _, _ in
                focusComposerNonce &+= 1
            }
            .sheet(item: $editingMessage) { message in
                MessageEditSheet(store: store, message: message, isSide: false)
            }
            .sheet(item: $store.presentedArtifact) { artifact in
                WorkArtifactSheet(artifact: artifact, accent: store.accent, isZh: isZh)
            }
            .sheet(item: $traceInspectTarget) { target in
                MessageTraceDrawerSheet(store: store, messageId: target.id)
            }
        #endif
    }

    #if os(iOS)
    private var iosPendingApprovals: [ApprovalDTO] {
        store.approvals.filter {
            $0.status == "pending" && store.resolvedApprovalStatusById[$0.id] == nil
        }
    }

    private var iosBody: some View {
        let pendingApprovals = iosPendingApprovals
        let pinnedIds = Set(pendingApprovals.map(\.id))

        return VStack(spacing: 0) {
            if !store.evolutionInterventionProposals.isEmpty {
                SelfEvolutionInterventionBanner(store: store)
                    .frame(maxWidth: columnWidth, alignment: .leading)
                    .padding(.horizontal, iosStreamWidth < 357 ? 16 : horizontalInset)
                    .padding(.top, 8)
                    .padding(.bottom, 4)
                    .frame(maxWidth: .infinity)
                    .background(MoriStyle.canvas)
                    .zIndex(1)
            }

            if !pendingApprovals.isEmpty {
                iosTopApprovalDock(pending: pendingApprovals)
                    .zIndex(1)
                    .transition(.opacity.combined(with: .move(edge: .top)))
            }

            if case .offline(let detail) = store.connectionState {
                offlineBanner(detail: detail)
                    .frame(maxWidth: columnWidth, alignment: .leading)
                    .padding(.horizontal, iosStreamWidth < 357 ? 16 : horizontalInset)
                    .padding(.top, pendingApprovals.isEmpty ? 8 : 6)
                    .padding(.bottom, 4)
                    .frame(maxWidth: .infinity)
                    .background(MoriStyle.canvas)
                    .zIndex(1)
            }

            iosMessageStream(hasPinnedApprovals: !pendingApprovals.isEmpty, pinnedIds: pinnedIds)
                .background(ChromaticPalette.bgDialogue)
                .overlay(alignment: .bottom) {
                    DialogueIOSScrollBottomOverlay(
                        tracker: scrollTracker,
                        hasMessages: !store.mainMessages.isEmpty,
                        veilHeight: 14,
                        reduceMotion: still || appReduceMotion,
                        onScrollToBottom: { scrollToBottomTrigger &+= 1 }
                    )
                }
                .zIndex(0)

            DialogueComposerDock(
                store: store,
                columnWidth: columnWidth,
                horizontalInset: horizontalInset,
                focusComposerNonce: focusComposerNonce,
                dismissFocusNonce: dismissFocusNonce,
                clearDraftNonce: clearDraftNonce,
                clearDraftMatchingPrompt: clearDraftMatchingPrompt,
                iosRouter: iosRouter,
                iosSheetHub: iosSheetHub
            )
            .zIndex(2)
        }
        .animation(still || appReduceMotion ? nil : .easeOut(duration: 0.2), value: pendingApprovals.map(\.id))
        .onChange(of: pendingApprovals.count) { _, count in
            if count == 0 {
                pinnedApprovalIndex = 0
            } else if pinnedApprovalIndex >= count {
                pinnedApprovalIndex = max(0, count - 1)
            }
        }
    }

    private func iosMessageStream(hasPinnedApprovals: Bool, pinnedIds: Set<String>) -> some View {
        ScrollViewReader { proxy in
            iosScrollContent(proxy: proxy, hasPinnedApprovals: hasPinnedApprovals, pinnedIds: pinnedIds)
                .onAppear { snapToBottom(proxy: proxy, animated: false) }
                .onChange(of: store.scrollToMessageRequest?.nonce) { _, _ in
                    guard let target = store.scrollToMessageRequest?.id else { return }
                    scrollTracker.autoFollowBottom = false
                    DispatchQueue.main.async {
                        if still || appReduceMotion { proxy.scrollTo(target, anchor: .center) }
                        else { withAnimation(.easeOut(duration: 0.22)) { proxy.scrollTo(target, anchor: .center) } }
                    }
                }
                .onChange(of: scrollToBottomTrigger) { _, _ in
                    scrollTracker.autoFollowBottom = true
                    snapToBottom(proxy: proxy, animated: true)
                }
                .onChange(of: store.mainMessages.count) { _, count in
                    if count == 0 {
                        scrollTracker.didInitialScroll = false
                        scrollTracker.autoFollowBottom = true
                        return
                    }
                    guard store.highlightedMessageId == nil else { return }
                    if !scrollTracker.didInitialScroll { snapToBottom(proxy: proxy, animated: false) }
                }
                .onChange(of: store.mainMessages.last?.id) { _, lastId in
                    guard lastId != nil, store.highlightedMessageId == nil else { return }
                    if !scrollTracker.didInitialScroll { snapToBottom(proxy: proxy, animated: false) }
                    else if store.mainMessages.last?.isUser == true {
                        scrollTracker.autoFollowBottom = true
                        snapToBottom(proxy: proxy, animated: true)
                    } else if scrollTracker.autoFollowBottom && !scrollTracker.isUserScrolling {
                        followBottomIfNeeded(proxy: proxy)
                    }
                }
                .background {
                    StreamingBottomFollowBridge(streamingTurn: store.streamingTurn, sideSessionId: nil) {
                        if store.isSendingMain || store.mainMessages.last?.status == "streaming" {
                            followBottomIfNeeded(proxy: proxy)
                        }
                    }
                }
                .onChange(of: store.approvals.count) { _, _ in if !scrollTracker.didInitialScroll { snapToBottom(proxy: proxy, animated: false) } }
                .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
                    // iOS 18+ handles keyboard viewport shrink natively via `.defaultScrollAnchor(.bottom, for: .sizeChanges)`.
                    if #available(iOS 18.0, *) { return }
                    guard isSurfaceVisible && scrollTracker.autoFollowBottom && !scrollTracker.isUserScrolling && !store.mainMessages.isEmpty else { return }
                    DispatchQueue.main.async {
                        if still || appReduceMotion {
                            var tx = Transaction(); tx.disablesAnimations = true
                            withTransaction(tx) { proxy.scrollTo("bottom-anchor", anchor: .bottom) }
                        } else {
                            withAnimation(.easeOut(duration: 0.22)) { proxy.scrollTo("bottom-anchor", anchor: .bottom) }
                        }
                    }
                }
                .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
                    guard isSurfaceVisible && scrollTracker.autoFollowBottom && !scrollTracker.isUserScrolling && scrollTracker.isAwayFromBottom && !store.mainMessages.isEmpty else { return }
                    DispatchQueue.main.async {
                        if still || appReduceMotion {
                            var tx = Transaction(); tx.disablesAnimations = true
                            withTransaction(tx) { proxy.scrollTo("bottom-anchor", anchor: .bottom) }
                        } else {
                            withAnimation(.easeOut(duration: 0.18)) { proxy.scrollTo("bottom-anchor", anchor: .bottom) }
                        }
                    }
                }
        }
    }

    private func iosScrollContent(proxy: ScrollViewProxy, hasPinnedApprovals: Bool, pinnedIds: Set<String>) -> some View {
        let messages = store.mainMessages
        let sideChatsByAnchorId = Self.groupSideChatsByAnchor(store.sideChats)
        let sideChatTopicById = Self.sideChatTopicMap(store.sideChats)
        let hasLiveApprovals = store.streamingTurn.hasLiveApprovals

        return ScrollView(.vertical, showsIndicators: false) {
            // Keep eager VStack on iOS (never LazyVStack): ScrollView + LazyVStack + bottom anchor
            // blanks out on cold launch and keyboard rise until dragged. Page size is bounded (50)
            // and rows are Equatable + streaming-isolated, preserving 120Hz scrolling.
            VStack(alignment: .leading, spacing: messageSpacing) {
                if store.mainHasMoreMessages { olderMessagesButton(proxy: proxy) }
                if messages.isEmpty && store.connectionState.isConnected {
                    calmEmptyDialogue
                } else {
                    ForEach(Array(messages.enumerated()), id: \.element.id) { idx, msg in
                        dialogueMessageCell(
                            idx: idx,
                            msg: msg,
                            prevMessage: idx > 0 ? messages[idx - 1] : nil,
                            viewportWidth: iosStreamWidth,
                            sideChatsByAnchorId: sideChatsByAnchorId,
                            sideChatTopicById: sideChatTopicById,
                            hasLiveApprovals: hasLiveApprovals,
                            pinnedApprovalIds: pinnedIds
                        )
                    }
                }

                Color.clear.frame(height: bottomInset)
                Color.clear.frame(height: 1).id("bottom-anchor")
                    .legacyBottomAnchorTracking(tracker: scrollTracker)
            }
            .padding(.top, hasPinnedApprovals ? 4 : topPadding)
            .padding(.horizontal, iosStreamWidth < 357 ? 16 : horizontalInset)
            .frame(maxWidth: columnWidth, alignment: .leading)
            .frame(maxWidth: .infinity, alignment: .top)
            .contentShape(Rectangle())
            .onTapGesture {
                if heldMessage != nil { heldMessage = nil }
                NativeKeyboard.dismiss()
            }
        }
        .background {
            GeometryReader { geo in
                Color.clear
                    .onAppear { if geo.size.width > 0 { iosStreamWidth = geo.size.width } }
                    .onChange(of: geo.size.width) { _, w in if w > 0 { iosStreamWidth = w } }
            }
        }
        .scrollIndicators(.hidden)
        .scrollDismissesKeyboard(.interactively)
        .streamingScrollTracking(tracker: scrollTracker)
        .dialogueChatScrollAnchoring(isEmpty: messages.isEmpty)
    }

    private func iosTopApprovalDock(pending: [ApprovalDTO]) -> some View {
        let safeIndex = min(max(0, pinnedApprovalIndex), max(0, pending.count - 1))
        let app = pending[safeIndex]
        let onContinue: (() -> Void)? = app.supportsContinueInChat ? { Task { await store.resolveApproval(app, approve: true, continueInChat: true) } } : nil
        let onResolveUnknown: ((String) -> Void)? = app.isUnknownSideEffect ? { outcome in Task { await store.resolveUnknownApproval(app, outcome: outcome) } } : nil
        let onApproveSimilar: (() -> Void)? = app.isAcpPermission ? { Task { await store.resolveApproval(app, approve: true, continueInChat: false, allowSimilar: true) } } : nil

        return VStack(spacing: 6) {
            if pending.count > 1 {
                HStack(spacing: 8) {
                    Circle().fill(store.accent.color).frame(width: 6, height: 6)
                    Text(isZh ? "待审批" : "Pending")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(MoriStyle.secondary)
                    Spacer(minLength: 8)
                    HStack(spacing: 2) {
                        Button {
                            ChromaticHaptics.soft()
                            pinnedApprovalIndex = max(0, safeIndex - 1)
                        } label: {
                            Image(systemName: "chevron.left")
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(safeIndex > 0 ? MoriStyle.ink : MoriStyle.quiet.opacity(0.45))
                                .frame(width: 30, height: 26)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(safeIndex == 0)
                        .accessibilityLabel(isZh ? "上一条审批" : "Previous approval")

                        Text("\(safeIndex + 1) / \(pending.count)")
                            .font(.system(size: 12, weight: .medium))
                            .monospacedDigit()
                            .foregroundStyle(MoriStyle.quiet)
                            .frame(minWidth: 36)

                        Button {
                            ChromaticHaptics.soft()
                            pinnedApprovalIndex = min(pending.count - 1, safeIndex + 1)
                        } label: {
                            Image(systemName: "chevron.right")
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(safeIndex + 1 < pending.count ? MoriStyle.ink : MoriStyle.quiet.opacity(0.45))
                                .frame(width: 30, height: 26)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(safeIndex + 1 >= pending.count)
                        .accessibilityLabel(isZh ? "下一条审批" : "Next approval")
                    }
                }
                .padding(.horizontal, 4)
            }

            InlineApprovalCard(
                store: store,
                approval: app,
                layer: store.approvalLayer(for: app.id),
                accent: store.accent,
                isZh: isZh,
                isBusy: store.busyApprovalIds.contains(app.id),
                onSelectLayer: { store.setApprovalLayer($0, for: app.id) },
                onApprove: { Task { await store.resolveApproval(app, approve: true, continueInChat: false) } },
                onApproveAndContinue: onContinue,
                onReject: { Task { await store.resolveApproval(app, approve: false, continueInChat: false) } },
                onResolveUnknown: onResolveUnknown,
                onApproveSimilar: onApproveSimilar
            )
            .id(app.id)
        }
        .frame(maxWidth: columnWidth, alignment: .leading)
        .padding(.horizontal, iosStreamWidth < 357 ? 16 : horizontalInset)
        .padding(.top, 8)
        .padding(.bottom, 10)
        .frame(maxWidth: .infinity)
        .background(MoriStyle.canvas)
        .overlay(alignment: .bottom) {
            VStack(spacing: 0) {
                Rectangle()
                    .fill(MoriStyle.line)
                    .frame(height: 0.5)
                LinearGradient(
                    colors: [MoriStyle.canvas, MoriStyle.canvas.opacity(0)],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .frame(height: 8)
            }
            .offset(y: 8)
            .allowsHitTesting(false)
        }
    }
    #else
    private var macOSBody: some View {
        let messages = store.mainMessages
        let sideChatsByAnchorId = Self.groupSideChatsByAnchor(store.sideChats)
        let sideChatTopicById = Self.sideChatTopicMap(store.sideChats)
        let hasLiveApprovals = store.streamingTurn.hasLiveApprovals

        return streamLayout {
            GeometryReader { viewport in
                ScrollViewReader { proxy in
                    ScrollView(.vertical, showsIndicators: false) {
                        LazyVStack(alignment: .leading, spacing: messageSpacing) {
                            if !store.evolutionInterventionProposals.isEmpty {
                                SelfEvolutionInterventionBanner(store: store)
                                    .padding(.bottom, 10)
                            }
                            if case .offline(let detail) = store.connectionState { offlineBanner(detail: detail) }
                            else if store.connectionState == .connecting && !messages.isEmpty { reconnectingBanner }

                            if store.mainHasMoreMessages { olderMessagesButton(proxy: proxy) }
                            if messages.isEmpty && store.connectionState.isConnected {
                                calmEmptyDialogue
                            } else {
                                ForEach(Array(messages.enumerated()), id: \.element.id) { idx, msg in
                                    dialogueMessageCell(
                                        idx: idx,
                                        msg: msg,
                                        prevMessage: idx > 0 ? messages[idx - 1] : nil,
                                        viewportWidth: viewport.size.width,
                                        sideChatsByAnchorId: sideChatsByAnchorId,
                                        sideChatTopicById: sideChatTopicById,
                                        hasLiveApprovals: hasLiveApprovals
                                    )
                                }
                            }

                            let pending = store.unanchoredPendingApprovals(in: messages)
                            if !pending.isEmpty {
                                VStack(alignment: .leading, spacing: 12) {
                                    ForEach(pending) { app in unanchoredApprovalCard(app) }
                                }
                                .padding(.top, 4)
                            }

                            Color.clear.frame(height: bottomInset)
                            Color.clear.frame(height: 1).id("bottom-anchor")
                                .legacyBottomAnchorTracking(tracker: scrollTracker)
                        }
                        .frame(maxWidth: columnWidth, alignment: .leading).padding(.top, topPadding).padding(.horizontal, horizontalInset)
                        .frame(maxWidth: .infinity, minHeight: viewport.size.height, alignment: .top)
                        .contentShape(Rectangle())
                    }
                    .scrollIndicators(.hidden)
                    .scrollDismissesKeyboard(.interactively)
                    .streamingScrollTracking(tracker: scrollTracker)
                    .defaultScrollAnchor(.bottom)
                    .onAppear { snapToBottom(proxy: proxy, animated: false) }
                    .onChange(of: store.scrollToMessageRequest?.nonce) { _, _ in
                        guard let target = store.scrollToMessageRequest?.id else { return }
                        scrollTracker.autoFollowBottom = false
                        DispatchQueue.main.async {
                            if still { proxy.scrollTo(target, anchor: .center) }
                            else { withAnimation(.easeOut(duration: 0.22)) { proxy.scrollTo(target, anchor: .center) } }
                        }
                    }
                    .onChange(of: scrollToBottomTrigger) { _, _ in
                        scrollTracker.autoFollowBottom = true
                        snapToBottom(proxy: proxy, animated: true)
                    }
                    .onChange(of: store.mainMessages.last?.id) { _, lastId in
                        guard lastId != nil, store.highlightedMessageId == nil else { return }
                        if !scrollTracker.didInitialScroll { snapToBottom(proxy: proxy, animated: false) }
                        else if store.mainMessages.last?.isUser == true {
                            scrollTracker.autoFollowBottom = true
                            snapToBottom(proxy: proxy, animated: true)
                        } else if scrollTracker.autoFollowBottom && !scrollTracker.isUserScrolling {
                            followBottomIfNeeded(proxy: proxy)
                        }
                    }
                    .background {
                        StreamingBottomFollowBridge(streamingTurn: store.streamingTurn, sideSessionId: nil) {
                            if store.isSendingMain || store.mainMessages.last?.status == "streaming" {
                                followBottomIfNeeded(proxy: proxy)
                            }
                        }
                    }
                    .onChange(of: store.approvals.count) { _, _ in if !scrollTracker.didInitialScroll { snapToBottom(proxy: proxy, animated: false) } }
                }
                .id(store.mainSession?.id ?? "main-loading")
            }
            .background(ChromaticPalette.bgDialogue)
            .overlay(alignment: .bottom) {
                DialogueMacScrollBottomButton(
                    tracker: scrollTracker,
                    hasMessages: !store.mainMessages.isEmpty,
                    reduceMotion: still,
                    onScrollToBottom: { scrollToBottomTrigger &+= 1 }
                )
                .padding(.bottom, 10)
            }

            DialogueComposerDock(
                store: store,
                columnWidth: columnWidth,
                horizontalInset: horizontalInset,
                focusComposerNonce: focusComposerNonce,
                dismissFocusNonce: dismissFocusNonce,
                clearDraftNonce: clearDraftNonce,
                clearDraftMatchingPrompt: clearDraftMatchingPrompt
            )
        }
    }
    #endif

    @ViewBuilder
    private func dialogueMessageCell(
        idx: Int,
        msg: MessageDTO,
        prevMessage: MessageDTO?,
        viewportWidth: CGFloat,
        sideChatsByAnchorId: [String: [SideChatDTO]],
        sideChatTopicById: [String: String],
        hasLiveApprovals: Bool,
        pinnedApprovalIds: Set<String> = []
    ) -> some View {
        let hasInline = msg.metadata?["inlineApprovals"] != nil || (hasLiveApprovals && store.streamingTurn.liveApprovalsByMessage[msg.id] != nil)
        let approvals = hasInline ? store.inlineApprovals(for: msg) : []
        let anchored = sideChatsByAnchorId[msg.id] ?? []
        let isThinkingPlaceholder = !msg.isUser && !msg.isSystemError && !msg.isDistilled && !msg.isSystemContinuation
            && msg.status == "streaming" && msg.content.isEmpty && approvals.isEmpty
        let thinkingStyle = isThinkingPlaceholder ? store.inkStyle(for: msg.id) : 0
        let liveFileActivity: String? = nil
        let distilledTopic: String? = msg.isDistilled ? msg.distilledSessionId.flatMap { sideChatTopicById[$0] } : nil
        let restorePrompt: String? = msg.isSystemError ? (prevMessage?.isUser == true ? prevMessage?.parsedUserAttachments.prompt : nil) : nil
        let hasTimestamp = shouldShowTimestamp(at: idx)
        let dateHeaderText = hasTimestamp ? msg.displayDateHeader(isZh: isZh) : ""
        let isHighlighted = store.highlightedMessageId == msg.id
        #if os(iOS)
        let displayApprovals = approvals.isEmpty ? [] : approvals.filter { !($0.status == "pending" && pinnedApprovalIds.contains($0.id)) }
        let hasPinnedStandaloneReminder = (msg.metadata?["manualReminder"] != nil || msg.content.isEmpty || msg.content == "请确认提醒时间。")
            && displayApprovals.isEmpty
            && approvals.contains { $0.reminderDraft != nil && pinnedApprovalIds.contains($0.id) }
        let narrowStream = viewportWidth < 375
        let precededByAssistant = prevMessage.map { !$0.isUser && !$0.isSystemContinuation } ?? false
        let showHeaderTimestamp = precededByAssistant
            && !msg.isUser
            && !msg.isSystemContinuation
            && !msg.isSystemError
            && !msg.isDistilled
            && !hasTimestamp
        let rowTopGap: CGFloat = {
            guard let prev = prevMessage else { return 0 }
            if prev.isUser && !msg.isUser { return narrowStream ? 15 : 18 }
            if !prev.isUser && !msg.isUser { return narrowStream ? 24 : 30 }
            if !prev.isUser && msg.isUser { return narrowStream ? 24 : 30 }
            return narrowStream ? 16 : 22
        }()
        let rowApprovalLayers: [String: ApprovalLayer] = displayApprovals.isEmpty
            ? [:]
            : Dictionary(uniqueKeysWithValues: displayApprovals.map { ($0.id, store.approvalLayer(for: $0.id)) })
        let rowBusyApprovalIds: Set<String> = displayApprovals.isEmpty
            ? []
            : Set(displayApprovals.map(\.id).filter { store.busyApprovalIds.contains($0) })
        if !hasPinnedStandaloneReminder {
            MessageRowView(
                store: store,
                message: msg,
                serverURL: store.serverURL,
                inlineApprovals: displayApprovals,
                approvalLayers: rowApprovalLayers,
                busyApprovalIds: rowBusyApprovalIds,
                anchoredSideChats: anchored,
                accent: store.accent,
                isZh: isZh,
                isSending: store.isSendingMain,
                isHighlighted: isHighlighted,
                isThinkingPlaceholder: isThinkingPlaceholder,
                thinkingStyle: thinkingStyle,
                liveFileActivity: liveFileActivity,
                distilledTopic: distilledTopic,
                restorePrompt: restorePrompt,
                fontSize: CGFloat(moriFontSize),
                fontFamily: moriFontFamily,
                rowIndex: idx,
                hasTimestamp: hasTimestamp,
                dateHeaderText: dateHeaderText,
                onSelectApprovalLayer: { id, layer in store.setApprovalLayer(layer, for: id) },
                onApprove: { app in Task { await store.resolveApproval(app, approve: true, continueInChat: false) } },
                onApproveAndContinue: { app in Task { await store.resolveApproval(app, approve: true, continueInChat: true) } },
                onReject: { app in Task { await store.resolveApproval(app, approve: false, continueInChat: false) } },
                onResolveUnknown: { app, outcome in Task { await store.resolveUnknownApproval(app, outcome: outcome) } },
                onOpenSideChat: { sid in
                    if let iosRouter { iosRouter.openSideChat(id: sid, in: store) }
                    else { store.openSideChat(id: sid) }
                },
                onOpenSettings: {
                    if let iosRouter { iosRouter.openSettings(.models) }
                    else { store.openHub(section: .settings) }
                },
                onEdit: { editingMessage = msg },
                onRetry: {
                    let failedPrompt = store.failedSends[msg.id]?.prompt
                    Task {
                        if await store.retryMessage(msg, isSide: false), let failedPrompt {
                            clearDraftMatchingPrompt = failedPrompt
                            clearDraftNonce &+= 1
                        }
                    }
                },
                onBranch: {
                    let quote = String(msg.content.prefix(36)) + (msg.content.count > 36 ? "…" : "")
                    MoriIOSSideChatHelper.startDirect(anchorMessageId: msg.id, anchorQuote: quote, in: store, router: iosRouter)
                },
                onApproveSimilar: { app in
                    Task { await store.resolveApproval(app, approve: true, continueInChat: false, allowSimilar: true) }
                },
                onInspectTrace: { mid in traceInspectTarget = TraceInspectTarget(id: mid) },
                streamWidth: viewportWidth,
                showHeaderTimestamp: showHeaderTimestamp,
                rowTopGap: rowTopGap,
                isHeld: heldMessage?.id == msg.id,
                iosRouter: iosRouter,
                heldMessageBinding: $heldMessage,
                holdCallbacks: iosMessageActionCallbacks
            )
            .equatable()
            .id(msg.id)
        }
        #else
        let rowApprovalLayers: [String: ApprovalLayer] = approvals.isEmpty
            ? [:]
            : Dictionary(uniqueKeysWithValues: approvals.map { ($0.id, store.approvalLayer(for: $0.id)) })
        let rowBusyApprovalIds: Set<String> = approvals.isEmpty
            ? []
            : Set(approvals.map(\.id).filter { store.busyApprovalIds.contains($0) })
        MessageRowView(
            store: store,
            message: msg,
            serverURL: store.serverURL,
            inlineApprovals: approvals,
            approvalLayers: rowApprovalLayers,
            busyApprovalIds: rowBusyApprovalIds,
            anchoredSideChats: anchored,
            accent: store.accent,
            isZh: isZh,
            isSending: store.isSendingMain,
            isHighlighted: isHighlighted,
            isThinkingPlaceholder: isThinkingPlaceholder,
            thinkingStyle: thinkingStyle,
            liveFileActivity: liveFileActivity,
            distilledTopic: distilledTopic,
            restorePrompt: restorePrompt,
            fontSize: CGFloat(moriFontSize),
            fontFamily: moriFontFamily,
            rowIndex: idx,
            hasTimestamp: hasTimestamp,
            dateHeaderText: dateHeaderText,
            onSelectApprovalLayer: { id, layer in store.setApprovalLayer(layer, for: id) },
            onApprove: { app in Task { await store.resolveApproval(app, approve: true, continueInChat: false) } },
            onApproveAndContinue: { app in Task { await store.resolveApproval(app, approve: true, continueInChat: true) } },
            onReject: { app in Task { await store.resolveApproval(app, approve: false, continueInChat: false) } },
            onResolveUnknown: { app, outcome in Task { await store.resolveUnknownApproval(app, outcome: outcome) } },
            onOpenSideChat: { store.openSideChat(id: $0) },
            onOpenSettings: { store.openHub(section: .settings) },
            onEdit: { editingMessage = msg },
            onRetry: {
                let failedPrompt = store.failedSends[msg.id]?.prompt
                Task {
                    if await store.retryMessage(msg, isSide: false), let failedPrompt {
                        clearDraftMatchingPrompt = failedPrompt
                        clearDraftNonce &+= 1
                    }
                }
            },
            onBranch: {
                let quote = String(msg.content.prefix(36)) + (msg.content.count > 36 ? "…" : "")
                store.presentNewSideChat(anchorMessageId: msg.id, anchorQuote: quote)
            },
            onApproveSimilar: { app in
                Task { await store.resolveApproval(app, approve: true, continueInChat: false, allowSimilar: true) }
            },
            onInspectTrace: { mid in traceInspectTarget = TraceInspectTarget(id: mid) }
        )
        .equatable()
        .id(msg.id)
        #endif
    }

    private func olderMessagesButton(proxy: ScrollViewProxy) -> some View {
        Button {
            Task {
                guard let anchorId = await store.loadOlderMainMessages() else { return }
                scrollTracker.autoFollowBottom = false
                await Task.yield()
                var tx = Transaction()
                tx.disablesAnimations = true
                withTransaction(tx) { proxy.scrollTo(anchorId, anchor: .top) }
            }
        } label: {
            HStack(spacing: 6) {
                if store.isLoadingOlderMessages { ProgressView().controlSize(.small) }
                Text(isZh ? "加载更早消息" : "Load earlier messages").font(.caption)
            }
            .foregroundStyle(MoriStyle.secondary).padding(.horizontal, 14).frame(height: 30)
        }
        .buttonStyle(.plain).disabled(store.isLoadingOlderMessages).frame(maxWidth: .infinity).padding(.top, 4)
    }

    private func followBottomIfNeeded(proxy: ScrollViewProxy) {
        guard scrollTracker.autoFollowBottom && !scrollTracker.isUserScrolling else { return }
        #if os(iOS)
        // On iOS 18+, `.defaultScrollAnchor(.bottom, for: .sizeChanges)` tracks smooth line wraps
        // natively at 120Hz; only nudge gently if content jumped far enough to drift away from bottom.
        if #available(iOS 18.0, *) {
            guard scrollTracker.isAwayFromBottom else { return }
        }
        let reduce = still || appReduceMotion
        let minInterval: TimeInterval = 0.06
        #else
        let reduce = still
        let minInterval: TimeInterval = 0.05
        #endif
        let now = ProcessInfo.processInfo.systemUptime
        guard now - scrollTracker.lastFollowScrollAt >= minInterval else { return }
        scrollTracker.lastFollowScrollAt = now
        if reduce {
            var tx = Transaction(); tx.disablesAnimations = true
            withTransaction(tx) { proxy.scrollTo("bottom-anchor", anchor: .bottom) }
        } else {
            withAnimation(.easeOut(duration: 0.14)) { proxy.scrollTo("bottom-anchor", anchor: .bottom) }
        }
    }

    private func snapToBottom(proxy: ScrollViewProxy, animated: Bool) {
        guard !store.mainMessages.isEmpty else { return }
        if animated { withAnimation(.easeOut(duration: 0.22)) { proxy.scrollTo("bottom-anchor", anchor: .bottom) }; return }
        var tx = Transaction(); tx.disablesAnimations = true
        withTransaction(tx) { proxy.scrollTo("bottom-anchor", anchor: .bottom) }
        DispatchQueue.main.async { withTransaction(tx) { proxy.scrollTo("bottom-anchor", anchor: .bottom) }; scrollTracker.didInitialScroll = true }
    }

    private func unanchoredApprovalCard(_ app: ApprovalDTO) -> some View {
        let onContinue: (() -> Void)? = app.supportsContinueInChat ? { Task { await store.resolveApproval(app, approve: true, continueInChat: true) } } : nil
        let onResolveUnknown: ((String) -> Void)? = app.isUnknownSideEffect ? { outcome in Task { await store.resolveUnknownApproval(app, outcome: outcome) } } : nil
        return InlineApprovalCard(
            store: store, approval: app, layer: store.approvalLayer(for: app.id), accent: store.accent, isZh: isZh,
            isBusy: store.busyApprovalIds.contains(app.id),
            onSelectLayer: { store.setApprovalLayer($0, for: app.id) },
            onApprove: { Task { await store.resolveApproval(app, approve: true, continueInChat: false) } },
            onApproveAndContinue: onContinue,
            onReject: { Task { await store.resolveApproval(app, approve: false, continueInChat: false) } },
            onResolveUnknown: onResolveUnknown
        )
    }

    private func shouldShowTimestamp(at index: Int) -> Bool {
        guard showTimestamps else { return false }
        let msg = store.mainMessages[index]
        guard !msg.displayTime.isEmpty else { return false }
        if index == 0 { return true }
        let prev = store.mainMessages[index - 1]
        if let cur = LocalTimestampFormatter.parse(msg.createdAt), let pre = LocalTimestampFormatter.parse(prev.createdAt) {
            return !Calendar.current.isDate(cur, inSameDayAs: pre) || cur.timeIntervalSince(pre) >= 300
        }
        return prev.displayTime != msg.displayTime && msg.isUser
    }

    private var starterPrompts: [(icon: String, label: String, prompt: String)] {
        if isZh {
            return [
                ("cpu", "检查电脑卡顿或磁盘占用", "帮我看看我这台电脑现在是不是有进程在疯狂占 CPU 或写盘"),
                ("checklist", "整理今天的待办与提醒", "帮我整理一下今天要做的事和最近的提醒"),
                ("sparkles", "回顾你记住我的习惯", "你现在记住了我哪些偏好和习惯？有没有需要调整的？"),
                ("doc.text.magnifyingglass", "梳理最近项目进展", "帮我快速回顾一下最近关注的工作和项目进度"),
            ]
        }
        return [
            ("cpu", "Check Mac CPU & disk", "Check if anything on my Mac is heavily using CPU or writing to disk right now"),
            ("checklist", "Organize today's tasks", "Help me organize my tasks and upcoming reminders for today"),
            ("sparkles", "Review remembered preferences", "What habits and preferences do you currently remember about me?"),
            ("doc.text.magnifyingglass", "Recap recent projects", "Give me a quick recap of the projects I worked on recently"),
        ]
    }

    private var calmEmptyDialogue: some View {
        VStack(spacing: 16) {
            #if os(macOS)
            Spacer().frame(height: 112)
            Text(isZh ? "今天想聊点什么？" : "What’s on your mind?")
                .font(.system(size: 16)).foregroundStyle(MoriStyle.secondary)
            #else
            Spacer().frame(height: 92)
            MoriMark(mood: .idle, accent: store.accent.color, orbital: true)
                .frame(width: 96)
            Text(isZh ? "今天想聊点什么？" : "What’s on your mind?")
                .font(.system(size: 16)).foregroundStyle(MoriStyle.secondary)
            #endif

            if !hideStarterChips {
                VStack(spacing: 8) {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 196), spacing: 8)], spacing: 8) {
                        ForEach(starterPrompts, id: \.label) { item in
                            Button {
                                ChromaticHaptics.light()
                                Task { _ = await store.sendMainMessage(item.prompt) }
                            } label: {
                                HStack(spacing: 7) {
                                    Image(systemName: item.icon)
                                        .font(.system(size: 11.5, weight: .medium))
                                        .foregroundStyle(store.accent.textColor)
                                    Text(item.label)
                                        .font(.system(size: 12.5))
                                        .foregroundStyle(MoriStyle.secondary)
                                        .lineLimit(1)
                                    Spacer(minLength: 0)
                                }
                                .padding(.horizontal, 12)
                                .padding(.vertical, 9)
                                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                                .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(MoriStyle.line, lineWidth: 0.6))
                                .contentShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .frame(maxWidth: 460)

                    Button {
                        withAnimation(.easeOut(duration: 0.16)) { hideStarterChips = true }
                    } label: {
                        Text(isZh ? "隐藏快捷入口" : "Hide suggestions")
                            .font(.system(size: 11))
                            .foregroundStyle(MoriStyle.quiet)
                    }
                    .buttonStyle(.plain)
                    .padding(.top, 2)
                }
                .padding(.top, 4)
            }
        }
        .frame(maxWidth: .infinity)
    }

    private var reconnectingBanner: some View {
        HStack(spacing: 8) {
            ProgressView().controlSize(.mini)
            Text(isZh ? "正在重连本地 Alcor 服务…" : "Reconnecting to local Alcor backend…")
                .font(.system(size: 12))
                .foregroundStyle(MoriStyle.secondary)
            Spacer(minLength: 6)
            Button(isZh ? "立即重连" : "Reconnect") {
                Task { await store.bootstrapAndConnect() }
            }
            .buttonStyle(.plain)
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(store.accent.textColor)
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(MoriStyle.line, lineWidth: 0.6))
        .padding(.bottom, 8)
    }

    private func offlineBanner(detail: String) -> some View {
        HStack(spacing: 10) {
            Circle().fill(store.accent.color.opacity(0.6)).frame(width: 7, height: 7)
            VStack(alignment: .leading, spacing: 2) {
                Text(isZh ? "尚未连接到本地 Alcor 服务" : "Local Alcor backend offline").font(.system(size: 12.5, weight: .semibold)).foregroundStyle(MoriStyle.ink)
                Text("\(store.serverURL) · \(detail)").font(.system(size: 11, design: .monospaced)).foregroundStyle(MoriStyle.quiet).lineLimit(1)
            }
            Spacer(minLength: 8)
            Button { Task { await store.bootstrapAndConnect() } } label: {
                Text(isZh ? "重连" : "Retry").font(.system(size: 12.5, weight: .medium)).foregroundStyle(store.accent.textColor).frame(minHeight: 30)
            }
            .buttonStyle(.plain)
            Button {
                #if os(iOS)
                if let iosRouter { iosRouter.openSettings(.devices) }
                else { store.openHub(section: .settings) }
                #else
                store.openHub(section: .settings)
                #endif
            } label: {
                Text(isZh ? "配置地址" : "Server").font(.system(size: 12, weight: .medium)).foregroundStyle(MoriStyle.secondary).frame(minHeight: 30)
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 14).padding(.vertical, 11).frame(maxWidth: ChromaticPalette.desktopColumnMax)
        #if os(iOS)
        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 15, style: .continuous))
        #endif
    }

    #if os(iOS)
    private var iosMessageActionCallbacks: MoriIOSMessageActionCallbacks {
        MoriIOSMessageActionCallbacks(
            onCopy: { text in
                NativeClipboard.copy(text)
                store.showToast(isZh ? "已复制" : "Copied")
            },
            onQuote: { text in
                store.quotedText = text
                focusComposerNonce &+= 1
            },
            onBranch: { msg in
                let quote = String(msg.content.prefix(36)) + (msg.content.count > 36 ? "…" : "")
                MoriIOSSideChatHelper.startDirect(anchorMessageId: msg.id, anchorQuote: quote, in: store, router: iosRouter)
            },
            onEdit: { msg in
                editingMessage = msg
            },
            onRetry: { msg in
                if msg.isSystemError {
                    let failedPrompt = store.failedSends[msg.id]?.prompt
                    Task {
                        if await store.retryMessage(msg, isSide: false), let failedPrompt {
                            clearDraftMatchingPrompt = failedPrompt
                            clearDraftNonce &+= 1
                        }
                    }
                } else if msg.canRegenerate {
                    Task { await store.regenerateMessage(msg, isSide: false) }
                }
            },
            onOpenSettings: {
                if let iosRouter { iosRouter.openSettings(.models) }
                else { store.openHub(section: .settings) }
            }
        )
    }
    #endif
}

// MARK: - Isolated Scroll-to-Bottom Leaf Views (Zero Stream Invalidation Mid-Scroll)

#if os(iOS)
struct DialogueIOSScrollBottomOverlay: View {
    let tracker: DialogueScrollTracker
    let hasMessages: Bool
    let veilHeight: CGFloat
    let reduceMotion: Bool
    let onScrollToBottom: () -> Void

    var body: some View {
        let visible = tracker.showScrollToBottomButton && hasMessages
        ZStack(alignment: .bottom) {
            LinearGradient(
                colors: [MoriStyle.canvas.opacity(0), MoriStyle.canvas],
                startPoint: .top,
                endPoint: .bottom
            )
            .frame(height: veilHeight)
            .allowsHitTesting(false)

            Button {
                ChromaticHaptics.light()
                onScrollToBottom()
            } label: {
                Image(systemName: "arrow.down")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(MoriStyle.secondary)
                    .frame(width: 34, height: 34)
                    .background(MoriStyle.elevated, in: Circle())
                    .overlay(Circle().strokeBorder(MoriStyle.line, lineWidth: 0.65))
                    .shadow(color: Color.black.opacity(0.08), radius: 6, y: 2)
            }
            .buttonStyle(.plain)
            .padding(.bottom, 10)
            .opacity(visible ? 1 : 0)
            .scaleEffect(visible ? 1 : 0.85)
            .allowsHitTesting(visible)
            .accessibilityHidden(!visible)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: visible)
        }
    }
}
#else
private struct DialogueMacScrollBottomButton: View {
    let tracker: DialogueScrollTracker
    let hasMessages: Bool
    let reduceMotion: Bool
    let onScrollToBottom: () -> Void

    var body: some View {
        let visible = tracker.showScrollToBottomButton && hasMessages
        Group {
            if visible {
                Button {
                    ChromaticHaptics.light()
                    onScrollToBottom()
                } label: {
                    Image(systemName: "arrow.down")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(ChromaticPalette.fgSecondary)
                        .frame(width: 32, height: 32)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .transition(.opacity.combined(with: .scale(scale: 0.85)))
            }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: visible)
    }
}
#endif

// MARK: - Isolated Composer Dock (Owns Draft State so Keystrokes Never Invalidate Message Stream)

private struct DialogueComposerDock: View {
    @ObservedObject var store: CompanionStore
    let columnWidth: CGFloat
    let horizontalInset: CGFloat
    let focusComposerNonce: Int
    let dismissFocusNonce: Int
    let clearDraftNonce: Int
    let clearDraftMatchingPrompt: String?
    #if os(iOS)
    let iosRouter: MoriIOSRouter?
    let iosSheetHub: MoriIOSComposerSheetHub?
    #endif

    @Environment(\.accessibilityReduceMotion) private var still
    @AppStorage("mori.sendMode") private var sendMode: String = "enter"
    @State private var draftText: String = ""
    @State private var isDropTargeted = false
    @State private var isFileImporterPresented = false
    @FocusState private var composerFocused: Bool
    #if os(macOS)
    @State private var macComposerFocused = false
    @State private var localFocusNonce: Int = 0
    @State private var localDismissNonce: Int = 0
    #endif
    #if os(iOS)
    @State private var iosComposerFocused = false
    @State private var isPhotoPickerPresented = false
    @State private var selectedPhotoItem: PhotosPickerItem?
    #endif

    private var isZh: Bool { store.language == .zh }
    private var canSubmit: Bool {
        !draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !store.pendingMainAttachments.isEmpty
            || !store.pendingMainImages.isEmpty
    }
    private var pendingSteers: Int { store.mainSession.flatMap { store.pendingSteerCountBySession[$0.id] } ?? 0 }
    private var queuedFollowUps: [QueuedFollowUpItem] { store.mainSession.flatMap { store.queuedFollowUpsBySession[$0.id] } ?? [] }

    var body: some View {
        VStack(spacing: 8) {
            if store.isSendingMain && pendingSteers > 0 {
                HStack(spacing: 6) {
                    Circle().fill(store.accent.color).frame(width: 5, height: 5)
                    Text(isZh ? "已排队 \(pendingSteers) 条插话，当前步骤结束后立即切入" : "\(pendingSteers) steer queued for next step")
                        .font(.system(size: 11, weight: .medium)).foregroundStyle(ChromaticPalette.fgSecondary)
                }
                .padding(.vertical, 5)
            }

            if !queuedFollowUps.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(queuedFollowUps) { item in
                        HStack(spacing: 8) {
                            Image(systemName: "text.append").font(.system(size: 10.5, weight: .medium)).foregroundStyle(store.accent.textColor)
                            Text(isZh ? "排队接力" : "Follow-up")
                                .font(.system(size: 10.5, weight: .semibold)).foregroundStyle(store.accent.textColor)
                            Text(item.content).font(.system(size: 12)).foregroundStyle(MoriStyle.secondary).lineLimit(1)
                            Spacer(minLength: 4)
                            Button {
                                Task { await store.promoteFollowUpToSteer(id: item.id) }
                            } label: {
                                Image(systemName: "arrow.turn.down.right").font(.system(size: 10.5, weight: .medium)).foregroundStyle(store.accent.textColor)
                            }
                            .buttonStyle(.plain).help(isZh ? "改为立即插话" : "Send now as steer")
                            Button {
                                if let pulled = store.pullQueuedFollowUpForEdit(id: item.id) {
                                    draftText = draftText.isEmpty ? pulled : draftText + "\n" + pulled
                                    #if os(iOS)
                                    iosComposerFocused = true
                                    #else
                                    localFocusNonce &+= 1
                                    #endif
                                }
                            } label: {
                                Image(systemName: "arrow.uturn.backward").font(.system(size: 10.5, weight: .medium)).foregroundStyle(MoriStyle.quiet)
                            }
                            .buttonStyle(.plain).help(isZh ? "撤回编辑" : "Edit in composer")
                            Button {
                                store.removeQueuedFollowUp(id: item.id)
                            } label: {
                                Image(systemName: "xmark").font(.system(size: 10, weight: .semibold)).foregroundStyle(MoriStyle.quiet)
                            }
                            .buttonStyle(.plain).help(isZh ? "移出队列" : "Remove")
                        }
                        .padding(.horizontal, 12).padding(.vertical, 6)
                        .background(MoriStyle.surface, in: Capsule())
                        .overlay(Capsule().strokeBorder(MoriStyle.line, lineWidth: 0.7))
                    }
                }
                .frame(maxWidth: columnWidth).padding(.horizontal, horizontalInset)
            }

            if !store.pendingMainImages.isEmpty || !store.pendingMainAttachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(store.pendingMainImages) { img in
                            PendingImageChip(image: img, serverURL: store.serverURL, accent: store.accent) { store.removePendingImage(img.workspacePath) }
                        }
                        ForEach(store.pendingMainAttachments) { att in
                            HStack(spacing: 6) {
                                Image(systemName: "paperclip").font(.system(size: 10.5, weight: .medium)).foregroundStyle(store.accent.textColor)
                                Text(att.basename).font(.system(size: 11.5, weight: .medium)).foregroundStyle(MoriStyle.ink).lineLimit(1)
                                Text(att.formattedSize).font(.system(size: 10.5, design: .monospaced)).foregroundStyle(MoriStyle.quiet)
                                Button { store.removePendingAttachment(att.workspacePath) } label: {
                                    Image(systemName: "xmark").font(.system(size: 9.5, weight: .semibold)).foregroundStyle(MoriStyle.quiet)
                                }
                                .buttonStyle(.plain)
                            }
                            #if os(macOS)
                            .frame(height: 26)
                            #else
                            .padding(.horizontal, 10).frame(height: 28).background(MoriStyle.surface, in: Capsule())
                            #endif
                        }
                    }
                    .padding(.vertical, 2)
                }
                .scrollIndicators(.hidden)
                .frame(maxWidth: columnWidth).padding(.horizontal, horizontalInset)
            }

            composer
                .onDrop(of: [.fileURL, .image], isTargeted: $isDropTargeted) { providers in
                    for provider in providers {
                        if provider.canLoadObject(ofClass: URL.self) {
                            _ = provider.loadObject(ofClass: URL.self) { url, _ in guard let url else { return }; Task { @MainActor in await store.importFileURL(url) } }
                        } else if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                            provider.loadDataRepresentation(forTypeIdentifier: UTType.image.identifier) { data, _ in
                                guard let data else { return }
                                Task { @MainActor in await store.importImageData(data, filename: "dropped-\(Int(Date().timeIntervalSince1970)).png") }
                            }
                        }
                    }
                    return !providers.isEmpty
                }
                #if os(macOS)
                .padding(.horizontal, horizontalInset).padding(.top, 6).padding(.bottom, 18)
                #else
                .padding(.horizontal, 15).padding(.top, 8).padding(.bottom, 8)
                #endif
        }
        #if os(macOS)
        .padding(.top, 8).frame(maxWidth: .infinity)
        #else
        .frame(maxWidth: .infinity)
        .background(MoriStyle.canvas)
        #endif
        .onChange(of: store.pendingComposerRestore) { _, restored in
            if let restored, !restored.isEmpty {
                draftText = draftText.isEmpty ? restored : draftText + "\n" + restored
                store.pendingComposerRestore = nil
                #if os(iOS)
                iosComposerFocused = true
                #else
                localFocusNonce &+= 1
                #endif
            }
        }
        .onChange(of: focusComposerNonce) { _, _ in
            #if os(iOS)
            iosComposerFocused = true
            #else
            localFocusNonce &+= 1
            #endif
        }
        .onChange(of: dismissFocusNonce) { _, _ in
            #if os(iOS)
            iosComposerFocused = false
            #else
            localDismissNonce &+= 1
            #endif
            composerFocused = false
        }
        .onChange(of: clearDraftNonce) { _, _ in
            if let prompt = clearDraftMatchingPrompt, draftText == prompt {
                draftText = ""
            }
        }
        .fileImporter(isPresented: $isFileImporterPresented, allowedContentTypes: [.image, .plainText, .sourceCode, .json, .xml, .html, .data], allowsMultipleSelection: false) { result in
            if case .success(let urls) = result, let url = urls.first { Task { await store.importFileURL(url, forSideChat: false) } }
        }
        #if os(iOS)
        .photosPicker(isPresented: $isPhotoPickerPresented, selection: $selectedPhotoItem, matching: .images)
        .onChange(of: selectedPhotoItem) { _, item in
            guard let item else { return }
            selectedPhotoItem = nil
            Task { if let data = try? await item.loadTransferable(type: Data.self) { await store.importImageData(data, filename: "photo-\(Int(Date().timeIntervalSince1970)).jpg", forSideChat: false) } }
        }
        #endif
    }

    #if os(macOS)
    private var attachmentMenu: some View {
        MoriAddMenu(store: store) { isFileImporterPresented = true }
    }

    @ViewBuilder private var sendControls: some View {
        if store.isSendingMain {
            if canSubmit {
                Button { queueMainFollowUp() } label: {
                    Image(systemName: "text.append").font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(ChromaticPalette.fgSecondary)
                        .frame(width: 30, height: 30)
                        .background(MoriStyle.bubble, in: Circle())
                }
                .buttonStyle(.plain).help(isZh ? "加入排队：等本轮结束后接力 (⌥↩)" : "Queue follow-up after this turn (⌥↩)")

                Button { submitMainMessage() } label: {
                    Image(systemName: "arrow.turn.down.right").font(.system(size: 11.5, weight: .bold)).foregroundStyle(ChromaticPalette.fgOnAccent)
                        .frame(width: 32, height: 32).background(Circle().fill(store.accent.color))
                }
                .buttonStyle(.plain).help(isZh ? "立即插话转向 (↩)" : "Steer mid-turn (↩)")
            }
            Button { Task { await store.abortMainStream() } } label: {
                Image(systemName: "stop.fill").font(.system(size: 10, weight: .bold))
                    .foregroundStyle(canSubmit ? ChromaticPalette.fgSecondary : ChromaticPalette.fgOnAccent)
                    .frame(width: 32, height: 32).background(Circle().fill(canSubmit ? ChromaticPalette.bgWell : store.accent.color))
            }
            .buttonStyle(.plain).help(isZh ? "停止当前回复" : "Stop generation")
        } else {
            Button { submitMainMessage() } label: {
                Image(systemName: "arrow.up").font(.system(size: 15, weight: .medium))
                    .foregroundStyle(canSubmit ? MoriStyle.canvas : MoriStyle.quiet)
                    .frame(width: 32, height: 32).background(canSubmit ? store.accent.color : MoriStyle.bubble, in: Circle())
            }
            .buttonStyle(.plain).disabled(!canSubmit)
        }
    }
    #endif

    private var composer: some View {
        #if os(macOS)
        let active = macComposerFocused || isDropTargeted
        return VStack(spacing: 8) {
            if let quote = store.quotedText {
                HStack(spacing: 8) {
                    Image(systemName: "quote.opening").foregroundStyle(store.accent.color)
                    Text(quote).font(.system(size: 12.5)).foregroundStyle(MoriStyle.secondary).lineLimit(2).help(quote)
                    Spacer(minLength: 0)
                    MoriIconButton(symbol: "xmark", label: isZh ? "移除引用" : "Remove quote") { store.quotedText = nil }
                }.padding(.leading, 7)
            }
            let prompt = store.isSendingMain
                ? (isZh ? "继续补充或纠偏…" : "Steer or add a thought…")
                : (isZh ? "和 Alcor 说点什么…（支持 ⌘V 粘贴截图/文件）" : "Message Alcor… (⌘V pastes screenshots/files)")
            MoriMacComposerTextView(
                text: $draftText,
                placeholder: prompt,
                fontSize: MoriStyle.messageSize,
                minHeight: 24,
                maxHeight: 200,
                sendMode: sendMode,
                isSending: store.isSendingMain,
                focusNonce: localFocusNonce,
                dismissFocusNonce: localDismissNonce,
                onFocusChange: { macComposerFocused = $0 },
                onSubmit: submitMainMessage,
                onQueueFollowUp: { if store.isSendingMain && canSubmit { queueMainFollowUp() } },
                onPasteImage: { Task { _ = await store.pasteClipboardImage(forSideChat: false) } },
                onPasteFileURLs: { urls in
                    Task {
                        for url in urls {
                            await store.importFileURL(url, forSideChat: false)
                        }
                    }
                }
            )
            .padding(.horizontal, 4)
            HStack(spacing: 10) {
                attachmentMenu
                if store.isSendingMain {
                    Text(isZh ? "输入即纠偏 · ⌥↩ 排队 · Esc 停止" : "Type to steer · ⌥↩ queue · Esc stop")
                        .font(.system(size: 11))
                        .foregroundStyle(MoriStyle.quiet)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
                MoriModelControls(store: store, sessionID: store.mainSession?.id ?? "")
                sendControls
            }
        }
        .padding(.horizontal, 11).padding(.top, 12).padding(.bottom, 10)
        .frame(maxWidth: columnWidth, minHeight: 89)
        .moriComposer(active: active, radius: MoriStyle.composerRadius)
        .animation(still ? nil : .easeOut(duration: 0.24), value: active)
        .onChange(of: store.quotedText) { if store.quotedText != nil { localFocusNonce &+= 1 } }
        #else
        MoriIOSComposer(
            store: store,
            router: iosRouter,
            sessionID: store.mainSession?.id ?? "",
            isSideChat: false,
            isSending: store.isSendingMain,
            hasPendingAttachments: !store.pendingMainAttachments.isEmpty || !store.pendingMainImages.isEmpty,
            draftText: $draftText,
            quotedText: $store.quotedText,
            isFocused: $iosComposerFocused,
            isDropTargeted: isDropTargeted,
            onSubmit: submitMainMessage,
            onQueueFollowUp: queueMainFollowUp,
            onAbort: { Task { await store.abortMainStream() } },
            onOpenAttachSheet: {
                openIOSAttachMenu()
            },
            onOpenModelPicker: {
                iosSheetHub?.activeSessionID = store.mainSession?.id
                iosRouter?.presentSheet(.modelPicker)
            },
            onOpenDepthPicker: {
                iosSheetHub?.activeSessionID = store.mainSession?.id
                iosRouter?.presentSheet(.depthPicker)
            }
        )
        .frame(maxWidth: columnWidth)
        #endif
    }

    #if os(iOS)
    private func openIOSAttachMenu() {
        if let iosSheetHub {
            iosSheetHub.presentAttachMenu(
                isSideChat: false,
                onWorkspaceFiles: {
                    iosSheetHub.attachFileQuoteHandler = nil
                    if let iosRouter { iosRouter.presentSheet(.attachFile) }
                    else { isFileImporterPresented = true }
                },
                onLocalFile: {
                    isFileImporterPresented = true
                },
                onPhotoLibrary: {
                    isPhotoPickerPresented = true
                },
                onNewSideChat: {
                    MoriIOSSideChatHelper.startDirect(in: store, router: iosRouter)
                }
            )
        } else {
            isFileImporterPresented = true
        }
    }
    #endif

    private func queueMainFollowUp() {
        let content = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !content.isEmpty else { return }
        let quote = store.quotedText
        let payload = quote.map { "> " + $0.replacingOccurrences(of: "\n", with: "\n> ") + "\n\n" + content } ?? content
        store.quotedText = nil
        draftText = ""; ChromaticHaptics.light()
        store.enqueueFollowUp(payload)
    }

    private func submitMainMessage() {
        let content = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !content.isEmpty || !store.pendingMainAttachments.isEmpty || !store.pendingMainImages.isEmpty else { return }
        let quote = store.quotedText
        let payload = quote.map { "> " + $0.replacingOccurrences(of: "\n", with: "\n> ") + "\n\n" + content } ?? content
        store.quotedText = nil
        draftText = ""; ChromaticHaptics.light()
        Task {
            let ok = await store.sendMainMessage(payload)
            if !ok && store.quotedText == nil { store.quotedText = quote }
            if !ok && draftText.isEmpty && !content.isEmpty { draftText = content }
        }
    }
}

// MARK: - Message Row

private struct MessageRowView: View, Equatable {
    let store: CompanionStore
    let message: MessageDTO
    let serverURL: String
    let inlineApprovals: [ApprovalDTO]
    let approvalLayers: [String: ApprovalLayer]
    let busyApprovalIds: Set<String>
    let anchoredSideChats: [SideChatDTO]
    let accent: ChromaticAccent
    let isZh: Bool
    let isSending: Bool
    let isHighlighted: Bool
    let isThinkingPlaceholder: Bool
    let thinkingStyle: Int
    let liveFileActivity: String?
    let distilledTopic: String?
    let restorePrompt: String?
    let fontSize: CGFloat
    let fontFamily: String
    let rowIndex: Int
    let hasTimestamp: Bool
    let dateHeaderText: String
    let onSelectApprovalLayer: (String, ApprovalLayer) -> Void
    let onApprove: (ApprovalDTO) -> Void
    let onApproveAndContinue: (ApprovalDTO) -> Void
    let onReject: (ApprovalDTO) -> Void
    let onResolveUnknown: (ApprovalDTO, String) -> Void
    let onOpenSideChat: (String) -> Void
    let onOpenSettings: () -> Void
    let onEdit: () -> Void
    let onRetry: () -> Void
    let onBranch: () -> Void
    let onApproveSimilar: (ApprovalDTO) -> Void
    let onInspectTrace: (String) -> Void
    #if os(iOS)
    let streamWidth: CGFloat
    let showHeaderTimestamp: Bool
    let rowTopGap: CGFloat
    let isHeld: Bool
    let iosRouter: MoriIOSRouter?
    let heldMessageBinding: Binding<MoriIOSHeldMessage?>
    let holdCallbacks: MoriIOSMessageActionCallbacks
    #endif

    @FocusState private var rowFocus: Bool
    @State private var isHovered = false
    @State private var isContinuationExpanded = false
    @State private var didCopy = false
    @State private var copyResetTask: Task<Void, Never>?

    static func == (lhs: MessageRowView, rhs: MessageRowView) -> Bool {
        #if os(iOS)
        guard lhs.streamWidth == rhs.streamWidth,
              lhs.showHeaderTimestamp == rhs.showHeaderTimestamp,
              lhs.rowTopGap == rhs.rowTopGap,
              lhs.isHeld == rhs.isHeld else {
            return false
        }
        #endif
        return lhs.message == rhs.message
            && lhs.serverURL == rhs.serverURL
            && lhs.inlineApprovals == rhs.inlineApprovals
            && lhs.approvalLayers == rhs.approvalLayers
            && lhs.busyApprovalIds == rhs.busyApprovalIds
            && lhs.anchoredSideChats == rhs.anchoredSideChats
            && lhs.accent == rhs.accent
            && lhs.isZh == rhs.isZh
            && lhs.isSending == rhs.isSending
            && lhs.isHighlighted == rhs.isHighlighted
            && lhs.isThinkingPlaceholder == rhs.isThinkingPlaceholder
            && lhs.thinkingStyle == rhs.thinkingStyle
            && lhs.liveFileActivity == rhs.liveFileActivity
            && lhs.distilledTopic == rhs.distilledTopic
            && lhs.restorePrompt == rhs.restorePrompt
            && lhs.fontSize == rhs.fontSize
            && lhs.fontFamily == rhs.fontFamily
            && lhs.rowIndex == rhs.rowIndex
            && lhs.hasTimestamp == rhs.hasTimestamp
            && lhs.dateHeaderText == rhs.dateHeaderText
    }

    private var isPureSystemError: Bool { message.isSystemError && message.partialAssistantContent.isEmpty }
    private var copyableText: String {
        if message.isUser {
            let p = message.parsedUserAttachments.prompt.trimmingCharacters(in: .whitespacesAndNewlines)
            return p.isEmpty ? message.content.trimmingCharacters(in: .whitespacesAndNewlines) : p
        }
        if message.isSystemError { return message.partialAssistantContent.isEmpty ? message.systemErrorDetail : message.partialAssistantContent }
        return message.content.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func triggerCopy() {
        guard !copyableText.isEmpty else { return }
        ChromaticHaptics.light(); NativeClipboard.copy(copyableText)
        copyResetTask?.cancel()
        withAnimation(.easeOut(duration: 0.16)) { didCopy = true }
        copyResetTask = Task {
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            guard !Task.isCancelled else { return }
            await MainActor.run { withAnimation(.easeOut(duration: 0.2)) { didCopy = false } }
        }
    }

    #if os(macOS)
    private let toolGap: CGFloat = 2
    private let actionStyle = MoriRowStyle()
    #else
    private let toolGap: CGFloat = 6
    private let actionStyle = PlainButtonStyle()
    #endif

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if hasTimestamp {
                #if os(iOS)
                Text(dateHeaderText)
                    .font(.system(size: 12)).monospacedDigit()
                    .foregroundStyle(MoriStyle.quiet)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.top, rowIndex == 0 ? 0 : 4)
                    .padding(.bottom, streamWidth < 375 ? 2 : 5)
                #else
                Text(dateHeaderText).font(.system(size: 11)).foregroundStyle(ChromaticPalette.fgMuted)
                    .frame(maxWidth: .infinity, alignment: .center).padding(.top, rowIndex == 0 ? 2 : 8)
                #endif
            }

            VStack(alignment: (message.isUser && !message.isSystemContinuation) ? .trailing : .leading, spacing: toolGap) {
                if message.isSystemContinuation {
                    continuationBlock
                } else if message.isUser {
                    userBubble
                } else if message.isSystemError {
                    errorBlock
                } else if message.isDistilled {
                    distilledBlock
                } else {
                    assistantBlock
                }

                #if os(macOS)
                if !isPureSystemError && !message.isSystemContinuation && message.status != "streaming" && message.metadata?["manualReminder"] == nil {
                    actionBar
                } else {
                    Color.clear.frame(height: 22).accessibilityHidden(true)
                }
                #endif
            }
            .contentShape(Rectangle())
            #if os(macOS)
            .focusable().focused($rowFocus).focusEffectDisabled()
            .onHover { hovering in withAnimation(.easeOut(duration: 0.14)) { isHovered = hovering } }
            .contextMenu {
                if isPureSystemError {
                    Button(action: onRetry) { Label(isZh ? "重试" : "Retry", systemImage: "arrow.clockwise") }
                    Button { NativeClipboard.copy(message.systemErrorDetail) } label: { Label(isZh ? "复制报错详情" : "Copy Error Details", systemImage: "doc.on.doc") }
                    Button { onOpenSettings() } label: { Label(isZh ? "打开设置" : "Open Settings", systemImage: "gearshape") }
                } else {
                    if !copyableText.isEmpty { Button { triggerCopy() } label: { Label(isZh ? "复制内容" : "Copy", systemImage: "doc.on.doc") } }
                    if message.isUser && !message.isSystemContinuation {
                        Button(action: onEdit) { Label(isZh ? "编辑重发" : "Edit and resend", systemImage: "pencil") }
                    } else if message.canRegenerate {
                        Button { Task { await store.regenerateMessage(message, isSide: false) } } label: {
                            Label(isZh ? "重新生成" : "Regenerate", systemImage: "arrow.clockwise")
                        }
                    }
                    Button { onBranch() } label: { Label(isZh ? "拉起旁聊" : "Branch to Side Chat", systemImage: "arrow.triangle.branch") }
                }
            }
            #endif
        }
        #if os(iOS)
        .padding(.top, rowTopGap)
        #endif
        .background {
            if isHighlighted {
                RoundedRectangle(cornerRadius: 16).fill(accent.color.opacity(0.10)).padding(-6)
            }
        }
    }

    private var continuationBlock: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { withAnimation(.spring(response: 0.24, dampingFraction: 0.84)) { isContinuationExpanded.toggle() } } label: {
                HStack(spacing: 7) {
                    let st = message.systemContinuationStatus
                    let icon = st == "failed" ? "exclamationmark.triangle" : (st == "unknown" ? "questionmark.circle" : "checkmark.shield")
                    let tool = message.systemContinuationToolName ?? (isZh ? "受控操作" : "action")
                    let label = st == "failed" ? (isZh ? "已批准 \(tool)，执行失败" : "Approved \(tool), failed")
                        : (st == "unknown" ? (isZh ? "已批准 \(tool)，结果未知待核实" : "Approved \(tool), outcome unknown")
                        : (isZh ? "已批准 \(tool) 并回传结果" : "Approved \(tool)"))
                    Image(systemName: icon).font(.system(size: 11, weight: .semibold)).foregroundStyle(st == "failed" ? ChromaticPalette.diffDelFg : accent.color)
                    Text(label).font(.system(size: 11.5, weight: .medium)).foregroundStyle(ChromaticPalette.fgSecondary)
                    Image(systemName: isContinuationExpanded ? "chevron.up" : "chevron.down").font(.system(size: 9.5, weight: .semibold)).foregroundStyle(ChromaticPalette.fgMuted)
                }
                .padding(.vertical, 4)
            }
            .buttonStyle(.plain)
            if isContinuationExpanded {
                Text(String(message.content.prefix(1200))).font(.system(size: 11, design: .monospaced)).foregroundStyle(MoriStyle.secondary)
                    .textSelection(.enabled).padding(10).frame(maxWidth: ChromaticPalette.desktopColumnMax, alignment: .leading)
                    #if os(iOS)
                    .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    #endif
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    #if os(macOS)
    private let bubbleText = MoriStyle.ink
    private let bubbleFont = MoriStyle.messageSize
    #else
    private var bubbleText: Color { isHeld ? accent.textColor : MoriStyle.ink }
    private var bubbleFont: CGFloat {
        let base = streamWidth < 375 ? max(12.5, fontSize - 1) : fontSize
        return max(12.5, base - 0.5)
    }
    #endif

    private var userBubble: some View {
        let parsed = message.parsedUserAttachments, imgs = message.attachedImages
        return VStack(alignment: .trailing, spacing: 5) {
            if message.isSteered {
                HStack(spacing: 4) {
                    Image(systemName: "arrow.turn.down.right").font(.system(size: 9.5, weight: .semibold))
                    Text(isZh ? "已插话转向" : "Steered").font(.system(size: 10.5, weight: .medium))
                }
                .foregroundStyle(accent.textColor).padding(.horizontal, 4)
            }
            VStack(alignment: .trailing, spacing: 8) {
                if !imgs.isEmpty { MessageImageStrip(images: imgs, serverURL: serverURL, accent: accent, compact: false) }
                if !parsed.attachments.isEmpty {
                    HStack(spacing: 6) {
                        ForEach(parsed.attachments) { att in
                            HStack(spacing: 4) { Image(systemName: "doc.text").font(.system(size: 10.5)); Text(att.name).font(.system(size: 11.5, weight: .medium)).lineLimit(1) }
                                .foregroundStyle(MoriStyle.secondary)
                        }
                    }
                }
                if !parsed.prompt.isEmpty {
                    #if os(macOS)
                    Text(parsed.prompt).font(.system(size: bubbleFont)).lineSpacing(3.5).foregroundStyle(bubbleText).textSelection(.enabled)
                    #else
                    Text(parsed.prompt)
                        .font(MoriStyle.readingFont(size: bubbleFont, family: fontFamily))
                        .lineSpacing(5.5)
                        .foregroundStyle(bubbleText)
                        .fixedSize(horizontal: false, vertical: true)
                    #endif
                }
            }
            #if os(macOS)
            .padding(.horizontal, 15).padding(.vertical, 10)
            .background(MoriStyle.bubble, in: UnevenRoundedRectangle(topLeadingRadius: MoriStyle.bubbleRadius, bottomLeadingRadius: MoriStyle.bubbleRadius, bottomTrailingRadius: 6, topTrailingRadius: MoriStyle.bubbleRadius))
            #else
            .padding(.horizontal, streamWidth < 337 ? 12 : 15).padding(.vertical, 9)
            .background {
                let shape = UnevenRoundedRectangle(
                    topLeadingRadius: 19,
                    bottomLeadingRadius: 19,
                    bottomTrailingRadius: 6,
                    topTrailingRadius: 19,
                    style: .continuous
                )
                if isHeld {
                    shape.fill(MoriStyle.canvas).overlay(shape.fill(accent.color.opacity(0.10)))
                } else {
                    shape.fill(MoriStyle.bubble)
                }
            }
            .moriIOSMessageHold(
                message: message,
                copyableText: copyableText,
                isUser: true,
                canEdit: !message.isSystemContinuation,
                canRetry: false,
                isZh: isZh,
                isBusy: isSending,
                heldMessage: heldMessageBinding,
                callbacks: holdCallbacks
            )
            #endif
        }
        #if os(macOS)
        .frame(maxWidth: 460, alignment: .trailing).frame(maxWidth: .infinity, alignment: .trailing)
        #else
        .frame(maxWidth: streamWidth < 375 ? .infinity : max(220, (streamWidth - 40) * 0.93), alignment: .trailing)
        .frame(maxWidth: .infinity, alignment: .trailing)
        #endif
    }

    private var errorBlock: some View {
        VStack(alignment: .leading, spacing: 10) {
            if !message.partialAssistantContent.isEmpty {
                let md = RichMarkdownContentView(
                    content: message.partialAssistantContent,
                    accent: accent,
                    isZh: isZh,
                    isStreaming: false,
                    compact: false,
                    fontSize: fontSize,
                    fontFamily: fontFamily
                )
                    .equatable()
                    .frame(maxWidth: MoriStyle.readingWidth, alignment: .leading)
                #if os(macOS)
                md.textSelection(.enabled)
                #else
                md.moriIOSMessageHold(
                    message: message,
                    copyableText: copyableText,
                    isUser: false,
                    canEdit: false,
                    canRetry: true,
                    isPureSystemError: false,
                    isZh: isZh,
                    isBusy: isSending,
                    heldMessage: heldMessageBinding,
                    callbacks: holdCallbacks
                )
                #endif
            }
            SystemErrorNoticeView(
                code: message.systemErrorCode, detail: message.systemErrorDetail, providerModel: message.errorProviderModel,
                timestamp: message.displayTime, isZh: isZh, compact: false, accent: accent,
                onOpenSettings: onOpenSettings,
                onRetry: isSending ? nil : onRetry,
                onRestoreToComposer: restorePrompt.map { prompt in { store.pendingComposerRestore = prompt } },
                onInspectTrace: { onInspectTrace(message.id) },
                onAskAlcorDiagnose: isSending ? nil : {
                    let diagPrompt = isZh
                        ? "请帮我自检一下刚才那条回复（ID: \(message.id)）为什么卡住或失败了，用通俗的话说明原因和怎么解决。"
                        : "Please inspect why the previous reply (ID: \(message.id)) failed or stalled, and explain in plain language."
                    Task { _ = await store.sendMainMessage(diagPrompt) }
                }
            )
            #if os(iOS)
            .moriIOSMessageHold(
                message: message,
                copyableText: copyableText,
                isUser: false,
                canEdit: false,
                canRetry: true,
                isPureSystemError: isPureSystemError,
                isZh: isZh,
                isBusy: isSending,
                heldMessage: heldMessageBinding,
                callbacks: holdCallbacks
            )
            #endif
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var distilledBlock: some View {
        #if os(macOS)
        VStack(alignment: .leading, spacing: 6) {
            if let id = message.distilledSessionId {
                Button { onOpenSideChat(id) } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "quote.opening").foregroundStyle(accent.color)
                        Text([isZh ? "来自旁聊" : "From side chat", distilledTopic].compactMap { $0 }.joined(separator: " · ")).lineLimit(1)
                    }.font(.system(size: 11.5))
                }.buttonStyle(.plain)
            }
            Text(message.content).font(.system(size: 13.5)).lineSpacing(5).textSelection(.enabled)
        }.foregroundStyle(MoriStyle.secondary)
        #else
        VStack(alignment: .leading, spacing: 4) {
            if let id = message.distilledSessionId {
                let title = [isZh ? "来自旁聊" : "From side chat", distilledTopic].compactMap { $0 }.joined(separator: " · ")
                Button {
                    ChromaticHaptics.soft()
                    onOpenSideChat(id)
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "quote.opening")
                            .font(.system(size: 11.5, weight: .semibold))
                            .foregroundStyle(accent.color)
                        Text(title)
                            .font(.system(size: 12))
                            .foregroundStyle(MoriStyle.secondary)
                            .lineLimit(1)
                        Image(systemName: "chevron.right")
                            .font(.system(size: 10.5, weight: .medium))
                            .foregroundStyle(MoriStyle.quiet)
                    }
                    .frame(minHeight: 32)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            Text(message.content)
                .font(MoriStyle.readingFont(size: streamWidth < 375 ? 13 : max(12, fontSize - 2), family: fontFamily))
                .lineSpacing(5.5)
                .foregroundStyle(isHeld ? accent.textColor : MoriStyle.secondary)
                .padding(isHeld ? 6 : 0)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(isHeld ? accent.color.opacity(0.10) : Color.clear)
                )
                .moriIOSMessageHold(
                    message: message,
                    copyableText: copyableText,
                    isUser: false,
                    canEdit: false,
                    canRetry: false,
                    isZh: isZh,
                    isBusy: isSending,
                    heldMessage: heldMessageBinding,
                    callbacks: holdCallbacks
                )
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        #endif
    }

    private var digestTitle: String {
        switch message.workerDigestStatus {
        case "completed": return isZh ? "后台事务完成汇报" : "Background task completed"
        case "unknown": return isZh ? "后台事务需核实外部结果" : "Verify external outcome"
        case "paused", "failed": return isZh ? "后台事务已暂停" : "Background task paused"
        default: return isZh ? "后台事务进度" : "Background task update"
        }
    }

    private var isStandaloneReminder: Bool {
        (message.metadata?["manualReminder"] != nil || message.content.isEmpty || message.content == "请确认提醒时间。")
            && inlineApprovals.contains { $0.reminderDraft != nil }
    }

    private var assistantBlock: some View {
        VStack(alignment: .leading, spacing: 11) {
            #if os(macOS)
            StreamingAssistantLiveSection(
                store: store,
                message: message,
                hasInlineApprovals: !inlineApprovals.isEmpty,
                isStandaloneReminder: isStandaloneReminder,
                thinkingStyle: thinkingStyle,
                accent: accent,
                isZh: isZh,
                fontSize: fontSize,
                fontFamily: fontFamily,
                digestTitle: digestTitle,
                onInspectTrace: onInspectTrace
            )
            if message.isTruncated && message.status != "streaming" {
                HStack(spacing: 8) {
                    Label(isZh ? "内容因长度上限未完整生成" : "Reply truncated at length limit", systemImage: "text.badge.minus")
                        .font(.system(size: 11.5))
                        .foregroundStyle(MoriStyle.quiet)
                    if !isSending {
                        Button(isZh ? "继续生成" : "Continue") {
                            Task {
                                _ = await store.sendMainMessage(isZh ? "请接着刚才被截断的地方继续生成剩余内容。" : "Please continue from where the previous reply was truncated.")
                            }
                        }
                        .buttonStyle(.plain)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(accent.textColor)
                    }
                }
                .padding(.top, 2)
            }
            ForEach(message.resultPaths, id: \.self) { path in MoriFileResult(store: store, path: path, snippet: message.fileSnippet(path)) }
            if let id = message.workClarificationSessionId {
                WorkClarificationReply(store: store, sessionId: id, isZh: isZh)
            }
            if message.isWorkerDigest, let id = message.workerDigestArtifactId {
                Button { store.openArtifact(id: id) } label: {
                    Label(isZh ? "查看完整产物" : "View full artifact", systemImage: "doc.text")
                        .font(.system(size: 12.5)).foregroundStyle(MoriStyle.secondary).padding(.vertical, 7)
                }.buttonStyle(.plain)
            }
            #else
            StreamingIOSAssistantLiveSection(
                store: store,
                message: message,
                hasInlineApprovals: !inlineApprovals.isEmpty,
                isStandaloneReminder: isStandaloneReminder,
                thinkingStyle: thinkingStyle,
                accent: accent,
                isZh: isZh,
                isSending: isSending,
                fontSize: fontSize,
                fontFamily: fontFamily,
                rowIndex: rowIndex,
                showHeaderTimestamp: showHeaderTimestamp,
                isHeld: isHeld,
                copyableText: copyableText,
                digestTitle: digestTitle,
                iosRouter: iosRouter,
                heldMessageBinding: heldMessageBinding,
                holdCallbacks: holdCallbacks,
                onInspectTrace: onInspectTrace
            )
            if message.isTruncated && message.status != "streaming" {
                HStack(spacing: 8) {
                    Label(isZh ? "内容因长度上限未完整生成" : "Reply truncated at length limit", systemImage: "text.badge.minus")
                        .font(.system(size: 11.5))
                        .foregroundStyle(MoriStyle.quiet)
                    if !isSending {
                        Button(isZh ? "继续生成" : "Continue") {
                            Task {
                                _ = await store.sendMainMessage(isZh ? "请接着刚才被截断的地方继续生成剩余内容。" : "Please continue from where the previous reply was truncated.")
                            }
                        }
                        .buttonStyle(.plain)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(accent.textColor)
                    }
                }
                .padding(.top, 2)
            }
            ForEach(message.resultPaths, id: \.self) { path in
                let snippet = message.fileSnippet(path)
                MoriFileResult(
                    store: store,
                    path: path,
                    snippet: snippet,
                    onOpen: {
                        if let iosRouter { iosRouter.push(.file(path: path)) }
                        else { store.inspectorPath = path }
                    },
                    onQuote: {
                        let ref = (isZh ? "工作区文件：\(path)\n" : "Workspace file: \(path)\n") + (snippet ?? "")
                        if let iosRouter { iosRouter.quoteAndReturnToChat(ref, in: store) }
                        else { store.quotedText = ref }
                    },
                    onSideChat: {
                        let name = (path as NSString).lastPathComponent
                        let ref = (isZh ? "工作区文件：\(path)\n" : "Workspace file: \(path)\n") + (snippet ?? "")
                        if let iosRouter {
                            iosRouter.startSideChat(topic: name, initialDraft: ref, in: store)
                        } else {
                            store.presentNewSideChat(anchorMessageId: nil, anchorQuote: name)
                        }
                    }
                )
            }
            if let id = message.workClarificationSessionId {
                WorkClarificationReply(store: store, sessionId: id, isZh: isZh)
            }
            if message.isWorkerDigest, let id = message.workerDigestArtifactId {
                Button {
                    ChromaticHaptics.soft()
                    store.openArtifact(id: id)
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "doc.text")
                            .font(.system(size: 13, weight: .light))
                            .foregroundStyle(accent.textColor)
                        Text(isZh ? "查看完整产物" : "View full artifact")
                            .font(.system(size: 13, weight: .medium))
                            .foregroundStyle(MoriStyle.secondary)
                        Image(systemName: "chevron.right")
                            .font(.system(size: 10.5, weight: .medium))
                            .foregroundStyle(MoriStyle.quiet)
                    }
                    .frame(minHeight: 34)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            #endif
            if !inlineApprovals.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(inlineApprovals) { app in
                        let approveSimilarHandler: (() -> Void)? = app.isAcpPermission ? { onApproveSimilar(app) } : nil
                        InlineApprovalCard(
                            store: store, approval: app, layer: approvalLayers[app.id] ?? .summary, accent: accent, isZh: isZh, isBusy: busyApprovalIds.contains(app.id),
                            onSelectLayer: { onSelectApprovalLayer(app.id, $0) }, onApprove: { onApprove(app) },
                            onApproveAndContinue: app.supportsContinueInChat ? { onApproveAndContinue(app) } : nil,
                            onReject: { onReject(app) },
                            onResolveUnknown: app.isUnknownSideEffect ? { onResolveUnknown(app, $0) } : nil,
                            onApproveSimilar: approveSimilarHandler
                        )
                    }
                }
            }
            ForEach(anchoredSideChats) { sc in
                Button {
                    ChromaticHaptics.soft()
                    onOpenSideChat(sc.sessionId)
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "arrow.triangle.branch")
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(accent.color)
                        Text(sc.topic)
                            .font(.system(size: 12.5))
                            .foregroundStyle(MoriStyle.secondary)
                            .lineLimit(1)
                        #if os(iOS)
                        Image(systemName: "chevron.right")
                            .font(.system(size: 10, weight: .medium))
                            .foregroundStyle(MoriStyle.quiet)
                        #endif
                    }
                    #if os(iOS)
                    .frame(minHeight: 32)
                    #endif
                    .contentShape(Rectangle())
                }.buttonStyle(.plain)
            }
        }
    }

    #if os(macOS)
    private var actionBar: some View {
        let canEdit = message.isUser && !message.isSystemContinuation
        let canRegen = message.canRegenerate
        let show = isHovered || rowFocus || didCopy
        return HStack(spacing: 2) {
            if message.isUser { Spacer() }
            if !copyableText.isEmpty {
                Button { triggerCopy() } label: {
                    Image(systemName: didCopy ? "checkmark" : "doc.on.doc").font(.system(size: 12, weight: didCopy ? .semibold : .regular))
                        .foregroundStyle(didCopy ? accent.textColor : MoriStyle.quiet).frame(width: 24, height: 22)
                }
                .buttonStyle(actionStyle).help(isZh ? "复制内容" : "Copy").opacity(show ? 1 : 0)
            }
            if !copyableText.isEmpty {
                Button { store.quotedText = copyableText } label: {
                    Image(systemName: "quote.opening").font(.system(size: 12)).foregroundStyle(MoriStyle.quiet).frame(width: 24, height: 22)
                }.buttonStyle(actionStyle).help(isZh ? "引用" : "Quote").opacity(show ? 1 : 0)
            }
            Button { ChromaticHaptics.light(); onBranch() } label: {
                Image(systemName: "arrow.triangle.branch").font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
                    .frame(width: 24, height: 22).contentShape(Rectangle())
            }
            .buttonStyle(actionStyle).help(isZh ? "拉起旁聊" : "Side chat").opacity(show ? 1 : 0)
            if canEdit {
                Button { ChromaticHaptics.light(); onEdit() } label: {
                    Image(systemName: "pencil").font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
                        .frame(width: 24, height: 22).contentShape(Rectangle())
                }
                .buttonStyle(actionStyle).help(isZh ? "编辑重发" : "Edit and resend").disabled(isSending).opacity(show ? (isSending ? 0.4 : 1) : 0)
            } else if canRegen {
                Button { ChromaticHaptics.light(); Task { await store.regenerateMessage(message, isSide: false) } } label: {
                    Image(systemName: "arrow.clockwise").font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
                        .frame(width: 24, height: 22).contentShape(Rectangle())
                }
                .buttonStyle(actionStyle).help(isZh ? "重新生成" : "Regenerate").disabled(isSending).opacity(show ? (isSending ? 0.4 : 1) : 0)
            }
            if !message.isUser { Spacer() }
        }
        .frame(height: 22)
    }
    #endif
}

struct MessageEditSheet: View {
    let store: CompanionStore
    let message: MessageDTO
    let isSide: Bool
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var saving = false
    @State private var failure: String?
    private var isZh: Bool { store.language == .zh }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Button(isZh ? "取消" : "Cancel") { dismiss() }
                    .buttonStyle(.plain).foregroundStyle(MoriStyle.secondary).keyboardShortcut(.cancelAction)
                Spacer()
                Button {
                    saving = true
                    Task {
                        if await store.editAndResendMessage(message, newContent: text, isSide: isSide) { dismiss() }
                        else { failure = store.toastMessage }
                        saving = false
                    }
                } label: {
                    Text(isZh ? "编辑重发" : "Edit and resend")
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(MoriStyle.canvas)
                        .padding(.horizontal, 14).frame(height: 28)
                        .background(MoriStyle.ink, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                .opacity(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? 0.4 : 1)
            }
            Text(isZh ? "重发将替换这条消息及之后的对话。" : "Resending replaces this message and everything after it.")
                .font(.caption).foregroundStyle(.secondary)
            TextEditor(text: $text).padding(8)
                .scrollIndicators(.hidden)
                .scrollContentBackground(.hidden)
                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12))
            if let failure { Text(failure).font(.caption).foregroundStyle(ChromaticPalette.diffDelFg) }
        }
        .disabled(saving).padding(20).tint(store.accent.color)
        .background(MoriStyle.canvas.ignoresSafeArea())
        .onAppear { text = message.parsedUserAttachments.prompt }
        #if os(macOS)
        .frame(minWidth: 420, minHeight: 280)
        #else
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .presentationCornerRadius(28)
        #endif
    }
}

private struct WorkClarificationReply: View {
    @ObservedObject var store: CompanionStore
    let sessionId: String
    let isZh: Bool
    @State private var expanded = false
    @State private var answer = ""
    @State private var busy = false
    @State private var sent = false

    var body: some View {
        if sent || store.workSessions.contains(where: { $0.id == sessionId && $0.status != "paused" }) {
            Text(isZh ? "已处理" : "Resolved").font(.caption).foregroundStyle(.secondary)
        } else {
            VStack(alignment: .leading, spacing: 8) {
                Button(isZh ? "回复此任务" : "Reply to task") { expanded.toggle() }
                    .buttonStyle(.plain).foregroundStyle(store.accent.textColor)
                if expanded {
                    HStack(spacing: 8) {
                        TextField(isZh ? "输入答复…" : "Reply…", text: $answer, axis: .vertical)
                            .textFieldStyle(.plain)
                            .font(.system(size: 13))
                            .padding(.horizontal, 11).padding(.vertical, 7)
                            .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        Button {
                            busy = true
                            Task {
                                sent = await store.replyToWorkClarification(workSessionId: sessionId, answer: answer)
                                busy = false
                            }
                        } label: {
                            Text(isZh ? "发送" : "Send")
                                .font(.system(size: 12.5, weight: .medium))
                                .foregroundStyle(MoriStyle.canvas)
                                .padding(.horizontal, 13).frame(height: 28)
                                .background(MoriStyle.ink, in: Capsule())
                        }
                        .buttonStyle(.plain)
                        .disabled(answer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        .opacity(answer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? 0.4 : 1)
                    }
                }
            }.font(.callout).disabled(busy)
        }
    }
}

// MARK: - Isolated Streaming Assistant Cells (Fine-Grained @Observable Subscription)

#if os(macOS)
private struct StreamingAssistantLiveSection: View {
    let store: CompanionStore
    let message: MessageDTO
    let hasInlineApprovals: Bool
    let isStandaloneReminder: Bool
    let thinkingStyle: Int
    let accent: ChromaticAccent
    let isZh: Bool
    let fontSize: CGFloat
    let fontFamily: String
    let digestTitle: String
    let onInspectTrace: (String) -> Void

    var body: some View {
        let streaming = message.status == "streaming"
        let liveContent = streaming ? store.streamingTurn.effectiveContent(for: message) : message.content
        let liveActivities = streaming ? store.streamingTurn.liveActivitiesByMessage[message.id] : nil
        let isThinkingNow = streaming && liveContent.isEmpty && !hasInlineApprovals
        let fileActivity = isThinkingNow ? MoriReplyHeader.fileActivity(from: liveActivities, isZh: isZh) : nil

        if !isStandaloneReminder {
            MoriReplyHeaderContent(
                isThinkingPlaceholder: isThinkingNow,
                thinkingStyle: isThinkingNow ? (thinkingStyle == 0 ? store.inkStyle(for: message.id) : thinkingStyle) : 0,
                accent: accent.color,
                fileActivity: fileActivity,
                compact: false,
                tilt: 10,
                messageId: message.id
            )
            .equatable()
            .padding(.bottom, -3)
        }
        if !isStandaloneReminder {
            MessageExecutionStrip(
                store: store,
                message: message,
                accent: accent,
                isZh: isZh,
                onInspectTrace: onInspectTrace
            )
        }
        if message.workClarificationQuestion != nil {
            HStack(spacing: 6) {
                Image(systemName: "questionmark.circle.fill").font(.system(size: 11, weight: .semibold))
                Text(isZh ? "后台任务等待你确认" : "Background task awaiting reply").font(.system(size: 11, weight: .semibold))
            }
            .foregroundStyle(MoriStyle.secondary).padding(.vertical, 4)
        } else if message.isWorkerDigest {
            HStack(spacing: 5) {
                Image(systemName: message.workerDigestStatus == "completed" ? "checkmark.seal" : "exclamationmark.circle").font(.system(size: 10.5, weight: .semibold))
                Text(digestTitle).font(.system(size: 11, weight: .medium))
            }
            .foregroundStyle(MoriStyle.quiet)
        }
        if !liveContent.isEmpty && message.metadata?["manualReminder"] == nil && !isStandaloneReminder {
            let md = RichMarkdownContentView(
                content: liveContent,
                accent: accent,
                isZh: isZh,
                isStreaming: streaming,
                compact: false,
                fontSize: fontSize,
                fontFamily: fontFamily,
                cardContext: inlineCardContext(for: message, store: store)
            )
                .equatable()
                .frame(maxWidth: .infinity, alignment: .leading)
            if streaming { md } else { md.textSelection(.enabled) }
        }
    }
}
#else
private struct StreamingIOSAssistantLiveSection: View {
    let store: CompanionStore
    let message: MessageDTO
    let hasInlineApprovals: Bool
    let isStandaloneReminder: Bool
    let thinkingStyle: Int
    let accent: ChromaticAccent
    let isZh: Bool
    let isSending: Bool
    let fontSize: CGFloat
    let fontFamily: String
    let rowIndex: Int
    let showHeaderTimestamp: Bool
    let isHeld: Bool
    let copyableText: String
    let digestTitle: String
    let iosRouter: MoriIOSRouter?
    let heldMessageBinding: Binding<MoriIOSHeldMessage?>
    let holdCallbacks: MoriIOSMessageActionCallbacks
    let onInspectTrace: (String) -> Void

    var body: some View {
        let streaming = message.status == "streaming"
        let liveContent = streaming ? store.streamingTurn.effectiveContent(for: message) : message.content
        let liveActivities = streaming ? store.streamingTurn.liveActivitiesByMessage[message.id] : nil
        let isThinkingNow = streaming && liveContent.isEmpty && !hasInlineApprovals
        let fileActivity = isThinkingNow ? MoriReplyHeader.fileActivity(from: liveActivities, isZh: isZh) : nil

        if !isStandaloneReminder {
            let tilt: Double = rowIndex.isMultiple(of: 2) ? -9 : 9
            HStack(alignment: .center, spacing: 8) {
                Button {
                    ChromaticHaptics.soft()
                    iosRouter?.presentSheet(.thinkingPreview)
                } label: {
                    MoriReplyHeaderContent(
                        isThinkingPlaceholder: isThinkingNow,
                        thinkingStyle: isThinkingNow ? (thinkingStyle == 0 ? store.inkStyle(for: message.id) : thinkingStyle) : 0,
                        accent: accent.color,
                        fileActivity: fileActivity,
                        compact: false,
                        tilt: tilt,
                        messageId: message.id
                    )
                    .equatable()
                    .opacity(isHeld ? 0.5 : 1)
                    .frame(minHeight: 25, alignment: .leading)
                }
                .buttonStyle(.plain)
                if showHeaderTimestamp && !message.displayTime.isEmpty {
                    Spacer(minLength: 8)
                    Text(message.displayTime)
                        .font(.system(size: 11.5))
                        .monospacedDigit()
                        .foregroundStyle(MoriStyle.quiet)
                }
            }
            .padding(.bottom, -5)
            MessageExecutionStrip(
                store: store,
                message: message,
                accent: accent,
                isZh: isZh,
                onInspectTrace: onInspectTrace
            )
        }
        if message.workClarificationQuestion != nil {
            HStack(spacing: 6) {
                Image(systemName: "questionmark.circle")
                    .font(.system(size: 12, weight: .medium))
                Text(isZh ? "后台任务等待你确认" : "Background task awaiting reply")
                    .font(.system(size: 12, weight: .medium))
            }
            .foregroundStyle(accent.textColor)
            .padding(.top, 1)
        } else if message.isWorkerDigest {
            let isCompleted = message.workerDigestStatus == "completed"
            HStack(spacing: 5) {
                Image(systemName: isCompleted ? "checkmark.seal" : "exclamationmark.circle")
                    .font(.system(size: 12, weight: .medium))
                Text(digestTitle)
                    .font(.system(size: 12, weight: .medium))
            }
            .foregroundStyle(isCompleted ? accent.textColor : MoriStyle.secondary)
            .padding(.top, 1)
        }
        if !liveContent.isEmpty && message.metadata?["manualReminder"] == nil && !isStandaloneReminder {
            RichMarkdownContentView(
                content: liveContent,
                accent: accent,
                isZh: isZh,
                isStreaming: streaming,
                compact: false,
                fontSize: fontSize,
                fontFamily: fontFamily,
                cardContext: inlineCardContext(for: message, store: store)
            )
                .equatable()
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(isHeld ? 6 : 0)
                .background(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(isHeld ? accent.color.opacity(0.10) : Color.clear)
                )
                .moriIOSMessageHold(
                    message: message,
                    copyableText: streaming ? liveContent : copyableText,
                    isUser: false,
                    canEdit: false,
                    canRetry: message.canRegenerate,
                    isZh: isZh,
                    isBusy: isSending,
                    heldMessage: heldMessageBinding,
                    callbacks: holdCallbacks
                )
        }
    }
}
#endif

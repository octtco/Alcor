import SwiftUI
import UniformTypeIdentifiers
#if os(iOS)
import PhotosUI
#endif

public struct SideChatSheetView: View {
    @ObservedObject public var store: CompanionStore
    public var headerHeight: CGFloat = 60
    public let onClose: () -> Void

    @State private var editingMessage: MessageDTO?
    @State private var expandedContinuationIds: Set<String> = []
    @State private var scrollTracker = DialogueScrollTracker()
    @AppStorage("mori.fontSize") private var moriFontSize: Double = Double(MoriStyle.replySize)
    @AppStorage("mori.fontFamily") private var moriFontFamily: String = "system"
    #if os(iOS)
    private let iosRouter: MoriIOSRouter?
    private let iosSheetHub: MoriIOSComposerSheetHub?
    @AppStorage("mori.showTimestamps") private var showTimestamps = true
    @AppStorage("mori.reduceMotion") private var appReduceMotion = false
    @Environment(\.accessibilityReduceMotion) private var sysReduceMotion
    @State private var iosStreamWidth: CGFloat = 393
    @State private var sideQuotedText: String? = nil
    @State private var heldMessage: MoriIOSHeldMessage? = nil
    @State private var scrollToBottomTrigger: Int = 0
    @State private var focusComposerNonce: Int = 0
    @State private var dismissFocusNonce: Int = 0
    @State private var restoreDraftNonce: Int = 0
    @State private var restoreDraftText: String? = nil
    #endif

    public init(store: CompanionStore, headerHeight: CGFloat = 60, onClose: @escaping () -> Void) {
        self.store = store
        self.headerHeight = headerHeight
        self.onClose = onClose
        #if os(iOS)
        self.iosRouter = nil
        self.iosSheetHub = nil
        #endif
    }

    #if os(iOS)
    init(store: CompanionStore, router: MoriIOSRouter?, sheetHub: MoriIOSComposerSheetHub? = nil, onClose: @escaping () -> Void) {
        self.store = store
        self.headerHeight = 52
        self.onClose = onClose
        self.iosRouter = router
        self.iosSheetHub = sheetHub
    }
    #endif
    private var isZh: Bool { store.language == .zh }

    #if os(iOS)
    private var still: Bool { sysReduceMotion || appReduceMotion }
    #endif

    public var body: some View {
        VStack(spacing: 0) {
            #if os(macOS)
            MoriSideHeader(store: store, height: headerHeight, close: onClose)
            if store.sideHistoryVisible || store.activeSideChat == nil {
                MoriSearch(store: store, sideOnly: true)
            } else {
                if store.isDistillOpen, let id = store.activeSideChatId { MoriTakeaway(store: store, id: id).id(id) }
                messagesStream.id(store.activeSideChatId)
                SidePendingChipsBar(store: store)
                if let id = store.activeSideChatId {
                    MoriModelControls(store: store, sessionID: id).frame(maxWidth: .infinity, alignment: .trailing).padding(.horizontal, 18)
                }
                SideChatMacComposerDock(store: store)
            }
            #else
            headerBar
            if store.isDistillOpen, let id = store.activeSideChatId {
                MoriTakeaway(
                    store: store,
                    id: id,
                    onCancel: { store.isDistillOpen = false },
                    onBroughtBack: {
                        store.showToast(isZh ? "已带回主对话" : "Brought back to chat")
                        if let iosRouter { iosRouter.switchPage(.chat) }
                        else { onClose() }
                    }
                )
                .id(id)
                .padding(.top, 8)
                .background(MoriStyle.canvas)
            }
            iosMessagesStream
                .zIndex(0)
            SideChatComposerDock(
                store: store,
                iosRouter: iosRouter,
                iosSheetHub: iosSheetHub,
                quotedText: $sideQuotedText,
                focusComposerNonce: focusComposerNonce,
                dismissFocusNonce: dismissFocusNonce,
                restoreDraftNonce: restoreDraftNonce,
                restoreDraftText: restoreDraftText
            )
            .zIndex(2)
            #endif
        }
        .background(MoriStyle.canvas)
        #if os(iOS)
        .overlay {
            MoriIOSMessageActionsOverlay(
                held: $heldMessage,
                accent: store.accent,
                isZh: isZh,
                isSending: store.isSendingSide,
                allowBranch: false,
                callbacks: iosSideMessageCallbacks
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
        #endif
        .sheet(item: $editingMessage) { message in
            MessageEditSheet(store: store, message: message, isSide: true)
        }
        #if os(iOS)
        .onChange(of: store.activeSideChatId) { _, _ in
            sideQuotedText = nil
            heldMessage = nil
            scrollTracker.autoFollowBottom = true
            scrollTracker.didInitialScroll = false
        }
        #endif
    }

    #if os(iOS)
    private var headerBar: some View {
        HStack(spacing: 4) {
            MoriIconButton(symbol: "chevron.left", label: isZh ? "返回" : "Back") {
                onClose()
            }
            Text(displayTopic)
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(MoriStyle.ink)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
            if store.activeSideChatId != nil, !store.activeSideMessages.isEmpty {
                Button {
                    ChromaticHaptics.soft()
                    store.isDistillOpen.toggle()
                } label: {
                    Text(isZh ? "带回主对话" : "Bring back")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(store.isDistillOpen ? store.accent.textColor : MoriStyle.secondary)
                        .padding(.horizontal, 8)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(store.isSendingSide || store.isDistillingActiveSide)
            }
            MoriIconButton(symbol: "magnifyingglass", label: isZh ? "搜索旁聊" : "Search side chats") {
                if let iosRouter { iosRouter.push(.search(sideOnly: true)) }
            }
        }
        .padding(.leading, 8)
        .padding(.trailing, 10)
        .frame(height: 52)
        .background(MoriStyle.canvas)
        .overlay(alignment: .bottom) {
            LinearGradient(
                colors: [MoriStyle.canvas, MoriStyle.canvas.opacity(0)],
                startPoint: .top,
                endPoint: .bottom
            )
            .frame(height: 6)
            .offset(y: 6)
            .allowsHitTesting(false)
        }
        .zIndex(1)
    }

    private func shouldShowSideTimestamp(at index: Int, in messages: [MessageDTO]) -> Bool {
        guard showTimestamps else { return false }
        guard messages.indices.contains(index) else { return false }
        let msg = messages[index]
        guard !msg.displayTime.isEmpty else { return false }
        if index == 0 { return true }
        let prev = messages[index - 1]
        if let cur = LocalTimestampFormatter.parse(msg.createdAt), let pre = LocalTimestampFormatter.parse(prev.createdAt) {
            return !Calendar.current.isDate(cur, inSameDayAs: pre) || cur.timeIntervalSince(pre) >= 300
        }
        return prev.displayTime != msg.displayTime && msg.isUser
    }

    private var iosMessagesStream: some View {
        let messages = store.activeSideMessages
        let narrowStream = iosStreamWidth < 375
        let horizontalPad: CGFloat = iosStreamWidth < 357 ? 16 : 20
        let hasLiveApprovals = store.streamingTurn.hasLiveApprovals

        return ScrollViewReader { proxy in
            ScrollView(.vertical, showsIndicators: false) {
                // Keep eager VStack on iOS (never LazyVStack) to prevent blank viewport on open / keyboard rise.
                VStack(alignment: .leading, spacing: 0) {
                    if store.activeSideChat == nil {
                        VStack(spacing: 10) {
                            Spacer().frame(height: 96)
                            MoriMark(mood: .idle, accent: store.accent.color, orbital: true)
                                .frame(width: 84)
                            Text(isZh ? "暂无旁聊分支" : "No side chats yet")
                                .font(.system(size: 15, weight: .medium))
                                .foregroundStyle(MoriStyle.secondary)
                        }
                        .frame(maxWidth: .infinity)
                    } else if messages.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            if let anchor = store.activeSideChat?.anchorMessageId,
                               let message = store.mainMessages.first(where: { $0.id == anchor }) {
                                HStack(spacing: 7) {
                                    Image(systemName: "quote.opening")
                                        .font(.system(size: 12, weight: .medium))
                                        .foregroundStyle(store.accent.textColor)
                                    Text(message.content)
                                        .font(.system(size: 13.5))
                                        .foregroundStyle(MoriStyle.secondary)
                                        .lineLimit(3)
                                }
                                .padding(.horizontal, 13)
                                .padding(.vertical, 10)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                            }
                            Text(isZh ? "从这里展开旁聊，聊完可点右上角「带回主对话」。" : "Explore freely here, then tap Bring back when ready.")
                                .font(.system(size: 14.5))
                                .foregroundStyle(MoriStyle.quiet)
                                .padding(.top, 4)
                        }
                        .padding(.top, 12)
                    } else {
                        ForEach(Array(messages.enumerated()), id: \.element.id) { idx, msg in
                            iosSideRowCell(
                                idx: idx,
                                msg: msg,
                                prevMessage: idx > 0 ? messages[idx - 1] : nil,
                                messages: messages,
                                narrowStream: narrowStream,
                                hasLiveApprovals: hasLiveApprovals
                            )
                        }
                    }

                    Color.clear.frame(height: 12)
                    Color.clear.frame(height: 1).id("side-bottom-anchor")
                        .legacyBottomAnchorTracking(tracker: scrollTracker)
                }
                .padding(.top, 9)
                .padding(.horizontal, horizontalPad)
                .frame(maxWidth: MoriStyle.readingWidth, alignment: .leading)
                .frame(maxWidth: .infinity, alignment: .top)
                .contentShape(Rectangle())
                .onTapGesture {
                    if heldMessage != nil { heldMessage = nil }
                    NativeKeyboard.dismiss()
                }
            }
            .scrollIndicators(.hidden)
            .scrollDismissesKeyboard(.interactively)
            .streamingScrollTracking(tracker: scrollTracker)
            .dialogueChatScrollAnchoring(isEmpty: messages.isEmpty)
            .background(
                GeometryReader { geo in
                    Color.clear
                        .onAppear { if geo.size.width > 0 { iosStreamWidth = geo.size.width } }
                        .onChange(of: geo.size.width) { _, w in if w > 0 { iosStreamWidth = w } }
                }
            )
            .overlay(alignment: .bottom) {
                DialogueIOSScrollBottomOverlay(
                    tracker: scrollTracker,
                    hasMessages: !messages.isEmpty,
                    veilHeight: 13,
                    reduceMotion: still,
                    onScrollToBottom: { scrollToBottomTrigger &+= 1 }
                )
            }
            .onAppear {
                guard !store.activeSideMessages.isEmpty else { return }
                DispatchQueue.main.async {
                    var tx = Transaction(); tx.disablesAnimations = true
                    withTransaction(tx) { proxy.scrollTo("side-bottom-anchor", anchor: .bottom) }
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
                if #available(iOS 18.0, *) { return }
                guard scrollTracker.autoFollowBottom && !scrollTracker.isUserScrolling && !store.activeSideMessages.isEmpty else { return }
                DispatchQueue.main.async {
                    withAnimation(still ? nil : .easeOut(duration: 0.22)) {
                        proxy.scrollTo("side-bottom-anchor", anchor: .bottom)
                    }
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
                guard scrollTracker.autoFollowBottom && !scrollTracker.isUserScrolling && scrollTracker.isAwayFromBottom && !store.activeSideMessages.isEmpty else { return }
                DispatchQueue.main.async {
                    withAnimation(still ? nil : .easeOut(duration: 0.18)) {
                        proxy.scrollTo("side-bottom-anchor", anchor: .bottom)
                    }
                }
            }
            .onChange(of: scrollToBottomTrigger) { _, _ in
                scrollTracker.autoFollowBottom = true
                withAnimation(still ? nil : .easeOut(duration: 0.22)) {
                    proxy.scrollTo("side-bottom-anchor", anchor: .bottom)
                }
            }
            .task(id: store.sideSearchTarget.flatMap { id in store.activeSideMessages.contains { $0.id == id } ? id : nil }) {
                guard let id = store.sideSearchTarget, store.activeSideMessages.contains(where: { $0.id == id }) else { return }
                await Task.yield(); scrollTracker.autoFollowBottom = false; proxy.scrollTo(id, anchor: .center)
                try? await Task.sleep(for: .milliseconds(1500))
                if !Task.isCancelled && store.sideSearchTarget == id { store.sideSearchTarget = nil }
            }
            .onChange(of: store.activeSideMessages.last?.id) { _, _ in
                if store.activeSideMessages.last?.isUser == true {
                    scrollTracker.autoFollowBottom = true
                    DispatchQueue.main.async { proxy.scrollTo("side-bottom-anchor", anchor: .bottom) }
                } else {
                    followSideBottomIfNeeded(proxy: proxy)
                }
            }
            .background {
                SideStreamFollowBridge(streamingTurn: store.streamingTurn, sessionId: store.activeSideChat?.sessionId ?? "") {
                    if store.isSendingSide || store.activeSideMessages.last?.status == "streaming" {
                        followSideBottomIfNeeded(proxy: proxy)
                    }
                }
            }
        }
        .background(MoriStyle.canvas)
    }

    private var iosSideMessageCallbacks: MoriIOSMessageActionCallbacks {
        MoriIOSMessageActionCallbacks(
            onCopy: { text in
                NativeClipboard.copy(text)
                store.showToast(isZh ? "已复制" : "Copied")
            },
            onQuote: { text in
                sideQuotedText = text
                focusComposerNonce &+= 1
            },
            onBranch: { _ in },
            onEdit: { msg in
                editingMessage = msg
            },
            onRetry: { msg in
                if msg.isSystemError {
                    Task { _ = await store.retryMessage(msg, isSide: true) }
                } else if msg.canRegenerate {
                    Task { await store.regenerateMessage(msg, isSide: true) }
                }
            },
            onOpenSettings: {
                if let iosRouter { iosRouter.openSettings(.models) }
                else { onClose(); store.openHub(section: .settings) }
            }
        )
    }

    private func iosSideRowCell(
        idx: Int,
        msg: MessageDTO,
        prevMessage: MessageDTO?,
        messages: [MessageDTO],
        narrowStream: Bool,
        hasLiveApprovals: Bool
    ) -> some View {
        let hasTimestamp = shouldShowSideTimestamp(at: idx, in: messages)
        let dateHeaderText = hasTimestamp ? msg.displayDateHeader(isZh: isZh) : ""
        let precededByAssistant = prevMessage.map { !$0.isUser && !$0.isSystemContinuation } ?? false
        let showHeaderTimestamp = precededByAssistant
            && !msg.isUser
            && !msg.isSystemContinuation
            && !msg.isSystemError
            && !hasTimestamp
        let rowTopGap: CGFloat = {
            guard let prev = prevMessage else { return 0 }
            if prev.isUser && !msg.isUser { return narrowStream ? 15 : 18 }
            if !prev.isUser && !msg.isUser { return narrowStream ? 24 : 30 }
            if !prev.isUser && msg.isUser { return narrowStream ? 24 : 30 }
            return narrowStream ? 16 : 22
        }()
        let hasInline = msg.metadata?["inlineApprovals"] != nil || (hasLiveApprovals && store.liveApprovalsByMessage[msg.id] != nil)
        let approvals = hasInline ? store.inlineApprovals(for: msg) : []
        let rowApprovalLayers: [String: ApprovalLayer] = approvals.isEmpty
            ? [:]
            : Dictionary(uniqueKeysWithValues: approvals.map { ($0.id, store.approvalLayer(for: $0.id)) })
        let rowBusyApprovalIds: Set<String> = approvals.isEmpty
            ? []
            : Set(approvals.map(\.id).filter { store.busyApprovalIds.contains($0) })
        let isThinkingPlaceholder = !msg.isUser && !msg.isSystemError && !msg.isSystemContinuation
            && msg.status == "streaming" && msg.content.isEmpty && approvals.isEmpty
        let thinkingStyle = isThinkingPlaceholder ? store.inkStyle(for: msg.id) : 0
        let liveFileActivity: String? = isThinkingPlaceholder
            ? MoriReplyHeader.fileActivity(from: store.liveActivitiesByMessage[msg.id], isZh: isZh)
            : nil
        let restorePrompt: String? = msg.isSystemError
            ? (prevMessage?.isUser == true ? prevMessage?.parsedUserAttachments.prompt : nil)
            : nil

        return SideChatMessageRowView(
            store: store,
            message: msg,
            serverURL: store.serverURL,
            inlineApprovals: approvals,
            approvalLayers: rowApprovalLayers,
            busyApprovalIds: rowBusyApprovalIds,
            accent: store.accent,
            isZh: isZh,
            isSending: store.isSendingSide,
            isHeld: heldMessage?.id == msg.id,
            isSearchTarget: store.sideSearchTarget == msg.id,
            isContinuationExpanded: expandedContinuationIds.contains(msg.id),
            isThinkingPlaceholder: isThinkingPlaceholder,
            thinkingStyle: thinkingStyle,
            liveFileActivity: liveFileActivity,
            restorePrompt: restorePrompt,
            rowIndex: idx,
            streamWidth: iosStreamWidth,
            fontSize: CGFloat(moriFontSize),
            fontFamily: moriFontFamily,
            hasTimestamp: hasTimestamp,
            dateHeaderText: dateHeaderText,
            showHeaderTimestamp: showHeaderTimestamp,
            rowTopGap: rowTopGap,
            iosRouter: iosRouter,
            heldMessageBinding: $heldMessage,
            holdCallbacks: iosSideMessageCallbacks,
            onToggleContinuation: {
                withAnimation(.spring(response: 0.24, dampingFraction: 0.84)) {
                    if expandedContinuationIds.contains(msg.id) {
                        expandedContinuationIds.remove(msg.id)
                    } else {
                        expandedContinuationIds.insert(msg.id)
                    }
                }
            },
            onOpenSettings: {
                if let iosRouter { iosRouter.openSettings(.models) }
                else { onClose(); store.openHub(section: .settings) }
            },
            onRestoreToComposer: { prompt in
                restoreDraftText = prompt
                restoreDraftNonce &+= 1
            },
            onQuoteFile: { ref in
                sideQuotedText = ref
                focusComposerNonce &+= 1
            }
        )
        .equatable()
        .id(msg.id)
    }
    #endif

    private var sideBubbleText: Color { MoriStyle.ink }
    private var sideBubbleFill: Color { MoriStyle.bubble }

    private var messagesStream: some View {
        GeometryReader { viewport in
            ScrollViewReader { proxy in
                ScrollView(.vertical, showsIndicators: false) {
                    LazyVStack(alignment: .leading, spacing: 14) {
                        if store.activeSideChat == nil {
                            VStack(spacing: 8) {
                                Spacer().frame(height: 60)
                                Text(isZh ? "暂无旁聊分支" : "No side chats yet").font(.system(size: 13.5, weight: .medium)).foregroundStyle(ChromaticPalette.fgSecondary)
                                Text(isZh ? "点上方「+ 新旁聊」在不打断主线的前提下展开细分讨论。" : "Tap + New above to explore a tangent.")
                                    .font(.system(size: 12)).foregroundStyle(ChromaticPalette.fgMuted).multilineTextAlignment(.center)
                            }
                            .frame(maxWidth: .infinity)
                        } else if store.activeSideMessages.isEmpty {
                            if let anchor = store.activeSideChat?.anchorMessageId, let message = store.mainMessages.first(where: { $0.id == anchor }) {
                                Text(message.content).lineLimit(3).font(.system(size: 13.5)).foregroundStyle(MoriStyle.secondary)
                            } else {
                                Text(isZh ? "从这里开始旁聊。" : "Start a side chat.").font(.callout).foregroundStyle(MoriStyle.quiet)
                            }
                        } else {
                            ForEach(store.activeSideMessages) { msg in
                                sideMessageRow(msg)
                                    .background(store.sideSearchTarget == msg.id ? store.accent.soft : Color.clear, in: RoundedRectangle(cornerRadius: 10))
                                    .id(msg.id)
                            }
                            #if os(iOS)
                            if store.status?.chatControls == true, !store.activeSideMessages.isEmpty, !store.isDistillOpen {
                                Button {
                                    ChromaticHaptics.soft()
                                    store.isDistillOpen = true
                                } label: {
                                    HStack(spacing: 6) {
                                        Image(systemName: "arrow.up.right")
                                            .font(.system(size: 13, weight: .medium))
                                        Text(isZh ? "带回主对话" : "Bring back to main chat")
                                            .font(.system(size: 13.5, weight: .medium))
                                    }
                                    .foregroundStyle(store.accent.textColor)
                                    .frame(minHeight: 44)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .disabled(store.isSendingSide || store.isDistillingActiveSide)
                                .padding(.top, 4)
                            }
                            #endif
                        }
                        Color.clear.frame(height: 8)
                        Color.clear.frame(height: 1).id("side-bottom-anchor")
                            .legacyBottomAnchorTracking(tracker: scrollTracker)
                    }
                    #if os(iOS)
                    .padding(.horizontal, 20).padding(.top, 12).padding(.bottom, 16)
                    #else
                    .padding(16)
                    #endif
                    .frame(maxWidth: .infinity, minHeight: viewport.size.height, alignment: .topLeading)
                    .contentShape(Rectangle())
                    #if os(iOS)
                    .onTapGesture {
                        dismissFocusNonce &+= 1
                        NativeKeyboard.dismiss()
                    }
                    #endif
                }
                .scrollIndicators(.hidden)
                .scrollDismissesKeyboard(.interactively)
                .streamingScrollTracking(tracker: scrollTracker)
                .defaultScrollAnchor(.bottom)
                .onAppear { var tx = Transaction(); tx.disablesAnimations = true; withTransaction(tx) { proxy.scrollTo("side-bottom-anchor", anchor: .bottom) } }
                .task(id: store.sideSearchTarget.flatMap { id in store.activeSideMessages.contains { $0.id == id } ? id : nil }) {
                    guard let id = store.sideSearchTarget, store.activeSideMessages.contains(where: { $0.id == id }) else { return }
                    await Task.yield(); scrollTracker.autoFollowBottom = false; proxy.scrollTo(id, anchor: .center)
                    try? await Task.sleep(for: .milliseconds(1500))
                    if !Task.isCancelled && store.sideSearchTarget == id { store.sideSearchTarget = nil }
                }
                .onChange(of: store.activeSideMessages.last?.id) { _, _ in
                    if store.activeSideMessages.last?.isUser == true {
                        scrollTracker.autoFollowBottom = true
                        DispatchQueue.main.async { proxy.scrollTo("side-bottom-anchor", anchor: .bottom) }
                    } else {
                        followSideBottomIfNeeded(proxy: proxy)
                    }
                }
                .background {
                    SideStreamFollowBridge(streamingTurn: store.streamingTurn, sessionId: store.activeSideChat?.sessionId ?? "") {
                        if store.isSendingSide || store.activeSideMessages.last?.status == "streaming" {
                            followSideBottomIfNeeded(proxy: proxy)
                        }
                    }
                }
            }
            .id(store.activeSideChat?.sessionId ?? "side-none")
        }
    }

    #if os(iOS)
    private var displayTopic: String {
        let raw = store.activeSideChat?.topic.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if raw.isEmpty || raw == "新旁聊" {
            return isZh ? "新旁聊" : "New Side Chat"
        }
        return raw
    }
    #endif

    private func followSideBottomIfNeeded(proxy: ScrollViewProxy) {
        guard scrollTracker.autoFollowBottom && !scrollTracker.isUserScrolling else { return }
        #if os(iOS)
        if #available(iOS 18.0, *) {
            guard scrollTracker.isAwayFromBottom else { return }
        }
        let reduce = still
        let minInterval: TimeInterval = 0.06
        #else
        let reduce = false
        let minInterval: TimeInterval = 0.05
        #endif
        let now = ProcessInfo.processInfo.systemUptime
        guard now - scrollTracker.lastFollowScrollAt >= minInterval else { return }
        scrollTracker.lastFollowScrollAt = now
        if reduce {
            var tx = Transaction(); tx.disablesAnimations = true
            withTransaction(tx) { proxy.scrollTo("side-bottom-anchor", anchor: .bottom) }
        } else {
            withAnimation(.easeOut(duration: 0.14)) { proxy.scrollTo("side-bottom-anchor", anchor: .bottom) }
        }
    }

    @ViewBuilder
    private func sideMessageRow(_ msg: MessageDTO) -> some View {
        if msg.isSystemContinuation {
            let st = msg.systemContinuationStatus, expanded = expandedContinuationIds.contains(msg.id)
            let icon = st == "failed" ? "exclamationmark.triangle" : (st == "unknown" ? "questionmark.circle" : "checkmark.shield")
            let tool = msg.systemContinuationToolName ?? (isZh ? "受控操作" : "action")
            let label = st == "failed" ? (isZh ? "已批准 \(tool)，执行失败" : "Approved \(tool), failed")
                : (st == "unknown" ? (isZh ? "已批准 \(tool)，结果未知待核实" : "Approved \(tool), outcome unknown")
                : (isZh ? "已批准 \(tool) 并继续" : "Approved \(tool)"))
            VStack(alignment: .leading, spacing: 6) {
                Button {
                    withAnimation(.spring(response: 0.24, dampingFraction: 0.84)) {
                        if expanded { expandedContinuationIds.remove(msg.id) } else { expandedContinuationIds.insert(msg.id) }
                    }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: icon).font(.system(size: 10.5, weight: .semibold)).foregroundStyle(st == "failed" ? ChromaticPalette.diffDelFg : store.accent.color)
                        Text(label).font(.system(size: 11, weight: .medium)).foregroundStyle(ChromaticPalette.fgSecondary)
                        Image(systemName: expanded ? "chevron.up" : "chevron.down").font(.system(size: 9, weight: .semibold)).foregroundStyle(ChromaticPalette.fgMuted)
                    }
                    .padding(.vertical, 5)
                }
                .buttonStyle(.plain)
                if expanded {
                    Text(String(msg.content.prefix(1200))).font(.system(size: 10.5, design: .monospaced)).foregroundStyle(MoriStyle.secondary)
                        .textSelection(.enabled).padding(9).frame(maxWidth: .infinity, alignment: .leading)
                        #if os(iOS)
                        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                        #endif
                }
            }
        } else if msg.isUser {
            let parsed = msg.parsedUserAttachments, imgs = msg.attachedImages
            VStack(alignment: .trailing, spacing: 4) {
                if msg.isSteered {
                    HStack(spacing: 3) { Image(systemName: "arrow.turn.down.right").font(.system(size: 9, weight: .semibold)); Text(isZh ? "已插话转向" : "Steered").font(.system(size: 10, weight: .medium)) }
                        .foregroundStyle(store.accent.textColor)
                }
                VStack(alignment: .trailing, spacing: 6) {
                    if !imgs.isEmpty { MessageImageStrip(images: imgs, serverURL: store.serverURL, accent: store.accent, compact: true) }
                    if !parsed.attachments.isEmpty {
                        HStack(spacing: 4) {
                            ForEach(parsed.attachments) { att in
                                HStack(spacing: 4) {
                                    Image(systemName: "paperclip").font(.system(size: 10, weight: .medium))
                                    Text(att.name).font(.system(size: 11, weight: .medium))
                                }
                                .foregroundStyle(MoriStyle.secondary)
                            }
                        }
                    }
                    #if os(macOS)
                    if !parsed.prompt.isEmpty { Text(parsed.prompt).font(.system(size: 14)).lineSpacing(3.5).foregroundStyle(sideBubbleText).textSelection(.enabled) }
                    #else
                    if !parsed.prompt.isEmpty {
                        Text(parsed.prompt)
                            .font(MoriStyle.readingFont(size: max(13, CGFloat(moriFontSize) - 0.5), family: moriFontFamily))
                            .lineSpacing(5)
                            .foregroundStyle(sideBubbleText)
                            .textSelection(.enabled)
                    }
                    #endif
                }
                #if os(macOS)
                .padding(.horizontal, 14).padding(.vertical, 9)
                .background(UnevenRoundedRectangle(topLeadingRadius: 16, bottomLeadingRadius: 16, bottomTrailingRadius: 5, topTrailingRadius: 16, style: .continuous).fill(sideBubbleFill))
                #else
                .padding(.horizontal, 15).padding(.vertical, 9)
                .background(UnevenRoundedRectangle(topLeadingRadius: 19, bottomLeadingRadius: 19, bottomTrailingRadius: 6, topTrailingRadius: 19, style: .continuous).fill(sideBubbleFill))
                #endif
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
            .contextMenu {
                Button { NativeClipboard.copy(parsed.prompt.isEmpty ? msg.content : parsed.prompt) } label: { Label(isZh ? "复制内容" : "Copy", systemImage: "doc.on.doc") }
                Button { editingMessage = msg } label: { Label(isZh ? "编辑重发" : "Edit and resend", systemImage: "pencil") }
            }
        } else if msg.isSystemError {
            VStack(alignment: .leading, spacing: 8) {
                if !msg.partialAssistantContent.isEmpty {
                    RichMarkdownContentView(
                        content: msg.partialAssistantContent,
                        accent: store.accent,
                        isZh: isZh,
                        isStreaming: false,
                        compact: true,
                        fontSize: CGFloat(moriFontSize),
                        fontFamily: moriFontFamily
                    )
                    .equatable()
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                SystemErrorNoticeView(code: msg.systemErrorCode, detail: msg.systemErrorDetail, providerModel: msg.errorProviderModel, timestamp: msg.displayTime, isZh: isZh, compact: true, accent: store.accent,
                                      onOpenSettings: {
                                          #if os(iOS)
                                          if let iosRouter { iosRouter.openSettings(.models) }
                                          else { onClose(); store.openHub(section: .settings) }
                                          #else
                                          onClose(); store.openHub(section: .settings)
                                          #endif
                                      },
                                      onRetry: store.isSendingSide ? nil : { Task { await store.retryMessage(msg, isSide: true) } })
            }
        } else {
            let msgApprovals = store.inlineApprovals(for: msg)
            VStack(alignment: .leading, spacing: 8) {
                SideLiveAssistantBody(
                    store: store,
                    message: msg,
                    hasApprovals: !msgApprovals.isEmpty,
                    isZh: isZh,
                    fontSize: CGFloat(moriFontSize),
                    fontFamily: moriFontFamily
                )
                #if os(macOS)
                ForEach(msg.resultPaths, id: \.self) { MoriFileResult(store: store, path: $0, snippet: msg.fileSnippet($0)) }
                #else
                ForEach(msg.resultPaths, id: \.self) { path in
                    MoriFileResult(store: store, path: path, snippet: msg.fileSnippet(path), onOpen: {
                        if let iosRouter { iosRouter.push(.file(path: path)) }
                    })
                }
                #endif
                ForEach(msgApprovals) { app in sideApprovalCard(app) }
            }
            .contextMenu {
                if !msg.content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Button { NativeClipboard.copy(msg.content) } label: { Label(isZh ? "复制内容" : "Copy", systemImage: "doc.on.doc") }
                }
                if !msg.content.isEmpty && store.status?.chatControls == true {
                    Button(isZh ? "选择这条带回…" : "Bring this back…") {
                        store.takeawayDrafts[msg.sessionId] = msg.content; store.isDistillOpen = true
                    }
                }
                if msg.canRegenerate && !store.isSendingSide {
                    Button { Task { await store.regenerateMessage(msg, isSide: true) } } label: {
                        Label(isZh ? "重新生成" : "Regenerate", systemImage: "arrow.clockwise")
                    }
                }
            }
        }
    }

    private func sideApprovalCard(_ app: ApprovalDTO) -> some View {
        let onContinue: (() -> Void)? = app.supportsContinueInChat ? { Task { await store.resolveApproval(app, approve: true, continueInChat: true, surface: "side_chat") } } : nil
        let onSimilar: (() -> Void)? = app.isAcpPermission ? { Task { await store.resolveApproval(app, approve: true, continueInChat: false, surface: "side_chat", allowSimilar: true) } } : nil
        let onResolveUnknown: ((String) -> Void)? = app.isUnknownSideEffect ? { outcome in Task { await store.resolveUnknownApproval(app, outcome: outcome) } } : nil
        return InlineApprovalCard(
            store: store, approval: app, layer: store.approvalLayer(for: app.id), accent: store.accent, isZh: isZh, isBusy: store.busyApprovalIds.contains(app.id),
            onSelectLayer: { store.setApprovalLayer($0, for: app.id, surface: "side_chat") },
            onApprove: { Task { await store.resolveApproval(app, approve: true, continueInChat: false, surface: "side_chat") } },
            onApproveAndContinue: onContinue,
            onReject: { Task { await store.resolveApproval(app, approve: false, continueInChat: false, surface: "side_chat") } },
            onResolveUnknown: onResolveUnknown,
            onApproveSimilar: onSimilar
        )
    }

}

// MARK: - Shared Side Pending Attachments Strip

private struct SidePendingChipsBar: View {
    @ObservedObject var store: CompanionStore

    var body: some View {
        if !store.pendingSideImages.isEmpty || !store.pendingSideAttachments.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(store.pendingSideImages) { img in
                        PendingImageChip(image: img, serverURL: store.serverURL, accent: store.accent) { store.removePendingImage(img.workspacePath, forSideChat: true) }
                    }
                    ForEach(store.pendingSideAttachments) { att in
                        HStack(spacing: 5) {
                            Image(systemName: "paperclip").font(.system(size: 10)).foregroundStyle(store.accent.color)
                            Text(att.basename).font(.system(size: 11, weight: .medium)).foregroundStyle(ChromaticPalette.fgPrimary).lineLimit(1)
                            Button { store.removePendingAttachment(att.workspacePath, forSideChat: true) } label: {
                                Image(systemName: "xmark").font(.system(size: 9, weight: .semibold)).foregroundStyle(ChromaticPalette.fgMuted)
                            }
                            .buttonStyle(.plain)
                        }
                        #if os(macOS)
                        .frame(height: 24)
                        #else
                        .padding(.horizontal, 10).frame(height: 26).background(MoriStyle.surface, in: Capsule())
                        #endif
                    }
                }
            }
            .scrollIndicators(.hidden)
            .padding(.horizontal, 14).padding(.bottom, 4)
        }
    }
}

#if os(iOS)
// MARK: - Equatable iOS Side Chat Message Row

private struct SideChatMessageRowView: View, Equatable {
    let store: CompanionStore
    let message: MessageDTO
    let serverURL: String
    let inlineApprovals: [ApprovalDTO]
    let approvalLayers: [String: ApprovalLayer]
    let busyApprovalIds: Set<String>
    let accent: ChromaticAccent
    let isZh: Bool
    let isSending: Bool
    let isHeld: Bool
    let isSearchTarget: Bool
    let isContinuationExpanded: Bool
    let isThinkingPlaceholder: Bool
    let thinkingStyle: Int
    let liveFileActivity: String?
    let restorePrompt: String?
    let rowIndex: Int
    let streamWidth: CGFloat
    let fontSize: CGFloat
    let fontFamily: String
    let hasTimestamp: Bool
    let dateHeaderText: String
    let showHeaderTimestamp: Bool
    let rowTopGap: CGFloat
    let iosRouter: MoriIOSRouter?
    let heldMessageBinding: Binding<MoriIOSHeldMessage?>
    let holdCallbacks: MoriIOSMessageActionCallbacks
    let onToggleContinuation: () -> Void
    let onOpenSettings: () -> Void
    let onRestoreToComposer: (String) -> Void
    let onQuoteFile: (String) -> Void

    static func == (lhs: SideChatMessageRowView, rhs: SideChatMessageRowView) -> Bool {
        lhs.message == rhs.message
            && lhs.serverURL == rhs.serverURL
            && lhs.inlineApprovals == rhs.inlineApprovals
            && lhs.approvalLayers == rhs.approvalLayers
            && lhs.busyApprovalIds == rhs.busyApprovalIds
            && lhs.accent == rhs.accent
            && lhs.isZh == rhs.isZh
            && lhs.isSending == rhs.isSending
            && lhs.isHeld == rhs.isHeld
            && lhs.isSearchTarget == rhs.isSearchTarget
            && lhs.isContinuationExpanded == rhs.isContinuationExpanded
            && lhs.isThinkingPlaceholder == rhs.isThinkingPlaceholder
            && lhs.thinkingStyle == rhs.thinkingStyle
            && lhs.liveFileActivity == rhs.liveFileActivity
            && lhs.restorePrompt == rhs.restorePrompt
            && lhs.rowIndex == rhs.rowIndex
            && lhs.streamWidth == rhs.streamWidth
            && lhs.fontSize == rhs.fontSize
            && lhs.fontFamily == rhs.fontFamily
            && lhs.hasTimestamp == rhs.hasTimestamp
            && lhs.dateHeaderText == rhs.dateHeaderText
            && lhs.showHeaderTimestamp == rhs.showHeaderTimestamp
            && lhs.rowTopGap == rhs.rowTopGap
    }

    private var copyableText: String {
        if message.isUser {
            let p = message.parsedUserAttachments.prompt.trimmingCharacters(in: .whitespacesAndNewlines)
            return p.isEmpty ? message.content.trimmingCharacters(in: .whitespacesAndNewlines) : p
        }
        if message.isSystemError {
            return message.partialAssistantContent.isEmpty ? message.systemErrorDetail : message.partialAssistantContent
        }
        return message.content.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        let narrowStream = streamWidth < 375
        VStack(alignment: .leading, spacing: 12) {
            if hasTimestamp {
                Text(dateHeaderText)
                    .font(.system(size: 12)).monospacedDigit()
                    .foregroundStyle(MoriStyle.quiet)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.top, rowIndex == 0 ? 0 : 4)
                    .padding(.bottom, narrowStream ? 2 : 5)
            }
            rowContent(narrowStream: narrowStream)
        }
        .padding(.top, rowTopGap)
        .background(isSearchTarget ? accent.soft : Color.clear, in: RoundedRectangle(cornerRadius: 14))
    }

    @ViewBuilder
    private func rowContent(narrowStream: Bool) -> some View {
        let bubbleFontSize = max(12.5, (narrowStream ? fontSize - 1 : fontSize) - 0.5)
        if message.isSystemContinuation {
            let st = message.systemContinuationStatus
            let icon = st == "failed" ? "exclamationmark.triangle" : (st == "unknown" ? "questionmark.circle" : "checkmark.shield")
            let tool = message.systemContinuationToolName ?? (isZh ? "受控操作" : "action")
            let label = st == "failed" ? (isZh ? "已批准 \(tool)，执行失败" : "Approved \(tool), failed")
                : (st == "unknown" ? (isZh ? "已批准 \(tool)，结果未知待核实" : "Approved \(tool), outcome unknown")
                : (isZh ? "已批准 \(tool) 并继续" : "Approved \(tool)"))
            VStack(alignment: .leading, spacing: 6) {
                Button(action: onToggleContinuation) {
                    HStack(spacing: 6) {
                        Image(systemName: icon).font(.system(size: 10.5, weight: .semibold)).foregroundStyle(st == "failed" ? ChromaticPalette.diffDelFg : accent.color)
                        Text(label).font(.system(size: 11, weight: .medium)).foregroundStyle(ChromaticPalette.fgSecondary)
                        Image(systemName: isContinuationExpanded ? "chevron.up" : "chevron.down").font(.system(size: 9, weight: .semibold)).foregroundStyle(ChromaticPalette.fgMuted)
                    }
                    .padding(.vertical, 5)
                }
                .buttonStyle(.plain)
                if isContinuationExpanded {
                    Text(String(message.content.prefix(1200))).font(.system(size: 10.5, design: .monospaced)).foregroundStyle(MoriStyle.secondary)
                        .textSelection(.enabled).padding(9).frame(maxWidth: .infinity, alignment: .leading)
                        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                }
            }
        } else if message.isUser {
            let parsed = message.parsedUserAttachments, imgs = message.attachedImages
            VStack(alignment: .trailing, spacing: 5) {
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
                                HStack(spacing: 4) {
                                    Image(systemName: "doc.text").font(.system(size: 10.5))
                                    Text(att.name).font(.system(size: 11.5, weight: .medium)).lineLimit(1)
                                }
                                .foregroundStyle(MoriStyle.secondary)
                            }
                        }
                    }
                    if !parsed.prompt.isEmpty {
                        Text(parsed.prompt)
                            .font(MoriStyle.readingFont(size: bubbleFontSize, family: fontFamily))
                            .lineSpacing(5.5)
                            .foregroundStyle(isHeld ? accent.textColor : MoriStyle.ink)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(.horizontal, streamWidth < 337 ? 12 : 15)
                .padding(.vertical, 9)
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
                    allowBranch: false,
                    isZh: isZh,
                    isBusy: isSending,
                    heldMessage: heldMessageBinding,
                    callbacks: holdCallbacks
                )
            }
            .frame(maxWidth: narrowStream ? .infinity : max(220, (streamWidth - 40) * 0.93), alignment: .trailing)
            .frame(maxWidth: .infinity, alignment: .trailing)
        } else if message.isSystemError {
            VStack(alignment: .leading, spacing: 10) {
                if !message.partialAssistantContent.isEmpty {
                    RichMarkdownContentView(
                        content: message.partialAssistantContent,
                        accent: accent,
                        isZh: isZh,
                        isStreaming: false,
                        compact: false,
                        fontSize: fontSize,
                        fontFamily: fontFamily
                    )
                    .equatable()
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                SystemErrorNoticeView(
                    code: message.systemErrorCode,
                    detail: message.systemErrorDetail,
                    providerModel: message.errorProviderModel,
                    timestamp: message.displayTime,
                    isZh: isZh,
                    compact: false,
                    accent: accent,
                    onOpenSettings: onOpenSettings,
                    onRetry: isSending ? nil : { Task { await store.retryMessage(message, isSide: true) } },
                    onRestoreToComposer: restorePrompt.map { prompt in { onRestoreToComposer(prompt) } }
                )
                .moriIOSMessageHold(
                    message: message,
                    copyableText: copyableText,
                    isUser: false,
                    canEdit: false,
                    canRetry: true,
                    isPureSystemError: message.partialAssistantContent.isEmpty,
                    allowBranch: false,
                    isZh: isZh,
                    isBusy: isSending,
                    heldMessage: heldMessageBinding,
                    callbacks: holdCallbacks
                )
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            let tilt: Double = rowIndex.isMultiple(of: 2) ? -9 : 9
            VStack(alignment: .leading, spacing: 11) {
                SideIOSLiveAssistantContent(
                    store: store,
                    message: message,
                    hasApprovals: !inlineApprovals.isEmpty,
                    thinkingStyle: thinkingStyle,
                    accent: accent,
                    isZh: isZh,
                    isSending: isSending,
                    isHeld: isHeld,
                    showHeaderTimestamp: showHeaderTimestamp,
                    tilt: tilt,
                    fontSize: fontSize,
                    fontFamily: fontFamily,
                    copyableText: copyableText,
                    iosRouter: iosRouter,
                    heldMessageBinding: heldMessageBinding,
                    holdCallbacks: holdCallbacks
                )

                ForEach(message.resultPaths, id: \.self) { path in
                    let snippet = message.fileSnippet(path)
                    MoriFileResult(
                        store: store,
                        path: path,
                        snippet: snippet,
                        onOpen: {
                            if let iosRouter { iosRouter.push(.file(path: path)) }
                        },
                        onQuote: {
                            onQuoteFile((isZh ? "工作区文件：\(path)\n" : "Workspace file: \(path)\n") + (snippet ?? ""))
                        }
                    )
                }

                ForEach(inlineApprovals) { app in
                    let onContinue: (() -> Void)? = app.supportsContinueInChat ? { Task { await store.resolveApproval(app, approve: true, continueInChat: true, surface: "side_chat") } } : nil
                    let onSimilar: (() -> Void)? = app.isAcpPermission ? { Task { await store.resolveApproval(app, approve: true, continueInChat: false, surface: "side_chat", allowSimilar: true) } } : nil
                    let onResolveUnknown: ((String) -> Void)? = app.isUnknownSideEffect ? { outcome in Task { await store.resolveUnknownApproval(app, outcome: outcome) } } : nil
                    InlineApprovalCard(
                        store: store,
                        approval: app,
                        layer: approvalLayers[app.id] ?? .summary,
                        accent: accent,
                        isZh: isZh,
                        isBusy: busyApprovalIds.contains(app.id),
                        onSelectLayer: { store.setApprovalLayer($0, for: app.id, surface: "side_chat") },
                        onApprove: { Task { await store.resolveApproval(app, approve: true, continueInChat: false, surface: "side_chat") } },
                        onApproveAndContinue: onContinue,
                        onReject: { Task { await store.resolveApproval(app, approve: false, continueInChat: false, surface: "side_chat") } },
                        onResolveUnknown: onResolveUnknown,
                        onApproveSimilar: onSimilar
                    )
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

// MARK: - Isolated iOS Side Chat Composer Dock (Local Draft State — Zero Per-Keystroke Store Publishes)

private struct SideChatComposerDock: View {
    @ObservedObject var store: CompanionStore
    let iosRouter: MoriIOSRouter?
    let iosSheetHub: MoriIOSComposerSheetHub?
    @Binding var quotedText: String?
    let focusComposerNonce: Int
    let dismissFocusNonce: Int
    let restoreDraftNonce: Int
    let restoreDraftText: String?

    @State private var localDraftText: String = ""
    @State private var loadedSessionId: String = ""
    @State private var iosComposerFocused = false
    @State private var isDropTargeted = false
    @State private var importSessionId: String?
    @State private var isFileImporterPresented = false
    @State private var isPhotoPickerPresented = false
    @State private var selectedPhotoItem: PhotosPickerItem?

    private var isZh: Bool { store.language == .zh }
    private var activeSessionId: String { store.activeSideChat?.sessionId ?? "" }
    private var sideQueuedFollowUps: [QueuedFollowUpItem] {
        store.activeSideChat.flatMap { store.queuedFollowUpsBySession[$0.sessionId] } ?? []
    }
    private var sidePendingSteers: Int {
        store.activeSideChat.flatMap { store.pendingSteerCountBySession[$0.sessionId] } ?? 0
    }

    var body: some View {
        let sid = activeSessionId
        let hasPending = !store.pendingSideAttachments.isEmpty || !store.pendingSideImages.isEmpty

        VStack(spacing: 8) {
            if store.isSendingSide && sidePendingSteers > 0 {
                HStack(spacing: 6) {
                    Circle().fill(store.accent.color).frame(width: 5, height: 5)
                    Text(isZh ? "已排队 \(sidePendingSteers) 条插话，当前步骤结束后立即切入" : "\(sidePendingSteers) steer queued for next step")
                        .font(.system(size: 11, weight: .medium)).foregroundStyle(MoriStyle.secondary)
                }
                .padding(.vertical, 4)
            }

            if !sideQueuedFollowUps.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(sideQueuedFollowUps) { item in
                        HStack(spacing: 8) {
                            Image(systemName: "text.append").font(.system(size: 10.5, weight: .medium)).foregroundStyle(store.accent.textColor)
                            Text(isZh ? "排队接力" : "Follow-up")
                                .font(.system(size: 10.5, weight: .semibold)).foregroundStyle(store.accent.textColor)
                            Text(item.content).font(.system(size: 12)).foregroundStyle(MoriStyle.secondary).lineLimit(1)
                            Spacer(minLength: 4)
                            Button {
                                Task { await store.promoteFollowUpToSteer(id: item.id, sessionId: sid) }
                            } label: {
                                Image(systemName: "arrow.turn.down.right").font(.system(size: 10.5, weight: .medium)).foregroundStyle(store.accent.textColor)
                            }
                            .buttonStyle(.plain)
                            Button {
                                if let pulled = store.pullQueuedFollowUpForEdit(id: item.id, sessionId: sid) {
                                    localDraftText = localDraftText.isEmpty ? pulled : localDraftText + "\n" + pulled
                                    iosComposerFocused = true
                                }
                            } label: {
                                Image(systemName: "arrow.uturn.backward").font(.system(size: 10.5, weight: .medium)).foregroundStyle(MoriStyle.quiet)
                            }
                            .buttonStyle(.plain)
                            Button {
                                store.removeQueuedFollowUp(id: item.id, sessionId: sid)
                            } label: {
                                Image(systemName: "xmark").font(.system(size: 10, weight: .semibold)).foregroundStyle(MoriStyle.quiet)
                            }
                            .buttonStyle(.plain)
                        }
                        .padding(.horizontal, 12).padding(.vertical, 6)
                        .background(MoriStyle.surface, in: Capsule())
                        .overlay(Capsule().strokeBorder(MoriStyle.line, lineWidth: 0.7))
                    }
                }
                .frame(maxWidth: MoriStyle.readingWidth).padding(.horizontal, 15)
            }

            SidePendingChipsBar(store: store)

            MoriIOSComposer(
                store: store,
                router: iosRouter,
                sessionID: sid,
                isSideChat: true,
                isSending: store.isSendingSide,
                hasPendingAttachments: hasPending,
                draftText: $localDraftText,
                quotedText: $quotedText,
                isFocused: $iosComposerFocused,
                isDropTargeted: isDropTargeted,
                onSubmit: sendSide,
                onQueueFollowUp: queueSideFollowUp,
                onAbort: { Task { await store.abortSideStream() } },
                onOpenAttachSheet: {
                    if let hub = iosSheetHub {
                        hub.presentAttachMenu(
                            isSideChat: true,
                            onWorkspaceFiles: {
                                hub.activeSessionID = sid
                                hub.attachFileQuoteHandler = { ref in
                                    quotedText = ref
                                    iosComposerFocused = true
                                }
                                iosRouter?.presentSheet(.attachFile)
                            },
                            onLocalFile: {
                                importSessionId = sid
                                isFileImporterPresented = true
                            },
                            onPhotoLibrary: {
                                importSessionId = sid
                                isPhotoPickerPresented = true
                            },
                            onNewSideChat: nil
                        )
                    } else {
                        importSessionId = sid
                        isFileImporterPresented = true
                    }
                },
                onOpenModelPicker: {
                    iosSheetHub?.activeSessionID = sid
                    iosRouter?.presentSheet(.modelPicker)
                },
                onOpenDepthPicker: {
                    iosSheetHub?.activeSessionID = sid
                    iosRouter?.presentSheet(.depthPicker)
                }
            )
            .frame(maxWidth: MoriStyle.readingWidth)
            .onDrop(of: [.fileURL, .image], isTargeted: $isDropTargeted) { providers in
                guard !sid.isEmpty else { return false }
                for provider in providers {
                    if provider.canLoadObject(ofClass: URL.self) {
                        _ = provider.loadObject(ofClass: URL.self) { url, _ in
                            guard let url else { return }
                            Task { @MainActor in await store.importFileURL(url, forSideChat: true, sessionId: sid) }
                        }
                    } else if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                        provider.loadDataRepresentation(forTypeIdentifier: UTType.image.identifier) { data, _ in
                            guard let data else { return }
                            Task { @MainActor in await store.importImageData(data, filename: "side-\(Int(Date().timeIntervalSince1970)).png", forSideChat: true, sessionId: sid) }
                        }
                    }
                }
                return !providers.isEmpty
            }
            .padding(.horizontal, 15)
            .padding(.top, 8)
            .padding(.bottom, 8)
        }
        .frame(maxWidth: .infinity)
        .background(MoriStyle.canvas)
        .onAppear {
            loadDraft(for: sid)
        }
        .onChange(of: sid) { _, nextSid in
            flushDraft(for: loadedSessionId)
            loadDraft(for: nextSid)
        }
        .onDisappear {
            flushDraft(for: loadedSessionId)
        }
        .onChange(of: focusComposerNonce) { _, _ in
            iosComposerFocused = true
        }
        .onChange(of: dismissFocusNonce) { _, _ in
            iosComposerFocused = false
        }
        .onChange(of: restoreDraftNonce) { _, _ in
            if let prompt = restoreDraftText, !prompt.isEmpty {
                localDraftText = localDraftText.isEmpty ? prompt : localDraftText + "\n" + prompt
                iosComposerFocused = true
            }
        }
        .fileImporter(isPresented: $isFileImporterPresented, allowedContentTypes: [.image, .plainText, .sourceCode, .json, .xml, .html, .data], allowsMultipleSelection: false) { result in
            if case .success(let urls) = result, let url = urls.first, let targetSid = importSessionId {
                Task { await store.importFileURL(url, forSideChat: true, sessionId: targetSid) }
            }
        }
        .photosPicker(isPresented: $isPhotoPickerPresented, selection: $selectedPhotoItem, matching: .images)
        .onChange(of: selectedPhotoItem) { _, item in
            guard let item, let targetSid = importSessionId else { return }
            selectedPhotoItem = nil
            Task { if let data = try? await item.loadTransferable(type: Data.self) { await store.importImageData(data, filename: "side-\(Int(Date().timeIntervalSince1970)).jpg", forSideChat: true, sessionId: targetSid) } }
        }
    }

    private func loadDraft(for sessionId: String) {
        loadedSessionId = sessionId
        localDraftText = sessionId.isEmpty ? "" : (store.sideDraftTextBySession[sessionId] ?? "")
    }

    private func flushDraft(for sessionId: String) {
        guard !sessionId.isEmpty else { return }
        let existing = store.sideDraftTextBySession[sessionId] ?? ""
        if existing != localDraftText {
            store.sideDraftTextBySession[sessionId] = localDraftText.isEmpty ? nil : localDraftText
        }
    }

    private func queueSideFollowUp() {
        guard let sid = store.activeSideChat?.sessionId else { return }
        let content = localDraftText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !content.isEmpty else { return }
        let quote = quotedText
        let payload = quote.map { "> " + $0.replacingOccurrences(of: "\n", with: "\n> ") + "\n\n" + content } ?? content
        quotedText = nil
        localDraftText = ""
        if store.sideDraftTextBySession[sid] != nil {
            store.sideDraftTextBySession[sid] = nil
        }
        ChromaticHaptics.light()
        store.enqueueFollowUp(payload, sessionId: sid)
    }

    private func sendSide() {
        guard let sid = store.activeSideChat?.sessionId else { return }
        let content = localDraftText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !content.isEmpty || !store.pendingSideAttachments.isEmpty || !store.pendingSideImages.isEmpty else { return }
        let quote = quotedText
        let payload = quote.map { "> " + $0.replacingOccurrences(of: "\n", with: "\n> ") + "\n\n" + content } ?? content
        quotedText = nil
        localDraftText = ""
        if store.sideDraftTextBySession[sid] != nil {
            store.sideDraftTextBySession[sid] = nil
        }
        ChromaticHaptics.light()
        Task {
            let ok = await store.sendSideMessage(payload, sessionId: sid)
            if !ok && quotedText == nil { quotedText = quote }
            if !ok && !content.isEmpty {
                if loadedSessionId == sid && localDraftText.isEmpty {
                    localDraftText = content
                } else if (store.sideDraftTextBySession[sid] ?? "").isEmpty {
                    store.sideDraftTextBySession[sid] = content
                }
            }
        }
    }
}
#else
// MARK: - Isolated macOS Side Chat Composer Dock (Local Draft State)

private struct SideChatMacComposerDock: View {
    @ObservedObject var store: CompanionStore

    @AppStorage("mori.sendMode") private var sendMode: String = "enter"
    @State private var localDraftText: String = ""
    @State private var loadedSessionId: String = ""
    @State private var importSessionId: String?
    @State private var isFileImporterPresented = false
    @State private var macComposerFocused = false
    @State private var focusNonce: Int = 0

    private var isZh: Bool { store.language == .zh }
    private var activeSessionId: String { store.activeSideChat?.sessionId ?? "" }
    private var queuedFollowUps: [QueuedFollowUpItem] {
        guard !activeSessionId.isEmpty else { return [] }
        return store.queuedFollowUpsBySession[activeSessionId] ?? []
    }

    var body: some View {
        let sid = store.activeSideChat?.sessionId
        let canSend = (!localDraftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !store.pendingSideAttachments.isEmpty || !store.pendingSideImages.isEmpty) && store.activeSideChat != nil
        VStack(spacing: 6) {
            if !queuedFollowUps.isEmpty {
                VStack(alignment: .leading, spacing: 5) {
                    ForEach(queuedFollowUps) { item in
                        HStack(spacing: 6) {
                            Image(systemName: "text.append").font(.system(size: 10, weight: .medium)).foregroundStyle(store.accent.textColor)
                            Text(item.content).font(.system(size: 11.5)).foregroundStyle(MoriStyle.secondary).lineLimit(1)
                            Spacer(minLength: 4)
                            Button {
                                Task { await store.promoteFollowUpToSteer(id: item.id, sessionId: sid) }
                            } label: {
                                Image(systemName: "arrow.turn.down.right").font(.system(size: 10, weight: .medium)).foregroundStyle(store.accent.textColor)
                            }
                            .buttonStyle(.plain).help(isZh ? "立即插话" : "Steer now")
                            Button {
                                if let pulled = store.pullQueuedFollowUpForEdit(id: item.id, sessionId: sid) {
                                    localDraftText = localDraftText.isEmpty ? pulled : localDraftText + "\n" + pulled
                                    focusNonce &+= 1
                                }
                            } label: {
                                Image(systemName: "arrow.uturn.backward").font(.system(size: 10, weight: .medium)).foregroundStyle(MoriStyle.quiet)
                            }
                            .buttonStyle(.plain).help(isZh ? "撤回编辑" : "Edit")
                            Button {
                                store.removeQueuedFollowUp(id: item.id, sessionId: sid)
                            } label: {
                                Image(systemName: "xmark").font(.system(size: 9.5, weight: .semibold)).foregroundStyle(MoriStyle.quiet)
                            }
                            .buttonStyle(.plain).help(isZh ? "移出队列" : "Remove")
                        }
                        .padding(.horizontal, 10).padding(.vertical, 5)
                        .background(MoriStyle.surface, in: Capsule())
                        .overlay(Capsule().strokeBorder(MoriStyle.line, lineWidth: 0.6))
                    }
                }
                .padding(.horizontal, 14)
            }

            HStack(alignment: .bottom, spacing: 6) {
                MoriAddMenu(store: store, side: true) {
                    importSessionId = sid
                    isFileImporterPresented = true
                }

                let prompt = store.isSendingSide
                    ? (isZh ? "输入即纠偏 · ⌥↩ 排队…" : "Type to steer · ⌥↩ queue…")
                    : (isZh ? "继续旁聊…" : "Continue side chat…")
                MoriMacComposerTextView(
                    text: $localDraftText,
                    placeholder: prompt,
                    fontSize: 13.5,
                    minHeight: 24,
                    maxHeight: 160,
                    sendMode: sendMode,
                    isSending: store.isSendingSide,
                    focusNonce: focusNonce,
                    onFocusChange: { macComposerFocused = $0 },
                    onSubmit: sendSide,
                    onQueueFollowUp: { if store.isSendingSide && canSend { queueSideFollowUp() } },
                    onPasteImage: { Task { _ = await store.pasteClipboardImage(forSideChat: true) } },
                    onPasteFileURLs: { urls in
                        guard let targetSid = sid else { return }
                        Task {
                            for url in urls {
                                await store.importFileURL(url, forSideChat: true, sessionId: targetSid)
                            }
                        }
                    }
                )
                .padding(.vertical, 4)

                if store.isSendingSide {
                    if canSend {
                        Button { queueSideFollowUp() } label: {
                            Image(systemName: "text.append").font(.system(size: 11, weight: .medium))
                                .foregroundStyle(MoriStyle.secondary)
                                .frame(width: 30, height: 30).background(MoriStyle.bubble, in: Circle())
                        }
                        .buttonStyle(.plain).help(isZh ? "加入排队 (⌥↩)" : "Queue follow-up (⌥↩)")
                        Button { sendSide() } label: {
                            Image(systemName: "arrow.turn.down.right").font(.system(size: 11.5, weight: .bold)).foregroundStyle(MoriStyle.canvas)
                                .frame(width: 32, height: 32).background(Circle().fill(store.accent.color))
                        }
                        .buttonStyle(.plain).help(isZh ? "立即插话转向" : "Steer mid-turn")
                    }
                    Button { Task { await store.abortSideStream() } } label: {
                        Image(systemName: "stop.fill").font(.system(size: 10.5, weight: .bold))
                            .foregroundStyle(canSend ? MoriStyle.secondary : MoriStyle.canvas)
                            .frame(width: 32, height: 32).background(Circle().fill(canSend ? MoriStyle.mixed(0.08) : MoriStyle.ink))
                    }
                    .buttonStyle(.plain).help(isZh ? "停止旁聊回复" : "Stop generation")
                } else {
                    Button { sendSide() } label: {
                        Image(systemName: "arrow.up").font(.system(size: 13, weight: .medium))
                            .foregroundStyle(canSend ? MoriStyle.canvas : MoriStyle.quiet)
                            .frame(width: 30, height: 30).background(canSend ? store.accent.color : MoriStyle.bubble, in: Circle())
                    }
                    .buttonStyle(.plain).disabled(!canSend)
                }
            }
            .padding(.leading, 8).padding(.trailing, 5).padding(.vertical, 4).frame(minHeight: 40)
            .moriComposer(active: macComposerFocused, radius: 15)
            .padding(.horizontal, 14).padding(.bottom, 14).padding(.top, 4)
        }
        .onAppear {
            loadDraft(for: activeSessionId)
        }
        .onChange(of: activeSessionId) { _, nextSid in
            flushDraft(for: loadedSessionId)
            loadDraft(for: nextSid)
            if store.activeSideMessages.isEmpty {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) { focusNonce &+= 1 }
            }
        }
        .onDisappear {
            flushDraft(for: loadedSessionId)
        }
        .fileImporter(isPresented: $isFileImporterPresented, allowedContentTypes: [.image, .plainText, .sourceCode, .json, .xml, .html, .data], allowsMultipleSelection: false) { result in
            if case .success(let urls) = result, let url = urls.first, let targetSid = importSessionId {
                Task { await store.importFileURL(url, forSideChat: true, sessionId: targetSid) }
            }
        }
    }

    private func queueSideFollowUp() {
        guard let sid = store.activeSideChat?.sessionId else { return }
        let content = localDraftText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !content.isEmpty else { return }
        localDraftText = ""
        if store.sideDraftTextBySession[sid] != nil { store.sideDraftTextBySession[sid] = nil }
        ChromaticHaptics.light()
        store.enqueueFollowUp(content, sessionId: sid)
    }

    private func loadDraft(for sessionId: String) {
        loadedSessionId = sessionId
        localDraftText = sessionId.isEmpty ? "" : (store.sideDraftTextBySession[sessionId] ?? "")
    }

    private func flushDraft(for sessionId: String) {
        guard !sessionId.isEmpty else { return }
        let existing = store.sideDraftTextBySession[sessionId] ?? ""
        if existing != localDraftText {
            store.sideDraftTextBySession[sessionId] = localDraftText.isEmpty ? nil : localDraftText
        }
    }

    private func sendSide() {
        guard let sid = store.activeSideChat?.sessionId else { return }
        let content = localDraftText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !content.isEmpty || !store.pendingSideAttachments.isEmpty || !store.pendingSideImages.isEmpty else { return }
        localDraftText = ""
        if store.sideDraftTextBySession[sid] != nil {
            store.sideDraftTextBySession[sid] = nil
        }
        ChromaticHaptics.light()
        Task {
            let ok = await store.sendSideMessage(content, sessionId: sid)
            if !ok && !content.isEmpty {
                if loadedSessionId == sid && localDraftText.isEmpty {
                    localDraftText = content
                } else if (store.sideDraftTextBySession[sid] ?? "").isEmpty {
                    store.sideDraftTextBySession[sid] = content
                }
            }
        }
    }
}
#endif

// MARK: - Isolated Side Chat Streaming Bridges & Assistant Content

private struct SideStreamFollowBridge: View {
    let streamingTurn: StreamingTurnStore
    let sessionId: String
    let onTick: () -> Void

    var body: some View {
        let tick = streamingTurn.sideStreamTickBySession[sessionId] ?? 0
        Color.clear
            .frame(width: 0, height: 0)
            .onChange(of: tick) { _, _ in onTick() }
    }
}

private struct SideLiveAssistantBody: View {
    let store: CompanionStore
    let message: MessageDTO
    let hasApprovals: Bool
    let isZh: Bool
    let fontSize: CGFloat
    let fontFamily: String

    var body: some View {
        let streaming = message.status == "streaming"
        let liveContent = streaming ? store.streamingTurn.effectiveContent(for: message) : message.content
        let liveActivities = streaming ? store.streamingTurn.liveActivitiesByMessage[message.id] : nil
        let isThinking = streaming && liveContent.isEmpty && !hasApprovals
        let fileActivity = isThinking ? MoriReplyHeader.fileActivity(from: liveActivities, isZh: isZh) : nil

        #if os(macOS)
        MoriReplyHeaderContent(
            isThinkingPlaceholder: isThinking,
            thinkingStyle: isThinking ? store.inkStyle(for: message.id) : 0,
            accent: store.accent.color,
            fileActivity: fileActivity,
            compact: true,
            tilt: 10,
            messageId: message.id
        )
        .equatable()
        #else
        MoriReplyHeaderContent(
            isThinkingPlaceholder: isThinking,
            thinkingStyle: isThinking ? store.inkStyle(for: message.id) : 0,
            accent: store.accent.color,
            fileActivity: fileActivity,
            compact: true,
            tilt: -10,
            messageId: message.id
        )
        .equatable()
        #endif

        if !liveContent.isEmpty {
            let md = RichMarkdownContentView(
                content: liveContent,
                accent: store.accent,
                isZh: isZh,
                isStreaming: streaming,
                compact: true,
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

#if os(iOS)
private struct SideIOSLiveAssistantContent: View {
    let store: CompanionStore
    let message: MessageDTO
    let hasApprovals: Bool
    let thinkingStyle: Int
    let accent: ChromaticAccent
    let isZh: Bool
    let isSending: Bool
    let isHeld: Bool
    let showHeaderTimestamp: Bool
    let tilt: Double
    let fontSize: CGFloat
    let fontFamily: String
    let copyableText: String
    let iosRouter: MoriIOSRouter?
    let heldMessageBinding: Binding<MoriIOSHeldMessage?>
    let holdCallbacks: MoriIOSMessageActionCallbacks

    var body: some View {
        let streaming = message.status == "streaming"
        let liveContent = streaming ? store.streamingTurn.effectiveContent(for: message) : message.content
        let liveActivities = streaming ? store.streamingTurn.liveActivitiesByMessage[message.id] : nil
        let isThinking = streaming && liveContent.isEmpty && !hasApprovals
        let fileActivity = isThinking ? MoriReplyHeader.fileActivity(from: liveActivities, isZh: isZh) : nil

        HStack(alignment: .center, spacing: 8) {
            Button {
                ChromaticHaptics.soft()
                iosRouter?.presentSheet(.thinkingPreview)
            } label: {
                MoriReplyHeaderContent(
                    isThinkingPlaceholder: isThinking,
                    thinkingStyle: isThinking ? (thinkingStyle == 0 ? store.inkStyle(for: message.id) : thinkingStyle) : 0,
                    accent: accent.color,
                    fileActivity: fileActivity,
                    compact: false,
                    tilt: tilt,
                    messageId: message.id
                )
                .equatable()
                .opacity(isHeld ? 0.5 : 1)
                .frame(minHeight: 26, alignment: .leading)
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

        if !liveContent.isEmpty {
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
                allowBranch: false,
                isZh: isZh,
                isBusy: isSending,
                heldMessage: heldMessageBinding,
                callbacks: holdCallbacks
            )
        }
    }
}
#endif

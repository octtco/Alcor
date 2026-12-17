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
    @State private var importSessionId: String?
    @State private var isFileImporterPresented = false
    @State private var expandedContinuationIds: Set<String> = []
    @State private var autoFollowBottom = true
    @State private var isUserScrolling = false
    @State private var lastFollowScrollAt: TimeInterval = 0
    #if os(iOS)
    private let iosRouter: MoriIOSRouter?
    private let iosSheetHub: MoriIOSComposerSheetHub?
    @AppStorage("mori.showTimestamps") private var showTimestamps = true
    @AppStorage("mori.fontSize") private var moriFontSize: Double = 16
    @AppStorage("mori.fontFamily") private var moriFontFamily: String = "system"
    @AppStorage("mori.reduceMotion") private var appReduceMotion = false
    @Environment(\.accessibilityReduceMotion) private var sysReduceMotion
    @State private var iosStreamWidth: CGFloat = 393
    @State private var iosComposerFocused = false
    @State private var sideQuotedText: String? = nil
    @State private var heldMessage: MoriIOSHeldMessage? = nil
    @State private var scrollToBottomTrigger: Int = 0
    @State private var isDropTargeted = false
    @State private var isPhotoPickerPresented = false
    @State private var selectedPhotoItem: PhotosPickerItem?
    #endif
    @FocusState private var composerFocused: Bool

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
    private var sideQueuedFollowUps: [QueuedFollowUpItem] {
        store.activeSideChat.flatMap { store.queuedFollowUpsBySession[$0.sessionId] } ?? []
    }
    private var sidePendingSteers: Int {
        store.activeSideChat.flatMap { store.pendingSteerCountBySession[$0.sessionId] } ?? 0
    }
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
                pendingChipsBar
                if let id = store.activeSideChatId {
                    MoriModelControls(store: store, sessionID: id).frame(maxWidth: .infinity, alignment: .trailing).padding(.horizontal, 18)
                }
                bottomComposer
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
            iosComposerDock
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
        .onChange(of: isUserScrolling) { _, scrolling in
            if scrolling && heldMessage != nil { heldMessage = nil }
        }
        .onDisappear {
            heldMessage = nil
        }
        #endif
        .sheet(item: $editingMessage) { message in
            MessageEditSheet(store: store, message: message, isSide: true)
        }
        .onChange(of: store.activeSideChatId) { _, _ in
            #if os(iOS)
            sideQuotedText = nil
            heldMessage = nil
            #else
            if store.activeSideMessages.isEmpty {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) { composerFocused = true }
            }
            #endif
        }
        .fileImporter(isPresented: $isFileImporterPresented, allowedContentTypes: [.image, .plainText, .sourceCode, .json, .xml, .html, .data], allowsMultipleSelection: false) { result in
            if case .success(let urls) = result, let url = urls.first, let sid = importSessionId {
                Task { await store.importFileURL(url, forSideChat: true, sessionId: sid) }
            }
        }
        #if os(iOS)
        .photosPicker(isPresented: $isPhotoPickerPresented, selection: $selectedPhotoItem, matching: .images)
        .onChange(of: selectedPhotoItem) { _, item in
            guard let item, let sid = importSessionId else { return }
            selectedPhotoItem = nil
            Task { if let data = try? await item.loadTransferable(type: Data.self) { await store.importImageData(data, filename: "side-\(Int(Date().timeIntervalSince1970)).jpg", forSideChat: true, sessionId: sid) } }
        }
        #endif
    }

    #if os(iOS)
    private var headerBar: some View {
        HStack(spacing: 4) {
            MoriIconButton(symbol: "chevron.left", label: isZh ? "返回" : "Back") {
                onClose()
            }
            Text(store.activeSideChat?.topic ?? (isZh ? "旁聊" : "Side Chat"))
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

    private func shouldShowSideTimestamp(at index: Int) -> Bool {
        guard showTimestamps else { return false }
        let messages = store.activeSideMessages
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

        return ScrollViewReader { proxy in
            ScrollView(.vertical, showsIndicators: false) {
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
                            let hasTimestamp = shouldShowSideTimestamp(at: idx)
                            let prevMessage: MessageDTO? = idx > 0 ? messages[idx - 1] : nil
                            let precededByAssistant = prevMessage.map { !$0.isUser && !$0.isSystemContinuation } ?? false
                            let showConsecutiveAssistantSeparator = precededByAssistant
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
                            VStack(alignment: .leading, spacing: 12) {
                                if hasTimestamp {
                                    Text(msg.displayDateHeader(isZh: isZh))
                                        .font(.system(size: 12)).monospacedDigit()
                                        .foregroundStyle(MoriStyle.quiet)
                                        .frame(maxWidth: .infinity, alignment: .center)
                                        .padding(.top, idx == 0 ? 0 : 4)
                                        .padding(.bottom, narrowStream ? 2 : 5)
                                }
                                iosSideMessageRow(msg, index: idx, showHeaderTimestamp: showConsecutiveAssistantSeparator)
                            }
                            .padding(.top, rowTopGap)
                            .background(store.sideSearchTarget == msg.id ? store.accent.soft : Color.clear, in: RoundedRectangle(cornerRadius: 14))
                            .id(msg.id)
                        }
                    }

                    Color.clear.frame(height: 12)
                    Color.clear.frame(height: 1).id("side-bottom-anchor")
                        .onAppear {
                            if #unavailable(iOS 18.0, macOS 15.0) { autoFollowBottom = true }
                        }
                        .onDisappear {
                            if #unavailable(iOS 18.0, macOS 15.0) { autoFollowBottom = false }
                        }
                }
                .padding(.top, 9)
                .padding(.horizontal, horizontalPad)
                .frame(maxWidth: MoriStyle.readingWidth, alignment: .leading)
                .frame(maxWidth: .infinity, alignment: .top)
                .contentShape(Rectangle())
                .onTapGesture {
                    if heldMessage != nil { heldMessage = nil }
                    iosComposerFocused = false
                    composerFocused = false
                    NativeKeyboard.dismiss()
                }
            }
            .scrollIndicators(.hidden)
            .scrollDismissesKeyboard(.interactively)
            .streamingScrollTracking(autoFollow: $autoFollowBottom, isUserScrolling: $isUserScrolling)
            .defaultScrollAnchor(messages.isEmpty ? .top : .bottom)
            .background(
                GeometryReader { geo in
                    Color.clear
                        .onAppear { if geo.size.width > 0 { iosStreamWidth = geo.size.width } }
                        .onChange(of: geo.size.width) { _, w in if w > 0 { iosStreamWidth = w } }
                }
            )
            .overlay(alignment: .bottom) {
                ZStack(alignment: .bottom) {
                    LinearGradient(
                        colors: [MoriStyle.canvas.opacity(0), MoriStyle.canvas],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                    .frame(height: 13)
                    .allowsHitTesting(false)

                    if !autoFollowBottom && !messages.isEmpty {
                        Button {
                            ChromaticHaptics.light()
                            scrollToBottomTrigger &+= 1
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
                        .transition(.opacity.combined(with: .scale(scale: 0.85)))
                    }
                }
            }
            .animation(still ? nil : .easeOut(duration: 0.18), value: autoFollowBottom)
            .onAppear {
                DispatchQueue.main.async {
                    var tx = Transaction(); tx.disablesAnimations = true
                    withTransaction(tx) { proxy.scrollTo("side-bottom-anchor", anchor: .bottom) }
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
                guard autoFollowBottom else { return }
                DispatchQueue.main.async {
                    withAnimation(still ? nil : .easeOut(duration: 0.22)) {
                        proxy.scrollTo("side-bottom-anchor", anchor: .bottom)
                    }
                }
            }
            .onChange(of: scrollToBottomTrigger) { _, _ in
                autoFollowBottom = true
                withAnimation(still ? nil : .easeOut(duration: 0.22)) {
                    proxy.scrollTo("side-bottom-anchor", anchor: .bottom)
                }
            }
            .task(id: store.sideSearchTarget.flatMap { id in store.activeSideMessages.contains { $0.id == id } ? id : nil }) {
                guard let id = store.sideSearchTarget, store.activeSideMessages.contains(where: { $0.id == id }) else { return }
                await Task.yield(); autoFollowBottom = false; proxy.scrollTo(id, anchor: .center)
                try? await Task.sleep(for: .milliseconds(1500))
                if !Task.isCancelled && store.sideSearchTarget == id { store.sideSearchTarget = nil }
            }
            .onChange(of: store.activeSideMessages.last?.id) { _, _ in
                if store.activeSideMessages.last?.isUser == true {
                    autoFollowBottom = true
                    DispatchQueue.main.async { proxy.scrollTo("side-bottom-anchor", anchor: .bottom) }
                } else {
                    followSideBottomIfNeeded(proxy: proxy)
                }
            }
            .onChange(of: store.activeSideMessages.last?.content.count) { _, _ in
                if store.activeSideMessages.last?.status == "streaming" { followSideBottomIfNeeded(proxy: proxy) }
            }
            .onChange(of: store.liveActivitiesByMessage) { _, _ in
                if store.isSendingSide { followSideBottomIfNeeded(proxy: proxy) }
            }
            .onChange(of: store.liveReasoningByMessage) { _, _ in
                if store.isSendingSide { followSideBottomIfNeeded(proxy: proxy) }
            }
        }
        .background(MoriStyle.canvas)
    }

    private func sideCopyableText(for msg: MessageDTO) -> String {
        if msg.isUser {
            let p = msg.parsedUserAttachments.prompt.trimmingCharacters(in: .whitespacesAndNewlines)
            return p.isEmpty ? msg.content.trimmingCharacters(in: .whitespacesAndNewlines) : p
        }
        if msg.isSystemError {
            return msg.partialAssistantContent.isEmpty ? msg.systemErrorDetail : msg.partialAssistantContent
        }
        return msg.content.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var iosSideMessageCallbacks: MoriIOSMessageActionCallbacks {
        MoriIOSMessageActionCallbacks(
            onCopy: { text in
                NativeClipboard.copy(text)
                store.showToast(isZh ? "已复制" : "Copied")
            },
            onQuote: { text in
                sideQuotedText = text
                iosComposerFocused = true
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

    @ViewBuilder
    private func iosSideMessageRow(_ msg: MessageDTO, index: Int, showHeaderTimestamp: Bool = false) -> some View {
        let isHeld = heldMessage?.id == msg.id
        let copyable = sideCopyableText(for: msg)
        let narrowStream = iosStreamWidth < 375
        let bubbleFontSize = max(12.5, (narrowStream ? CGFloat(moriFontSize) - 1 : CGFloat(moriFontSize)) - 0.5)

        if msg.isSystemContinuation {
            sideMessageRow(msg)
        } else if msg.isUser {
            let parsed = msg.parsedUserAttachments, imgs = msg.attachedImages
            VStack(alignment: .trailing, spacing: 5) {
                if msg.isSteered {
                    HStack(spacing: 4) {
                        Image(systemName: "arrow.turn.down.right").font(.system(size: 9.5, weight: .semibold))
                        Text(isZh ? "已插话转向" : "Steered").font(.system(size: 10.5, weight: .medium))
                    }
                    .foregroundStyle(store.accent.textColor).padding(.horizontal, 4)
                }
                VStack(alignment: .trailing, spacing: 8) {
                    if !imgs.isEmpty { MessageImageStrip(images: imgs, serverURL: store.serverURL, accent: store.accent, compact: false) }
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
                            .font(MoriStyle.readingFont(size: bubbleFontSize, family: moriFontFamily))
                            .lineSpacing(5.5)
                            .foregroundStyle(isHeld ? store.accent.textColor : MoriStyle.ink)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(.horizontal, iosStreamWidth < 337 ? 12 : 15)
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
                        shape.fill(MoriStyle.canvas).overlay(shape.fill(store.accent.color.opacity(0.10)))
                    } else {
                        shape.fill(MoriStyle.bubble)
                    }
                }
                .moriIOSMessageHold(
                    message: msg,
                    copyableText: copyable,
                    isUser: true,
                    canEdit: !msg.isSystemContinuation,
                    canRetry: false,
                    allowBranch: false,
                    isZh: isZh,
                    isBusy: store.isSendingSide,
                    heldMessage: $heldMessage,
                    callbacks: iosSideMessageCallbacks
                )
            }
            .frame(maxWidth: narrowStream ? .infinity : max(220, (iosStreamWidth - 40) * 0.93), alignment: .trailing)
            .frame(maxWidth: .infinity, alignment: .trailing)
        } else if msg.isSystemError {
            let sid = store.activeSideChat?.sessionId
            let restorePrompt: String? = {
                let rows = store.activeSideMessages
                if let idx = rows.firstIndex(where: { $0.id == msg.id }), idx > 0 {
                    let prev = rows[idx - 1]
                    if prev.isUser { return prev.parsedUserAttachments.prompt }
                }
                return nil
            }()
            VStack(alignment: .leading, spacing: 10) {
                if !msg.partialAssistantContent.isEmpty {
                    RichMarkdownView(content: msg.partialAssistantContent, accent: store.accent, isZh: isZh, isStreaming: false, compact: false)
                        .equatable()
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                SystemErrorNoticeView(
                    code: msg.systemErrorCode,
                    detail: msg.systemErrorDetail,
                    providerModel: msg.errorProviderModel,
                    timestamp: msg.displayTime,
                    isZh: isZh,
                    compact: false,
                    accent: store.accent,
                    onOpenSettings: {
                        if let iosRouter { iosRouter.openSettings(.models) }
                        else { onClose(); store.openHub(section: .settings) }
                    },
                    onRetry: store.isSendingSide ? nil : { Task { await store.retryMessage(msg, isSide: true) } },
                    onRestoreToComposer: restorePrompt.flatMap { prompt in
                        sid.map { activeId in
                            {
                                let current = store.sideDraftTextBySession[activeId] ?? ""
                                store.sideDraftTextBySession[activeId] = current.isEmpty ? prompt : current + "\n" + prompt
                                iosComposerFocused = true
                            }
                        }
                    }
                )
                .moriIOSMessageHold(
                    message: msg,
                    copyableText: copyable,
                    isUser: false,
                    canEdit: false,
                    canRetry: true,
                    isPureSystemError: msg.partialAssistantContent.isEmpty,
                    allowBranch: false,
                    isZh: isZh,
                    isBusy: store.isSendingSide,
                    heldMessage: $heldMessage,
                    callbacks: iosSideMessageCallbacks
                )
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            let msgApprovals = store.inlineApprovals(for: msg)
            let tilt: Double = index.isMultiple(of: 2) ? -9 : 9
            VStack(alignment: .leading, spacing: 11) {
                HStack(alignment: .center, spacing: 8) {
                    Button {
                        ChromaticHaptics.soft()
                        iosRouter?.presentSheet(.thinkingPreview)
                    } label: {
                        MoriReplyHeader(store: store, message: msg, compact: false, tilt: tilt)
                            .opacity(isHeld ? 0.5 : 1)
                            .frame(minHeight: 26, alignment: .leading)
                    }
                    .buttonStyle(.plain)
                    if showHeaderTimestamp && !msg.displayTime.isEmpty {
                        Spacer(minLength: 8)
                        Text(msg.displayTime)
                            .font(.system(size: 11.5))
                            .monospacedDigit()
                            .foregroundStyle(MoriStyle.quiet)
                    }
                }
                .padding(.bottom, -5)

                if !msg.content.isEmpty {
                    let streaming = msg.status == "streaming"
                    RichMarkdownView(content: msg.content, accent: store.accent, isZh: isZh, isStreaming: streaming, compact: false)
                        .equatable()
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(isHeld ? 6 : 0)
                        .background(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .fill(isHeld ? store.accent.color.opacity(0.10) : Color.clear)
                        )
                        .moriIOSMessageHold(
                            message: msg,
                            copyableText: copyable,
                            isUser: false,
                            canEdit: false,
                            canRetry: msg.canRegenerate,
                            allowBranch: false,
                            isZh: isZh,
                            isBusy: store.isSendingSide,
                            heldMessage: $heldMessage,
                            callbacks: iosSideMessageCallbacks
                        )
                }

                ForEach(msg.resultPaths, id: \.self) { path in
                    let snippet = msg.fileSnippet(path)
                    MoriFileResult(
                        store: store,
                        path: path,
                        snippet: snippet,
                        onOpen: {
                            if let iosRouter { iosRouter.push(.file(path: path)) }
                        },
                        onQuote: {
                            sideQuotedText = (isZh ? "工作区文件：\(path)\n" : "Workspace file: \(path)\n") + (snippet ?? "")
                            iosComposerFocused = true
                        }
                    )
                }

                ForEach(msgApprovals) { app in sideApprovalCard(app) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var iosComposerDock: some View {
        let sid = store.activeSideChat?.sessionId ?? ""
        let draftBinding = Binding<String>(
            get: { sid.isEmpty ? "" : (store.sideDraftTextBySession[sid] ?? "") },
            set: { text in if !sid.isEmpty { store.sideDraftTextBySession[sid] = text } }
        )
        let hasPending = !store.pendingSideAttachments.isEmpty || !store.pendingSideImages.isEmpty

        return VStack(spacing: 8) {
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
                                    let current = store.sideDraftTextBySession[sid] ?? ""
                                    store.sideDraftTextBySession[sid] = current.isEmpty ? pulled : current + "\n" + pulled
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

            pendingChipsBar

            MoriIOSComposer(
                store: store,
                router: iosRouter,
                sessionID: sid,
                isSideChat: true,
                isSending: store.isSendingSide,
                hasPendingAttachments: hasPending,
                draftText: draftBinding,
                quotedText: $sideQuotedText,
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
                                    sideQuotedText = ref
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
    }

    private func queueSideFollowUp() {
        guard let sid = store.activeSideChat?.sessionId else { return }
        let content = (store.sideDraftTextBySession[sid] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !content.isEmpty else { return }
        let quote = sideQuotedText
        let payload = quote.map { "> " + $0.replacingOccurrences(of: "\n", with: "\n> ") + "\n\n" + content } ?? content
        sideQuotedText = nil
        store.sideDraftTextBySession[sid] = nil
        ChromaticHaptics.light()
        store.enqueueFollowUp(payload, sessionId: sid)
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
                            .onAppear {
                                if #unavailable(iOS 18.0, macOS 15.0) { autoFollowBottom = true }
                            }
                            .onDisappear {
                                if #unavailable(iOS 18.0, macOS 15.0) { autoFollowBottom = false }
                            }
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
                        composerFocused = false
                        NativeKeyboard.dismiss()
                    }
                    #endif
                }
                .scrollIndicators(.hidden)
                .scrollDismissesKeyboard(.interactively)
                .streamingScrollTracking(autoFollow: $autoFollowBottom, isUserScrolling: $isUserScrolling)
                .defaultScrollAnchor(.bottom)
                .onAppear { var tx = Transaction(); tx.disablesAnimations = true; withTransaction(tx) { proxy.scrollTo("side-bottom-anchor", anchor: .bottom) } }
                .task(id: store.sideSearchTarget.flatMap { id in store.activeSideMessages.contains { $0.id == id } ? id : nil }) {
                    guard let id = store.sideSearchTarget, store.activeSideMessages.contains(where: { $0.id == id }) else { return }
                    await Task.yield(); autoFollowBottom = false; proxy.scrollTo(id, anchor: .center)
                    try? await Task.sleep(for: .milliseconds(1500))
                    if !Task.isCancelled && store.sideSearchTarget == id { store.sideSearchTarget = nil }
                }
                .onChange(of: store.activeSideMessages.last?.id) { _, _ in
                    if store.activeSideMessages.last?.isUser == true {
                        autoFollowBottom = true
                        DispatchQueue.main.async { proxy.scrollTo("side-bottom-anchor", anchor: .bottom) }
                    } else {
                        followSideBottomIfNeeded(proxy: proxy)
                    }
                }
                .onChange(of: store.activeSideMessages.last?.content.count) { _, _ in if store.activeSideMessages.last?.status == "streaming" { followSideBottomIfNeeded(proxy: proxy) } }
                .onChange(of: store.liveActivitiesByMessage) { _, _ in if store.isSendingSide { followSideBottomIfNeeded(proxy: proxy) } }
                .onChange(of: store.liveReasoningByMessage) { _, _ in if store.isSendingSide { followSideBottomIfNeeded(proxy: proxy) } }
            }
            .id(store.activeSideChat?.sessionId ?? "side-none")
        }
    }

    private func followSideBottomIfNeeded(proxy: ScrollViewProxy) {
        guard autoFollowBottom && !isUserScrolling else { return }
        let now = ProcessInfo.processInfo.systemUptime
        guard now - lastFollowScrollAt >= 0.09 else { return }
        lastFollowScrollAt = now
        var tx = Transaction(); tx.disablesAnimations = true
        withTransaction(tx) { proxy.scrollTo("side-bottom-anchor", anchor: .bottom) }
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
                    RichMarkdownView(content: msg.partialAssistantContent, accent: store.accent, isZh: isZh, isStreaming: false, compact: true).equatable().textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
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
                #if os(macOS)
                MoriReplyHeader(store: store, message: msg, compact: true)
                #else
                MoriReplyHeader(store: store, message: msg, compact: true, tilt: -10)
                #endif
                if !msg.content.isEmpty {
                    let streaming = msg.status == "streaming"
                    let md = RichMarkdownView(content: msg.content, accent: store.accent, isZh: isZh, isStreaming: streaming, compact: true)
                        .equatable()
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if streaming { md } else { md.textSelection(.enabled) }
                }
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

    @ViewBuilder
    private var pendingChipsBar: some View {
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

    private var bottomComposer: some View {
        let sid = store.activeSideChat?.sessionId
        let draftText = Binding<String>(
            get: { sid.flatMap { store.sideDraftTextBySession[$0] } ?? "" },
            set: { text in if let sid { store.sideDraftTextBySession[sid] = text } }
        )
        let canSend = (!draftText.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !store.pendingSideAttachments.isEmpty || !store.pendingSideImages.isEmpty) && store.activeSideChat != nil
        return HStack(spacing: 6) {
            #if os(macOS)
            MoriAddMenu(store: store, side: true) {
                importSessionId = sid
                isFileImporterPresented = true
            }
            #else
            Menu {
                Button { ChromaticHaptics.light(); importSessionId = store.activeSideChat?.sessionId; isFileImporterPresented = true } label: { Label(isZh ? "附带图片或文件" : "Attach Image or File", systemImage: "paperclip") }
                Button { ChromaticHaptics.light(); importSessionId = store.activeSideChat?.sessionId; isPhotoPickerPresented = true } label: { Label(isZh ? "从相册选取图片" : "Photo Library", systemImage: "photo") }
            } label: {
                let hasPending = !store.pendingSideAttachments.isEmpty || !store.pendingSideImages.isEmpty
                Image(systemName: "plus").font(.system(size: 18, weight: .regular))
                    .foregroundStyle(hasPending ? store.accent.textColor : MoriStyle.secondary)
                    .frame(width: 36, height: 36).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            #endif

            let prompt = isZh ? "继续旁聊…" : "Continue side chat…"
            TextField(store.isSendingSide ? (isZh ? "回复中，输入可直接插话…" : "Replying — type to steer…") : prompt, text: draftText, axis: .vertical)
                .lineLimit(1...5).textFieldStyle(.plain)
                #if os(macOS)
                .font(.system(size: 13.5)).foregroundStyle(MoriStyle.ink)
                .focused($composerFocused).padding(.vertical, 6)
                .onKeyPress(keys: [.return]) { key in
                    if let editor = NSApp.keyWindow?.firstResponder as? NSTextView {
                        if editor.hasMarkedText() { return .ignored }
                        if key.modifiers.contains(.shift) { editor.insertNewlineIgnoringFieldEditor(nil); return .handled }
                    }
                    return .ignored
                }
                .onSubmit { sendSide() }
                #else
                .font(.system(size: 16)).foregroundStyle(MoriStyle.ink)
                .focused($composerFocused).padding(.vertical, 5).onSubmit { sendSide() }
                #endif

            if store.isSendingSide {
                if canSend {
                    Button { sendSide() } label: {
                        Image(systemName: "arrow.turn.down.right").font(.system(size: 11.5, weight: .bold)).foregroundStyle(MoriStyle.canvas)
                            .frame(width: 34, height: 34).background(Circle().fill(store.accent.color))
                    }
                    .buttonStyle(.plain)
                }
                Button { Task { await store.abortSideStream() } } label: {
                    Image(systemName: "stop.fill").font(.system(size: 11, weight: .bold))
                        .foregroundStyle(canSend ? MoriStyle.secondary : MoriStyle.canvas)
                        .frame(width: 34, height: 34).background(Circle().fill(canSend ? MoriStyle.mixed(0.08) : MoriStyle.ink))
                }
                .buttonStyle(.plain)
            } else {
                Button { sendSide() } label: {
                    #if os(macOS)
                    Image(systemName: "arrow.up").font(.system(size: 13, weight: .medium))
                        .foregroundStyle(canSend ? MoriStyle.canvas : MoriStyle.quiet)
                        .frame(width: 30, height: 30).background(canSend ? store.accent.color : MoriStyle.bubble, in: Circle())
                    #else
                    Image(systemName: "arrow.up").font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(canSend ? MoriStyle.canvas : MoriStyle.quiet)
                        .frame(width: 34, height: 34)
                        .background(canSend ? store.accent.color : MoriStyle.mixed(0.08), in: Circle())
                    #endif
                }
                .buttonStyle(.plain).disabled(!canSend)
            }
        }
        #if os(macOS)
        .padding(.leading, 8).padding(.trailing, 5).padding(.vertical, 4).frame(minHeight: 40)
        .moriComposer(active: composerFocused, radius: 15)
        .padding(.horizontal, 14).padding(.bottom, 14).padding(.top, 4)
        #else
        .padding(.leading, 10).padding(.trailing, 7).padding(.vertical, 6).frame(minHeight: 48)
        .background(MoriStyle.composer, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        .padding(.horizontal, 18).padding(.bottom, 10).padding(.top, 6)
        .background(MoriStyle.canvas)
        .overlay(alignment: .top) {
            LinearGradient(colors: [MoriStyle.canvas.opacity(0), MoriStyle.canvas], startPoint: .top, endPoint: .bottom)
                .frame(height: 12)
                .offset(y: -11)
                .allowsHitTesting(false)
        }
        #endif
    }

    private func sendSide() {
        guard let sid = store.activeSideChat?.sessionId else { return }
        let content = (store.sideDraftTextBySession[sid] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !content.isEmpty || !store.pendingSideAttachments.isEmpty || !store.pendingSideImages.isEmpty else { return }
        #if os(iOS)
        let quote = sideQuotedText
        let payload = quote.map { "> " + $0.replacingOccurrences(of: "\n", with: "\n> ") + "\n\n" + content } ?? content
        sideQuotedText = nil
        #else
        let payload = content
        #endif
        store.sideDraftTextBySession[sid] = nil; ChromaticHaptics.light()
        Task {
            let ok = await store.sendSideMessage(payload, sessionId: sid)
            #if os(iOS)
            if !ok && sideQuotedText == nil { sideQuotedText = quote }
            #endif
            if !ok && (store.sideDraftTextBySession[sid] ?? "").isEmpty && !content.isEmpty { store.sideDraftTextBySession[sid] = content }
        }
    }
}

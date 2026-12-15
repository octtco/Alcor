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
    @State private var distillDraft = ""
    @State private var distillToMemory = false
    @State private var isFileImporterPresented = false
    @State private var expandedContinuationIds: Set<String> = []
    @State private var autoFollowBottom = true
    @State private var isUserScrolling = false
    @State private var lastFollowScrollAt: TimeInterval = 0
    #if os(iOS)
    @State private var isPhotoPickerPresented = false
    @State private var selectedPhotoItem: PhotosPickerItem?
    #endif
    @FocusState private var composerFocused: Bool

    public init(store: CompanionStore, headerHeight: CGFloat = 60, onClose: @escaping () -> Void) {
        self.store = store
        self.headerHeight = headerHeight
        self.onClose = onClose
    }
    private var isZh: Bool { store.language == .zh }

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
            if store.isDistillOpen, store.activeSideChat != nil { distillPanel }
            messagesStream
            pendingChipsBar
            bottomComposer
            #endif
        }
        .background(ChromaticPalette.bgPorcelain)
        #if os(iOS)
        .overlay(alignment: .leading) { Rectangle().fill(ChromaticPalette.hairline).frame(width: 1) }
        #endif
        .sheet(item: $editingMessage) { message in
            MessageEditSheet(store: store, message: message, isSide: true)
        }
        .onChange(of: store.activeSideChatId) { _, _ in
            #if os(macOS)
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
        VStack(spacing: 10) {
            HStack(spacing: 8) {
                HStack(spacing: 6) {
                    Image(systemName: "arrow.triangle.branch").font(.system(size: 13, weight: .medium)).foregroundStyle(ChromaticPalette.fgPrimary)
                    Text(isZh ? "旁聊" : "Side Chats").font(.system(size: 13.5, weight: .semibold)).foregroundStyle(ChromaticPalette.fgPrimary)
                }
                Spacer()
                if store.activeSideChat != nil {
                    Button {
                        ChromaticHaptics.light()
                        withAnimation(.spring(response: 0.28, dampingFraction: 0.84)) {
                            store.isDistillOpen.toggle()
                            // Keep blank by default so backend AI auto-distills unless user customizes.
                            if store.isDistillOpen { distillDraft = "" }
                        }
                    } label: {
                        HStack(spacing: 5) {
                            if store.isDistillingActiveSide { ProgressView().controlSize(.mini) }
                            Text(store.isDistillingActiveSide ? (isZh ? "沉淀中…" : "Distilling…") : (isZh ? "沉淀回主线" : "Distill"))
                                .font(.system(size: 11.5, weight: .medium)).foregroundStyle(ChromaticPalette.fgSecondary)
                        }
                        .padding(.horizontal, 11).frame(height: 27).background(Capsule().fill(ChromaticPalette.bgWell))
                    }
                    .buttonStyle(.plain).disabled(store.isDistillingActiveSide)
                }
                Button { ChromaticHaptics.light(); onClose() } label: {
                    Image(systemName: "xmark").font(.system(size: 12, weight: .semibold)).foregroundStyle(ChromaticPalette.fgMuted)
                        .frame(width: 28, height: 28).background(Circle().fill(ChromaticPalette.bgWell.opacity(0.65)))
                }
                .buttonStyle(.plain)
            }

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(store.sideChats) { sc in
                        let active = store.activeSideChat?.sessionId == sc.sessionId
                        Button { ChromaticHaptics.soft(); store.selectSideChat(sc.sessionId) } label: {
                            Text(sc.isDistilled ? "\(sc.topic) · \(isZh ? "已沉淀" : "Distilled")" : sc.topic)
                                .font(.system(size: 11.5, weight: active ? .semibold : .medium))
                                .foregroundStyle(active ? ChromaticPalette.fgPrimary : ChromaticPalette.fgSecondary).lineLimit(1)
                                .padding(.horizontal, 10).frame(height: 26)
                                .background(Capsule().fill(active ? ChromaticPalette.bgWhite : ChromaticPalette.bgWell).shadow(color: active ? Color(hex: 0x141822).opacity(0.08) : .clear, radius: 2, x: 0, y: 1))
                                .opacity(sc.isDistilled ? 0.65 : 1.0)
                        }
                        .buttonStyle(.plain)
                    }
                    Button { ChromaticHaptics.light(); store.presentNewSideChat(anchorMessageId: nil, anchorQuote: nil) } label: {
                        Text(store.isCreatingSideChat ? (isZh ? "创建中…" : "Creating…") : (isZh ? "+ 新旁聊" : "+ New"))
                            .font(.system(size: 11.5, weight: .medium)).foregroundStyle(ChromaticPalette.fgSecondary)
                            .padding(.horizontal, 10).frame(height: 26).background(Capsule().fill(ChromaticPalette.bgWell))
                            .opacity(store.isCreatingSideChat ? 0.6 : 1)
                    }
                    .buttonStyle(.plain).disabled(store.isCreatingSideChat)
                }
                .padding(.vertical, 2).padding(.trailing, 14)
            }
        }
        .padding(.horizontal, 16).padding(.top, 16).padding(.bottom, 11)
        .overlay(alignment: .bottom) { Rectangle().fill(ChromaticPalette.hairline).frame(height: 1) }
    }

    private var distillPanel: some View {
        let busy = store.isDistillingActiveSide
        return VStack(alignment: .leading, spacing: 10) {
            Text(isZh ? "将本条旁聊结论沉淀回主对话" : "Distill takeaway back into main dialogue").font(.system(size: 12.5, weight: .semibold)).foregroundStyle(ChromaticPalette.fgPrimary)
            ZStack(alignment: .topLeading) {
                TextEditor(text: $distillDraft).font(.system(size: 12.5)).foregroundStyle(ChromaticPalette.fgPrimary).scrollContentBackground(.hidden).padding(8).frame(height: 76).disabled(busy)
                if distillDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Text(isZh ? "留空由伴侣自动总结旁聊，也可手写微调结论…" : "Leave blank to auto-summarize, or write a takeaway…")
                        .font(.system(size: 12)).foregroundStyle(ChromaticPalette.fgMuted).padding(.horizontal, 13).padding(.vertical, 15).allowsHitTesting(false)
                }
            }
            .background(RoundedRectangle(cornerRadius: 11, style: .continuous).fill(ChromaticPalette.bgCanvas).overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(ChromaticPalette.hairline, lineWidth: 1)))

            HStack(spacing: 8) {
                HStack(spacing: 7) {
                    CircularCheckbox(isChecked: distillToMemory, accent: store.accent) { if !busy { distillToMemory.toggle() } }
                    Text(isZh ? "同步写入长期记忆" : "Save to memory").font(.system(size: 11.5)).foregroundStyle(ChromaticPalette.fgSecondary).onTapGesture { if !busy { distillToMemory.toggle() } }
                }
                .opacity(busy ? 0.6 : 1)
                Spacer()
                Button(isZh ? "取消" : "Cancel") { withAnimation(.spring(response: 0.24, dampingFraction: 0.86)) { store.isDistillOpen = false } }
                    .font(.system(size: 11.5, weight: .medium)).foregroundStyle(ChromaticPalette.fgSecondary)
                    .padding(.horizontal, 11).frame(height: 27).background(Capsule().fill(ChromaticPalette.bgWell)).buttonStyle(.plain)
                    .disabled(busy)
                Button {
                    ChromaticHaptics.light()
                    Task { await store.distillActiveSideChat(summary: distillDraft, toMemory: distillToMemory) }
                } label: {
                    HStack(spacing: 5) {
                        if busy { ProgressView().controlSize(.mini).tint(ChromaticPalette.fgOnAccent) }
                        Text(busy ? (isZh ? "总结沉淀中…" : "Distilling…") : (isZh ? "确认沉淀" : "Distill"))
                            .font(.system(size: 11.5, weight: .medium)).foregroundStyle(ChromaticPalette.fgOnAccent)
                    }
                    .padding(.horizontal, 12).frame(height: 27).background(Capsule().fill(store.accent.color.opacity(busy ? 0.72 : 1)))
                }
                .buttonStyle(.plain).disabled(busy)
            }
        }
        .padding(13).porcelainSurface(.tactile, radius: 18, accent: store.accent).padding(.horizontal, 14).padding(.top, 10).padding(.bottom, 4)
    }

    #endif

    #if os(macOS)
    private var sideBubbleText: Color { MoriStyle.ink }
    private var sideBubbleFill: Color { MoriStyle.bubble }
    #else
    private var sideBubbleText: Color { ChromaticPalette.fgOnAccent }
    private var sideBubbleFill: Color { store.accent.color }
    #endif

    private var messagesStream: some View {
        GeometryReader { viewport in
            ScrollViewReader { proxy in
                ScrollView(.vertical) {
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
                            #if os(macOS)
                            if let anchor = store.activeSideChat?.anchorMessageId, let message = store.mainMessages.first(where: { $0.id == anchor }) {
                                Text(message.content).lineLimit(3).font(.system(size: 12.5)).foregroundStyle(MoriStyle.secondary)
                            } else { Text(isZh ? "从这里开始旁聊。" : "Start a side chat.").font(.callout).foregroundStyle(MoriStyle.quiet) }
                            #else
                            Text(isZh ? "已为「\(store.activeSideChat?.topic ?? "")」开启独立旁聊，聊完可随时点击右上角「沉淀回主线」。" : "Side chat ready—distill back anytime.")
                                .font(.system(size: 13)).lineSpacing(3.5).foregroundStyle(ChromaticPalette.fgSecondary).padding(.top, 6)
                            #endif
                        } else {
                            ForEach(store.activeSideMessages) { msg in
                                sideMessageRow(msg)
                                    #if os(macOS)
                                    .background(store.sideSearchTarget == msg.id ? store.accent.soft : Color.clear, in: RoundedRectangle(cornerRadius: 10))
                                    #endif
                                    .id(msg.id)
                            }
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
                    .padding(16).frame(maxWidth: .infinity, minHeight: viewport.size.height, alignment: .topLeading)
                    .contentShape(Rectangle())
                    #if os(iOS)
                    .onTapGesture {
                        composerFocused = false
                        NativeKeyboard.dismiss()
                    }
                    #endif
                }
                .scrollDismissesKeyboard(.interactively)
                .streamingScrollTracking(autoFollow: $autoFollowBottom, isUserScrolling: $isUserScrolling)
                .defaultScrollAnchor(.bottom)
                .onAppear { var tx = Transaction(); tx.disablesAnimations = true; withTransaction(tx) { proxy.scrollTo("side-bottom-anchor", anchor: .bottom) } }
                #if os(macOS)
                .task(id: store.sideSearchTarget.flatMap { id in store.activeSideMessages.contains { $0.id == id } ? id : nil }) {
                    guard let id = store.sideSearchTarget, store.activeSideMessages.contains(where: { $0.id == id }) else { return }
                    await Task.yield(); autoFollowBottom = false; proxy.scrollTo(id, anchor: .center)
                    try? await Task.sleep(for: .milliseconds(1500))
                    if !Task.isCancelled && store.sideSearchTarget == id { store.sideSearchTarget = nil }
                }
                #endif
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
                    #if os(macOS)
                    .padding(.vertical, 5)
                    #else
                    .padding(.horizontal, 10).padding(.vertical, 5).porcelainSurface(.tactile, radius: 999, accent: store.accent)
                    #endif
                }
                .buttonStyle(.plain)
                if expanded {
                    Text(String(msg.content.prefix(1200))).font(.system(size: 10.5, design: .monospaced)).foregroundStyle(ChromaticPalette.fgSecondary)
                        .textSelection(.enabled).padding(9).frame(maxWidth: .infinity, alignment: .leading)
                        #if os(iOS)
                        .background(RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous).fill(ChromaticPalette.bgCanvas)
                            .overlay(RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous).strokeBorder(ChromaticPalette.hairline, lineWidth: 1)))
                        #endif
                }
            }
        } else if msg.isUser {
            let parsed = msg.parsedUserAttachments, imgs = msg.attachedImages
            VStack(alignment: .trailing, spacing: 4) {
                if msg.isSteered {
                    HStack(spacing: 3) { Image(systemName: "arrow.turn.down.right").font(.system(size: 9, weight: .semibold)); Text(isZh ? "已插话转向" : "Steered").font(.system(size: 10, weight: .medium)) }
                        .foregroundStyle(store.accent.color.opacity(0.82))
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
                                .foregroundStyle(sideBubbleText.opacity(0.9))
                                    #if os(iOS)
                                    .padding(.horizontal, 7).padding(.vertical, 2).background(Capsule().fill(Color.white.opacity(0.18)))
                                    #endif
                            }
                        }
                    }
                    #if os(macOS)
                    if !parsed.prompt.isEmpty { Text(parsed.prompt).font(.system(size: 14)).lineSpacing(3.5).foregroundStyle(sideBubbleText).textSelection(.enabled) }
                    #else
                    if !parsed.prompt.isEmpty { Text(parsed.prompt).font(.system(size: 13)).lineSpacing(3).foregroundStyle(sideBubbleText).textSelection(.enabled) }
                    #endif
                }
                #if os(macOS)
                .padding(.horizontal, 14).padding(.vertical, 9)
                .background(UnevenRoundedRectangle(topLeadingRadius: 16, bottomLeadingRadius: 16, bottomTrailingRadius: 5, topTrailingRadius: 16, style: .continuous).fill(sideBubbleFill))
                #else
                .padding(.horizontal, 13).padding(.vertical, 8)
                .background(UnevenRoundedRectangle(topLeadingRadius: 15, bottomLeadingRadius: 15, bottomTrailingRadius: 4, topTrailingRadius: 15, style: .continuous).fill(sideBubbleFill))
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
                                      onOpenSettings: { onClose(); store.openHub(section: .settings) },
                                      onRetry: store.isSendingSide ? nil : { Task { await store.retryMessage(msg, isSide: true) } })
            }
        } else {
            let traceInfo = store.effectiveTraceSteps(for: msg), reasoningInfo = store.effectiveReasoningSummary(for: msg), msgApprovals = store.inlineApprovals(for: msg)
            VStack(alignment: .leading, spacing: 8) {
                #if os(macOS)
                MoriReplyHeader(store: store, message: msg, compact: true)
                #else
                if !traceInfo.steps.isEmpty { FamilyTraceCard(steps: traceInfo.steps, accent: store.accent, traceId: msg.traceId, isLive: traceInfo.isLive) }
                if !reasoningInfo.text.isEmpty { ThinkingSummaryPill(text: reasoningInfo.text, isStreaming: reasoningInfo.isLive, accent: store.accent, isZh: isZh, compact: true) }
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
                if msg.content.isEmpty && msg.status == "streaming" && traceInfo.steps.isEmpty && reasoningInfo.text.isEmpty {
                    HStack(spacing: 5) { Circle().fill(store.accent.color.opacity(0.65)).frame(width: 5, height: 5); Text(isZh ? "思考中…" : "Thinking…").font(.system(size: 11.5)).foregroundStyle(ChromaticPalette.fgMuted) }
                }
                #endif
                ForEach(msgApprovals) { app in sideApprovalCard(app) }
            }
            .contextMenu {
                if !msg.content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Button { NativeClipboard.copy(msg.content) } label: { Label(isZh ? "复制内容" : "Copy", systemImage: "doc.on.doc") }
                }
                #if os(macOS)
                if !msg.content.isEmpty && store.status?.chatControls == true {
                    Button(isZh ? "选择这条带回…" : "Bring this back…") {
                        store.takeawayDrafts[msg.sessionId] = msg.content; store.isDistillOpen = true
                    }
                }
                #endif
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
        let onResolveUnknown: ((String) -> Void)? = app.isUnknownSideEffect ? { outcome in Task { await store.resolveUnknownApproval(app, outcome: outcome) } } : nil
        return InlineApprovalCard(
            store: store, approval: app, layer: store.approvalLayer(for: app.id), accent: store.accent, isZh: isZh, isBusy: store.busyApprovalIds.contains(app.id),
            onSelectLayer: { store.setApprovalLayer($0, for: app.id, surface: "side_chat") },
            onApprove: { Task { await store.resolveApproval(app, approve: true, continueInChat: false, surface: "side_chat") } },
            onApproveAndContinue: onContinue,
            onReject: { Task { await store.resolveApproval(app, approve: false, continueInChat: false, surface: "side_chat") } },
            onResolveUnknown: onResolveUnknown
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
                        .padding(.horizontal, 9).frame(height: 24).porcelainSurface(.tactile, radius: 999, accent: store.accent)
                        #endif
                    }
                }
            }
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
                Image(systemName: "plus").font(.system(size: 13.5, weight: .medium))
                    .foregroundStyle(hasPending ? store.accent.color : ChromaticPalette.fgMuted).frame(width: 26, height: 30).contentShape(Circle())
            }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden)
            #endif

            #if os(macOS)
            let prompt = isZh ? "继续旁聊…" : "Continue side chat…"
            #else
            let prompt = isZh ? "在旁聊中继续深挖…" : "Explore in this side chat…"
            #endif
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
                .font(.system(size: 12.5)).foregroundStyle(ChromaticPalette.fgPrimary)
                .focused($composerFocused).padding(.vertical, 5).onSubmit { sendSide() }
                #endif

            if store.isSendingSide {
                if canSend {
                    Button { sendSide() } label: {
                        Image(systemName: "arrow.turn.down.right").font(.system(size: 10.5, weight: .bold)).foregroundStyle(ChromaticPalette.fgOnAccent)
                            .frame(width: 28, height: 28).background(Circle().fill(store.accent.color))
                    }
                    .buttonStyle(.plain)
                }
                Button { Task { await store.abortSideStream() } } label: {
                    Image(systemName: "stop.fill").font(.system(size: 9, weight: .bold))
                        .foregroundStyle(canSend ? ChromaticPalette.fgSecondary : ChromaticPalette.fgOnAccent)
                        .frame(width: 28, height: 28).background(Circle().fill(canSend ? ChromaticPalette.bgWell : store.accent.color))
                }
                .buttonStyle(.plain)
            } else {
                Button { sendSide() } label: {
                    #if os(macOS)
                    Image(systemName: "arrow.up").font(.system(size: 13, weight: .medium))
                        .foregroundStyle(canSend ? MoriStyle.canvas : MoriStyle.quiet)
                        .frame(width: 30, height: 30).background(canSend ? store.accent.color : MoriStyle.bubble, in: Circle())
                    #else
                    Image(systemName: "arrow.up").font(.system(size: 11.5, weight: .bold)).foregroundStyle(ChromaticPalette.fgOnAccent)
                        .frame(width: 30, height: 30).background(Circle().fill(store.accent.color.opacity(canSend ? 1.0 : 0.55)))
                    #endif
                }
                .buttonStyle(.plain).disabled(!canSend)
            }
        }
        .padding(.leading, 8).padding(.trailing, 5).padding(.vertical, 4).frame(minHeight: 40)
        #if os(macOS)
        .moriComposer(active: composerFocused, radius: 15)
        #else
        .porcelainSurface(.tactile, radius: 20, accent: store.accent)
        .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(composerFocused ? store.accent.color.opacity(0.32) : .clear, lineWidth: 1.25))
        #endif
        .padding(.horizontal, 14).padding(.bottom, 14).padding(.top, 4)
    }

    private func sendSide() {
        guard let sid = store.activeSideChat?.sessionId else { return }
        let content = (store.sideDraftTextBySession[sid] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !content.isEmpty || !store.pendingSideAttachments.isEmpty || !store.pendingSideImages.isEmpty else { return }
        store.sideDraftTextBySession[sid] = nil; ChromaticHaptics.light()
        Task {
            let ok = await store.sendSideMessage(content, sessionId: sid)
            if !ok && (store.sideDraftTextBySession[sid] ?? "").isEmpty && !content.isEmpty { store.sideDraftTextBySession[sid] = content }
        }
    }
}

import SwiftUI
import UniformTypeIdentifiers
#if os(iOS)
import PhotosUI
#endif

public struct DialogueStreamView: View {
    @ObservedObject public var store: CompanionStore
    public let topPadding: CGFloat
    public let horizontalInset: CGFloat

    @Environment(\.accessibilityReduceMotion) private var still
    #if os(macOS)
    @AppStorage("mori.showTimestamps") private var showTimestamps = true
    #endif
    @State private var editingMessage: MessageDTO?
    @State private var draftText: String = ""
    @State private var didInitialScroll = false
    @State private var autoFollowBottom = true
    @State private var isUserScrolling = false
    @State private var lastFollowScrollAt: TimeInterval = 0
    @State private var scrollToBottomTrigger: Int = 0
    @State private var isFileImporterPresented = false
    @State private var isDropTargeted = false
    #if os(iOS)
    @State private var isPhotoPickerPresented = false
    @State private var selectedPhotoItem: PhotosPickerItem?
    #endif
    @FocusState private var composerFocused: Bool

    public init(store: CompanionStore, topPadding: CGFloat = 22, horizontalInset: CGFloat = 24) {
        self.store = store; self.topPadding = topPadding; self.horizontalInset = horizontalInset
    }

    private var isZh: Bool { store.language == .zh }
    private var canSubmit: Bool { !draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !store.pendingMainAttachments.isEmpty || !store.pendingMainImages.isEmpty }
    private var pendingSteers: Int { store.mainSession.flatMap { store.pendingSteerCountBySession[$0.id] } ?? 0 }
    private var queuedFollowUps: [QueuedFollowUpItem] { store.mainSession.flatMap { store.queuedFollowUpsBySession[$0.id] } ?? [] }

    #if os(macOS)
    private let columnWidth = MoriStyle.readingWidth
    private let messageSpacing: CGFloat = 2
    private let bottomInset: CGFloat = 0
    private let streamLayout = AnyLayout(VStackLayout(spacing: 0))
    #else
    private let columnWidth: CGFloat = 650
    private let messageSpacing: CGFloat = 18
    private let bottomInset: CGFloat = 116
    private let streamLayout = AnyLayout(ZStackLayout(alignment: .bottom))
    #endif

    public var body: some View {
        streamLayout {
            GeometryReader { viewport in
                ScrollViewReader { proxy in
                    ScrollView(.vertical) {
                        LazyVStack(alignment: .leading, spacing: messageSpacing) {
                            if case .offline(let detail) = store.connectionState { offlineBanner(detail: detail) }

                            if store.mainHasMoreMessages { olderMessagesButton(proxy: proxy) }
                            if store.mainMessages.isEmpty && store.connectionState.isConnected {
                                calmEmptyDialogue
                            } else {
                                ForEach(Array(store.mainMessages.enumerated()), id: \.element.id) { idx, msg in
                                    VStack(alignment: .leading, spacing: 12) {
                                        if shouldShowTimestamp(at: idx) {
                                            Text(msg.displayDateHeader(isZh: isZh)).font(.system(size: 11)).foregroundStyle(ChromaticPalette.fgMuted)
                                                .frame(maxWidth: .infinity, alignment: .center).padding(.top, idx == 0 ? 2 : 8)
                                        }
                                        let traceInfo = store.effectiveTraceSteps(for: msg)
                                        let reasoningInfo = store.effectiveReasoningSummary(for: msg)
                                        MessageRowView(
                                            store: store, message: msg, serverURL: store.serverURL, traceSteps: traceInfo.steps, isTraceLive: traceInfo.isLive,
                                            reasoningSummary: reasoningInfo.text, isReasoningLive: reasoningInfo.isLive,
                                            inlineApprovals: store.inlineApprovals(for: msg),
                                            anchoredSideChats: store.sideChats.filter { $0.anchorMessageId == msg.id },
                                            accent: store.accent, isZh: isZh,
                                            approvalLayer: { store.approvalLayer(for: $0) },
                                            isApprovalBusy: { store.busyApprovalIds.contains($0) },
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
                                                    if await store.retryMessage(msg, isSide: false), draftText == failedPrompt { draftText = "" }
                                                }
                                            },
                                            onBranch: {
                                                let quote = String(msg.content.prefix(36)) + (msg.content.count > 36 ? "…" : "")
                                                store.presentNewSideChat(anchorMessageId: msg.id, anchorQuote: quote)
                                            }
                                        )
                                    }
                                    .background {
                                        if store.highlightedMessageId == msg.id {
                                            RoundedRectangle(cornerRadius: 16).fill(store.accent.color.opacity(0.10)).padding(-6)
                                        }
                                    }
                                    .id(msg.id)
                                }
                            }

                            let pending = store.unanchoredPendingApprovals(in: store.mainMessages)
                            if !pending.isEmpty {
                                VStack(alignment: .leading, spacing: 12) {
                                    ForEach(pending) { app in unanchoredApprovalCard(app) }
                                }
                                .padding(.top, 4)
                            }

                            Color.clear.frame(height: bottomInset)
                            Color.clear.frame(height: 1).id("bottom-anchor")
                                .onAppear {
                                    if #unavailable(iOS 18.0, macOS 15.0) { autoFollowBottom = true }
                                }
                                .onDisappear {
                                    if #unavailable(iOS 18.0, macOS 15.0) { autoFollowBottom = false }
                                }
                        }
                        .frame(maxWidth: columnWidth, alignment: .leading).padding(.top, topPadding).padding(.horizontal, horizontalInset)
                        .frame(maxWidth: .infinity, minHeight: viewport.size.height, alignment: .top)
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
                    .onAppear { snapToBottom(proxy: proxy, animated: false) }
                    .onChange(of: store.scrollToMessageRequest?.nonce) { _, _ in
                        guard let target = store.scrollToMessageRequest?.id else { return }
                        autoFollowBottom = false
                        proxy.scrollTo(target, anchor: .center)
                        DispatchQueue.main.async {
                            withAnimation(.easeOut(duration: 0.22)) { proxy.scrollTo(target, anchor: .center) }
                        }
                    }
                    .onChange(of: scrollToBottomTrigger) { _, _ in
                        autoFollowBottom = true
                        snapToBottom(proxy: proxy, animated: true)
                    }
                    .onChange(of: store.mainMessages.last?.id) { _, lastId in
                        guard lastId != nil, store.highlightedMessageId == nil else { return }
                        if !didInitialScroll { snapToBottom(proxy: proxy, animated: false) }
                        else if store.mainMessages.last?.isUser == true {
                            autoFollowBottom = true
                            snapToBottom(proxy: proxy, animated: true)
                        } else if autoFollowBottom && !isUserScrolling {
                            followBottomIfNeeded(proxy: proxy)
                        }
                    }
                    .onChange(of: store.mainMessages.last?.content.count) { _, _ in
                        if store.mainMessages.last?.status == "streaming" { followBottomIfNeeded(proxy: proxy) }
                    }
                    .onChange(of: store.liveActivitiesByMessage) { _, _ in if store.isSendingMain { followBottomIfNeeded(proxy: proxy) } }
                    .onChange(of: store.liveReasoningByMessage) { _, _ in if store.isSendingMain { followBottomIfNeeded(proxy: proxy) } }
                    .onChange(of: store.liveApprovalsByMessage) { _, _ in followBottomIfNeeded(proxy: proxy) }
                    .onChange(of: store.approvals.count) { _, _ in if !didInitialScroll { snapToBottom(proxy: proxy, animated: false) } }
                }
                .id(store.mainSession?.id ?? "main-loading")
            }
            .background(ChromaticPalette.bgDialogue)

            #if os(iOS)
            VStack {
                LinearGradient(stops: [.init(color: .white, location: 0), .init(color: .white, location: 0.78), .init(color: .white.opacity(0), location: 1)], startPoint: .top, endPoint: .bottom)
                    .frame(height: 128).ignoresSafeArea(edges: .top).allowsHitTesting(false)
                Spacer()
            }
            #endif

            VStack(spacing: 8) {
                if !autoFollowBottom && !store.mainMessages.isEmpty {
                    Button {
                        ChromaticHaptics.light()
                        scrollToBottomTrigger &+= 1
                    } label: {
                        Image(systemName: "arrow.down")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(ChromaticPalette.fgSecondary)
                            .frame(width: 32, height: 32)
                            #if os(macOS)
                            .contentShape(Circle())
                            #else
                            .porcelainSurface(.floating, radius: 16, accent: store.accent)
                            #endif
                    }
                    .buttonStyle(.plain)
                    .transition(.opacity.combined(with: .scale(scale: 0.85)))
                }
                composerDock
            }
            .animation(.easeOut(duration: 0.18), value: autoFollowBottom)
        }
        .sheet(item: $editingMessage) { message in
            MessageEditSheet(store: store, message: message, isSide: false)
        }
        .sheet(item: $store.presentedArtifact) { artifact in
            WorkArtifactSheet(artifact: artifact, accent: store.accent, isZh: isZh)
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

    private func olderMessagesButton(proxy: ScrollViewProxy) -> some View {
        Button {
            Task {
                guard let anchorId = await store.loadOlderMainMessages() else { return }
                autoFollowBottom = false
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
            #if os(macOS)
            .foregroundStyle(MoriStyle.secondary).padding(.horizontal, 14).frame(height: 30)
            #else
            .foregroundStyle(store.accent.color).padding(.horizontal, 14).frame(height: 30)
            .background(store.accent.soft, in: Capsule())
            #endif
        }
        .buttonStyle(.plain).disabled(store.isLoadingOlderMessages).frame(maxWidth: .infinity).padding(.top, 4)
    }

    private func followBottomIfNeeded(proxy: ScrollViewProxy) {
        guard autoFollowBottom && !isUserScrolling else { return }
        let now = ProcessInfo.processInfo.systemUptime
        guard now - lastFollowScrollAt >= 0.09 else { return }
        lastFollowScrollAt = now
        var tx = Transaction(); tx.disablesAnimations = true
        withTransaction(tx) { proxy.scrollTo("bottom-anchor", anchor: .bottom) }
    }

    private func snapToBottom(proxy: ScrollViewProxy, animated: Bool) {
        guard !store.mainMessages.isEmpty else { return }
        if animated { withAnimation(.easeOut(duration: 0.22)) { proxy.scrollTo("bottom-anchor", anchor: .bottom) }; return }
        var tx = Transaction(); tx.disablesAnimations = true
        withTransaction(tx) { proxy.scrollTo("bottom-anchor", anchor: .bottom) }
        DispatchQueue.main.async { withTransaction(tx) { proxy.scrollTo("bottom-anchor", anchor: .bottom) }; didInitialScroll = true }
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
        #if os(macOS)
        guard showTimestamps else { return false }
        #endif
        let msg = store.mainMessages[index]
        guard !msg.displayTime.isEmpty else { return false }
        if index == 0 { return true }
        let prev = store.mainMessages[index - 1]
        if let cur = LocalTimestampFormatter.parse(msg.createdAt), let pre = LocalTimestampFormatter.parse(prev.createdAt) {
            let separated = !Calendar.current.isDate(cur, inSameDayAs: pre) || cur.timeIntervalSince(pre) >= 600
            #if os(macOS)
            return separated
            #else
            if separated { return true }
            #endif
        }
        return prev.displayTime != msg.displayTime && msg.isUser
    }

    private var calmEmptyDialogue: some View {
        VStack(spacing: 8) {
            #if os(macOS)
            Spacer().frame(height: 148)
            Text(isZh ? "今天想聊点什么？" : "What’s on your mind?")
                .font(.system(size: 16)).foregroundStyle(MoriStyle.secondary)
            #else
            Spacer().frame(height: 140)
            Text(isZh ? "一切准备就绪" : "Ready when you are").font(.system(size: 14.5, weight: .medium)).foregroundStyle(ChromaticPalette.fgSecondary)
            Text(isZh ? "直接开始和 \(store.companionName) 对话，或点左上角头像管理记忆与待处理。" : "Start chatting with \(store.companionName), or tap the avatar for memory & inbox.")
                .font(.system(size: 12.5)).foregroundStyle(ChromaticPalette.fgMuted).multilineTextAlignment(.center)
            #endif
        }
        .frame(maxWidth: .infinity)
    }

    private func offlineBanner(detail: String) -> some View {
        HStack(spacing: 10) {
            Circle().fill(store.accent.color.opacity(0.6)).frame(width: 7, height: 7)
            VStack(alignment: .leading, spacing: 2) {
                Text(isZh ? "尚未连接到本地 Mori 服务" : "Local Mori backend offline").font(.system(size: 12.5, weight: .semibold)).foregroundStyle(ChromaticPalette.fgPrimary)
                Text("\(store.serverURL) · \(detail)").font(.system(size: 11, design: .monospaced)).foregroundStyle(ChromaticPalette.fgMuted).lineLimit(1)
            }
            Spacer(minLength: 8)
            Button { Task { await store.bootstrapAndConnect() } } label: {
                #if os(macOS)
                Text(isZh ? "重连" : "Retry").font(.system(size: 12, weight: .medium)).foregroundStyle(store.accent.textColor).frame(minHeight: 26)
                #else
                Text(isZh ? "重连" : "Retry").font(.system(size: 11.5, weight: .medium)).foregroundStyle(ChromaticPalette.fgOnAccent)
                    .padding(.horizontal, 11).frame(height: 26).background(Capsule().fill(store.accent.color))
                #endif
            }
            .buttonStyle(.plain)
            Button { store.openHub(section: .settings) } label: {
                Text(isZh ? "配置地址" : "Server").font(.system(size: 11.5, weight: .medium)).foregroundStyle(ChromaticPalette.fgSecondary)
                    #if os(macOS)
                    .frame(minHeight: 26)
                    #else
                    .padding(.horizontal, 10).frame(height: 26).background(Capsule().fill(ChromaticPalette.bgWell))
                    #endif
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 14).padding(.vertical, 11).frame(maxWidth: ChromaticPalette.desktopColumnMax)
        #if os(iOS)
        .porcelainSurface(.tactile, radius: 16, accent: store.accent)
        #endif
    }

    private var composerDock: some View {
        VStack(spacing: 8) {
            if store.isSendingMain && pendingSteers > 0 {
                HStack(spacing: 6) {
                    Circle().fill(store.accent.color).frame(width: 5, height: 5)
                    Text(isZh ? "已排队 \(pendingSteers) 条插话，当前步骤结束后立即切入" : "\(pendingSteers) steer queued for next step")
                        .font(.system(size: 11, weight: .medium)).foregroundStyle(ChromaticPalette.fgSecondary)
                }
                #if os(macOS)
                .padding(.vertical, 5)
                #else
                .padding(.horizontal, 11).padding(.vertical, 5).porcelainSurface(.tactile, radius: 999, accent: store.accent)
                #endif
            }

            if !queuedFollowUps.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(queuedFollowUps) { item in
                        HStack(spacing: 8) {
                            Image(systemName: "text.append").font(.system(size: 10.5, weight: .medium)).foregroundStyle(store.accent.color)
                            Text(isZh ? "排队接力" : "Follow-up")
                                .font(.system(size: 10.5, weight: .semibold)).foregroundStyle(store.accent.color)
                            Text(item.content).font(.system(size: 12)).foregroundStyle(ChromaticPalette.fgSecondary).lineLimit(1)
                            Spacer(minLength: 4)
                            Button {
                                Task { await store.promoteFollowUpToSteer(id: item.id) }
                            } label: {
                                Image(systemName: "arrow.turn.down.right").font(.system(size: 10.5, weight: .medium)).foregroundStyle(store.accent.color)
                            }
                            .buttonStyle(.plain).help(isZh ? "改为立即插话" : "Send now as steer")
                            Button {
                                if let pulled = store.pullQueuedFollowUpForEdit(id: item.id) {
                                    draftText = draftText.isEmpty ? pulled : draftText + "\n" + pulled
                                    composerFocused = true
                                }
                            } label: {
                                Image(systemName: "arrow.uturn.backward").font(.system(size: 10.5, weight: .medium)).foregroundStyle(ChromaticPalette.fgMuted)
                            }
                            .buttonStyle(.plain).help(isZh ? "撤回编辑" : "Edit in composer")
                            Button {
                                store.removeQueuedFollowUp(id: item.id)
                            } label: {
                                Image(systemName: "xmark").font(.system(size: 10, weight: .semibold)).foregroundStyle(ChromaticPalette.fgMuted)
                            }
                            .buttonStyle(.plain).help(isZh ? "移出队列" : "Remove")
                        }
                        .padding(.horizontal, 12).padding(.vertical, 6)
                        #if os(macOS)
                        .background(MoriStyle.surface, in: Capsule())
                        .overlay(Capsule().strokeBorder(MoriStyle.line, lineWidth: 0.7))
                        #else
                        .porcelainSurface(.tactile, radius: 999, accent: store.accent)
                        #endif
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
                                Image(systemName: "paperclip").font(.system(size: 10.5, weight: .medium)).foregroundStyle(store.accent.color)
                                Text(att.basename).font(.system(size: 11.5, weight: .medium)).foregroundStyle(ChromaticPalette.fgPrimary).lineLimit(1)
                                Text(att.formattedSize).font(.system(size: 10.5, design: .monospaced)).foregroundStyle(ChromaticPalette.fgMuted)
                                Button { store.removePendingAttachment(att.workspacePath) } label: {
                                    Image(systemName: "xmark").font(.system(size: 9.5, weight: .semibold)).foregroundStyle(ChromaticPalette.fgMuted)
                                }
                                .buttonStyle(.plain)
                            }
                            #if os(macOS)
                            .frame(height: 26)
                            #else
                            .padding(.horizontal, 10).frame(height: 26).porcelainSurface(.tactile, radius: 999, accent: store.accent)
                            #endif
                        }
                    }
                    .padding(.vertical, 2)
                }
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
            .padding(.horizontal, horizontalInset).padding(.top, 6).padding(.bottom, 18)
        }
        .padding(.top, 8).frame(maxWidth: .infinity)
        #if os(iOS)
        .background(LinearGradient(colors: [ChromaticPalette.bgDialogue.opacity(0), ChromaticPalette.bgDialogue.opacity(0.92), ChromaticPalette.bgDialogue], startPoint: .top, endPoint: .bottom).allowsHitTesting(false))
        #endif
    }

    private var attachmentMenu: some View {
        #if os(macOS)
        MoriAddMenu(store: store) { isFileImporterPresented = true }
        #else
        Menu {
            Button { ChromaticHaptics.light(); isFileImporterPresented = true } label: { Label(isZh ? "附带图片或文件" : "Attach Image or File", systemImage: "paperclip") }
            Button { ChromaticHaptics.light(); isPhotoPickerPresented = true } label: { Label(isZh ? "从相册选取图片" : "Photo Library", systemImage: "photo") }
            Divider()
            Button { ChromaticHaptics.light(); store.presentNewSideChat(anchorMessageId: nil, anchorQuote: nil) } label: {
                Label(isZh ? "开启新旁聊" : "New Side Chat", systemImage: "arrow.triangle.branch")
            }
            .disabled(store.isCreatingSideChat)
        } label: {
            let hasPending = !store.pendingMainAttachments.isEmpty || !store.pendingMainImages.isEmpty
            Image(systemName: "plus").font(.system(size: 14.5, weight: .medium))
                .foregroundStyle(hasPending ? store.accent.color : ChromaticPalette.fgMuted).frame(width: 30, height: 32).contentShape(Circle())
        }
        .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden)
        #endif
    }

    @ViewBuilder private var sendControls: some View {
        if store.isSendingMain {
            if canSubmit {
                Button { queueMainFollowUp() } label: {
                    Image(systemName: "text.append").font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(ChromaticPalette.fgSecondary)
                        .frame(width: 30, height: 30)
                        #if os(macOS)
                        .background(MoriStyle.bubble, in: Circle())
                        #else
                        .background(Circle().fill(ChromaticPalette.bgWell))
                        #endif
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
                #if os(macOS)
                Image(systemName: "arrow.up").font(.system(size: 15, weight: .medium))
                    .foregroundStyle(canSubmit ? MoriStyle.canvas : MoriStyle.quiet)
                    .frame(width: 32, height: 32).background(canSubmit ? store.accent.color : MoriStyle.bubble, in: Circle())
                #else
                Image(systemName: "arrow.up").font(.system(size: 12.5, weight: .bold)).foregroundStyle(ChromaticPalette.fgOnAccent)
                    .frame(width: 32, height: 32).background(Circle().fill(store.accent.color.opacity(canSubmit ? 1.0 : 0.55)))
                #endif
            }
            .buttonStyle(.plain).disabled(!canSubmit)
        }
    }

    private var composer: some View {
        #if os(macOS)
        let active = composerFocused || isDropTargeted
        return VStack(spacing: 9) {
            if let quote = store.quotedText {
                HStack(spacing: 8) {
                    Image(systemName: "quote.opening").foregroundStyle(store.accent.color)
                    Text(quote).font(.system(size: 12.5)).foregroundStyle(MoriStyle.secondary).lineLimit(2).help(quote)
                    Spacer(minLength: 0)
                    MoriIconButton(symbol: "xmark", label: isZh ? "移除引用" : "Remove quote") { store.quotedText = nil }
                }.padding(.leading, 7)
            }
            let prompt = store.isSendingMain ? (isZh ? "继续补充…" : "Add a thought…") : (isZh ? "和 Mori 说点什么…" : "Message Mori…")
            TextField(prompt, text: $draftText, prompt: Text(prompt).foregroundColor(MoriStyle.quiet), axis: .vertical)
                .lineLimit(1...4).textFieldStyle(.plain).font(.system(size: MoriStyle.messageSize))
                .focused($composerFocused).frame(minHeight: 24).padding(.horizontal, 7)
                .onKeyPress(keys: [.return]) { key in
                    if let editor = NSApp.keyWindow?.firstResponder as? NSTextView {
                        if editor.hasMarkedText() { return .ignored }
                        if key.modifiers.contains(.shift) { editor.insertNewlineIgnoringFieldEditor(nil); return .handled }
                    }
                    if key.modifiers.contains(.option), store.isSendingMain, canSubmit {
                        queueMainFollowUp()
                        return .handled
                    }
                    return .ignored
                }
                .onSubmit { submitMainMessage() }
            HStack(spacing: 12) {
                attachmentMenu
                Spacer(minLength: 0)
                MoriModelControls(store: store, sessionID: store.mainSession?.id ?? "")
                sendControls
            }
        }
        .padding(.horizontal, 11).padding(.top, 13).padding(.bottom, 10)
        .frame(maxWidth: columnWidth, minHeight: 89)
        .moriComposer(active: active, radius: MoriStyle.composerRadius)
        .animation(still ? nil : .easeOut(duration: 0.24), value: active)
        .onChange(of: store.quotedText) { if store.quotedText != nil { composerFocused = true } }
        .onChange(of: store.pendingComposerRestore) {
            if let restored = store.pendingComposerRestore, !restored.isEmpty {
                draftText = draftText.isEmpty ? restored : draftText + "\n" + restored
                store.pendingComposerRestore = nil
                composerFocused = true
            }
        }
        #else
        HStack(spacing: 8) {
            attachmentMenu
            TextField(
                store.isSendingMain ? (isZh ? "回复进行中，输入可直接插话转向…" : "Replying — type to steer…") : (isZh ? "和 \(store.companionName) 对话…" : "Message \(store.companionName)…"),
                text: $draftText, axis: .vertical
            )
            .lineLimit(1...6).textFieldStyle(.plain).font(.system(size: 13.5)).foregroundStyle(ChromaticPalette.fgPrimary)
            .focused($composerFocused).padding(.vertical, 6).onSubmit { submitMainMessage() }
            sendControls
        }
        .padding(.leading, 8).padding(.trailing, 7).padding(.vertical, 5).frame(minHeight: 46).frame(maxWidth: columnWidth)
        .porcelainSurface(.card, radius: 23, accent: store.accent)
        .overlay(RoundedRectangle(cornerRadius: 23, style: .continuous).strokeBorder(isDropTargeted ? store.accent.color.opacity(0.65) : (composerFocused ? store.accent.color.opacity(0.32) : .clear), lineWidth: isDropTargeted ? 1.75 : 1.25))
        #endif
    }

    private func queueMainFollowUp() {
        let content = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !content.isEmpty else { return }
        #if os(macOS)
        let quote = store.quotedText
        let payload = quote.map { "> " + $0.replacingOccurrences(of: "\n", with: "\n> ") + "\n\n" + content } ?? content
        store.quotedText = nil
        #else
        let payload = content
        #endif
        draftText = ""; ChromaticHaptics.light()
        store.enqueueFollowUp(payload)
    }

    private func submitMainMessage() {
        let content = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !content.isEmpty || !store.pendingMainAttachments.isEmpty || !store.pendingMainImages.isEmpty else { return }
        #if os(macOS)
        let quote = store.quotedText
        let payload = quote.map { "> " + $0.replacingOccurrences(of: "\n", with: "\n> ") + "\n\n" + content } ?? content
        store.quotedText = nil
        #else
        let payload = content
        #endif
        draftText = ""; ChromaticHaptics.light()
        Task {
            let ok = await store.sendMainMessage(payload)
            #if os(macOS)
            if !ok && store.quotedText == nil { store.quotedText = quote }
            #endif
            if !ok && draftText.isEmpty && !content.isEmpty { draftText = content }
        }
    }
}

// MARK: - Message Row

private struct MessageRowView: View {
    let store: CompanionStore
    let message: MessageDTO, serverURL: String, traceSteps: [TraceStepItem], isTraceLive: Bool
    let reasoningSummary: String, isReasoningLive: Bool, inlineApprovals: [ApprovalDTO], anchoredSideChats: [SideChatDTO]
    let accent: ChromaticAccent, isZh: Bool
    let approvalLayer: (String) -> ApprovalLayer, isApprovalBusy: (String) -> Bool
    let onSelectApprovalLayer: (String, ApprovalLayer) -> Void
    let onApprove: (ApprovalDTO) -> Void, onApproveAndContinue: (ApprovalDTO) -> Void, onReject: (ApprovalDTO) -> Void
    let onResolveUnknown: (ApprovalDTO, String) -> Void
    let onOpenSideChat: (String) -> Void, onOpenSettings: () -> Void, onEdit: () -> Void, onRetry: () -> Void, onBranch: () -> Void

    @FocusState private var rowFocus: Bool
    @State private var isHovered = false
    @State private var isContinuationExpanded = false
    @State private var didCopy = false
    @State private var copyResetTask: Task<Void, Never>?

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

            if !isPureSystemError && !message.isSystemContinuation && message.status != "streaming" && message.metadata?["manualReminder"] == nil {
                actionBar
            } else {
                #if os(macOS)
                Color.clear.frame(height: 22).accessibilityHidden(true)
                #endif
            }
        }
        .contentShape(Rectangle())
        #if os(macOS)
        .focusable().focused($rowFocus).focusEffectDisabled()
        #endif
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
                #if os(macOS)
                .padding(.vertical, 4)
                #else
                .padding(.horizontal, 11).padding(.vertical, 6).porcelainSurface(.tactile, radius: 999, accent: accent)
                #endif
            }
            .buttonStyle(.plain)
            if isContinuationExpanded {
                Text(String(message.content.prefix(1200))).font(.system(size: 11, design: .monospaced)).foregroundStyle(ChromaticPalette.fgSecondary)
                    .textSelection(.enabled).padding(10).frame(maxWidth: ChromaticPalette.desktopColumnMax, alignment: .leading)
                    #if os(iOS)
                    .background(RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous).fill(ChromaticPalette.bgCanvas).overlay(RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous).strokeBorder(ChromaticPalette.hairline, lineWidth: 1)))
                    #endif
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    #if os(macOS)
    private let bubbleText = MoriStyle.ink
    private let bubbleFont = MoriStyle.messageSize
    #else
    private let bubbleText = ChromaticPalette.fgOnAccent
    private let bubbleFont: CGFloat = 13.5
    #endif

    private var userBubble: some View {
        let parsed = message.parsedUserAttachments, imgs = message.attachedImages
        return VStack(alignment: .trailing, spacing: 5) {
            if message.isSteered {
                HStack(spacing: 4) {
                    Image(systemName: "arrow.turn.down.right").font(.system(size: 9.5, weight: .semibold))
                    Text(isZh ? "已插话转向" : "Steered").font(.system(size: 10.5, weight: .medium))
                }
                .foregroundStyle(accent.color.opacity(0.82)).padding(.horizontal, 4)
            }
            VStack(alignment: .trailing, spacing: 8) {
                if !imgs.isEmpty { MessageImageStrip(images: imgs, serverURL: serverURL, accent: accent, compact: false) }
                if !parsed.attachments.isEmpty {
                    HStack(spacing: 6) {
                        ForEach(parsed.attachments) { att in
                            HStack(spacing: 4) { Image(systemName: "doc.text").font(.system(size: 10.5)); Text(att.name).font(.system(size: 11.5, weight: .medium)).lineLimit(1) }
                                #if os(macOS)
                                .foregroundStyle(MoriStyle.secondary)
                                #else
                                .foregroundStyle(bubbleText.opacity(0.95)).padding(.horizontal, 9).padding(.vertical, 4).background(Capsule().fill(Color.white.opacity(0.18)))
                                #endif
                        }
                    }
                }
                if !parsed.prompt.isEmpty {
                    Text(parsed.prompt).font(.system(size: bubbleFont)).lineSpacing(3.5).foregroundStyle(bubbleText).textSelection(.enabled)
                }
            }
            #if os(macOS)
            .padding(.horizontal, 15).padding(.vertical, 10)
            .background(MoriStyle.bubble, in: UnevenRoundedRectangle(topLeadingRadius: MoriStyle.bubbleRadius, bottomLeadingRadius: MoriStyle.bubbleRadius, bottomTrailingRadius: 6, topTrailingRadius: MoriStyle.bubbleRadius))
            #else
            .padding(.horizontal, 16).padding(.vertical, 10)
            .background(UnevenRoundedRectangle(topLeadingRadius: 20, bottomLeadingRadius: 20, bottomTrailingRadius: 6, topTrailingRadius: 20, style: .continuous).fill(accent.color).shadow(color: accent.bubbleShadow, radius: 8, x: 0, y: 2))
            #endif
        }
        .frame(maxWidth: 460, alignment: .trailing).frame(maxWidth: .infinity, alignment: .trailing)
    }

    private var errorBlock: some View {
        VStack(alignment: .leading, spacing: 10) {
            #if os(iOS)
            if !traceSteps.isEmpty { FamilyTraceCard(steps: traceSteps, accent: accent, traceId: message.traceId, isLive: isTraceLive) }
            #endif
            if !message.partialAssistantContent.isEmpty {
                RichMarkdownView(content: message.partialAssistantContent, accent: accent, isZh: isZh, isStreaming: false, compact: false)
                    .equatable()
                    .textSelection(.enabled).frame(maxWidth: MoriStyle.readingWidth, alignment: .leading)
            }
            #if os(macOS)
            let restorePrompt: String? = {
                if let idx = store.mainMessages.firstIndex(where: { $0.id == message.id }), idx > 0 {
                    let prev = store.mainMessages[idx - 1]
                    if prev.isUser { return prev.parsedUserAttachments.prompt }
                }
                return nil
            }()
            SystemErrorNoticeView(
                code: message.systemErrorCode, detail: message.systemErrorDetail, providerModel: message.errorProviderModel,
                timestamp: message.displayTime, isZh: isZh, compact: false, accent: accent,
                onOpenSettings: onOpenSettings,
                onRetry: store.isSendingMain ? nil : onRetry,
                onRestoreToComposer: restorePrompt.map { prompt in { store.pendingComposerRestore = prompt } }
            )
            #else
            SystemErrorNoticeView(code: message.systemErrorCode, detail: message.systemErrorDetail, providerModel: message.errorProviderModel, timestamp: message.displayTime, isZh: isZh, compact: false, onOpenSettings: onOpenSettings, onRetry: store.isSendingMain ? nil : onRetry)
            #endif
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var distilledBlock: some View {
        #if os(macOS)
        VStack(alignment: .leading, spacing: 6) {
            if let id = message.distilledSessionId {
                let topic = store.sideChats.first { $0.id == id }?.topic
                Button { onOpenSideChat(id) } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "quote.opening").foregroundStyle(accent.color)
                        Text([isZh ? "来自旁聊" : "From side chat", topic].compactMap { $0 }.joined(separator: " · ")).lineLimit(1)
                    }.font(.system(size: 11.5))
                }.buttonStyle(.plain)
            }
            Text(message.content).font(.system(size: 13.5)).lineSpacing(5).textSelection(.enabled)
        }.foregroundStyle(MoriStyle.secondary)
        #else
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 5) {
                Image(systemName: "arrow.triangle.branch").font(.system(size: 10, weight: .semibold))
                Text(isZh ? "来自旁聊沉淀" : "Distilled from side chat").font(.system(size: 11, weight: .semibold))
                Spacer()
                if let scId = message.distilledSessionId {
                    Button(isZh ? "查看原旁聊" : "Open side chat") { onOpenSideChat(scId) }.font(.system(size: 10.5, weight: .medium)).foregroundStyle(accent.color).buttonStyle(.plain)
                }
            }
            .foregroundStyle(accent.color)
            RichMarkdownView(content: message.content, accent: accent, isZh: isZh, compact: true).equatable().textSelection(.enabled)
        }
        .padding(.horizontal, 15).padding(.vertical, 12).frame(maxWidth: ChromaticPalette.desktopColumnMax, alignment: .leading)
        .porcelainSurface(.tactile, radius: ChromaticPalette.radiusCard, accent: accent)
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
            if !isStandaloneReminder {
                MoriReplyHeader(store: store, message: message).padding(.bottom, -3)
            }
            #endif
            if message.workClarificationQuestion != nil {
                HStack(spacing: 6) {
                    Image(systemName: "questionmark.circle.fill").font(.system(size: 11, weight: .semibold))
                    Text(isZh ? "后台任务等待你确认" : "Background task awaiting reply").font(.system(size: 11, weight: .semibold))
                }
                #if os(macOS)
                .foregroundStyle(MoriStyle.secondary).padding(.vertical, 4)
                #else
                .foregroundStyle(accent.color).padding(.horizontal, 10).padding(.vertical, 4).background(Capsule().fill(accent.color.opacity(0.11)))
                #endif
            } else if message.isWorkerDigest {
                HStack(spacing: 5) {
                    Image(systemName: message.workerDigestStatus == "completed" ? "checkmark.seal" : "exclamationmark.circle").font(.system(size: 10.5, weight: .semibold))
                    Text(digestTitle).font(.system(size: 11, weight: .medium))
                }
                .foregroundStyle(ChromaticPalette.fgMuted)
            }
            #if os(iOS)
            if !traceSteps.isEmpty { FamilyTraceCard(steps: traceSteps, accent: accent, traceId: message.traceId, isLive: isTraceLive) }
            if !reasoningSummary.isEmpty { ThinkingSummaryPill(text: reasoningSummary, isStreaming: isReasoningLive, accent: accent, isZh: isZh, compact: false) }
            #endif
            if !message.content.isEmpty && message.metadata?["manualReminder"] == nil && !isStandaloneReminder {
                let streaming = message.status == "streaming"
                let md = RichMarkdownView(content: message.content, accent: accent, isZh: isZh, isStreaming: streaming, compact: false)
                    .equatable()
                    #if os(macOS)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    #else
                    .frame(maxWidth: 560, alignment: .leading)
                    #endif
                if streaming { md } else { md.textSelection(.enabled) }
            }
            if message.isTruncated && message.status != "streaming" {
                HStack(spacing: 8) {
                    Label(isZh ? "内容因长度上限未完整生成" : "Reply truncated at length limit", systemImage: "text.badge.minus")
                        .font(.system(size: 11.5))
                        #if os(macOS)
                        .foregroundStyle(MoriStyle.quiet)
                        #else
                        .foregroundStyle(ChromaticPalette.fgMuted)
                        #endif
                    if !store.isSendingMain {
                        Button(isZh ? "继续生成" : "Continue") {
                            Task {
                                _ = await store.sendMainMessage(isZh ? "请接着刚才被截断的地方继续生成剩余内容。" : "Please continue from where the previous reply was truncated.")
                            }
                        }
                        .buttonStyle(.plain)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(accent.color)
                    }
                }
                .padding(.top, 2)
            }
            #if os(iOS)
            if message.content.isEmpty && message.status == "streaming" && traceSteps.isEmpty && reasoningSummary.isEmpty {
                HStack(spacing: 5) {
                    Circle().fill(accent.color.opacity(0.65)).frame(width: 5, height: 5)
                    Text(isZh ? "思考中…" : "Thinking…").font(.system(size: 12)).foregroundStyle(ChromaticPalette.fgMuted)
                }
            }
            #endif
            #if os(macOS)
            ForEach(message.resultPaths, id: \.self) { path in MoriFileResult(store: store, path: path, snippet: message.fileSnippet(path)) }
            #endif
            if let id = message.workClarificationSessionId {
                WorkClarificationReply(store: store, sessionId: id, isZh: isZh)
            }
            if message.isWorkerDigest, let id = message.workerDigestArtifactId {
                Button { store.openArtifact(id: id) } label: {
                    Label(isZh ? "查看完整产物" : "View full artifact", systemImage: "doc.text")
                        #if os(macOS)
                        .font(.system(size: 12)).foregroundStyle(MoriStyle.secondary).padding(.vertical, 7)
                        #else
                        .font(.caption.weight(.medium)).padding(.horizontal, 12).padding(.vertical, 7)
                        .foregroundStyle(accent.color).background(accent.soft, in: Capsule())
                        #endif
                }.buttonStyle(.plain)
            }
            if !inlineApprovals.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(inlineApprovals) { app in
                        InlineApprovalCard(
                            store: store, approval: app, layer: approvalLayer(app.id), accent: accent, isZh: isZh, isBusy: isApprovalBusy(app.id),
                            onSelectLayer: { onSelectApprovalLayer(app.id, $0) }, onApprove: { onApprove(app) },
                            onApproveAndContinue: app.supportsContinueInChat ? { onApproveAndContinue(app) } : nil,
                            onReject: { onReject(app) },
                            onResolveUnknown: app.isUnknownSideEffect ? { onResolveUnknown(app, $0) } : nil
                        )
                    }
                }
            }
            ForEach(anchoredSideChats) { sc in
                #if os(macOS)
                Button { onOpenSideChat(sc.sessionId) } label: {
                    Label(sc.topic, systemImage: "arrow.triangle.branch").font(.system(size: 12)).foregroundStyle(MoriStyle.secondary).lineLimit(1)
                }.buttonStyle(.plain)
                #else
                AnchoredSideChatRow(sideChat: sc, accent: accent, isZh: isZh) { onOpenSideChat(sc.sessionId) }
                #endif
            }
        }
    }

    private var actionBar: some View {
        let canEdit = message.isUser && !message.isSystemContinuation
        let canRegen = message.canRegenerate
        let show: Bool = {
            #if os(iOS)
            return !copyableText.isEmpty || canEdit || canRegen
            #else
            return isHovered || rowFocus || didCopy
            #endif
        }()
        return HStack(spacing: 2) {
            if message.isUser { Spacer() }
            if !copyableText.isEmpty {
                Button { triggerCopy() } label: {
                    Image(systemName: didCopy ? "checkmark" : "doc.on.doc").font(.system(size: 12, weight: didCopy ? .semibold : .regular))
                        .foregroundStyle(didCopy ? accent.textColor : MoriStyle.quiet).frame(width: 24, height: 22)
                        #if os(iOS)
                        .background(Circle().fill(didCopy ? accent.soft : ChromaticPalette.bgWell.opacity(isHovered ? 0.85 : 0)))
                        #endif
                }
                .buttonStyle(actionStyle).help(isZh ? "复制内容" : "Copy").opacity(show ? 1 : 0)
            }
            #if os(macOS)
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
            #endif
            if canEdit {
                Button { ChromaticHaptics.light(); onEdit() } label: {
                    Image(systemName: "pencil").font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
                        #if os(macOS)
                        .frame(width: 24, height: 22).contentShape(Rectangle())
                        #else
                        .frame(width: 24, height: 22).background(Circle().fill(ChromaticPalette.bgWell.opacity(isHovered ? 0.85 : 0)))
                        #endif
                }
                .buttonStyle(actionStyle).help(isZh ? "编辑重发" : "Edit and resend").disabled(store.isSendingMain).opacity(show ? (store.isSendingMain ? 0.4 : 1) : 0)
            } else if canRegen {
                Button { ChromaticHaptics.light(); Task { await store.regenerateMessage(message, isSide: false) } } label: {
                    Image(systemName: "arrow.clockwise").font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
                        #if os(macOS)
                        .frame(width: 24, height: 22).contentShape(Rectangle())
                        #else
                        .frame(width: 24, height: 22).background(Circle().fill(ChromaticPalette.bgWell.opacity(isHovered ? 0.85 : 0)))
                        #endif
                }
                .buttonStyle(actionStyle).help(isZh ? "重新生成" : "Regenerate").disabled(store.isSendingMain).opacity(show ? (store.isSendingMain ? 0.4 : 1) : 0)
            }
            if !message.isUser { Spacer() }
        }
        .frame(height: 22)
    }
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
            TextEditor(text: $text).padding(8).background(ChromaticPalette.bgWell, in: RoundedRectangle(cornerRadius: 12))
            if let failure { Text(failure).font(.caption).foregroundStyle(ChromaticPalette.diffDelFg) }
        }
        .disabled(saving).padding(20).tint(store.accent.color)
        .onAppear { text = message.parsedUserAttachments.prompt }
        #if os(macOS)
        .frame(minWidth: 420, minHeight: 280)
        #else
        .presentationDetents([.medium, .large])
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

private struct AnchoredSideChatRow: View {
    let sideChat: SideChatDTO, accent: ChromaticAccent, isZh: Bool, action: () -> Void
    @State private var isHovered = false
    var body: some View {
        Button { ChromaticHaptics.light(); action() } label: {
            HStack(spacing: 11) {
                DiaMiniStack(systemIcon: "waveform", accent: accent, isHovered: isHovered)
                VStack(alignment: .leading, spacing: 2) {
                    Text(sideChat.topic).font(.system(size: 12.5, weight: .semibold)).foregroundStyle(ChromaticPalette.fgPrimary).lineLimit(1)
                    Text(sideChat.isDistilled ? (isZh ? "旁聊 · 已沉淀" : "Side chat · Distilled") : (isZh ? "旁聊 · 点击展开" : "Side chat · Open"))
                        .font(.system(size: 11)).foregroundStyle(ChromaticPalette.fgMuted)
                }
            }
            .padding(.leading, 7).padding(.trailing, 13).padding(.vertical, 7)
            .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(isHovered ? accent.color.opacity(0.035) : .clear))
        }
        .buttonStyle(.plain).onHover { hovering in withAnimation(.spring(response: 0.22, dampingFraction: 0.8)) { isHovered = hovering } }
    }
}

import SwiftUI
import UniformTypeIdentifiers
#if os(iOS)
import PhotosUI
#endif

public struct DialogueStreamView: View {
    @ObservedObject public var store: CompanionStore
    public let topPadding: CGFloat
    public let horizontalInset: CGFloat

    @State private var draftText: String = ""
    @State private var didInitialScroll: Bool = false
    @State private var isNearBottom: Bool = true
    @State private var isFileImporterPresented: Bool = false
    @State private var dismissedDetectedPath: String? = nil
    @State private var isDropTargeted: Bool = false
    #if os(iOS)
    @State private var isPhotoPickerPresented: Bool = false
    @State private var selectedPhotoItem: PhotosPickerItem? = nil
    #endif
    @FocusState private var composerFocused: Bool

    public init(store: CompanionStore, topPadding: CGFloat = 22, horizontalInset: CGFloat = 24) {
        self.store = store
        self.topPadding = topPadding
        self.horizontalInset = horizontalInset
    }

    private var isZh: Bool { store.language == .zh }

    public var body: some View {
        ZStack(alignment: .bottom) {
            GeometryReader { viewport in
                ScrollViewReader { proxy in
                    ScrollView(.vertical) {
                        VStack(alignment: .leading, spacing: 18) {
                            if case .offline(let detail) = store.connectionState {
                                offlineBanner(detail: detail)
                            }

                            if store.mainMessages.isEmpty && store.connectionState.isConnected {
                                calmEmptyDialogue
                            } else {
                                ForEach(Array(store.mainMessages.enumerated()), id: \.element.id) { idx, msg in
                                    VStack(alignment: .leading, spacing: 12) {
                                        if shouldShowTimestamp(at: idx) {
                                            Text(msg.displayDateHeader(isZh: isZh))
                                                .font(.system(size: 11))
                                                .foregroundStyle(ChromaticPalette.fgMuted)
                                                .frame(maxWidth: .infinity, alignment: .center)
                                                .padding(.top, idx == 0 ? 2 : 8)
                                        }

                                        let traceInfo = store.effectiveTraceSteps(for: msg)
                                        let reasoningInfo = store.effectiveReasoningSummary(for: msg)
                                        let msgApprovals = store.inlineApprovals(for: msg)
                                        MessageRowView(
                                            message: msg,
                                            serverURL: store.serverURL,
                                            traceSteps: traceInfo.steps,
                                            isTraceLive: traceInfo.isLive,
                                            reasoningSummary: reasoningInfo.text,
                                            isReasoningLive: reasoningInfo.isLive,
                                            inlineApprovals: msgApprovals,
                                            anchoredSideChats: store.sideChats.filter { $0.anchorMessageId == msg.id },
                                            accent: store.accent,
                                            isZh: isZh,
                                            telemetry: store.telemetry,
                                            approvalLayer: { store.approvalLayer(for: $0) },
                                            isApprovalBusy: { store.busyApprovalIds.contains($0) },
                                            onSelectApprovalLayer: { id, layer in store.setApprovalLayer(layer, for: id) },
                                            onApprove: { app in Task { await store.resolveApproval(app, approve: true, continueInChat: false) } },
                                            onApproveAndContinue: { app in Task { await store.resolveApproval(app, approve: true, continueInChat: true) } },
                                            onReject: { app in Task { await store.resolveApproval(app, approve: false, continueInChat: false) } },
                                            onOpenSideChat: { store.openSideChat(id: $0, source: "inline_dia_stack") },
                                            onOpenSettings: { store.openHub(section: .settings) },
                                            onBranch: { source in
                                                let quote = String(msg.content.prefix(36)) + (msg.content.count > 36 ? "…" : "")
                                                store.presentNewSideChat(anchorMessageId: msg.id, anchorQuote: quote, source: source)
                                            }
                                        )
                                    }
                                    .id(msg.id)
                                }
                            }

                            // Unanchored pending approvals surfaced gently inline (deduplicated against message-anchored cards)
                            let pendingApprovals = store.unanchoredPendingApprovals(in: store.mainMessages)
                            if !pendingApprovals.isEmpty {
                                VStack(alignment: .leading, spacing: 12) {
                                    ForEach(pendingApprovals) { app in
                                        InlineApprovalCard(
                                            approval: app,
                                            layer: store.approvalLayer(for: app.id),
                                            accent: store.accent,
                                            isZh: isZh,
                                            isBusy: store.busyApprovalIds.contains(app.id),
                                            onSelectLayer: { store.setApprovalLayer($0, for: app.id) },
                                            onApprove: { Task { await store.resolveApproval(app, approve: true, continueInChat: false) } },
                                            onApproveAndContinue: app.supportsContinueInChat ? {
                                                Task { await store.resolveApproval(app, approve: true, continueInChat: true) }
                                            } : nil,
                                            onReject: { Task { await store.resolveApproval(app, approve: false, continueInChat: false) } }
                                        )
                                    }
                                }
                                .padding(.top, 4)
                            }

                            Color.clear
                                .frame(height: 136)
                                .id("bottom-anchor")
                                .onAppear { isNearBottom = true }
                                .onDisappear { isNearBottom = false }
                        }
                        .frame(maxWidth: 650, alignment: .leading)
                        .padding(.top, topPadding)
                        .padding(.horizontal, horizontalInset)
                        .frame(maxWidth: .infinity, minHeight: viewport.size.height, alignment: .top)
                    }
                    .defaultScrollAnchor(.bottom)
                    .onAppear {
                        snapToBottom(proxy: proxy, animated: false)
                    }
                    .onChange(of: store.mainMessages.last?.id) { _, lastId in
                        guard lastId != nil else { return }
                        if !didInitialScroll {
                            snapToBottom(proxy: proxy, animated: false)
                        } else if isNearBottom || store.mainMessages.last?.isUser == true {
                            snapToBottom(proxy: proxy, animated: true)
                        }
                    }
                    .onChange(of: store.mainMessages.last?.content.count) { _, _ in
                        if store.mainMessages.last?.status == "streaming", isNearBottom {
                            proxy.scrollTo("bottom-anchor", anchor: .bottom)
                        }
                    }
                    .onChange(of: store.liveActivitiesByMessage) { _, _ in
                        if store.isSendingMain, isNearBottom {
                            proxy.scrollTo("bottom-anchor", anchor: .bottom)
                        }
                    }
                    .onChange(of: store.liveReasoningByMessage) { _, _ in
                        if store.isSendingMain, isNearBottom {
                            proxy.scrollTo("bottom-anchor", anchor: .bottom)
                        }
                    }
                    .onChange(of: store.liveApprovalsByMessage) { _, _ in
                        if isNearBottom {
                            proxy.scrollTo("bottom-anchor", anchor: .bottom)
                        }
                    }
                    .onChange(of: store.approvals.count) { _, _ in
                        if !didInitialScroll {
                            snapToBottom(proxy: proxy, animated: false)
                        }
                    }
                }
                .id(store.mainSession?.id ?? "main-loading")
            }
            .background(ChromaticPalette.bgDialogue)

            // Soft top feather fade for edge-to-edge scrolling (cleanly shields floating iOS header)
            VStack {
                #if os(iOS)
                LinearGradient(
                    stops: [
                        .init(color: .white, location: 0.0),
                        .init(color: .white, location: 0.78),
                        .init(color: .white.opacity(0), location: 1.0),
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .frame(height: 128)
                .ignoresSafeArea(edges: .top)
                .allowsHitTesting(false)
                #else
                LinearGradient(
                    colors: [Color.white, Color.white.opacity(0)],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .frame(height: 36)
                .allowsHitTesting(false)
                #endif
                Spacer()
            }

            // Floating Porcelain Composer Dock
            composerDock
        }
        .fileImporter(
            isPresented: $isFileImporterPresented,
            allowedContentTypes: [.image, .plainText, .sourceCode, .json, .xml, .html, .data],
            allowsMultipleSelection: false
        ) { result in
            if case .success(let urls) = result, let url = urls.first {
                Task { await store.importFileURL(url, forSideChat: false) }
            }
        }
        #if os(iOS)
        .photosPicker(
            isPresented: $isPhotoPickerPresented,
            selection: $selectedPhotoItem,
            matching: .images
        )
        .onChange(of: selectedPhotoItem) { _, item in
            guard let item else { return }
            selectedPhotoItem = nil
            Task {
                if let data = try? await item.loadTransferable(type: Data.self) {
                    await store.importImageData(data, filename: "photo-\(Int(Date().timeIntervalSince1970)).jpg", forSideChat: false, source: "photos_picker")
                }
            }
        }
        #endif
    }

    private func snapToBottom(proxy: ScrollViewProxy, animated: Bool) {
        guard !store.mainMessages.isEmpty else { return }
        if animated {
            withAnimation(.easeOut(duration: 0.22)) {
                proxy.scrollTo("bottom-anchor", anchor: .bottom)
            }
        } else {
            var tx = Transaction()
            tx.disablesAnimations = true
            withTransaction(tx) {
                proxy.scrollTo("bottom-anchor", anchor: .bottom)
            }
            DispatchQueue.main.async {
                var tx2 = Transaction()
                tx2.disablesAnimations = true
                withTransaction(tx2) {
                    proxy.scrollTo("bottom-anchor", anchor: .bottom)
                }
                didInitialScroll = true
            }
        }
    }

    private func shouldShowTimestamp(at index: Int) -> Bool {
        let msg = store.mainMessages[index]
        guard !msg.displayTime.isEmpty else { return false }
        if index == 0 { return true }
        let prev = store.mainMessages[index - 1]
        if let curDate = LocalTimestampFormatter.parse(msg.createdAt),
           let prevDate = LocalTimestampFormatter.parse(prev.createdAt) {
            if !Calendar.current.isDate(curDate, inSameDayAs: prevDate) { return true }
            if curDate.timeIntervalSince(prevDate) >= 600 { return true }
        }
        return prev.displayTime != msg.displayTime && msg.isUser
    }

    private var calmEmptyDialogue: some View {
        VStack(spacing: 8) {
            Spacer().frame(height: 140)
            Text(isZh ? "一切准备就绪" : "Ready when you are")
                .font(.system(size: 14.5, weight: .medium))
                .foregroundStyle(ChromaticPalette.fgSecondary)
            Text(isZh ? "直接开始和 \(store.activeBot.name) 对话，或点左上角头像管理空间与记忆。" : "Start a conversation with \(store.activeBot.name), or tap the avatar for Spaces & memory.")
                .font(.system(size: 12.5))
                .foregroundStyle(ChromaticPalette.fgMuted)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
    }

    private func offlineBanner(detail: String) -> some View {
        HStack(spacing: 10) {
            Circle()
                .fill(store.accent.color.opacity(0.6))
                .frame(width: 7, height: 7)
            VStack(alignment: .leading, spacing: 2) {
                Text(isZh ? "尚未连接到本地 Personal Agent 服务" : "Local Personal Agent backend offline")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(ChromaticPalette.fgPrimary)
                Text("\(store.serverURL) · \(detail)")
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(ChromaticPalette.fgMuted)
                    .lineLimit(1)
            }
            Spacer(minLength: 8)
            Button {
                Task { await store.bootstrapAndConnect() }
            } label: {
                Text(isZh ? "重连" : "Retry")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(ChromaticPalette.fgOnAccent)
                    .padding(.horizontal, 11)
                    .frame(height: 26)
                    .background(Capsule().fill(store.accent.color))
            }
            .buttonStyle(.plain)

            Button {
                store.openHub(section: .settings)
            } label: {
                Text(isZh ? "配置地址" : "Server")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(ChromaticPalette.fgSecondary)
                    .padding(.horizontal, 10)
                    .frame(height: 26)
                    .background(Capsule().fill(ChromaticPalette.bgWell))
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        .frame(maxWidth: ChromaticPalette.desktopColumnMax)
        .porcelainSurface(.tactile, radius: 16, accent: store.accent)
    }

    private var detectedLocalPath: String? {
        guard let candidate = CompanionStore.detectLocalHostPath(in: draftText) else { return nil }
        if candidate == dismissedDetectedPath { return nil }
        if store.pendingMainAttachments.contains(where: { $0.hostPath == candidate }) { return nil }
        return candidate
    }

    private var canSubmitMain: Bool {
        !draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !store.pendingMainAttachments.isEmpty
            || !store.pendingMainImages.isEmpty
    }

    private var mainPendingSteerCount: Int {
        guard let sid = store.mainSession?.id else { return 0 }
        return store.pendingSteerCountBySession[sid] ?? 0
    }

    private var composerDock: some View {
        VStack(spacing: 8) {
            // Smart local macOS path detection bar (1-click user-initiated import)
            if let localPath = detectedLocalPath {
                HStack(spacing: 8) {
                    Image(systemName: "doc.text.magnifyingglass")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(store.accent.color)
                    Text(
                        isZh
                            ? "检测到本地路径 · \((localPath as NSString).lastPathComponent)"
                            : "Local path · \((localPath as NSString).lastPathComponent)"
                    )
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(ChromaticPalette.fgSecondary)
                    .lineLimit(1)

                    Spacer(minLength: 6)

                    Button {
                        ChromaticHaptics.light()
                        Task {
                            let ok = await store.importLocalPath(localPath, forSideChat: false)
                            if ok {
                                let trimmed = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
                                if trimmed == localPath || trimmed == "'\(localPath)'" || trimmed == "\"\(localPath)\"" {
                                    draftText = ""
                                }
                            }
                        }
                    } label: {
                        HStack(spacing: 4) {
                            if store.isImportingFile {
                                ProgressView().controlSize(.mini).tint(ChromaticPalette.fgOnAccent)
                            }
                            Text(isZh ? "读取并附带" : "Attach File")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(ChromaticPalette.fgOnAccent)
                        }
                        .padding(.horizontal, 10)
                        .frame(height: 24)
                        .background(Capsule().fill(store.accent.color))
                    }
                    .buttonStyle(.plain)
                    .disabled(store.isImportingFile)

                    Button {
                        dismissedDetectedPath = localPath
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(ChromaticPalette.fgMuted)
                            .frame(width: 22, height: 22)
                    }
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .frame(maxWidth: 650)
                .porcelainSurface(.tactile, radius: 14, accent: store.accent)
                .padding(.horizontal, horizontalInset)
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            // Queued mid-turn steer indicator
            if store.isSendingMain && mainPendingSteerCount > 0 {
                HStack(spacing: 6) {
                    Circle().fill(store.accent.color).frame(width: 5, height: 5)
                    Text(
                        isZh
                            ? "已排队 \(mainPendingSteerCount) 条插话，当前步骤结束后立即切入"
                            : "\(mainPendingSteerCount) steer queued for next step"
                    )
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(ChromaticPalette.fgSecondary)
                }
                .padding(.horizontal, 11)
                .padding(.vertical, 5)
                .porcelainSurface(.tactile, radius: 999, accent: store.accent)
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            // Pending images & attached file chips
            if !store.pendingMainImages.isEmpty || !store.pendingMainAttachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(store.pendingMainImages) { img in
                            PendingImageChip(
                                image: img,
                                serverURL: store.serverURL,
                                accent: store.accent
                            ) {
                                store.removePendingImage(img.workspacePath, forSideChat: false)
                            }
                        }

                        ForEach(store.pendingMainAttachments) { att in
                            HStack(spacing: 6) {
                                Image(systemName: "paperclip")
                                    .font(.system(size: 10.5, weight: .medium))
                                    .foregroundStyle(store.accent.color)
                                Text(att.basename)
                                    .font(.system(size: 11.5, weight: .medium))
                                    .foregroundStyle(ChromaticPalette.fgPrimary)
                                    .lineLimit(1)
                                Text(att.formattedSize)
                                    .font(.system(size: 10.5, design: .monospaced))
                                    .foregroundStyle(ChromaticPalette.fgMuted)
                                Button {
                                    store.removePendingAttachment(att.workspacePath, forSideChat: false)
                                } label: {
                                    Image(systemName: "xmark")
                                        .font(.system(size: 9.5, weight: .semibold))
                                        .foregroundStyle(ChromaticPalette.fgMuted)
                                }
                                .buttonStyle(.plain)
                            }
                            .padding(.horizontal, 10)
                            .frame(height: 26)
                            .porcelainSurface(.tactile, radius: 999, accent: store.accent)
                        }
                    }
                    .padding(.vertical, 2)
                }
                .frame(maxWidth: 650)
                .padding(.horizontal, horizontalInset)
                .transition(.opacity)
            }

            HStack(spacing: 8) {
                Menu {
                    Button {
                        ChromaticHaptics.light()
                        isFileImporterPresented = true
                    } label: {
                        Label(isZh ? "附带图片或文件" : "Attach Image or File", systemImage: "paperclip")
                    }

                    #if os(iOS)
                    Button {
                        ChromaticHaptics.light()
                        isPhotoPickerPresented = true
                    } label: {
                        Label(isZh ? "从相册选取图片" : "Photo Library", systemImage: "photo")
                    }
                    #else
                    Button {
                        ChromaticHaptics.light()
                        Task { _ = await store.pasteClipboardImage(forSideChat: false) }
                    } label: {
                        Label(isZh ? "粘贴剪贴板图片" : "Paste Clipboard Image", systemImage: "photo")
                    }
                    #endif

                    Divider()

                    Button {
                        ChromaticHaptics.light()
                        store.presentNewSideChat(anchorMessageId: nil, anchorQuote: nil)
                    } label: {
                        Label(isZh ? "开启新旁聊 (⌘B)" : "New Side Chat (⌘B)", systemImage: "arrow.triangle.branch")
                    }
                } label: {
                    let hasPending = !store.pendingMainAttachments.isEmpty || !store.pendingMainImages.isEmpty
                    Image(systemName: "plus")
                        .font(.system(size: 14.5, weight: .medium))
                        .foregroundStyle(hasPending ? store.accent.color : ChromaticPalette.fgMuted)
                        .frame(width: 30, height: 32)
                        .contentShape(Circle())
                }
                .menuStyle(.button)
                .buttonStyle(.plain)
                .menuIndicator(.hidden)
                .help(isZh ? "附带图片、文件或开启旁聊" : "Attach or start side chat")

                TextField(
                    store.isSendingMain
                        ? (isZh ? "回复进行中，输入可直接插话转向…" : "Replying — type to steer mid-turn…")
                        : (isZh ? "和 \(store.activeBot.name) 对话…" : "Message \(store.activeBot.name)…"),
                    text: $draftText,
                    axis: .vertical
                )
                .lineLimit(1...6)
                .textFieldStyle(.plain)
                .font(.system(size: 13.5))
                .foregroundStyle(ChromaticPalette.fgPrimary)
                .focused($composerFocused)
                .padding(.vertical, 6)
                .onSubmit {
                    submitMainMessage()
                }
                .onChange(of: draftText) { _, newValue in
                    if newValue.isEmpty { dismissedDetectedPath = nil }
                }

                if store.isSendingMain {
                    if canSubmitMain {
                        Button {
                            submitMainMessage()
                        } label: {
                            Image(systemName: "arrow.turn.down.right")
                                .font(.system(size: 11.5, weight: .bold))
                                .foregroundStyle(ChromaticPalette.fgOnAccent)
                                .frame(width: 32, height: 32)
                                .background(Circle().fill(store.accent.color))
                        }
                        .buttonStyle(.plain)
                        .help(isZh ? "插话转向（不中断当前工具链）" : "Steer mid-turn")

                        Button {
                            Task { await store.abortMainStream() }
                        } label: {
                            Image(systemName: "stop.fill")
                                .font(.system(size: 9.5, weight: .bold))
                                .foregroundStyle(ChromaticPalette.fgSecondary)
                                .frame(width: 30, height: 30)
                                .background(Circle().fill(ChromaticPalette.bgWell))
                        }
                        .buttonStyle(.plain)
                        .help(isZh ? "停止当前回复" : "Stop generation")
                    } else {
                        Button {
                            Task { await store.abortMainStream() }
                        } label: {
                            Image(systemName: "stop.fill")
                                .font(.system(size: 10.5, weight: .bold))
                                .foregroundStyle(ChromaticPalette.fgOnAccent)
                                .frame(width: 32, height: 32)
                                .background(Circle().fill(store.accent.color))
                        }
                        .buttonStyle(.plain)
                        .help(isZh ? "停止当前回复" : "Stop generation")
                    }
                } else {
                    Button {
                        submitMainMessage()
                    } label: {
                        Image(systemName: "arrow.up")
                            .font(.system(size: 12.5, weight: .bold))
                            .foregroundStyle(ChromaticPalette.fgOnAccent)
                            .frame(width: 32, height: 32)
                            .background(Circle().fill(store.accent.color.opacity(canSubmitMain ? 1.0 : 0.55)))
                    }
                    .buttonStyle(.plain)
                    .disabled(!canSubmitMain)
                }
            }
            .padding(.leading, 8)
            .padding(.trailing, 7)
            .padding(.vertical, 5)
            .frame(minHeight: 46)
            .frame(maxWidth: 650)
            .porcelainSurface(.card, radius: 23, accent: store.accent)
            .overlay(
                RoundedRectangle(cornerRadius: 23, style: .continuous)
                    .strokeBorder(
                        isDropTargeted
                            ? store.accent.color.opacity(0.65)
                            : (composerFocused ? store.accent.color.opacity(0.32) : .clear),
                        lineWidth: isDropTargeted ? 1.75 : 1.25
                    )
            )
            .onDrop(of: [.fileURL, .image], isTargeted: $isDropTargeted) { providers in
                for provider in providers {
                    if provider.canLoadObject(ofClass: URL.self) {
                        _ = provider.loadObject(ofClass: URL.self) { url, _ in
                            guard let url else { return }
                            Task { @MainActor in
                                await store.importFileURL(url, forSideChat: false)
                            }
                        }
                    } else if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                        provider.loadDataRepresentation(forTypeIdentifier: UTType.image.identifier) { data, _ in
                            guard let data else { return }
                            Task { @MainActor in
                                await store.importImageData(data, filename: "dropped-\(Int(Date().timeIntervalSince1970)).png", forSideChat: false, source: "drag_drop_image")
                            }
                        }
                    }
                }
                return !providers.isEmpty
            }
            .padding(.horizontal, horizontalInset)
            .padding(.top, 6)
            .padding(.bottom, 18)
        }
        .padding(.top, 8)
        .frame(maxWidth: .infinity)
        .background(
            LinearGradient(
                colors: [Color.white.opacity(0), Color.white.opacity(0.92), Color.white],
                startPoint: .top,
                endPoint: .bottom
            )
            .allowsHitTesting(false)
        )
        .animation(.spring(response: 0.24, dampingFraction: 0.86), value: detectedLocalPath != nil)
        .animation(.spring(response: 0.24, dampingFraction: 0.86), value: store.pendingMainAttachments.count)
        .animation(.spring(response: 0.24, dampingFraction: 0.86), value: store.pendingMainImages.count)
        .animation(.spring(response: 0.24, dampingFraction: 0.86), value: mainPendingSteerCount)
    }

    private func submitMainMessage() {
        let content = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !content.isEmpty || !store.pendingMainAttachments.isEmpty || !store.pendingMainImages.isEmpty else { return }
        draftText = ""
        dismissedDetectedPath = nil
        ChromaticHaptics.light()
        Task { await store.sendMainMessage(content) }
    }
}

// MARK: - Individual Message Row

private struct MessageRowView: View {
    let message: MessageDTO
    let serverURL: String
    let traceSteps: [TraceStepItem]
    let isTraceLive: Bool
    let reasoningSummary: String
    let isReasoningLive: Bool
    let inlineApprovals: [ApprovalDTO]
    let anchoredSideChats: [SideChatDTO]
    let accent: ChromaticAccent
    let isZh: Bool
    let telemetry: TelemetryTracker
    let approvalLayer: (String) -> ApprovalLayer
    let isApprovalBusy: (String) -> Bool
    let onSelectApprovalLayer: (String, ApprovalLayer) -> Void
    let onApprove: (ApprovalDTO) -> Void
    let onApproveAndContinue: (ApprovalDTO) -> Void
    let onReject: (ApprovalDTO) -> Void
    let onOpenSideChat: (String) -> Void
    let onOpenSettings: () -> Void
    let onBranch: (String) -> Void

    @State private var isHovered = false
    @State private var isContinuationExpanded = false
    @State private var didCopy = false
    @State private var copyResetTask: Task<Void, Never>? = nil

    private var isPureSystemError: Bool {
        message.isSystemError && message.partialAssistantContent.isEmpty
    }

    private var copyableText: String {
        if message.isUser {
            let prompt = message.parsedUserAttachments.prompt.trimmingCharacters(in: .whitespacesAndNewlines)
            return prompt.isEmpty ? message.content.trimmingCharacters(in: .whitespacesAndNewlines) : prompt
        }
        if message.isSystemError {
            return message.partialAssistantContent.isEmpty ? message.systemErrorDetail : message.partialAssistantContent
        }
        return message.content.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func triggerCopy(source: String) {
        let text = copyableText
        guard !text.isEmpty else { return }
        ChromaticHaptics.light()
        NativeClipboard.copy(text)
        telemetry.track(
            "message.copy_click",
            category: "ui_click",
            surface: "dialogue",
            target: source,
            sessionId: message.sessionId,
            traceId: message.traceId,
            properties: ["role": .string(message.role)]
        )
        copyResetTask?.cancel()
        withAnimation(.easeOut(duration: 0.16)) {
            didCopy = true
        }
        copyResetTask = Task {
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            guard !Task.isCancelled else { return }
            await MainActor.run {
                withAnimation(.easeOut(duration: 0.2)) {
                    didCopy = false
                }
            }
        }
    }

    var body: some View {
        VStack(alignment: (message.isUser && !message.isSystemContinuation) ? .trailing : .leading, spacing: 6) {
            if message.isSystemContinuation {
                VStack(alignment: .leading, spacing: 6) {
                    Button {
                        withAnimation(.spring(response: 0.24, dampingFraction: 0.84)) {
                            isContinuationExpanded.toggle()
                        }
                    } label: {
                        HStack(spacing: 7) {
                            Image(systemName: "checkmark.shield")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(accent.color)
                            Text(
                                isZh
                                    ? "已批准执行 \(message.systemContinuationToolName ?? "受控操作") 并回传结果"
                                    : "Approved \(message.systemContinuationToolName ?? "action") and continued"
                            )
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(ChromaticPalette.fgSecondary)
                            Image(systemName: isContinuationExpanded ? "chevron.up" : "chevron.down")
                                .font(.system(size: 9.5, weight: .semibold))
                                .foregroundStyle(ChromaticPalette.fgMuted)
                        }
                        .padding(.horizontal, 11)
                        .padding(.vertical, 6)
                        .porcelainSurface(.tactile, radius: 999, accent: accent)
                    }
                    .buttonStyle(.plain)

                    if isContinuationExpanded {
                        Text(String(message.content.prefix(1200)))
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundStyle(ChromaticPalette.fgSecondary)
                            .textSelection(.enabled)
                            .padding(10)
                            .frame(maxWidth: ChromaticPalette.desktopColumnMax, alignment: .leading)
                            .background(
                                RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous)
                                    .fill(ChromaticPalette.bgCanvas)
                                    .overlay(
                                        RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous)
                                            .strokeBorder(ChromaticPalette.hairline, lineWidth: 1)
                                    )
                            )
                            .transition(.opacity)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            } else if message.isUser {
                let parsed = message.parsedUserAttachments
                let imgs = message.attachedImages
                VStack(alignment: .trailing, spacing: 5) {
                    if message.isSteered {
                        HStack(spacing: 4) {
                            Image(systemName: "arrow.turn.down.right")
                                .font(.system(size: 9.5, weight: .semibold))
                            Text(isZh ? "已插话转向" : "Steered")
                                .font(.system(size: 10.5, weight: .medium))
                        }
                        .foregroundStyle(accent.color.opacity(0.82))
                        .padding(.horizontal, 4)
                    }

                    VStack(alignment: .trailing, spacing: 8) {
                        if !imgs.isEmpty {
                            MessageImageStrip(
                                images: imgs,
                                serverURL: serverURL,
                                accent: accent,
                                compact: false
                            )
                        }
                        if !parsed.attachments.isEmpty {
                            HStack(spacing: 6) {
                                ForEach(parsed.attachments) { att in
                                    HStack(spacing: 4) {
                                        Image(systemName: "doc.text")
                                            .font(.system(size: 10.5, weight: .medium))
                                        Text(att.name)
                                            .font(.system(size: 11.5, weight: .medium))
                                            .lineLimit(1)
                                    }
                                    .foregroundStyle(ChromaticPalette.fgOnAccent.opacity(0.95))
                                    .padding(.horizontal, 9)
                                    .padding(.vertical, 4)
                                    .background(Capsule().fill(Color.white.opacity(0.18)))
                                }
                            }
                        }
                        if !parsed.prompt.isEmpty {
                            Text(parsed.prompt)
                                .font(.system(size: 13.5))
                                .lineSpacing(3.5)
                                .foregroundStyle(ChromaticPalette.fgOnAccent)
                                .textSelection(.enabled)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .background(
                        UnevenRoundedRectangle(
                            topLeadingRadius: 20,
                            bottomLeadingRadius: 20,
                            bottomTrailingRadius: 6,
                            topTrailingRadius: 20,
                            style: .continuous
                        )
                        .fill(accent.color)
                        .shadow(color: accent.bubbleShadow, radius: 8, x: 0, y: 2)
                    )
                }
                .frame(maxWidth: 460, alignment: .trailing)
                .frame(maxWidth: .infinity, alignment: .trailing)
            } else if message.isSystemError {
                VStack(alignment: .leading, spacing: 10) {
                    if !traceSteps.isEmpty {
                        FamilyTraceCard(
                            steps: traceSteps,
                            accent: accent,
                            traceId: message.traceId,
                            isLive: isTraceLive
                        )
                    }

                    if !message.partialAssistantContent.isEmpty {
                        RichMarkdownView(
                            content: message.partialAssistantContent,
                            accent: accent,
                            isZh: isZh,
                            isStreaming: false,
                            compact: false,
                            telemetry: telemetry,
                            traceId: message.traceId
                        )
                        .textSelection(.enabled)
                        .frame(maxWidth: 560, alignment: .leading)
                    }

                    SystemErrorNoticeView(
                        code: message.systemErrorCode,
                        detail: message.systemErrorDetail,
                        providerModel: message.errorProviderModel,
                        timestamp: message.displayTime,
                        isZh: isZh,
                        compact: false,
                        telemetry: telemetry,
                        traceId: message.traceId,
                        onOpenSettings: onOpenSettings
                    )
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            } else if message.isDistilled {
                VStack(alignment: .leading, spacing: 5) {
                    HStack(spacing: 5) {
                        Image(systemName: "arrow.triangle.branch")
                            .font(.system(size: 10, weight: .semibold))
                        Text(isZh ? "来自旁聊沉淀" : "Distilled from side chat")
                            .font(.system(size: 11, weight: .semibold))
                        Spacer()
                        if let scId = message.distilledSessionId {
                            Button {
                                onOpenSideChat(scId)
                            } label: {
                                Text(isZh ? "查看原旁聊" : "Open side chat")
                                    .font(.system(size: 10.5, weight: .medium))
                                    .foregroundStyle(accent.color)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .foregroundStyle(accent.color)

                    RichMarkdownView(
                        content: message.content,
                        accent: accent,
                        isZh: isZh,
                        compact: true,
                        telemetry: telemetry,
                        traceId: message.traceId
                    )
                    .textSelection(.enabled)
                }
                .padding(.horizontal, 15)
                .padding(.vertical, 12)
                .frame(maxWidth: ChromaticPalette.desktopColumnMax, alignment: .leading)
                .porcelainSurface(.tactile, radius: ChromaticPalette.radiusCard, accent: accent)
            } else {
                VStack(alignment: .leading, spacing: 11) {
                    if message.workClarificationQuestion != nil {
                        HStack(spacing: 6) {
                            Image(systemName: "questionmark.circle.fill")
                                .font(.system(size: 11, weight: .semibold))
                            Text(isZh ? "后台任务等待你确认 · 直接回复即可自动继续" : "Background task awaiting your reply")
                                .font(.system(size: 11, weight: .semibold))
                        }
                        .foregroundStyle(accent.color)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(Capsule().fill(accent.color.opacity(0.11)))
                    } else if message.isWorkerDigest {
                        HStack(spacing: 5) {
                            Image(systemName: "checkmark.seal")
                                .font(.system(size: 10.5, weight: .semibold))
                            Text(isZh ? "后台事务完成汇报" : "Background task report")
                                .font(.system(size: 11, weight: .medium))
                        }
                        .foregroundStyle(ChromaticPalette.fgMuted)
                    } else if message.isProactive {
                        HStack(spacing: 5) {
                            Image(systemName: "sparkles")
                                .font(.system(size: 10, weight: .semibold))
                            Text(isZh ? "主动跟进" : "Proactive follow-up")
                                .font(.system(size: 10.5, weight: .medium))
                        }
                        .foregroundStyle(accent.color.opacity(0.85))
                    }
                    if !traceSteps.isEmpty {
                        FamilyTraceCard(
                            steps: traceSteps,
                            accent: accent,
                            traceId: message.traceId,
                            isLive: isTraceLive,
                            onExpandToggle: { expanded in
                                telemetry.track(
                                    "trace_card.expand_toggle",
                                    category: "ui_click",
                                    surface: "dialogue",
                                    target: "trace_header",
                                    sessionId: message.sessionId,
                                    traceId: message.traceId,
                                    properties: [
                                        "expanded": .bool(expanded),
                                        "totalSteps": .number(Double(traceSteps.count)),
                                    ]
                                )
                            },
                            onDotSelect: { dotIdx, isSummary in
                                telemetry.track(
                                    "trace_card.dot_click",
                                    category: "ui_click",
                                    surface: "dialogue",
                                    target: isSummary ? "dot_summary" : "dot_step_\(dotIdx)",
                                    sessionId: message.sessionId,
                                    traceId: message.traceId,
                                    properties: [
                                        "dotIndex": .number(Double(dotIdx)),
                                        "isSummary": .bool(isSummary),
                                        "totalSteps": .number(Double(traceSteps.count)),
                                    ]
                                )
                            },
                            onStepRowClick: { stepIdx in
                                telemetry.track(
                                    "trace_card.step_row_click",
                                    category: "ui_click",
                                    surface: "dialogue",
                                    target: "step_row_\(stepIdx)",
                                    sessionId: message.sessionId,
                                    traceId: message.traceId,
                                    properties: ["stepIndex": .number(Double(stepIdx))]
                                )
                            }
                        )
                    }

                    if !reasoningSummary.isEmpty {
                        ThinkingSummaryPill(
                            text: reasoningSummary,
                            isStreaming: isReasoningLive,
                            accent: accent,
                            isZh: isZh,
                            compact: false
                        )
                    }

                    if !message.content.isEmpty {
                        RichMarkdownView(
                            content: message.content,
                            accent: accent,
                            isZh: isZh,
                            isStreaming: message.status == "streaming",
                            compact: false,
                            telemetry: telemetry,
                            traceId: message.traceId
                        )
                        .textSelection(.enabled)
                        .frame(maxWidth: 560, alignment: .leading)
                    } else if message.status == "streaming" && traceSteps.isEmpty && reasoningSummary.isEmpty {
                        HStack(spacing: 5) {
                            Circle().fill(accent.color.opacity(0.65)).frame(width: 5, height: 5)
                            Text(isZh ? "思考中…" : "Thinking…")
                                .font(.system(size: 12))
                                .foregroundStyle(ChromaticPalette.fgMuted)
                        }
                    }

                    // Message-anchored inline elevation / approval cards (e.g. host_read_file one-shot read)
                    if !inlineApprovals.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            ForEach(inlineApprovals) { app in
                                InlineApprovalCard(
                                    approval: app,
                                    layer: approvalLayer(app.id),
                                    accent: accent,
                                    isZh: isZh,
                                    isBusy: isApprovalBusy(app.id),
                                    onSelectLayer: { onSelectApprovalLayer(app.id, $0) },
                                    onApprove: { onApprove(app) },
                                    onApproveAndContinue: app.supportsContinueInChat ? { onApproveAndContinue(app) } : nil,
                                    onReject: { onReject(app) }
                                )
                            }
                        }
                    }

                    ForEach(anchoredSideChats) { sc in
                        AnchoredSideChatRow(sideChat: sc, accent: accent, isZh: isZh) {
                            onOpenSideChat(sc.sessionId)
                        }
                    }
                }
            }

            // Quiet icon-only hover action bar: Copy + Branch (zero text labels on main page)
            if !isPureSystemError && !message.isSystemContinuation && message.status != "streaming" {
                let showActions: Bool = {
                    #if os(iOS)
                    return !copyableText.isEmpty
                    #else
                    return isHovered || didCopy
                    #endif
                }()
                HStack(spacing: 2) {
                    if message.isUser { Spacer() }

                    if !copyableText.isEmpty {
                        Button {
                            triggerCopy(source: "bubble_bar")
                        } label: {
                            Image(systemName: didCopy ? "checkmark" : "doc.on.doc")
                                .font(.system(size: 11, weight: didCopy ? .semibold : .regular))
                                .foregroundStyle(didCopy ? accent.color : ChromaticPalette.fgMuted)
                                .frame(width: 24, height: 22)
                                .background(
                                    Circle().fill(
                                        didCopy ? accent.soft : ChromaticPalette.bgWell.opacity(isHovered ? 0.85 : 0)
                                    )
                                )
                                .contentShape(Circle())
                        }
                        .buttonStyle(.plain)
                        .help(didCopy ? (isZh ? "已复制" : "Copied") : (isZh ? "复制" : "Copy"))
                        .opacity(showActions ? 1 : 0)
                    }

                    #if os(macOS)
                    Button {
                        ChromaticHaptics.light()
                        onBranch("hover_msg")
                    } label: {
                        Image(systemName: "arrow.triangle.branch")
                            .font(.system(size: 11, weight: .regular))
                            .foregroundStyle(ChromaticPalette.fgMuted)
                            .frame(width: 24, height: 22)
                            .background(Circle().fill(ChromaticPalette.bgWell.opacity(isHovered ? 0.85 : 0)))
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .help(isZh ? "拉起旁聊" : "Side chat")
                    .opacity(isHovered ? 1 : 0)
                    #endif

                    if !message.isUser { Spacer() }
                }
                .frame(height: 22)
            }
        }
        .contentShape(Rectangle())
        .onHover { hovering in
            withAnimation(.easeOut(duration: 0.14)) {
                isHovered = hovering
            }
        }
        .contextMenu {
            if isPureSystemError {
                Button {
                    NativeClipboard.copy(message.systemErrorDetail)
                } label: {
                    Label(isZh ? "复制报错详情" : "Copy Error Details", systemImage: "doc.on.doc")
                }
                Button {
                    onOpenSettings()
                } label: {
                    Label(isZh ? "打开设置" : "Open Settings", systemImage: "gearshape")
                }
            } else {
                if !copyableText.isEmpty {
                    Button {
                        triggerCopy(source: "context_menu")
                    } label: {
                        Label(isZh ? "复制内容" : "Copy", systemImage: "doc.on.doc")
                    }
                }
                Button {
                    onBranch("context_menu")
                } label: {
                    Label(isZh ? "拉起旁聊" : "Branch to Side Chat", systemImage: "arrow.triangle.branch")
                }
            }
        }
    }
}

private struct AnchoredSideChatRow: View {
    let sideChat: SideChatDTO
    let accent: ChromaticAccent
    let isZh: Bool
    let action: () -> Void

    @State private var isHovered = false

    var body: some View {
        Button {
            ChromaticHaptics.light()
            action()
        } label: {
            HStack(spacing: 11) {
                DiaMiniStack(systemIcon: "waveform", accent: accent, isHovered: isHovered)
                VStack(alignment: .leading, spacing: 2) {
                    Text(sideChat.topic)
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(ChromaticPalette.fgPrimary)
                        .lineLimit(1)
                    Text(sideChat.isDistilled ? (isZh ? "旁聊 · 已沉淀" : "Side chat · Distilled") : (isZh ? "旁聊 · 点击展开" : "Side chat · Open"))
                        .font(.system(size: 11))
                        .foregroundStyle(ChromaticPalette.fgMuted)
                }
            }
            .padding(.leading, 7)
            .padding(.trailing, 13)
            .padding(.vertical, 7)
            .background(
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .fill(isHovered ? accent.color.opacity(0.035) : .clear)
            )
            .offset(y: isHovered ? -1 : 0)
        }
        .buttonStyle(.plain)
        .onHover { hovering in
            withAnimation(.spring(response: 0.22, dampingFraction: 0.8)) {
                isHovered = hovering
            }
        }
    }
}

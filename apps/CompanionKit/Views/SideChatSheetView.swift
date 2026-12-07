import SwiftUI
import UniformTypeIdentifiers
#if os(iOS)
import PhotosUI
#endif

public struct SideChatSheetView: View {
    @ObservedObject public var store: CompanionStore
    public let onClose: () -> Void

    @State private var draftText: String = ""
    @State private var distillDraft: String = ""
    @State private var distillToMemory: Bool = true
    @State private var isFileImporterPresented: Bool = false
    #if os(iOS)
    @State private var isPhotoPickerPresented: Bool = false
    @State private var selectedPhotoItem: PhotosPickerItem? = nil
    #endif
    @FocusState private var composerFocused: Bool

    public init(store: CompanionStore, onClose: @escaping () -> Void) {
        self.store = store
        self.onClose = onClose
    }

    private var isZh: Bool { store.language == .zh }

    public var body: some View {
        VStack(spacing: 0) {
            // Header flush to top edge
            VStack(spacing: 10) {
                HStack(spacing: 8) {
                    HStack(spacing: 6) {
                        Image(systemName: "arrow.triangle.branch")
                            .font(.system(size: 13, weight: .medium))
                            .foregroundStyle(ChromaticPalette.fgPrimary)
                        Text(isZh ? "旁聊" : "Side Chats")
                            .font(.system(size: 13.5, weight: .semibold))
                            .foregroundStyle(ChromaticPalette.fgPrimary)
                    }

                    Spacer()

                    if let sc = store.activeSideChat {
                        Button {
                            ChromaticHaptics.light()
                            withAnimation(.spring(response: 0.28, dampingFraction: 0.84)) {
                                store.isDistillOpen.toggle()
                                if store.isDistillOpen {
                                    // Keep blank by default so backend AI auto-distills the side chat unless user customizes it.
                                    distillDraft = ""
                                }
                            }
                            store.telemetry.track(
                                "side_chat.distill_toggle",
                                category: "ui_click",
                                surface: "side_chat",
                                target: "distill_toggle_btn",
                                sessionId: sc.sessionId,
                                properties: ["open": .bool(store.isDistillOpen)]
                            )
                        } label: {
                            Text(isZh ? "沉淀回主线" : "Distill")
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(ChromaticPalette.fgSecondary)
                                .padding(.horizontal, 11)
                                .frame(height: 27)
                                .background(Capsule().fill(ChromaticPalette.bgWell))
                        }
                        .buttonStyle(.plain)
                    }

                    Button {
                        ChromaticHaptics.light()
                        onClose()
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(ChromaticPalette.fgMuted)
                            .frame(width: 28, height: 28)
                            .background(Circle().fill(ChromaticPalette.bgWell.opacity(0.65)))
                    }
                    .buttonStyle(.plain)
                }

                // Horizontal drag-scrollable tab strip (ZERO scrollbar!)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(store.sideChats) { sc in
                            let active = store.activeSideChat?.sessionId == sc.sessionId
                            Button {
                                ChromaticHaptics.soft()
                                store.selectSideChat(sc.sessionId)
                            } label: {
                                Text(sc.isDistilled ? "\(sc.topic) · \(isZh ? "已沉淀" : "Distilled")" : sc.topic)
                                    .font(.system(size: 11.5, weight: active ? .semibold : .medium))
                                    .foregroundStyle(active ? ChromaticPalette.fgPrimary : ChromaticPalette.fgSecondary)
                                    .lineLimit(1)
                                    .padding(.horizontal, 10)
                                    .frame(height: 26)
                                    .background(
                                        Capsule()
                                            .fill(active ? Color.white : ChromaticPalette.bgWell)
                                            .shadow(color: active ? Color(hex: 0x141822).opacity(0.08) : .clear, radius: 2, x: 0, y: 1)
                                    )
                                    .opacity(sc.isDistilled ? 0.65 : 1.0)
                            }
                            .buttonStyle(.plain)
                        }

                        Button {
                            ChromaticHaptics.light()
                            store.presentNewSideChat(anchorMessageId: nil, anchorQuote: nil, source: "side_sheet_new_tab")
                        } label: {
                            Text(isZh ? "+ 新旁聊" : "+ New")
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(ChromaticPalette.fgSecondary)
                                .padding(.horizontal, 10)
                                .frame(height: 26)
                                .background(Capsule().fill(ChromaticPalette.bgWell))
                        }
                        .buttonStyle(.plain)
                    }
                    .padding(.vertical, 2)
                    .padding(.trailing, 14)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 16)
            .padding(.bottom, 11)
            .overlay(alignment: .bottom) {
                Rectangle().fill(ChromaticPalette.hairline).frame(height: 1)
            }

            // Expandable Distill Panel (with bespoke circular terracotta checkbox!)
            if store.isDistillOpen, store.activeSideChat != nil {
                VStack(alignment: .leading, spacing: 10) {
                    Text(isZh ? "将本条旁聊结论沉淀回主对话" : "Distill takeaway back into main dialogue")
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(ChromaticPalette.fgPrimary)

                    ZStack(alignment: .topLeading) {
                        TextEditor(text: $distillDraft)
                            .font(.system(size: 12.5))
                            .foregroundStyle(ChromaticPalette.fgPrimary)
                            .scrollContentBackground(.hidden)
                            .padding(8)
                            .frame(height: 76)
                        if distillDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                            Text(isZh ? "留空由伴侣自动总结旁聊，也可手写微调结论…" : "Leave blank to auto-summarize, or write a custom takeaway…")
                                .font(.system(size: 12))
                                .foregroundStyle(ChromaticPalette.fgMuted)
                                .padding(.horizontal, 13)
                                .padding(.vertical, 15)
                                .allowsHitTesting(false)
                        }
                    }
                    .background(
                        RoundedRectangle(cornerRadius: 11, style: .continuous)
                            .fill(ChromaticPalette.bgCanvas)
                            .overlay(
                                RoundedRectangle(cornerRadius: 11, style: .continuous)
                                    .strokeBorder(ChromaticPalette.hairline, lineWidth: 1)
                            )
                    )

                    HStack(spacing: 8) {
                        HStack(spacing: 7) {
                            CircularCheckbox(isChecked: distillToMemory, accent: store.accent) {
                                distillToMemory.toggle()
                            }
                            Text(isZh ? "同步写入隔离记忆" : "Save to memory")
                                .font(.system(size: 11.5))
                                .foregroundStyle(ChromaticPalette.fgSecondary)
                                .onTapGesture { distillToMemory.toggle() }
                        }

                        Spacer()

                        Button {
                            withAnimation(.spring(response: 0.24, dampingFraction: 0.86)) {
                                store.isDistillOpen = false
                            }
                        } label: {
                            Text(isZh ? "取消" : "Cancel")
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(ChromaticPalette.fgSecondary)
                                .padding(.horizontal, 11)
                                .frame(height: 27)
                                .background(Capsule().fill(ChromaticPalette.bgWell))
                        }
                        .buttonStyle(.plain)

                        Button {
                            Task {
                                await store.distillActiveSideChat(summary: distillDraft, toMemory: distillToMemory)
                            }
                        } label: {
                            Text(isZh ? "确认沉淀" : "Distill")
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(ChromaticPalette.fgOnAccent)
                                .padding(.horizontal, 12)
                                .frame(height: 27)
                                .background(Capsule().fill(store.accent.color))
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(13)
                .porcelainSurface(.tactile, radius: 18, accent: store.accent)
                .padding(.horizontal, 14)
                .padding(.top, 10)
                .padding(.bottom, 4)
                .transition(.opacity.combined(with: .move(edge: .top)))
            }

            // Messages Stream (natively anchored to bottom on open & tab switch)
            GeometryReader { viewport in
                ScrollViewReader { proxy in
                    ScrollView(.vertical) {
                        VStack(alignment: .leading, spacing: 14) {
                            if store.activeSideChat == nil {
                                VStack(spacing: 8) {
                                    Spacer().frame(height: 60)
                                    Text(isZh ? "暂无旁聊分支" : "No side chats yet")
                                        .font(.system(size: 13.5, weight: .medium))
                                        .foregroundStyle(ChromaticPalette.fgSecondary)
                                    Text(isZh ? "点上方「+ 新旁聊」在不打断主线的前提下展开细分讨论。" : "Tap + New above to explore a tangent without cluttering your main dialogue.")
                                        .font(.system(size: 12))
                                        .foregroundStyle(ChromaticPalette.fgMuted)
                                        .multilineTextAlignment(.center)
                                }
                                .frame(maxWidth: .infinity)
                            } else if store.activeSideMessages.isEmpty {
                                Text(isZh ? "已为「\(store.activeSideChat?.topic ?? "")」开启独立旁聊，聊完可随时点击右上角「沉淀回主线」。" : "Side chat ready—distill back to main anytime.")
                                    .font(.system(size: 13))
                                    .lineSpacing(3.5)
                                    .foregroundStyle(ChromaticPalette.fgSecondary)
                                    .padding(.top, 6)
                            } else {
                                ForEach(store.activeSideMessages) { msg in
                                    if msg.isSystemContinuation {
                                        HStack(spacing: 6) {
                                            Image(systemName: "checkmark.shield")
                                                .font(.system(size: 10.5, weight: .semibold))
                                                .foregroundStyle(store.accent.color)
                                            Text(
                                                isZh
                                                    ? "已批准执行 \(msg.systemContinuationToolName ?? "受控操作") 并继续"
                                                    : "Approved \(msg.systemContinuationToolName ?? "action")"
                                            )
                                            .font(.system(size: 11, weight: .medium))
                                            .foregroundStyle(ChromaticPalette.fgSecondary)
                                        }
                                        .padding(.horizontal, 10)
                                        .padding(.vertical, 5)
                                        .porcelainSurface(.tactile, radius: 999, accent: store.accent)
                                    } else if msg.isUser {
                                        let parsed = msg.parsedUserAttachments
                                        let imgs = msg.attachedImages
                                        VStack(alignment: .trailing, spacing: 4) {
                                            if msg.isSteered {
                                                HStack(spacing: 3) {
                                                    Image(systemName: "arrow.turn.down.right")
                                                        .font(.system(size: 9, weight: .semibold))
                                                    Text(isZh ? "已插话转向" : "Steered")
                                                        .font(.system(size: 10, weight: .medium))
                                                }
                                                .foregroundStyle(store.accent.color.opacity(0.82))
                                            }
                                            VStack(alignment: .trailing, spacing: 6) {
                                                if !imgs.isEmpty {
                                                    MessageImageStrip(
                                                        images: imgs,
                                                        serverURL: store.serverURL,
                                                        accent: store.accent,
                                                        compact: true
                                                    )
                                                }
                                                if !parsed.attachments.isEmpty {
                                                    HStack(spacing: 4) {
                                                        ForEach(parsed.attachments) { att in
                                                            Text("📎 \(att.name)")
                                                                .font(.system(size: 10.5, weight: .medium))
                                                                .foregroundStyle(ChromaticPalette.fgOnAccent.opacity(0.95))
                                                                .padding(.horizontal, 7)
                                                                .padding(.vertical, 2)
                                                                .background(Capsule().fill(Color.white.opacity(0.18)))
                                                        }
                                                    }
                                                }
                                                if !parsed.prompt.isEmpty {
                                                    Text(parsed.prompt)
                                                        .font(.system(size: 13))
                                                        .lineSpacing(3)
                                                        .foregroundStyle(ChromaticPalette.fgOnAccent)
                                                }
                                            }
                                            .padding(.horizontal, 13)
                                            .padding(.vertical, 8)
                                            .background(
                                                UnevenRoundedRectangle(
                                                    topLeadingRadius: 15,
                                                    bottomLeadingRadius: 15,
                                                    bottomTrailingRadius: 4,
                                                    topTrailingRadius: 15,
                                                    style: .continuous
                                                )
                                                .fill(store.accent.color)
                                            )

                                            SideBubbleCopyButton(
                                                text: parsed.prompt.isEmpty ? msg.content : parsed.prompt,
                                                alignment: .trailing,
                                                accent: store.accent,
                                                isZh: isZh
                                            )
                                        }
                                        .frame(maxWidth: .infinity, alignment: .trailing)
                                        .contextMenu {
                                            Button {
                                                NativeClipboard.copy(parsed.prompt.isEmpty ? msg.content : parsed.prompt)
                                            } label: {
                                                Label(isZh ? "复制内容" : "Copy", systemImage: "doc.on.doc")
                                            }
                                        }
                                    } else if msg.isSystemError {
                                        VStack(alignment: .leading, spacing: 8) {
                                            if !msg.partialAssistantContent.isEmpty {
                                                RichMarkdownView(
                                                    content: msg.partialAssistantContent,
                                                    accent: store.accent,
                                                    isZh: isZh,
                                                    isStreaming: false,
                                                    compact: true,
                                                    telemetry: store.telemetry,
                                                    traceId: msg.traceId
                                                )
                                                .textSelection(.enabled)
                                                .frame(maxWidth: .infinity, alignment: .leading)
                                            }

                                            SystemErrorNoticeView(
                                                code: msg.systemErrorCode,
                                                detail: msg.systemErrorDetail,
                                                providerModel: msg.errorProviderModel,
                                                timestamp: msg.displayTime,
                                                isZh: isZh,
                                                compact: true,
                                                telemetry: store.telemetry,
                                                traceId: msg.traceId,
                                                onOpenSettings: {
                                                    onClose()
                                                    store.openHub(section: .settings)
                                                }
                                            )
                                        }
                                    } else {
                                        let traceInfo = store.effectiveTraceSteps(for: msg)
                                        let reasoningInfo = store.effectiveReasoningSummary(for: msg)
                                        let msgApprovals = store.inlineApprovals(for: msg)
                                        VStack(alignment: .leading, spacing: 8) {
                                            if !traceInfo.steps.isEmpty {
                                                FamilyTraceCard(
                                                    steps: traceInfo.steps,
                                                    accent: store.accent,
                                                    traceId: msg.traceId,
                                                    isLive: traceInfo.isLive
                                                )
                                            }
                                            if !reasoningInfo.text.isEmpty {
                                                ThinkingSummaryPill(
                                                    text: reasoningInfo.text,
                                                    isStreaming: reasoningInfo.isLive,
                                                    accent: store.accent,
                                                    isZh: isZh,
                                                    compact: true
                                                )
                                            }
                                            if !msg.content.isEmpty {
                                                RichMarkdownView(
                                                    content: msg.content,
                                                    accent: store.accent,
                                                    isZh: isZh,
                                                    isStreaming: msg.status == "streaming",
                                                    compact: true,
                                                    telemetry: store.telemetry,
                                                    traceId: msg.traceId
                                                )
                                                .textSelection(.enabled)
                                                .frame(maxWidth: .infinity, alignment: .leading)
                                            } else if msg.status == "streaming" && traceInfo.steps.isEmpty && reasoningInfo.text.isEmpty {
                                                HStack(spacing: 5) {
                                                    Circle().fill(store.accent.color.opacity(0.65)).frame(width: 5, height: 5)
                                                    Text(isZh ? "思考中…" : "Thinking…")
                                                        .font(.system(size: 11.5))
                                                        .foregroundStyle(ChromaticPalette.fgMuted)
                                                }
                                            }
                                            ForEach(msgApprovals) { app in
                                                InlineApprovalCard(
                                                    approval: app,
                                                    layer: store.approvalLayer(for: app.id),
                                                    accent: store.accent,
                                                    isZh: isZh,
                                                    isBusy: store.busyApprovalIds.contains(app.id),
                                                    onSelectLayer: { store.setApprovalLayer($0, for: app.id, surface: "side_chat") },
                                                    onApprove: { Task { await store.resolveApproval(app, approve: true, continueInChat: false, surface: "side_chat") } },
                                                    onApproveAndContinue: app.supportsContinueInChat ? {
                                                        Task { await store.resolveApproval(app, approve: true, continueInChat: true, surface: "side_chat") }
                                                    } : nil,
                                                    onReject: { Task { await store.resolveApproval(app, approve: false, continueInChat: false, surface: "side_chat") } }
                                                )
                                            }
                                            if msg.status != "streaming" && !msg.content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                                SideBubbleCopyButton(
                                                    text: msg.content,
                                                    alignment: .leading,
                                                    accent: store.accent,
                                                    isZh: isZh
                                                )
                                            }
                                        }
                                        .contextMenu {
                                            if !msg.content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                                Button {
                                                    NativeClipboard.copy(msg.content)
                                                } label: {
                                                    Label(isZh ? "复制内容" : "Copy", systemImage: "doc.on.doc")
                                                }
                                            }
                                        }
                                    }
                                }
                            }

                            Color.clear.frame(height: 8).id("side-bottom-anchor")
                        }
                        .padding(16)
                        .frame(maxWidth: .infinity, minHeight: viewport.size.height, alignment: .topLeading)
                    }
                    .defaultScrollAnchor(.bottom)
                    .onAppear {
                        var tx = Transaction()
                        tx.disablesAnimations = true
                        withTransaction(tx) {
                            proxy.scrollTo("side-bottom-anchor", anchor: .bottom)
                        }
                    }
                    .onChange(of: store.activeSideMessages.last?.id) { _, _ in
                        DispatchQueue.main.async {
                            proxy.scrollTo("side-bottom-anchor", anchor: .bottom)
                        }
                    }
                    .onChange(of: store.activeSideMessages.last?.content.count) { _, _ in
                        if store.activeSideMessages.last?.status == "streaming" {
                            proxy.scrollTo("side-bottom-anchor", anchor: .bottom)
                        }
                    }
                    .onChange(of: store.liveActivitiesByMessage) { _, _ in
                        if store.isSendingSide {
                            proxy.scrollTo("side-bottom-anchor", anchor: .bottom)
                        }
                    }
                    .onChange(of: store.liveReasoningByMessage) { _, _ in
                        if store.isSendingSide {
                            proxy.scrollTo("side-bottom-anchor", anchor: .bottom)
                        }
                    }
                }
                .id(store.activeSideChat?.sessionId ?? "side-none")
            }

            // Pending images & attached file chips for side chat
            if !store.pendingSideImages.isEmpty || !store.pendingSideAttachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(store.pendingSideImages) { img in
                            PendingImageChip(
                                image: img,
                                serverURL: store.serverURL,
                                accent: store.accent
                            ) {
                                store.removePendingImage(img.workspacePath, forSideChat: true)
                            }
                        }

                        ForEach(store.pendingSideAttachments) { att in
                            HStack(spacing: 5) {
                                Image(systemName: "paperclip")
                                    .font(.system(size: 10))
                                    .foregroundStyle(store.accent.color)
                                Text(att.basename)
                                    .font(.system(size: 11, weight: .medium))
                                    .foregroundStyle(ChromaticPalette.fgPrimary)
                                    .lineLimit(1)
                                Button {
                                    store.removePendingAttachment(att.workspacePath, forSideChat: true)
                                } label: {
                                    Image(systemName: "xmark")
                                        .font(.system(size: 9, weight: .semibold))
                                        .foregroundStyle(ChromaticPalette.fgMuted)
                                }
                                .buttonStyle(.plain)
                            }
                            .padding(.horizontal, 9)
                            .frame(height: 24)
                            .porcelainSurface(.tactile, radius: 999, accent: store.accent)
                        }
                    }
                }
                .padding(.horizontal, 14)
                .padding(.bottom, 4)
            }

            // Bottom Composer
            HStack(spacing: 6) {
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
                        Task { _ = await store.pasteClipboardImage(forSideChat: true) }
                    } label: {
                        Label(isZh ? "粘贴剪贴板图片" : "Paste Clipboard Image", systemImage: "photo")
                    }
                    #endif
                } label: {
                    let hasPending = !store.pendingSideAttachments.isEmpty || !store.pendingSideImages.isEmpty
                    Image(systemName: "plus")
                        .font(.system(size: 13.5, weight: .medium))
                        .foregroundStyle(hasPending ? store.accent.color : ChromaticPalette.fgMuted)
                        .frame(width: 26, height: 30)
                        .contentShape(Circle())
                }
                .menuStyle(.button)
                .buttonStyle(.plain)
                .menuIndicator(.hidden)

                TextField(
                    store.isSendingSide
                        ? (isZh ? "回复中，输入可直接插话…" : "Replying — type to steer…")
                        : (isZh ? "在旁聊中继续深挖…" : "Explore in this side chat…"),
                    text: $draftText,
                    axis: .vertical
                )
                .lineLimit(1...5)
                .textFieldStyle(.plain)
                .font(.system(size: 12.5))
                .foregroundStyle(ChromaticPalette.fgPrimary)
                .focused($composerFocused)
                .padding(.vertical, 5)
                .onSubmit { sendSide() }

                let canSendSide = (!draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !store.pendingSideAttachments.isEmpty || !store.pendingSideImages.isEmpty) && store.activeSideChat != nil
                if store.isSendingSide {
                    if canSendSide {
                        Button {
                            sendSide()
                        } label: {
                            Image(systemName: "arrow.turn.down.right")
                                .font(.system(size: 10.5, weight: .bold))
                                .foregroundStyle(ChromaticPalette.fgOnAccent)
                                .frame(width: 28, height: 28)
                                .background(Circle().fill(store.accent.color))
                        }
                        .buttonStyle(.plain)
                    }
                    Button {
                        Task { await store.abortSideStream() }
                    } label: {
                        Image(systemName: "stop.fill")
                            .font(.system(size: 9, weight: .bold))
                            .foregroundStyle(canSendSide ? ChromaticPalette.fgSecondary : ChromaticPalette.fgOnAccent)
                            .frame(width: 28, height: 28)
                            .background(Circle().fill(canSendSide ? ChromaticPalette.bgWell : store.accent.color))
                    }
                    .buttonStyle(.plain)
                } else {
                    Button {
                        sendSide()
                    } label: {
                        Image(systemName: "arrow.up")
                            .font(.system(size: 11.5, weight: .bold))
                            .foregroundStyle(ChromaticPalette.fgOnAccent)
                            .frame(width: 30, height: 30)
                            .background(Circle().fill(store.accent.color.opacity(canSendSide ? 1.0 : 0.55)))
                    }
                    .buttonStyle(.plain)
                    .disabled(!canSendSide)
                }
            }
            .padding(.leading, 8)
            .padding(.trailing, 5)
            .padding(.vertical, 4)
            .frame(minHeight: 40)
            .porcelainSurface(.tactile, radius: 20, accent: store.accent)
            .overlay(
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .strokeBorder(composerFocused ? store.accent.color.opacity(0.32) : .clear, lineWidth: 1.25)
            )
            .padding(.horizontal, 14)
            .padding(.bottom, 14)
            .padding(.top, 4)
        }
        .background(ChromaticPalette.bgPorcelain)
        .overlay(alignment: .leading) {
            Rectangle().fill(ChromaticPalette.hairline).frame(width: 1)
        }
        .fileImporter(
            isPresented: $isFileImporterPresented,
            allowedContentTypes: [.image, .plainText, .sourceCode, .json, .xml, .html, .data],
            allowsMultipleSelection: false
        ) { result in
            if case .success(let urls) = result, let url = urls.first {
                Task { await store.importFileURL(url, forSideChat: true) }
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
                    await store.importImageData(data, filename: "side-photo-\(Int(Date().timeIntervalSince1970)).jpg", forSideChat: true, source: "photos_picker")
                }
            }
        }
        #endif
    }

    private func sendSide() {
        let content = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !content.isEmpty || !store.pendingSideAttachments.isEmpty || !store.pendingSideImages.isEmpty else { return }
        draftText = ""
        ChromaticHaptics.light()
        Task { await store.sendSideMessage(content) }
    }
}

private struct SideBubbleCopyButton: View {
    let text: String
    let alignment: HorizontalAlignment
    let accent: ChromaticAccent
    let isZh: Bool

    @State private var didCopy = false
    @State private var isHovered = false
    @State private var resetTask: Task<Void, Never>? = nil

    var body: some View {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            HStack {
                if alignment == .trailing { Spacer() }
                Button {
                    ChromaticHaptics.light()
                    NativeClipboard.copy(trimmed)
                    resetTask?.cancel()
                    withAnimation(.easeOut(duration: 0.16)) { didCopy = true }
                    resetTask = Task {
                        try? await Task.sleep(nanoseconds: 1_500_000_000)
                        guard !Task.isCancelled else { return }
                        await MainActor.run {
                            withAnimation(.easeOut(duration: 0.2)) { didCopy = false }
                        }
                    }
                } label: {
                    Image(systemName: didCopy ? "checkmark" : "doc.on.doc")
                        .font(.system(size: 10.5, weight: didCopy ? .semibold : .regular))
                        .foregroundStyle(didCopy ? accent.color : ChromaticPalette.fgMuted)
                        .frame(width: 22, height: 20)
                        .background(
                            Circle().fill(
                                didCopy ? accent.soft : ChromaticPalette.bgWell.opacity(isHovered ? 0.85 : 0)
                            )
                        )
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .help(didCopy ? (isZh ? "已复制" : "Copied") : (isZh ? "复制" : "Copy"))
                .onHover { isHovered = $0 }
                if alignment == .leading { Spacer() }
            }
        }
    }
}

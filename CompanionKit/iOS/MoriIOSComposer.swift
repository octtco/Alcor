#if os(iOS)
import SwiftUI
import UIKit

// MARK: - Direct Side-Chat Creation Helper (Zero Topic Modal)

@MainActor
enum MoriIOSSideChatHelper {
    static func derivedTopic(from anchorQuote: String?, zh: Bool) -> String {
        if let quote = anchorQuote?.trimmingCharacters(in: .whitespacesAndNewlines), !quote.isEmpty {
            let firstLine = quote.components(separatedBy: .newlines)
                .map { $0.trimmingCharacters(in: CharacterSet(charactersIn: " #*-•>「」\"'")) }
                .first { !$0.isEmpty } ?? ""
            if !firstLine.isEmpty {
                return firstLine.count <= 18 ? firstLine : String(firstLine.prefix(18)) + "…"
            }
        }
        // Leave blank so the backend starts with the canonical placeholder ("新旁聊")
        // and automatically summarizes a concise title after the first turn.
        return ""
    }

    static func startDirect(
        anchorMessageId: String? = nil,
        anchorQuote: String? = nil,
        initialDraft: String? = nil,
        in store: CompanionStore,
        router: MoriIOSRouter?
    ) {
        let zh = store.language == .zh
        let topic = derivedTopic(from: anchorQuote, zh: zh)
        if let router {
            router.startSideChat(
                topic: topic,
                anchorMessageId: anchorMessageId,
                initialDraft: initialDraft,
                in: store
            )
        } else {
            store.presentNewSideChat(anchorMessageId: anchorMessageId, anchorQuote: anchorQuote)
        }
    }
}

// MARK: - Shared Per-Conversation Model & Depth Helper

@MainActor
struct MoriIOSChatControlsHelper {
    let store: CompanionStore
    let sessionID: String

    var zh: Bool { store.language == .zh }
    var options: [String: String] { store.conversationOptions[sessionID] ?? [:] }
    var ready: Bool { store.status?.chatControls == true && store.connectionState.isConnected }

    var availableSlots: [String] {
        guard let base = store.modelSlots["companion"], base.channelDataScope == "full_trust" else { return ["companion"] }
        return ["companion"] + ["worker", "utility"].filter { key in
            guard let info = store.modelSlots[key] else { return false }
            return info.inherited == false && info.channelDataScope == "full_trust" && info.name == base.name && info.model != base.model
        }
    }

    var activeSlot: String {
        let raw = options["slot"] ?? "companion"
        return availableSlots.contains(raw) ? raw : "companion"
    }

    var capability: MoriReasoningCapability {
        store.reasoningCapability(forSlot: activeSlot)
    }

    var keys: [String] { capability.supported }

    func labels(compact: Bool = false) -> [String] {
        MoriEffortCatalog.labels(for: capability, zh: zh, compact: compact)
    }

    var labels: [String] { labels(compact: false) }

    var defaultEffort: String {
        let raw = store.modelSlots[activeSlot]?.reasoningEffort ?? store.companionReasoningEffort
        return MoriEffortCatalog.clampedEffort(raw, in: capability)
    }

    var activeEffort: String {
        let raw = options["effort"] ?? defaultEffort
        return MoriEffortCatalog.clampedEffort(raw, in: capability)
    }

    var activeEffortIndex: Int {
        MoriEffortCatalog.index(for: activeEffort, in: capability)
    }

    var activeEffortLabel: String {
        MoriEffortCatalog.label(for: activeEffort, in: capability, zh: zh, compact: false)
    }

    var hasEffortOverride: Bool {
        guard capability.isSupported, let custom = options["effort"] else { return false }
        return MoriEffortCatalog.clampedEffort(custom, in: capability) != defaultEffort
    }

    var hasAnyOverride: Bool { !options.isEmpty }

    var activeModelName: String {
        if activeSlot != "companion", let model = options["model"], !model.isEmpty { return model }
        return store.modelSlots[activeSlot]?.model ?? store.primaryModelName
    }

    var supportsDepth: Bool {
        capability.isSupported
    }

    func selectSlot(_ key: String) {
        let info = store.modelSlots[key]
        let targetCap = store.reasoningCapability(forSlot: key)
        let targetDefault = MoriEffortCatalog.clampedEffort(
            info?.reasoningEffort ?? store.companionReasoningEffort,
            in: targetCap
        )
        var next = options
        next["slot"] = key == "companion" ? nil : key
        next["model"] = key == "companion" ? nil : info?.model
        next["provider"] = key == "companion" ? nil : info?.name
        if let existingEffort = next["effort"] {
            if !targetCap.isSupported {
                next["effort"] = nil
            } else {
                let clamped = MoriEffortCatalog.clampedEffort(existingEffort, in: targetCap)
                next["effort"] = clamped == targetDefault ? nil : clamped
            }
        }
        // Never clears quote or draft when switching model
        store.conversationOptions[sessionID] = next.isEmpty ? nil : next
    }

    func selectEffort(index: Int) {
        guard capability.isSupported, keys.indices.contains(index) else { return }
        let chosen = MoriEffortCatalog.key(for: index, in: capability)
        var next = options
        next["effort"] = chosen == defaultEffort ? nil : chosen
        store.conversationOptions[sessionID] = next.isEmpty ? nil : next
    }

    func resetAllToDefault() {
        store.conversationOptions[sessionID] = nil
    }
}

// MARK: - Composer Bottom Sheet Coordinator (Main Chat & Side Chat Unified)

struct MoriIOSAttachMenuContext: Identifiable {
    let id = UUID()
    let isSideChat: Bool
    let onWorkspaceFiles: () -> Void
    let onLocalFile: () -> Void
    let onPhotoLibrary: () -> Void
    let onNewSideChat: (() -> Void)?
}

@MainActor
final class MoriIOSComposerSheetHub: ObservableObject {
    @Published var attachMenu: MoriIOSAttachMenuContext? = nil
    @Published var activeSessionID: String? = nil
    @Published var attachFileQuoteHandler: ((String) -> Void)? = nil

    func presentAttachMenu(
        isSideChat: Bool,
        onWorkspaceFiles: @escaping () -> Void,
        onLocalFile: @escaping () -> Void,
        onPhotoLibrary: @escaping () -> Void,
        onNewSideChat: (() -> Void)?
    ) {
        NativeKeyboard.dismiss()
        attachMenu = MoriIOSAttachMenuContext(
            isSideChat: isSideChat,
            onWorkspaceFiles: onWorkspaceFiles,
            onLocalFile: onLocalFile,
            onPhotoLibrary: onPhotoLibrary,
            onNewSideChat: onNewSideChat
        )
    }

    func dismissAttachMenu() {
        attachMenu = nil
    }
}

// MARK: - Sleek Mori iPhone 05 `+` Action Sheet Content

struct MoriIOSComposerActionSheetContent: View {
    let context: MoriIOSAttachMenuContext
    let isCreatingSideChat: Bool
    let zh: Bool
    let onDismiss: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            actionRow(
                symbol: "doc.text",
                title: zh ? "引用工作区文件" : "Workspace Files",
                subtitle: zh ? "从工作区选择文档带入对话" : "Reference a document from workspace"
            ) {
                onDismiss()
                context.onWorkspaceFiles()
            }

            actionRow(
                symbol: "paperclip",
                title: zh ? "附带本地文件" : "Attach File",
                subtitle: zh ? "选取文本、代码或图片文件" : "Pick a text, code, or image file"
            ) {
                onDismiss()
                context.onLocalFile()
            }

            actionRow(
                symbol: "photo",
                title: zh ? "从相册选取图片" : "Photo Library",
                subtitle: zh ? "添加照片一起发送给 Alcor" : "Send photos from your library"
            ) {
                onDismiss()
                context.onPhotoLibrary()
            }

            if !context.isSideChat, let onNewSideChat = context.onNewSideChat {
                actionRow(
                    symbol: "arrow.triangle.branch",
                    title: zh ? "开启新旁聊" : "New Side Chat",
                    subtitle: zh ? "独立分支讨论，不打断主对话" : "Explore a tangent without interrupting chat",
                    disabled: isCreatingSideChat
                ) {
                    onDismiss()
                    onNewSideChat()
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 12)
    }

    private func actionRow(
        symbol: String,
        title: String,
        subtitle: String,
        disabled: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        Button {
            ChromaticHaptics.soft()
            action()
        } label: {
            HStack(spacing: 13) {
                Image(systemName: symbol)
                    .font(.system(size: 17, weight: .light))
                    .foregroundStyle(MoriStyle.secondary)
                    .frame(width: 22)

                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(.system(size: 15, weight: .regular))
                        .foregroundStyle(MoriStyle.ink)
                        .lineLimit(1)
                    Text(subtitle)
                        .font(.system(size: 12))
                        .foregroundStyle(MoriStyle.quiet)
                        .lineLimit(1)
                }

                Spacer(minLength: 0)
            }
            .padding(.horizontal, 10)
            .frame(minHeight: 50)
            .contentShape(Rectangle())
        }
        .buttonStyle(MoriRowStyle())
        .disabled(disabled)
        .opacity(disabled ? 0.45 : 1)
    }
}

// MARK: - iPhone 05 Adaptive Single-Row / Expanded Two-Row Composer (Main & Side Chat)

struct MoriIOSComposer: View {
    @ObservedObject var store: CompanionStore
    var router: MoriIOSRouter?
    let sessionID: String
    var isSideChat: Bool = false
    let isSending: Bool
    let hasPendingAttachments: Bool
    @Binding var draftText: String
    @Binding var quotedText: String?
    @Binding var isFocused: Bool
    let isDropTargeted: Bool
    let onSubmit: () -> Void
    let onQueueFollowUp: () -> Void
    let onAbort: () -> Void
    let onOpenAttachSheet: () -> Void
    let onOpenModelPicker: () -> Void
    let onOpenDepthPicker: () -> Void

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @AppStorage("mori.reduceMotion") private var appReduce = false
    @AppStorage("mori.sendMode") private var sendMode = "enterSend"

    @State private var composerWidth: CGFloat = 364
    @State private var measuredTextHeight: CGFloat = 24
    @State private var spyHopping = false
    @State private var spyHopTask: Task<Void, Never>?
    @State private var wasExpandedForSheet = false

    private var still: Bool { sysReduce || appReduce }
    private var zh: Bool { store.language == .zh }
    private var controls: MoriIOSChatControlsHelper { MoriIOSChatControlsHelper(store: store, sessionID: sessionID) }

    private var hasQuote: Bool {
        guard let q = quotedText?.trimmingCharacters(in: .whitespacesAndNewlines) else { return false }
        return !q.isEmpty
    }

    private var hasDraftContent: Bool {
        !draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var canSubmit: Bool {
        hasDraftContent || hasPendingAttachments
    }

    @MainActor private static let singleLineFontAttributes: [NSAttributedString.Key: Any] = [
        .font: UIFont.systemFont(ofSize: 16),
    ]

    private var singleLineOverflow: Bool {
        guard !draftText.isEmpty else { return false }
        if draftText.contains("\n") { return true }
        let trailingReserve: CGFloat = controls.supportsDepth ? 94 : 52
        let availableWidth = max(80, composerWidth - 49 - trailingReserve - 6)
        if draftText.count <= 8 && availableWidth >= 140 { return false }
        let width = (draftText as NSString).size(withAttributes: Self.singleLineFontAttributes).width
        return width > availableWidth
    }

    private var isPickerSheetOpen: Bool {
        guard let sheet = router?.activeSheet else { return false }
        return sheet == .modelPicker || sheet == .depthPicker
    }

    private var isExpanded: Bool {
        isFocused
            || isDropTargeted
            || hasQuote
            || hasPendingAttachments
            || singleLineOverflow
            || (wasExpandedForSheet && isPickerSheetOpen)
    }

    private var placeholderText: String {
        if isSending {
            return zh ? "继续补充…" : "Add a thought…"
        }
        if isSideChat {
            return zh ? "继续旁聊…" : "Continue side chat…"
        }
        return zh ? "和 Alcor 说点什么…" : "Message Alcor…"
    }

    private var sendModeIsEnterSend: Bool {
        sendMode != "enterNewline" && sendMode != "newline" && sendMode != "1"
    }

    var body: some View {
        let expanded = isExpanded
        let radius: CGFloat = expanded ? MoriStyle.composerRadius : (MoriStyle.composerRadius + 6)
        let editorHeight: CGFloat = expanded ? min(96, max(24, measuredTextHeight)) : 24
        let trailingIdleInset: CGFloat = controls.supportsDepth ? 94 : 52
        let cardShape = RoundedRectangle(cornerRadius: radius, style: .continuous)

        ZStack(alignment: .topLeading) {
            // Peeking tiny MoriMark spy behind composer card top rim (unobstructed by any fade veil)
            spyView(expanded: expanded)
                .zIndex(0)

            // Main composer card
            ZStack(alignment: .bottom) {
                VStack(alignment: .leading, spacing: 0) {
                    if expanded, let quote = quotedText?.trimmingCharacters(in: .whitespacesAndNewlines), !quote.isEmpty {
                        quoteBar(quote)
                    }

                    ZStack(alignment: .topLeading) {
                        if draftText.isEmpty {
                            Text(placeholderText)
                                .font(.system(size: composerWidth < 337 && !expanded ? 15 : 16))
                                .foregroundStyle(MoriStyle.quiet)
                                .lineLimit(1)
                                .frame(height: 24, alignment: .leading)
                                .allowsHitTesting(false)
                        }
                        MoriIOSComposerTextView(
                            text: $draftText,
                            isFocused: $isFocused,
                            measuredHeight: $measuredTextHeight,
                            accentColor: UIColor(store.accent.color),
                            fontSize: composerWidth < 337 && !expanded ? 15 : 16,
                            isExpanded: expanded,
                            enterSends: sendModeIsEnterSend,
                            canQueueFollowUp: isSending && canSubmit,
                            reduceMotion: still,
                            onSubmit: {
                                if !isSending || canSubmit {
                                    onSubmit()
                                }
                            },
                            onQueueFollowUp: onQueueFollowUp
                        )
                        .frame(height: editorHeight)
                    }
                }
                .padding(.top, expanded ? 13 : 14)
                .padding(.leading, expanded ? 17 : 49)
                .padding(.trailing, expanded ? 17 : trailingIdleInset)
                .padding(.bottom, expanded ? 52 : 14)
                .frame(maxWidth: .infinity, minHeight: expanded ? 89 : 52, alignment: .topLeading)

                // Persistent tool row locked inside card bounds (never detaches upward during keyboard rise)
                toolBar(expanded: expanded)
                    .padding(.leading, 4)
                    .padding(.trailing, 8)
                    .padding(.bottom, 4)
            }
            .clipShape(cardShape)
            .background(
                cardShape
                    .fill(expanded ? MoriStyle.canvas : MoriStyle.composer)
                    .overlay(
                        cardShape
                            .strokeBorder(
                                isDropTargeted
                                    ? store.accent.color.opacity(0.6)
                                    : (expanded ? MoriStyle.line : Color.clear),
                                lineWidth: isDropTargeted ? 1.5 : 0.6
                            )
                    )
                    .shadow(
                        color: expanded
                            ? Color.black.opacity(colorScheme == .dark ? 0.30 : 0.07)
                            : .clear,
                        radius: expanded ? 10 : 0,
                        x: 0,
                        y: expanded ? 3 : 0
                    )
            )
            .geometryGroup()
            .zIndex(1)
        }
        .background(
            GeometryReader { geo in
                Color.clear
                    .onAppear { composerWidth = geo.size.width }
                    .onChange(of: geo.size.width) { _, w in composerWidth = w }
            }
        )
        // Critically-damped keyboard-matched spring keeps card height & toolbar locked to keyboard motion.
        .animation(still ? nil : .snappy(duration: 0.25, extraBounce: 0), value: expanded)
        .animation(still ? nil : .easeOut(duration: 0.18), value: hasDraftContent)
        .onChange(of: draftText) { oldValue, newValue in
            guard !still, newValue.count > oldValue.count else { return }
            if let last = newValue.last, last == "?" || last == "？" || last == "!" || last == "！" {
                triggerSpyHop()
            }
        }
        .onChange(of: quotedText) { _, next in
            if next != nil {
                isFocused = true
            }
        }
        .onChange(of: isPickerSheetOpen) { _, open in
            if !open { wasExpandedForSheet = false }
        }
        .onDisappear {
            spyHopTask?.cancel()
        }
    }

    // MARK: - Peeking MoriMark Spy (Clean, Unobstructed Contrast Above Composer Rim)

    private func spyView(expanded: Bool) -> some View {
        let visible = expanded || hasDraftContent
        let tilt: Double = still ? 0 : (spyHopping ? 15 : Double(draftText.count % 21 - 12))
        let yOffset: CGFloat = {
            if !visible { return 28 }
            if spyHopping && !still { return 1 } // hops -6pt up from resting 7pt without top clipping
            return 7
        }()
        return HStack {
            Spacer(minLength: 0)
            ZStack(alignment: .bottom) {
                MoriMark(mood: .idle, accent: MoriStyle.ink)
                    .frame(width: 23, height: 23)
                    .rotationEffect(.degrees(tilt))
                    .offset(y: yOffset)
                    .animation(
                        still ? nil : (spyHopping
                            ? .spring(response: 0.21, dampingFraction: 0.58)
                            : .spring(response: 0.36, dampingFraction: 0.72)),
                        value: visible
                    )
                    .animation(still ? nil : .easeOut(duration: 0.20), value: tilt)
                    .animation(still ? nil : .easeInOut(duration: 0.21), value: spyHopping)
            }
            .frame(width: 40, height: 32, alignment: .bottom)
            .clipped()
            .padding(.trailing, max(24, composerWidth * 0.31 - 20))
        }
        .offset(y: -32)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private func triggerSpyHop() {
        spyHopTask?.cancel()
        spyHopping = true
        spyHopTask = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(210))
            guard !Task.isCancelled else { return }
            spyHopping = false
        }
    }

    // MARK: - Quote Bar

    private func quoteBar(_ quote: String) -> some View {
        HStack(spacing: 7) {
            Image(systemName: "quote.opening")
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(store.accent.textColor)
            Text(quote)
                .font(.system(size: 12.5))
                .foregroundStyle(store.accent.textColor)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button {
                ChromaticHaptics.soft()
                quotedText = nil
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(MoriStyle.quiet)
                    .frame(width: 32, height: 32)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(zh ? "取消引用" : "Remove quote")
        }
        .padding(.top, 1)
        .padding(.bottom, 9)
    }

    // MARK: - Tool Bar

    private func toolBar(expanded: Bool) -> some View {
        HStack(spacing: composerWidth < 337 ? 0 : 3) {
            attachSheetButton

            Spacer(minLength: 4)

            if expanded {
                Button {
                    ChromaticHaptics.soft()
                    wasExpandedForSheet = true
                    onOpenModelPicker()
                } label: {
                    HStack(spacing: 4) {
                        Text(controls.activeModelName)
                            .font(.system(size: 12.5, weight: .regular))
                            .lineLimit(1)
                            .truncationMode(.middle)
                        Image(systemName: "chevron.down")
                            .font(.system(size: 10, weight: .medium))
                    }
                    .foregroundStyle(controls.activeSlot != "companion" ? store.accent.textColor : MoriStyle.secondary)
                    .padding(.horizontal, 6)
                    .frame(minHeight: 44)
                    .frame(maxWidth: max(96, composerWidth * 0.42), alignment: .trailing)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .geometryGroup()
                .accessibilityLabel((zh ? "选择模型 · " : "Model · ") + controls.activeModelName)
                .transition(.opacity)
            }

            if controls.supportsDepth {
                Button {
                    ChromaticHaptics.soft()
                    wasExpandedForSheet = expanded
                    onOpenDepthPicker()
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "waveform")
                            .font(.system(size: 15.5, weight: .medium))
                        if expanded {
                            Text(controls.activeEffortLabel)
                                .font(.system(size: 12.5, weight: .regular))
                                .fixedSize()
                                .transition(.opacity)
                        }
                    }
                    .foregroundStyle(controls.hasEffortOverride ? store.accent.textColor : MoriStyle.secondary)
                    .padding(.horizontal, 6)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .geometryGroup()
                .accessibilityLabel((zh ? "思考深度 · " : "Thinking depth · ") + controls.activeEffortLabel)
            }

            sendControls
        }
        .frame(height: 44)
        .geometryGroup()
    }

    private var attachSheetButton: some View {
        Button {
            ChromaticHaptics.soft()
            onOpenAttachSheet()
        } label: {
            Image(systemName: "plus")
                .font(.system(size: 19, weight: .regular))
                .foregroundStyle(hasPendingAttachments ? store.accent.textColor : MoriStyle.secondary)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(zh ? "添加文件或操作" : "Attach or actions")
    }

    @ViewBuilder
    private var sendControls: some View {
        if isSending {
            if canSubmit {
                Button {
                    ChromaticHaptics.light()
                    onQueueFollowUp()
                } label: {
                    Image(systemName: "text.append")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(MoriStyle.secondary)
                        .frame(width: 34, height: 34)
                        .background(MoriStyle.mixed(0.08), in: Circle())
                        .frame(width: 40, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(zh ? "排队接力" : "Queue follow-up")

                Button {
                    ChromaticHaptics.light()
                    onSubmit()
                } label: {
                    Image(systemName: "arrow.turn.down.right")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(MoriStyle.canvas)
                        .frame(width: 35, height: 35)
                        .background(store.accent.color, in: Circle())
                        .frame(width: 40, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(zh ? "立即插话转向" : "Steer mid-turn")
            }

            Button {
                ChromaticHaptics.light()
                onAbort()
            } label: {
                Image(systemName: "stop.fill")
                    .font(.system(size: 12, weight: .bold))
                    .foregroundStyle(canSubmit ? MoriStyle.secondary : MoriStyle.canvas)
                    .frame(width: 35, height: 35)
                    .background(canSubmit ? MoriStyle.mixed(0.08) : MoriStyle.ink, in: Circle())
                    .frame(width: 42, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(zh ? "停止生成" : "Stop generation")
        } else {
            Button {
                ChromaticHaptics.light()
                onSubmit()
            } label: {
                Image(systemName: "arrow.up")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(canSubmit ? MoriStyle.canvas : MoriStyle.quiet)
                    .frame(width: 35, height: 35)
                    .background(canSubmit ? store.accent.color : MoriStyle.mixed(0.08), in: Circle())
                    .frame(width: 42, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!canSubmit)
            .accessibilityLabel(zh ? "发送消息" : "Send message")
        }
    }
}

// MARK: - CJK IME-Safe Growing UITextView

private struct MoriIOSComposerTextView: UIViewRepresentable {
    @Binding var text: String
    @Binding var isFocused: Bool
    @Binding var measuredHeight: CGFloat
    let accentColor: UIColor
    let fontSize: CGFloat
    let isExpanded: Bool
    let enterSends: Bool
    let canQueueFollowUp: Bool
    let reduceMotion: Bool
    let onSubmit: () -> Void
    let onQueueFollowUp: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> MoriGrowingUITextView {
        let tv = MoriGrowingUITextView()
        tv.delegate = context.coordinator
        tv.backgroundColor = .clear
        tv.textContainerInset = .zero
        tv.textContainer.lineFragmentPadding = 0
        tv.isScrollEnabled = false
        tv.showsVerticalScrollIndicator = false
        tv.showsHorizontalScrollIndicator = false
        tv.keyboardDismissMode = .interactive
        tv.returnKeyType = enterSends ? .send : .default
        tv.enablesReturnKeyAutomatically = false
        tv.font = .systemFont(ofSize: fontSize)
        tv.textColor = Self.inkUIColor
        tv.tintColor = accentColor
        tv.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        tv.setContentHuggingPriority(.defaultLow, for: .horizontal)
        tv.onHardwareSubmit = { context.coordinator.handleHardwareSubmit() }
        tv.onHardwareQueue = { context.coordinator.handleHardwareQueue() }
        tv.onHardwareEscape = { tv.resignFirstResponder() }
        tv.typingAttributes = Self.textAttributes(fontSize: fontSize)
        tv.text = text
        context.coordinator.textView = tv
        context.coordinator.lastAppliedFontSize = fontSize
        context.coordinator.lastAppliedAccent = accentColor
        context.coordinator.lastSyncedFocus = isFocused
        return tv
    }

    func updateUIView(_ tv: MoriGrowingUITextView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        coordinator.textView = tv
        if coordinator.lastAppliedAccent != accentColor {
            tv.tintColor = accentColor
            coordinator.lastAppliedAccent = accentColor
        }
        let desiredReturn: UIReturnKeyType = enterSends ? .send : .default
        if tv.returnKeyType != desiredReturn {
            tv.returnKeyType = desiredReturn
            if tv.isFirstResponder { tv.reloadInputViews() }
        }

        let fontSizeChanged = coordinator.lastAppliedFontSize != fontSize
        // Preserve active CJK IME markedTextRange — never overwrite text mid-composition!
        if tv.markedTextRange == nil && (tv.text != text || fontSizeChanged) {
            let selected = tv.selectedRange
            let attrs = Self.textAttributes(fontSize: fontSize)
            tv.attributedText = NSAttributedString(string: text, attributes: attrs)
            let maxLoc = (text as NSString).length
            tv.selectedRange = NSRange(location: min(selected.location, maxLoc), length: 0)
            tv.typingAttributes = attrs
            coordinator.lastAppliedFontSize = fontSize
        } else if fontSizeChanged {
            tv.typingAttributes = Self.textAttributes(fontSize: fontSize)
            coordinator.lastAppliedFontSize = fontSize
        }

        // Only drive UIKit first-responder transitions when `isFocused` changed programmatically
        // from SwiftUI (never fight UIKit's own interactive swipe-to-dismiss animation).
        if coordinator.lastSyncedFocus != isFocused {
            coordinator.lastSyncedFocus = isFocused
            if isFocused && !tv.isFirstResponder && tv.window != nil {
                DispatchQueue.main.async {
                    if self.isFocused && !tv.isFirstResponder && tv.window != nil {
                        tv.becomeFirstResponder()
                    }
                }
            } else if !isFocused && tv.isFirstResponder {
                DispatchQueue.main.async {
                    if !self.isFocused && tv.isFirstResponder {
                        tv.resignFirstResponder()
                    }
                }
            }
        }

        coordinator.recalculateHeight(for: tv)
    }

    @MainActor private static let inkUIColor: UIColor = UIColor(MoriStyle.ink)
    @MainActor private static let sharedParagraphStyle: NSParagraphStyle = {
        let style = NSMutableParagraphStyle()
        style.minimumLineHeight = 24
        style.maximumLineHeight = 24
        return style
    }()
    @MainActor private static var cachedTextAttributes: [CGFloat: [NSAttributedString.Key: Any]] = [:]

    @MainActor
    private static func textAttributes(fontSize: CGFloat) -> [NSAttributedString.Key: Any] {
        if let cached = cachedTextAttributes[fontSize] {
            return cached
        }
        let attrs: [NSAttributedString.Key: Any] = [
            .font: UIFont.systemFont(ofSize: fontSize),
            .foregroundColor: inkUIColor,
            .paragraphStyle: sharedParagraphStyle,
        ]
        cachedTextAttributes[fontSize] = attrs
        return attrs
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: MoriIOSComposerTextView
        weak var textView: MoriGrowingUITextView?
        var lastAppliedFontSize: CGFloat = -1
        var lastAppliedAccent: UIColor?
        var lastSyncedFocus: Bool = false
        private var lastMeasuredText: String?
        private var lastMeasuredWidth: CGFloat = -1
        private var lastMeasuredFontSize: CGFloat = -1
        private var lastMeasuredExpanded: Bool?

        init(parent: MoriIOSComposerTextView) {
            self.parent = parent
            super.init()
            NotificationCenter.default.addObserver(
                self,
                selector: #selector(handleKeyboardWillHide(_:)),
                name: UIResponder.keyboardWillHideNotification,
                object: nil
            )
        }

        deinit {
            NotificationCenter.default.removeObserver(self)
        }

        @objc private func handleKeyboardWillHide(_ note: Notification) {
            // Only collapse synchronously when UIKit commits to a timed hide animation (duration > 0),
            // leaving 0-duration interactive finger-scrub frames completely undisturbed.
            guard let tv = textView, tv.isFirstResponder, parent.isFocused else { return }
            let duration = (note.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double) ?? 0
            guard duration > 0.01 else { return }
            lastSyncedFocus = false
            if parent.reduceMotion {
                parent.isFocused = false
            } else {
                withAnimation(.snappy(duration: min(0.28, max(0.16, duration)), extraBounce: 0)) {
                    parent.isFocused = false
                }
            }
        }

        func textViewDidBeginEditing(_ textView: UITextView) {
            lastSyncedFocus = true
            if !parent.isFocused {
                if parent.reduceMotion {
                    parent.isFocused = true
                } else {
                    withAnimation(.snappy(duration: 0.25, extraBounce: 0)) {
                        parent.isFocused = true
                    }
                }
            }
            recalculateHeight(for: textView)
        }

        func textViewDidEndEditing(_ textView: UITextView) {
            lastSyncedFocus = false
            if parent.isFocused {
                if parent.reduceMotion {
                    parent.isFocused = false
                } else {
                    withAnimation(.snappy(duration: 0.22, extraBounce: 0)) {
                        parent.isFocused = false
                    }
                }
            }
            recalculateHeight(for: textView)
        }

        func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            // Never intercept return while CJK IME is composing candidates
            if textView.markedTextRange != nil {
                return true
            }
            if text == "\n" && parent.enterSends {
                // Allow hardware Shift+Return to insert newline
                if let growing = textView as? MoriGrowingUITextView, growing.isShiftPressed {
                    return true
                }
                DispatchQueue.main.async { self.parent.onSubmit() }
                return false
            }
            return true
        }

        func textViewDidChange(_ textView: UITextView) {
            let current = textView.text ?? ""
            if parent.text != current {
                parent.text = current
            }
            recalculateHeight(for: textView)
        }

        func handleHardwareSubmit() {
            parent.onSubmit()
        }

        func handleHardwareQueue() {
            if parent.canQueueFollowUp {
                parent.onQueueFollowUp()
            }
        }

        func recalculateHeight(for textView: UITextView) {
            let width = textView.bounds.width
            guard width > 10 else { return }
            let currentText = textView.text ?? ""
            if lastMeasuredText == currentText
                && abs(lastMeasuredWidth - width) < 0.5
                && lastMeasuredFontSize == parent.fontSize
                && lastMeasuredExpanded == parent.isExpanded {
                return
            }
            lastMeasuredText = currentText
            lastMeasuredWidth = width
            lastMeasuredFontSize = parent.fontSize
            lastMeasuredExpanded = parent.isExpanded
            let fitting = textView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
            let clamped = min(96, max(24, ceil(fitting)))
            let shouldScroll = parent.isExpanded && fitting > 97
            if textView.isScrollEnabled != shouldScroll {
                textView.isScrollEnabled = shouldScroll
            }
            if abs(parent.measuredHeight - clamped) > 0.5 {
                DispatchQueue.main.async {
                    self.parent.measuredHeight = clamped
                }
            }
        }
    }
}

private final class MoriGrowingUITextView: UITextView {
    var onHardwareSubmit: (() -> Void)?
    var onHardwareQueue: (() -> Void)?
    var onHardwareEscape: (() -> Void)?
    private(set) var isShiftPressed = false

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if presses.contains(where: { $0.key?.modifierFlags.contains(.shift) == true }) {
            isShiftPressed = true
        }
        super.pressesBegan(presses, with: event)
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        isShiftPressed = false
        super.pressesEnded(presses, with: event)
    }

    override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        isShiftPressed = false
        super.pressesCancelled(presses, with: event)
    }

    override var keyCommands: [UIKeyCommand]? {
        var commands = super.keyCommands ?? []
        let cmdReturn = UIKeyCommand(input: "\r", modifierFlags: .command, action: #selector(triggerCmdReturn))
        cmdReturn.wantsPriorityOverSystemBehavior = true
        let optReturn = UIKeyCommand(input: "\r", modifierFlags: .alternate, action: #selector(triggerOptReturn))
        optReturn.wantsPriorityOverSystemBehavior = true
        let esc = UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(triggerEscape))
        commands.append(contentsOf: [cmdReturn, optReturn, esc])
        return commands
    }

    @objc private func triggerCmdReturn() {
        guard markedTextRange == nil else { return }
        onHardwareSubmit?()
    }

    @objc private func triggerOptReturn() {
        guard markedTextRange == nil else { return }
        onHardwareQueue?()
    }

    @objc private func triggerEscape() {
        onHardwareEscape?()
    }
}
#endif

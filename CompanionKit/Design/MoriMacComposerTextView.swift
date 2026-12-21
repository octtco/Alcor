#if os(macOS)
import AppKit
import SwiftUI

/// Native macOS multi-line composer backed by `NSTextView` inside `NSScrollView`.
/// Fixes SwiftUI `TextField(..., axis: .vertical)` limitations:
/// - Direct `Cmd+V` image & file URL paste support
/// - Smooth auto-expanding height up to `maxHeight` with internal scroll
/// - Reliable `hasMarkedText()` CJK IME guard directly on the text view
/// - Configurable Enter vs `⌘+Enter` send mode, `Shift+Enter` newline, `Option+Enter` queue follow-up
/// - Programmatic focus control (`⌘L`, auto-focus on launch, quote focus)
public struct MoriMacComposerTextView: View {
    @Binding public var text: String
    public let placeholder: String
    public let fontSize: CGFloat
    public let minHeight: CGFloat
    public let maxHeight: CGFloat
    public let sendMode: String // "enter" | "cmdEnter"
    public let isSending: Bool
    public let focusNonce: Int
    public let dismissFocusNonce: Int
    public let onFocusChange: (Bool) -> Void
    public let onSubmit: () -> Void
    public let onQueueFollowUp: (() -> Void)?
    public let onPasteImage: (() -> Void)?
    public let onPasteFileURLs: (([URL]) -> Void)?

    @State private var contentHeight: CGFloat

    public init(
        text: Binding<String>,
        placeholder: String,
        fontSize: CGFloat = 14.5,
        minHeight: CGFloat = 24,
        maxHeight: CGFloat = 200,
        sendMode: String = "enter",
        isSending: Bool = false,
        focusNonce: Int = 0,
        dismissFocusNonce: Int = 0,
        onFocusChange: @escaping (Bool) -> Void = { _ in },
        onSubmit: @escaping () -> Void,
        onQueueFollowUp: (() -> Void)? = nil,
        onPasteImage: (() -> Void)? = nil,
        onPasteFileURLs: (([URL]) -> Void)? = nil
    ) {
        self._text = text
        self.placeholder = placeholder
        self.fontSize = fontSize
        self.minHeight = minHeight
        self.maxHeight = maxHeight
        self.sendMode = sendMode
        self.isSending = isSending
        self.focusNonce = focusNonce
        self.dismissFocusNonce = dismissFocusNonce
        self.onFocusChange = onFocusChange
        self.onSubmit = onSubmit
        self.onQueueFollowUp = onQueueFollowUp
        self.onPasteImage = onPasteImage
        self.onPasteFileURLs = onPasteFileURLs
        self._contentHeight = State(initialValue: minHeight)
    }

    public var body: some View {
        ZStack(alignment: .topLeading) {
            if text.isEmpty {
                Text(placeholder)
                    .font(.system(size: fontSize))
                    .foregroundStyle(MoriStyle.quiet)
                    .padding(.top, 2)
                    .padding(.leading, 3)
                    .allowsHitTesting(false)
            }
            MoriMacComposerRepresentable(
                text: $text,
                measuredHeight: $contentHeight,
                fontSize: fontSize,
                minHeight: minHeight,
                maxHeight: maxHeight,
                sendMode: sendMode,
                isSending: isSending,
                focusNonce: focusNonce,
                dismissFocusNonce: dismissFocusNonce,
                onFocusChange: onFocusChange,
                onSubmit: onSubmit,
                onQueueFollowUp: onQueueFollowUp,
                onPasteImage: onPasteImage,
                onPasteFileURLs: onPasteFileURLs
            )
            .frame(height: max(minHeight, min(maxHeight, contentHeight)))
        }
    }
}

private final class MoriComposerNSTextView: NSTextView {
    var sendMode: String = "enter"
    var isSendingProvider: () -> Bool = { false }
    var onSubmitAction: () -> Void = {}
    var onQueueAction: (() -> Void)?
    var onPasteImageAction: (() -> Void)?
    var onPasteFileURLsAction: (([URL]) -> Void)?
    var onFocusStateChanged: (Bool) -> Void = { _ in }
    var onHeightMayHaveChanged: () -> Void = {}

    override func becomeFirstResponder() -> Bool {
        let ok = super.becomeFirstResponder()
        if ok { onFocusStateChanged(true) }
        return ok
    }

    override func resignFirstResponder() -> Bool {
        let ok = super.resignFirstResponder()
        if ok { onFocusStateChanged(false) }
        return ok
    }

    override func paste(_ sender: Any?) {
        let pb = NSPasteboard.general
        // 1. Check for pasted local file URLs (e.g. copied files/images from Finder)
        if let onPasteFileURLsAction,
           let urls = pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL],
           !urls.isEmpty {
            onPasteFileURLsAction(urls)
            return
        }
        // 2. Check for clipboard image data (screenshots / copied image) when no rich plain text overrides it
        let hasText = (pb.string(forType: .string)?.isEmpty == false)
        let hasImage = pb.canReadObject(forClasses: [NSImage.self], options: nil)
            || pb.data(forType: .png) != nil
            || pb.data(forType: .tiff) != nil
        if hasImage && !hasText, let onPasteImageAction {
            onPasteImageAction()
            return
        }
        // Always paste as plain text to keep composer typography consistent
        pasteAsPlainText(sender)
        onHeightMayHaveChanged()
    }

    override func keyDown(with event: NSEvent) {
        // Intercept Return / Keypad Enter while respecting CJK IME marked text
        let isReturn = event.keyCode == 36 || event.keyCode == 76
        if isReturn && !hasMarkedText() {
            let mods = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
            if mods.contains(.option), isSendingProvider(), let onQueueAction {
                onQueueAction()
                return
            }
            if sendMode == "cmdEnter" {
                if mods.contains(.command) {
                    onSubmitAction()
                    return
                }
                insertNewline(nil)
                onHeightMayHaveChanged()
                return
            } else {
                if mods.contains(.shift) || mods.contains(.control) {
                    insertNewline(nil)
                    onHeightMayHaveChanged()
                    return
                }
                if !mods.contains(.command) {
                    onSubmitAction()
                    return
                }
            }
        }
        super.keyDown(with: event)
    }

    override func setFrameSize(_ newSize: NSSize) {
        super.setFrameSize(newSize)
        onHeightMayHaveChanged()
    }
}

private struct MoriMacComposerRepresentable: NSViewRepresentable {
    @Binding var text: String
    @Binding var measuredHeight: CGFloat
    let fontSize: CGFloat
    let minHeight: CGFloat
    let maxHeight: CGFloat
    let sendMode: String
    let isSending: Bool
    let focusNonce: Int
    let dismissFocusNonce: Int
    let onFocusChange: (Bool) -> Void
    let onSubmit: () -> Void
    let onQueueFollowUp: (() -> Void)?
    let onPasteImage: (() -> Void)?
    let onPasteFileURLs: (([URL]) -> Void)?

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeNSView(context: Context) -> NSScrollView {
        let scrollView = NSScrollView()
        scrollView.drawsBackground = false
        scrollView.borderType = .noBorder
        scrollView.hasVerticalScroller = false
        scrollView.hasHorizontalScroller = false
        scrollView.autohidesScrollers = true
        scrollView.scrollerStyle = .overlay

        let textView = MoriComposerNSTextView()
        textView.delegate = context.coordinator
        textView.drawsBackground = false
        textView.isRichText = false
        textView.importsGraphics = false
        textView.isAutomaticQuoteSubstitutionEnabled = false
        textView.isAutomaticDashSubstitutionEnabled = false
        textView.isAutomaticTextReplacementEnabled = false
        textView.allowsUndo = true
        textView.isVerticallyResizable = true
        textView.isHorizontallyResizable = false
        textView.autoresizingMask = [.width]
        textView.textContainerInset = NSSize(width: 0, height: 2)
        textView.textContainer?.lineFragmentPadding = 3
        textView.textContainer?.widthTracksTextView = true
        textView.font = NSFont.systemFont(ofSize: fontSize)
        textView.textColor = NSColor.labelColor
        textView.insertionPointColor = NSColor.labelColor
        textView.string = text

        scrollView.documentView = textView
        context.coordinator.textView = textView
        context.coordinator.scrollView = scrollView
        context.coordinator.lastFocusNonce = focusNonce
        context.coordinator.lastDismissNonce = dismissFocusNonce
        context.coordinator.wireCallbacks(to: textView)

        DispatchQueue.main.async { [weak coordinator = context.coordinator] in
            coordinator?.recalculateHeight()
        }
        return scrollView
    }

    func updateNSView(_ scrollView: NSScrollView, context: Context) {
        context.coordinator.parent = self
        guard let textView = context.coordinator.textView else { return }
        context.coordinator.wireCallbacks(to: textView)

        let expectedFont = NSFont.systemFont(ofSize: fontSize)
        if textView.font != expectedFont {
            textView.font = expectedFont
            context.coordinator.recalculateHeight()
        }
        if !textView.hasMarkedText(), textView.string != text {
            let selected = textView.selectedRanges
            textView.string = text
            let len = (text as NSString).length
            let clamped = selected.compactMap { rangeVal -> NSValue? in
                let r = rangeVal.rangeValue
                let loc = min(r.location, len)
                let rLen = min(r.length, max(0, len - loc))
                return NSValue(range: NSRange(location: loc, length: rLen))
            }
            if !clamped.isEmpty { textView.selectedRanges = clamped }
            context.coordinator.recalculateHeight()
        }
        if focusNonce != context.coordinator.lastFocusNonce {
            context.coordinator.lastFocusNonce = focusNonce
            DispatchQueue.main.async { [weak textView] in
                guard let textView, let window = textView.window else { return }
                window.makeFirstResponder(textView)
            }
        }
        if dismissFocusNonce != context.coordinator.lastDismissNonce {
            context.coordinator.lastDismissNonce = dismissFocusNonce
            DispatchQueue.main.async { [weak textView] in
                guard let textView, let window = textView.window, window.firstResponder === textView else { return }
                window.makeFirstResponder(nil)
            }
        }
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: MoriMacComposerRepresentable
        weak var textView: MoriComposerNSTextView?
        weak var scrollView: NSScrollView?
        var lastFocusNonce: Int = 0
        var lastDismissNonce: Int = 0

        init(parent: MoriMacComposerRepresentable) {
            self.parent = parent
        }

        func wireCallbacks(to tv: MoriComposerNSTextView) {
            tv.sendMode = parent.sendMode
            tv.isSendingProvider = { [weak self] in self?.parent.isSending ?? false }
            tv.onSubmitAction = { [weak self] in self?.parent.onSubmit() }
            tv.onQueueAction = parent.onQueueFollowUp
            tv.onPasteImageAction = parent.onPasteImage
            tv.onPasteFileURLsAction = parent.onPasteFileURLs
            tv.onFocusStateChanged = { [weak self] focused in
                DispatchQueue.main.async { self?.parent.onFocusChange(focused) }
            }
            tv.onHeightMayHaveChanged = { [weak self] in
                self?.recalculateHeight()
            }
        }

        func textDidChange(_ notification: Notification) {
            guard let tv = textView else { return }
            let next = tv.string
            if parent.text != next {
                parent.text = next
            }
            recalculateHeight()
        }

        func recalculateHeight() {
            guard let tv = textView, let container = tv.textContainer, let layoutManager = tv.layoutManager else { return }
            layoutManager.ensureLayout(for: container)
            let usedRect = layoutManager.usedRect(for: container)
            let insetY = tv.textContainerInset.height * 2
            let raw = ceil(usedRect.height + insetY + 2)
            let clamped = max(parent.minHeight, min(parent.maxHeight, raw))
            let needsScroll = raw > parent.maxHeight + 1
            if scrollView?.hasVerticalScroller != needsScroll {
                scrollView?.hasVerticalScroller = needsScroll
            }
            if abs(parent.measuredHeight - clamped) > 0.5 {
                DispatchQueue.main.async { [weak self] in
                    guard let self else { return }
                    if abs(self.parent.measuredHeight - clamped) > 0.5 {
                        self.parent.measuredHeight = clamped
                    }
                }
            }
        }
    }
}
#endif

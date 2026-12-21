#if os(iOS)
import SwiftUI
import UIKit

// MARK: - Held Message Snapshot

struct MoriIOSHeldMessage: Equatable {
    let id: String
    let message: MessageDTO
    let globalFrame: CGRect
    let copyableText: String
    let isUser: Bool
    let canEdit: Bool
    let canRetry: Bool
    let isPureSystemError: Bool

    static func == (lhs: MoriIOSHeldMessage, rhs: MoriIOSHeldMessage) -> Bool {
        lhs.id == rhs.id && lhs.globalFrame == rhs.globalFrame
    }
}

struct MoriIOSMessageActionCallbacks {
    let onCopy: (String) -> Void
    let onQuote: (String) -> Void
    let onBranch: (MessageDTO) -> Void
    let onEdit: (MessageDTO) -> Void
    let onRetry: (MessageDTO) -> Void
    let onOpenSettings: () -> Void
}

// MARK: - Passive Frame Probe (Zero Scroll-Time Overhead)

private final class MoriFrameBox {
    weak var view: UIView?
}

private struct MoriFrameProbe: UIViewRepresentable {
    let box: MoriFrameBox

    func makeUIView(context: Context) -> UIView {
        let view = UIView(frame: .zero)
        view.backgroundColor = .clear
        view.isUserInteractionEnabled = false
        box.view = view
        return view
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        box.view = uiView
    }
}

// MARK: - Long-Press Modifier (415ms hold, cancels if finger moves > 8pt)

struct MoriIOSMessageHoldModifier: ViewModifier {
    let message: MessageDTO
    let copyableText: String
    let isUser: Bool
    let canEdit: Bool
    let canRetry: Bool
    let isPureSystemError: Bool
    let allowBranch: Bool
    let isZh: Bool
    let isBusy: Bool
    @Binding var heldMessage: MoriIOSHeldMessage?
    let callbacks: MoriIOSMessageActionCallbacks

    @State private var frameBox = MoriFrameBox()

    func body(content: Content) -> some View {
        let base = content
            .background(MoriFrameProbe(box: frameBox))
            .contentShape(Rectangle())
            .onLongPressGesture(minimumDuration: 0.415, maximumDistance: 8) {
                guard let view = frameBox.view, view.window != nil else { return }
                let rect = view.convert(view.bounds, to: nil)
                ChromaticHaptics.light()
                heldMessage = MoriIOSHeldMessage(
                    id: message.id,
                    message: message,
                    globalFrame: rect,
                    copyableText: copyableText,
                    isUser: isUser,
                    canEdit: canEdit,
                    canRetry: canRetry,
                    isPureSystemError: isPureSystemError
                )
            }
            .accessibilityElement(children: .contain)
            .accessibilityAction(named: Text(isZh ? "复制" : "Copy")) {
                let text = isPureSystemError ? message.systemErrorDetail : copyableText
                if !text.isEmpty { callbacks.onCopy(text) }
            }
            .accessibilityAction(named: Text(isZh ? "引用" : "Quote")) {
                if !isPureSystemError && !copyableText.isEmpty { callbacks.onQuote(copyableText) }
            }
            .accessibilityAction(named: Text(isZh ? "编辑重发" : "Edit and resend")) {
                if canEdit && !isBusy { callbacks.onEdit(message) }
            }
            .accessibilityAction(named: Text(isZh ? "重试" : "Retry")) {
                if (canRetry || isPureSystemError) && !isBusy { callbacks.onRetry(message) }
            }

        if allowBranch {
            base.accessibilityAction(named: Text(isZh ? "发起旁聊" : "Side chat")) {
                if !isPureSystemError { callbacks.onBranch(message) }
            }
        } else {
            base
        }
    }
}

extension View {
    func moriIOSMessageHold(
        message: MessageDTO,
        copyableText: String,
        isUser: Bool,
        canEdit: Bool,
        canRetry: Bool,
        isPureSystemError: Bool = false,
        allowBranch: Bool = true,
        isZh: Bool,
        isBusy: Bool,
        heldMessage: Binding<MoriIOSHeldMessage?>,
        callbacks: MoriIOSMessageActionCallbacks
    ) -> some View {
        modifier(
            MoriIOSMessageHoldModifier(
                message: message,
                copyableText: copyableText,
                isUser: isUser,
                canEdit: canEdit,
                canRetry: canRetry,
                isPureSystemError: isPureSystemError,
                allowBranch: allowBranch,
                isZh: isZh,
                isBusy: isBusy,
                heldMessage: heldMessage,
                callbacks: callbacks
            )
        )
    }
}

// MARK: - Floating Capsule Action Popover (iPhone 05 `.panel.pop`)

struct MoriIOSMessageActionsOverlay: View {
    @Binding var held: MoriIOSHeldMessage?
    let accent: ChromaticAccent
    let isZh: Bool
    let isSending: Bool
    var allowBranch: Bool = true
    let callbacks: MoriIOSMessageActionCallbacks

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @AppStorage("mori.reduceMotion") private var appReduce = false
    @State private var popoverSize: CGSize = CGSize(width: 240, height: 48)
    @State private var appeared = false

    private var still: Bool { sysReduce || appReduce }

    private struct ActionItem: Identifiable {
        let id: String
        let title: String
        let symbol: String
        let disabled: Bool
        let perform: () -> Void
    }

    var body: some View {
        if let current = held {
            GeometryReader { geo in
                let containerGlobal = geo.frame(in: .global)
                let localBox = CGRect(
                    x: current.globalFrame.minX - containerGlobal.minX,
                    y: current.globalFrame.minY - containerGlobal.minY,
                    width: current.globalFrame.width,
                    height: current.globalFrame.height
                )
                let items = buildActions(for: current)
                let pos = computePopoverOrigin(
                    box: localBox,
                    container: geo.size,
                    popSize: popoverSize,
                    isUser: current.isUser
                )
                let compactButtons = items.count >= 4 && geo.size.width < 390

                ZStack(alignment: .topLeading) {
                    // Subtle shade per fit.css: light #2520330a, dark #09081026, no blur
                    (colorScheme == .dark ? Color(hex: 0x090810, alpha: 0.15) : Color(hex: 0x252033, alpha: 0.04))
                        .ignoresSafeArea()
                        .contentShape(Rectangle())
                        .onTapGesture { dismiss() }

                    popoverCapsule(items: items, compact: compactButtons)
                        .background(
                            GeometryReader { popGeo in
                                Color.clear
                                    .onAppear { popoverSize = popGeo.size }
                                    .onChange(of: popGeo.size) { _, next in popoverSize = next }
                            }
                        )
                        .frame(maxWidth: max(180, geo.size.width - 20))
                        .scaleEffect(appeared || still ? 1.0 : 0.91, anchor: pos.anchor)
                        .opacity(appeared || still ? 1.0 : 0.22)
                        .offset(x: pos.origin.x, y: pos.origin.y)
                }
                .onAppear {
                    appeared = false
                    if still {
                        appeared = true
                    } else {
                        withAnimation(.spring(response: 0.19, dampingFraction: 0.78)) {
                            appeared = true
                        }
                    }
                }
                .onDisappear {
                    appeared = false
                }
            }
            .zIndex(50)
        }
    }

    private func dismiss() {
        held = nil
    }

    private func buildActions(for current: MoriIOSHeldMessage) -> [ActionItem] {
        var list: [ActionItem] = []
        if current.isPureSystemError {
            list.append(ActionItem(
                id: "retry",
                title: isZh ? "重试" : "Retry",
                symbol: "arrow.clockwise",
                disabled: isSending
            ) {
                dismiss()
                callbacks.onRetry(current.message)
            })
            let detail = current.message.systemErrorDetail
            if !detail.isEmpty {
                list.append(ActionItem(
                    id: "copy",
                    title: isZh ? "复制" : "Copy",
                    symbol: "doc.on.doc",
                    disabled: false
                ) {
                    dismiss()
                    callbacks.onCopy(detail)
                })
            }
            list.append(ActionItem(
                id: "settings",
                title: isZh ? "设置" : "Settings",
                symbol: "gearshape",
                disabled: false
            ) {
                dismiss()
                callbacks.onOpenSettings()
            })
            return list
        }

        if !current.copyableText.isEmpty {
            list.append(ActionItem(
                id: "copy",
                title: isZh ? "复制" : "Copy",
                symbol: "doc.on.doc",
                disabled: false
            ) {
                dismiss()
                callbacks.onCopy(current.copyableText)
            })
            list.append(ActionItem(
                id: "quote",
                title: isZh ? "引用" : "Quote",
                symbol: "quote.opening",
                disabled: false
            ) {
                dismiss()
                callbacks.onQuote(current.copyableText)
            })
        }
        if allowBranch {
            list.append(ActionItem(
                id: "branch",
                title: isZh ? "旁聊" : "Side chat",
                symbol: "arrow.triangle.branch",
                disabled: false
            ) {
                dismiss()
                callbacks.onBranch(current.message)
            })
        }
        if current.canEdit {
            list.append(ActionItem(
                id: "edit",
                title: isZh ? "编辑" : "Edit",
                symbol: "pencil",
                disabled: isSending
            ) {
                dismiss()
                callbacks.onEdit(current.message)
            })
        } else if current.canRetry {
            list.append(ActionItem(
                id: "retry",
                title: isZh ? "重试" : "Retry",
                symbol: "arrow.clockwise",
                disabled: isSending
            ) {
                dismiss()
                callbacks.onRetry(current.message)
            })
        }
        return list
    }

    private func popoverCapsule(items: [ActionItem], compact: Bool) -> some View {
        HStack(spacing: 0) {
            ForEach(items) { item in
                Button {
                    ChromaticHaptics.soft()
                    item.perform()
                } label: {
                    HStack(spacing: compact ? 4 : 6) {
                        Image(systemName: item.symbol)
                            .font(.system(size: compact ? 13.5 : 14.5, weight: .regular))
                        Text(item.title)
                            .font(.system(size: compact ? 13 : 13.5, weight: .regular))
                            .lineLimit(1)
                    }
                    .foregroundStyle(MoriStyle.ink)
                    .padding(.horizontal, compact ? 10 : 13)
                    .frame(height: 44)
                    .contentShape(RoundedRectangle(cornerRadius: 13, style: .continuous))
                }
                .buttonStyle(MoriPopoverButtonStyle())
                .disabled(item.disabled)
                .opacity(item.disabled ? 0.38 : 1)
            }
        }
        .padding(.horizontal, 4)
        .padding(.vertical, 2)
        .background(
            RoundedRectangle(cornerRadius: 17, style: .continuous)
                .fill(MoriStyle.elevated)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 17, style: .continuous)
                .strokeBorder(MoriStyle.line, lineWidth: 0.65)
        )
        .shadow(color: Color.black.opacity(colorScheme == .dark ? 0.30 : 0.06), radius: 3, x: 0, y: 2)
        .shadow(color: Color.black.opacity(colorScheme == .dark ? 0.42 : 0.10), radius: 14, x: 0, y: 10)
    }

    private func computePopoverOrigin(
        box: CGRect,
        container: CGSize,
        popSize: CGSize,
        isUser: Bool
    ) -> (origin: CGPoint, anchor: UnitPoint) {
        let w = max(1, popSize.width)
        let h = max(1, popSize.height)
        let rawX = isUser ? (box.maxX - w) : box.minX
        let x = min(max(10, rawX), max(10, container.width - w - 10))
        let above = box.minY - h - 10
        let below = box.maxY + 9
        let minTop: CGFloat = 60
        let maxTop = max(minTop, container.height - h - 36)
        let useAbove = above >= minTop && (isUser || below + h > container.height - 96)
        let y = min(max(minTop, useAbove ? above : below), maxTop)
        let anchor: UnitPoint = useAbove ? (isUser ? .bottomTrailing : .bottomLeading) : (isUser ? .topTrailing : .topLeading)
        return (CGPoint(x: x, y: y), anchor)
    }
}

private struct MoriPopoverButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(
                RoundedRectangle(cornerRadius: 13, style: .continuous)
                    .fill(configuration.isPressed ? MoriStyle.bubble : Color.clear)
            )
            .scaleEffect(configuration.isPressed ? 0.966 : 1)
    }
}
#endif

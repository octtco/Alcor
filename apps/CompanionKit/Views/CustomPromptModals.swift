import SwiftUI

public struct CustomPromptModalView: View {
    @ObservedObject public var store: CompanionStore
    public let modal: ActiveModal
    public let onDismiss: () -> Void

    @State private var topic: String = ""
    @State private var submitted: Bool = false
    @FocusState private var focused: Bool

    public init(store: CompanionStore, modal: ActiveModal, onDismiss: @escaping () -> Void) {
        self.store = store; self.modal = modal; self.onDismiss = onDismiss
    }

    private var isZh: Bool { store.language == .zh }
    private var canSubmit: Bool { !topic.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    public var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text(isZh ? "开启新旁聊" : "New Side Chat").font(.system(size: 16, weight: .semibold)).foregroundStyle(ChromaticPalette.fgPrimary)
                Spacer()
                Button { onDismiss() } label: {
                    Image(systemName: "xmark").font(.system(size: 12, weight: .semibold)).foregroundStyle(ChromaticPalette.fgMuted)
                        .frame(width: 28, height: 28).background(Circle().fill(ChromaticPalette.bgWell))
                }
                .buttonStyle(.plain)
            }

            Text(isZh ? "在不打断主对话节奏的前提下，围绕具体分支展开讨论，聊完可一键沉淀回主线。" : "Explore a tangent cleanly and distill back whenever ready.")
                .font(.system(size: 12.5)).lineSpacing(3).foregroundStyle(ChromaticPalette.fgSecondary)

            if case .newSideChat(_, let quote) = modal, let quote, !quote.isEmpty {
                Text("\(isZh ? "切出自主线：" : "Branched from: ")\(quote)").font(.system(size: 12)).foregroundStyle(ChromaticPalette.fgSecondary)
                    .padding(.horizontal, 11).padding(.vertical, 8).frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: 11, style: .continuous).fill(ChromaticPalette.bgWell))
            }

            VStack(alignment: .leading, spacing: 5) {
                Text(isZh ? "旁聊主题" : "Topic").font(.system(size: 11.5, weight: .semibold)).foregroundStyle(ChromaticPalette.fgSecondary)
                TextField(isZh ? "例如：架构方案对比 / 行程备选" : "e.g. Architecture trade-offs", text: $topic)
                    .focused($focused).onSubmit { submit() }
                    .textFieldStyle(.plain).font(.system(size: 13)).foregroundStyle(ChromaticPalette.fgPrimary)
                    .padding(.horizontal, 12).frame(height: 36)
                    .background(
                        RoundedRectangle(cornerRadius: 11, style: .continuous).fill(ChromaticPalette.bgCanvas)
                            .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(ChromaticPalette.hairline, lineWidth: 1))
                    )
            }

            HStack(spacing: 8) {
                Spacer()
                Button { onDismiss() } label: {
                    Text(isZh ? "取消" : "Cancel").font(.system(size: 12.5, weight: .medium)).foregroundStyle(ChromaticPalette.fgSecondary)
                        .padding(.horizontal, 14).frame(height: 32).background(Capsule().fill(ChromaticPalette.bgWell))
                }
                .buttonStyle(.plain)

                Button { submit() } label: {
                    Text(isZh ? "开启旁聊" : "Start").font(.system(size: 12.5, weight: .medium)).foregroundStyle(ChromaticPalette.fgOnAccent)
                        .padding(.horizontal, 16).frame(height: 32).background(Capsule().fill(store.accent.color.opacity(canSubmit ? 1.0 : 0.45)))
                }
                .buttonStyle(.plain).disabled(!canSubmit)
            }
            .padding(.top, 4)
        }
        .padding(22).frame(maxWidth: 420)
        .porcelainSurface(.floating, radius: ChromaticPalette.radiusHub, accent: store.accent)
        .onAppear { DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) { focused = true } }
    }

    private func submit() {
        guard canSubmit, !submitted else { return }
        submitted = true
        let v = topic.trimmingCharacters(in: .whitespacesAndNewlines)
        ChromaticHaptics.light(); onDismiss()
        if case .newSideChat(let anchorId, _) = modal { Task { await store.createSideChat(topic: v, anchorMessageId: anchorId) } }
    }
}

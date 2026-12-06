import SwiftUI

public struct CustomPromptModalView: View {
    @ObservedObject public var store: CompanionStore
    public let modal: ActiveModal
    public let onDismiss: () -> Void

    @State private var field1: String = ""
    @State private var field2: String = ""
    @State private var selectedColorKey: String = "terracotta"
    @FocusState private var firstFieldFocused: Bool

    public init(store: CompanionStore, modal: ActiveModal, onDismiss: @escaping () -> Void) {
        self.store = store
        self.modal = modal
        self.onDismiss = onDismiss
    }

    private var isZh: Bool { store.language == .zh }

    public var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text(titleText)
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(ChromaticPalette.fgPrimary)
                Spacer()
                Button {
                    onDismiss()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(ChromaticPalette.fgMuted)
                        .frame(width: 28, height: 28)
                        .background(Circle().fill(ChromaticPalette.bgWell))
                }
                .buttonStyle(.plain)
            }

            Text(descText)
                .font(.system(size: 12.5))
                .lineSpacing(3)
                .foregroundStyle(ChromaticPalette.fgSecondary)

            if case .newSideChat(_, let quote) = modal, let quote, !quote.isEmpty {
                Text("\(isZh ? "切出自主线：" : "Branched from: ")\(quote)")
                    .font(.system(size: 12))
                    .foregroundStyle(ChromaticPalette.fgSecondary)
                    .padding(.horizontal, 11)
                    .padding(.vertical, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(
                        RoundedRectangle(cornerRadius: 11, style: .continuous)
                            .fill(ChromaticPalette.bgWell)
                    )
            }

            VStack(alignment: .leading, spacing: 12) {
                modalInputField(label: field1Label, placeholder: field1Placeholder, text: $field1, isFocused: true)

                if case .newSpace = modal {
                    modalInputField(label: isZh ? "简短说明（可选）" : "Brief (optional)", placeholder: isZh ? "记录目标或约束，留空使用默认简报" : "Optional brief", text: $field2, isFocused: false)
                }

                if case .newBot = modal {
                    modalInputField(label: isZh ? "定位与人设" : "Role & Persona", placeholder: isZh ? "例如：克制犀利的长文编辑" : "e.g. Crisp editorial partner", text: $field2, isFocused: false)

                    VStack(alignment: .leading, spacing: 6) {
                        Text(isZh ? "标志色" : "Signature Color")
                            .font(.system(size: 11.5, weight: .semibold))
                            .foregroundStyle(ChromaticPalette.fgSecondary)

                        HStack(spacing: 10) {
                            ForEach([("terracotta", UInt32(0xA85540)), ("cobalt", 0x3B5482), ("plum", 0x594B7A), ("ink", 0x333B48)], id: \.0) { key, hex in
                                let active = selectedColorKey == key
                                Button {
                                    selectedColorKey = key
                                } label: {
                                    Circle()
                                        .fill(Color(hex: hex))
                                        .frame(width: 24, height: 24)
                                        .padding(2)
                                        .overlay(
                                            Circle()
                                                .strokeBorder(active ? ChromaticPalette.fgPrimary : .clear, lineWidth: 1.8)
                                        )
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }
            }

            HStack(spacing: 8) {
                Spacer()
                Button {
                    onDismiss()
                } label: {
                    Text(isZh ? "取消" : "Cancel")
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(ChromaticPalette.fgSecondary)
                        .padding(.horizontal, 14)
                        .frame(height: 32)
                        .background(Capsule().fill(ChromaticPalette.bgWell))
                }
                .buttonStyle(.plain)

                Button {
                    submit()
                } label: {
                    Text(confirmText)
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(ChromaticPalette.fgOnAccent)
                        .padding(.horizontal, 16)
                        .frame(height: 32)
                        .background(Capsule().fill(store.accent.color.opacity(canSubmit ? 1.0 : 0.45)))
                }
                .buttonStyle(.plain)
                .disabled(!canSubmit)
            }
            .padding(.top, 4)
        }
        .padding(22)
        .frame(maxWidth: 420)
        .porcelainSurface(.floating, radius: ChromaticPalette.radiusHub, accent: store.accent)
        .onAppear {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) {
                firstFieldFocused = true
            }
        }
    }

    private func modalInputField(label: String, placeholder: String, text: Binding<String>, isFocused: Bool) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(label)
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundStyle(ChromaticPalette.fgSecondary)

            Group {
                if isFocused {
                    TextField(placeholder, text: text)
                        .focused($firstFieldFocused)
                        .onSubmit { submit() }
                } else {
                    TextField(placeholder, text: text)
                        .onSubmit { submit() }
                }
            }
            .textFieldStyle(.plain)
            .font(.system(size: 13))
            .foregroundStyle(ChromaticPalette.fgPrimary)
            .padding(.horizontal, 12)
            .frame(height: 36)
            .background(
                RoundedRectangle(cornerRadius: 11, style: .continuous)
                    .fill(ChromaticPalette.bgCanvas)
                    .overlay(
                        RoundedRectangle(cornerRadius: 11, style: .continuous)
                            .strokeBorder(ChromaticPalette.hairline, lineWidth: 1)
                    )
            )
        }
    }

    private var canSubmit: Bool {
        !field1.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var titleText: String {
        switch modal {
        case .newSideChat: return isZh ? "开启新旁聊" : "New Side Chat"
        case .newSpace: return isZh ? "新建项目空间" : "New Space"
        case .newBot: return isZh ? "新建独立 Bot" : "New Isolated Bot"
        }
    }

    private var descText: String {
        switch modal {
        case .newSideChat: return isZh ? "在不打断主对话节奏的前提下，围绕具体分支展开讨论，聊完可一键沉淀回主线。" : "Explore a tangent cleanly and distill back whenever ready."
        case .newSpace: return isZh ? "为当前 Bot 创建一个独立管理的长期项目空间与行动清单。" : "Create a project space and checklist."
        case .newBot: return isZh ? "创建一个物理隔离的独立 Bot：拥有专属对话流、记忆库、认知档案 (.md)、项目空间与自造技能。" : "Create a physically isolated bot with its own chat, memory, identity files, spaces, and skills."
        }
    }

    private var field1Label: String {
        switch modal {
        case .newSideChat: return isZh ? "旁聊主题" : "Topic"
        case .newSpace: return isZh ? "空间名称" : "Space Name"
        case .newBot: return isZh ? "Bot 名称" : "Bot Name"
        }
    }

    private var field1Placeholder: String {
        switch modal {
        case .newSideChat: return isZh ? "例如：东山安静咖啡馆 / 行程备选" : "e.g. Quiet Kyoto coffee spots"
        case .newSpace: return isZh ? "例如：秋季京都慢行 / 阅读书单" : "e.g. Autumn Kyoto Trip"
        case .newBot: return isZh ? "例如：研发专员 / 写作搭档" : "e.g. Code Architect"
        }
    }

    private var confirmText: String {
        switch modal {
        case .newSideChat: return isZh ? "开启旁聊" : "Start"
        case .newSpace: return isZh ? "创建空间" : "Create"
        case .newBot: return isZh ? "创建独立 Bot" : "Create Bot"
        }
    }

    private func submit() {
        guard canSubmit else { return }
        let v1 = field1.trimmingCharacters(in: .whitespacesAndNewlines)
        let v2 = field2.trimmingCharacters(in: .whitespacesAndNewlines)
        ChromaticHaptics.light()
        onDismiss()
        switch modal {
        case .newSideChat(let anchorId, _):
            Task { await store.createSideChat(topic: v1, anchorMessageId: anchorId) }
        case .newSpace:
            Task { await store.createSpace(title: v1, brief: v2) }
        case .newBot:
            Task {
                await store.createBot(
                    name: v1,
                    bio: v2.isEmpty ? (isZh ? "独立人格与记忆空间" : "Isolated persona & memory") : v2,
                    colorKey: selectedColorKey
                )
            }
        }
    }
}

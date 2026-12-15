import SwiftUI

struct HubCognitiveView: View {
    @ObservedObject var store: CompanionStore
    @Environment(\.recordMoriVisit) private var recordVisit
    @State private var editorContent: String = ""
    @State private var loadedSavedContent: String = ""
    @State private var memoryQuery = ""
    @State private var correctingId: String?
    @State private var draftTruth = ""
    @State private var savingTruth = false
    @State private var expandedMemoryIds: Set<String> = []

    private var isZh: Bool { store.language == .zh }
    private var savedContent: String { store.identityDocs.first(where: { $0.docKey == store.selectedIdentityDocKey })?.content ?? "" }
    private var isDirty: Bool { editorContent != savedContent }

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .top, spacing: 18) {
                identityEditorCard.frame(minWidth: 430, maxWidth: .infinity, alignment: .topLeading)
                memoriesCard.frame(width: 320, alignment: .topLeading)
            }
            VStack(alignment: .leading, spacing: 16) { identityEditorCard; memoriesCard }
        }
        .onAppear { editorContent = savedContent; loadedSavedContent = savedContent }
        .onChange(of: store.selectedIdentityDocKey) { _, _ in editorContent = savedContent; loadedSavedContent = savedContent }
        .onChange(of: store.identityDocs) { _, _ in
            if editorContent == loadedSavedContent { editorContent = savedContent }
            loadedSavedContent = savedContent
        }
    }

    private var identityEditorCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 10) {
                Text(isZh ? "认知档案" : "Identity").font(.system(size: 13.5, weight: .semibold)).foregroundStyle(ChromaticPalette.fgPrimary)
                Spacer(minLength: 8)
                HStack(spacing: 2) {
                    ForEach(["SOUL.md", "STYLE.md", "USER.md", "AGENTS.md"], id: \.self) { key in
                        let active = store.selectedIdentityDocKey == key
                        Button { ChromaticHaptics.soft(); store.selectedIdentityDocKey = key } label: {
                            Text(key.replacingOccurrences(of: ".md", with: ""))
                                .font(.system(size: 11, weight: active ? .semibold : .medium, design: .monospaced))
                                .foregroundStyle(active ? ChromaticPalette.fgPrimary : ChromaticPalette.fgSecondary)
                                .padding(.horizontal, 9).frame(height: 24)
                                .background(Capsule().fill(active ? ChromaticPalette.bgWhite : .clear).shadow(color: active ? Color(hex: 0x141822).opacity(0.07) : .clear, radius: 2, x: 0, y: 1))
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(2.5).background(Capsule().fill(ChromaticPalette.bgWell))
            }

            TextEditor(text: $editorContent)
                .font(.system(size: 12.5, design: .monospaced)).lineSpacing(4).foregroundStyle(ChromaticPalette.fgPrimary)
                .scrollContentBackground(.hidden).padding(12).frame(minHeight: 300)
                .background(
                    RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous).fill(ChromaticPalette.bgCanvas)
                        .overlay(RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous).strokeBorder(ChromaticPalette.hairline, lineWidth: 1))
                )

            HStack {
                Text(isZh ? "\(store.selectedIdentityDocKey) · 磁盘快照真源" : "\(store.selectedIdentityDocKey) · Disk source of truth")
                    .font(.system(size: 11)).foregroundStyle(ChromaticPalette.fgMuted)
                Spacer()
                Button {
                    ChromaticHaptics.light()
                    Task { await store.saveIdentityDoc(docKey: store.selectedIdentityDocKey, content: editorContent) }
                } label: {
                    HStack(spacing: 5) {
                        if store.isSavingIdentityDoc { ProgressView().controlSize(.mini).tint(ChromaticPalette.fgOnAccent) }
                        Text(store.isSavingIdentityDoc ? (isZh ? "保存中…" : "Saving…") : (isZh ? "保存改动" : "Save")).font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(isDirty ? ChromaticPalette.fgOnAccent : ChromaticPalette.fgSecondary)
                    }
                    .padding(.horizontal, 14).frame(height: 28)
                    .background(Capsule().fill(isDirty ? store.accent.color.opacity(store.isSavingIdentityDoc ? 0.72 : 1) : ChromaticPalette.bgWell))
                }
                .buttonStyle(.plain).disabled(!isDirty || store.isSavingIdentityDoc)
            }
        }
        .padding(18).porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)
    }

    private var memoriesCard: some View {
        let query = memoryQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        let visible = store.memories.filter { query.isEmpty || $0.content.localizedCaseInsensitiveContains(query) || $0.kind?.localizedCaseInsensitiveContains(query) == true }
        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(isZh ? "长期记忆 (FileMemory)" : "Memories (FileMemory)").font(.system(size: 13.5, weight: .semibold)).foregroundStyle(ChromaticPalette.fgPrimary)
                Spacer()
                Text("\(visible.count)").font(.system(size: 11, weight: .medium, design: .monospaced)).foregroundStyle(ChromaticPalette.fgMuted)
                    .padding(.horizontal, 7).frame(height: 20).background(Capsule().fill(ChromaticPalette.bgWell))
            }

            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(ChromaticPalette.fgMuted)
                TextField(isZh ? "搜索记忆" : "Search memories", text: $memoryQuery).textFieldStyle(.plain)
                if !memoryQuery.isEmpty {
                    Button { memoryQuery = "" } label: { Image(systemName: "xmark.circle.fill") }
                        .buttonStyle(.plain).accessibilityLabel(isZh ? "清空搜索" : "Clear search")
                }
            }.font(.callout).padding(10).background(ChromaticPalette.bgWell, in: RoundedRectangle(cornerRadius: 10))
            if visible.isEmpty && !store.memories.isEmpty {
                Text(isZh ? "没有匹配的记忆" : "No matching memories").font(.caption).foregroundStyle(.secondary)
            } else if store.memories.isEmpty {
                Text(isZh ? "尚未沉淀记忆事实。" : "No memories stored yet.").font(.system(size: 12)).foregroundStyle(ChromaticPalette.fgMuted).padding(.vertical, 6)
            } else {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(visible.enumerated()), id: \.element.id) { idx, mem in
                        let expanded = expandedMemoryIds.contains(mem.id)
                        VStack(alignment: .leading, spacing: 6) {
                            Button {
                                withAnimation(.spring(response: 0.24, dampingFraction: 0.86)) {
                                    if expanded { expandedMemoryIds.remove(mem.id) }
                                    else { expandedMemoryIds.insert(mem.id); recordVisit(.memory(mem.id)) }
                                }
                            } label: {
                                Text(mem.content).font(.system(size: 12)).lineSpacing(3).foregroundStyle(ChromaticPalette.fgSecondary)
                                    .lineLimit(expanded ? nil : 3).multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
                            }
                            .buttonStyle(.plain)

                            if expanded {
                                let memBusy = savingTruth || store.busyMemoryIds.contains(mem.id)
                                HStack(spacing: 8) {
                                    if let kind = mem.kind {
                                        Text(kind).font(.system(size: 10, design: .monospaced)).foregroundStyle(ChromaticPalette.fgMuted)
                                    }
                                    Spacer()
                                    Button(isZh ? "纠正" : "Correct") { correctingId = mem.id; draftTruth = mem.content }
                                        .buttonStyle(.plain).font(.caption).foregroundStyle(store.accent.color).disabled(memBusy)
                                    Button { Task { await store.correctMemory(mem.id) } } label: {
                                        Text(isZh ? "撤销" : "Revoke").font(.system(size: 11)).foregroundStyle(ChromaticPalette.fgSecondary)
                                    }
                                    .buttonStyle(.plain).disabled(memBusy)
                                    Button { Task { await store.purgeMemory(mem.id) } } label: {
                                        Text(isZh ? "隐私清除" : "Purge").font(.system(size: 11)).foregroundStyle(ChromaticPalette.diffDelFg)
                                    }
                                    .buttonStyle(.plain).disabled(memBusy)
                                }
                                .opacity(memBusy ? 0.55 : 1)
                                if correctingId == mem.id {
                                    TextField(isZh ? "正确的事实" : "Corrected fact", text: $draftTruth, axis: .vertical)
                                        .lineLimit(1...5).textFieldStyle(.roundedBorder).disabled(savingTruth)
                                    HStack {
                                        Button(isZh ? "保存纠正" : "Save correction") {
                                            savingTruth = true
                                            Task {
                                                if await store.correctMemory(mem.id, correctedTruth: draftTruth.trimmingCharacters(in: .whitespacesAndNewlines)) {
                                                    correctingId = nil
                                                    draftTruth = ""
                                                }
                                                savingTruth = false
                                            }
                                        }.disabled(draftTruth.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || draftTruth == mem.content)
                                        Button(isZh ? "取消" : "Cancel") { correctingId = nil; draftTruth = "" }
                                    }.font(.caption).buttonStyle(.bordered).disabled(savingTruth)
                                }
                            }
                        }
                        .padding(.vertical, 10)
                        if idx < visible.count - 1 { Rectangle().fill(ChromaticPalette.hairline).frame(height: 1) }
                    }
                }
            }
        }
        .padding(18).frame(maxWidth: .infinity, alignment: .leading)
        .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)
    }
}

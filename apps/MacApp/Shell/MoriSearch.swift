import SwiftUI

struct MoriSearch: View {
    @ObservedObject var store: CompanionStore
    var sideOnly = false
    @State private var query = ""
    @State private var cursor = 0
    @State private var matches: [MessageSearchHitDTO] = []
    @State private var files: [WorkspaceFileItemDTO] = []
    @State private var working = false
    @State private var failed = false
    @FocusState private var focused: Bool
    @Environment(\.accessibilityReduceMotion) private var still
    private var zh: Bool { store.language == .zh }
    private var text: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private struct Result: Identifiable {
        let id: String, title: String, detail: String, symbol: String
        let open: () -> Void
    }
    private func close() {
        if sideOnly { store.sideHistoryVisible = false; if store.activeSideChat == nil { store.isSideChatOpen = false } }
        else { store.isSearchOpen = false }
    }
    private func highlighted(_ string: String) -> Text {
        guard !text.isEmpty, let range = string.range(of: text, options: .caseInsensitive) else { return Text(string) }
        return Text(string[..<range.lowerBound]) + Text(string[range]).foregroundColor(store.accent.color).bold() + Text(string[range.upperBound...])
    }
    private var results: [Result] {
        var items: [Result] = []
        let all = store.sideChats.sorted { ($0.updatedAt ?? "") > ($1.updatedAt ?? "") }
        for chat in all where text.isEmpty || chat.topic.localizedCaseInsensitiveContains(text) {
            items.append(Result(id: "s" + chat.id, title: chat.topic, detail: store.sideDraftTextBySession[chat.id] ?? chat.distilledSummary ?? LocalTimestampFormatter.dialogueHeader(from: chat.updatedAt, isZh: zh), symbol: "arrow.triangle.branch") {
                close(); store.sideSearchTarget = nil; store.openSideChat(id: chat.id)
            })
        }
        if !sideOnly {
            for file in files.prefix(10) {
                items.append(Result(id: "f" + file.path, title: file.basename, detail: file.path, symbol: "doc") {
                    close(); store.isSideChatOpen = false; store.inspectorPath = file.path
                })
            }
            for work in store.workSessions where !text.isEmpty && work.title.localizedCaseInsensitiveContains(text) {
                items.append(Result(id: "w" + work.id, title: work.title, detail: workStatus(work.status, zh), symbol: "circle.dashed") {
                    close(); store.isSideChatOpen = false; store.openHub(section: .inbox); store.inspectorTask = work
                })
            }
            for memory in store.memories where !text.isEmpty && memory.content.localizedCaseInsensitiveContains(text) {
                items.append(Result(id: "m" + memory.id, title: memory.content, detail: zh ? "长期记忆" : "Memory", symbol: "pencil.line") {
                    close(); store.isSideChatOpen = false; store.inspectorMemory = memory.id
                })
            }
        }
        if text.isEmpty {
            if sideOnly { return items }
            items = Array(items.prefix(3))
            if let main = store.mainMessages.last(where: { !$0.content.isEmpty }) {
                items.insert(Result(id: main.id, title: zh ? "主对话" : "Conversation", detail: main.content, symbol: "bubble.left") {
                    close(); store.isHubOpen = false; store.isSideChatOpen = false
                    Task { await store.jumpToMainMessage(id: main.id) }
                }, at: 0)
            }
            return Array(items.prefix(3))
        }
        for hit in matches where !sideOnly || hit.isSideChat == true {
            let title = hit.isSideChat == true ? (hit.sessionTitle ?? (zh ? "旁聊" : "Side chat")) : (zh ? "主对话" : "Conversation")
            items.append(Result(id: "h" + hit.message.id, title: title, detail: hit.snippet ?? hit.message.content, symbol: hit.isSideChat == true ? "arrow.triangle.branch" : "bubble.left") {
                close(); store.isHubOpen = false
                if hit.isSideChat != true { store.isSideChatOpen = false }
                Task { await store.jumpToSearchHit(hit) }
            })
        }
        return items
    }

    var body: some View {
        let list = results
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                Image(systemName: "magnifyingglass").foregroundStyle(MoriStyle.quiet)
                TextField(sideOnly ? (zh ? "搜索旁聊" : "Search side chats") : (zh ? "搜索对话、文件、任务与记忆" : "Search chats, files, tasks and memories"), text: $query)
                    .textFieldStyle(.plain).font(.system(size: sideOnly ? 13 : 15)).focused($focused)
                    .onSubmit { if list.indices.contains(cursor) { list[cursor].open() } }
                    .onKeyPress(.upArrow) { cursor = max(0, cursor - 1); return .handled }
                    .onKeyPress(.downArrow) { cursor = min(max(0, list.count - 1), cursor + 1); return .handled }
                    .onKeyPress(.escape) { if query.isEmpty { close() } else { query = "" }; return .handled }
                if working { ProgressView().controlSize(.mini) }
                if !query.isEmpty { MoriIconButton(symbol: "xmark.circle.fill", label: zh ? "清空" : "Clear") { query = ""; focused = true } }
                if !sideOnly { Button(zh ? "取消" : "Cancel", action: close).buttonStyle(.plain).foregroundStyle(MoriStyle.quiet) }
            }.padding(.horizontal, 18).frame(height: sideOnly ? 42 : 56)
            if list.isEmpty {
                Text(failed ? (zh ? "搜索失败，请稍后再试" : "Search failed") : working ? "" : text.isEmpty ? (zh ? "暂无记录" : "No history") : (zh ? "没有找到相关内容" : "No matches"))
                    .font(.callout).foregroundStyle(MoriStyle.quiet).padding(20)
                if sideOnly { Spacer() }
            } else {
                ScrollViewReader { reader in
                    ScrollView {
                        LazyVStack(spacing: 1) {
                            ForEach(Array(list.enumerated()), id: \.element.id) { i, item in
                                Button(action: item.open) {
                                    HStack(spacing: 11) {
                                        Image(systemName: item.symbol).frame(width: 18).foregroundStyle(MoriStyle.secondary)
                                        VStack(alignment: .leading, spacing: 4) {
                                            highlighted(item.title).font(.system(size: 13, weight: .medium)).lineLimit(1)
                                            highlighted(item.detail).font(.system(size: 11.5)).lineLimit(1).foregroundStyle(MoriStyle.quiet)
                                        }
                                        Spacer(minLength: 0)
                                    }.frame(height: 51).padding(.horizontal, 10).contentShape(Rectangle())
                                }.buttonStyle(MoriRowStyle(selected: i == cursor && focused)).id(i)
                            }
                        }.padding(.horizontal, 8).padding(.bottom, 9)
                    }.onChange(of: cursor) { reader.scrollTo(cursor) }
                }.frame(height: sideOnly ? nil : min(373, CGFloat(list.count * 52 + 10)))
            }
        }.frame(maxWidth: .infinity).background(MoriStyle.canvas)
        .animation(still ? nil : .easeInOut(duration: sideOnly ? 0.205 : 0.245), value: list.count)
        .onAppear { focused = true }
        .task(id: query) {
            cursor = 0; matches = []; files = []; failed = false; working = false
            let q = text
            guard !q.isEmpty, let sid = store.mainSession?.id else { return }
            working = true
            defer { if !Task.isCancelled { working = false } }
            do {
                try await Task.sleep(for: .milliseconds(180))
                let values = try await store.api.searchMessages(baseURL: store.serverURL, sessionId: sid, query: q, limit: sideOnly ? 50 : 30, sideOnly: sideOnly)
                try Task.checkCancellation(); matches = values
                if !sideOnly {
                    let result = try await store.api.listWorkspaceFiles(baseURL: store.serverURL, query: q)
                    try Task.checkCancellation(); files = result.files
                }
            } catch { if !Task.isCancelled { failed = true } }
        }
    }
}

struct MoriSideHeader: View {
    @ObservedObject var store: CompanionStore
    let close: () -> Void
    private var zh: Bool { store.language == .zh }
    var body: some View {
        HStack(spacing: 6) {
            if !store.sideHistoryVisible {
                MoriIconButton(symbol: "chevron.left", label: zh ? "旁聊历史" : "Side chats") { store.sideHistoryVisible = true; store.isDistillOpen = false }
            }
            Text(store.sideHistoryVisible ? (zh ? "旁聊" : "Side chats") : store.activeSideChat?.topic ?? "")
                .font(.system(size: 13.5, weight: .medium)).lineLimit(1)
            Spacer(minLength: 0)
            if store.sideHistoryVisible {
                MoriIconButton(symbol: "plus", label: zh ? "新旁聊" : "New side chat") { store.presentNewSideChat(anchorMessageId: nil, anchorQuote: nil) }
            } else if store.status?.chatControls == true {
                Button(zh ? "带回主对话" : "Bring back") { store.isDistillOpen.toggle() }
                    .font(.system(size: 12)).buttonStyle(.plain).foregroundStyle(MoriStyle.secondary)
                    .disabled(store.activeSideMessages.isEmpty || store.isSendingSide)
            }
            MoriIconButton(symbol: "xmark", label: zh ? "关闭旁聊" : "Close", action: close)
        }.frame(height: 60).padding(.horizontal, 14)
    }
}

struct MoriTakeaway: View {
    @ObservedObject var store: CompanionStore
    let id: String
    @State private var busy = false
    @State private var error: String?
    private var zh: Bool { store.language == .zh }
    private var draft: String { store.takeawayDrafts[id] ?? "" }
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(zh ? "仅带回下面的内容，不写入长期记忆。" : "Only this text is shared, not saved to memory.").font(.caption).foregroundStyle(MoriStyle.quiet)
            TextField(zh ? "写下结论，或先生成摘要…" : "Type or generate a summary…", text: Binding(get: { draft }, set: { store.takeawayDrafts[id] = $0 }), axis: .vertical)
                .lineLimit(2...6).textFieldStyle(.plain).font(.system(size: 13.5)).disabled(busy)
            if let error { Text(error).font(.caption).foregroundStyle(.red) }
            HStack {
                Button(zh ? "生成摘要" : "Summarize") { submit(preview: true) }.disabled(!draft.isEmpty)
                if busy { ProgressView().controlSize(.small) }
                Spacer()
                Button(zh ? "取消" : "Cancel") { store.isDistillOpen = false }
                Button(zh ? "确认带回" : "Confirm") { submit(preview: false) }.foregroundStyle(store.accent.color)
                    .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || draft.count > 5000)
            }.foregroundStyle(MoriStyle.secondary).disabled(busy || store.isDistillingActiveSide || store.isSendingSide).buttonStyle(.plain).font(.system(size: 12))
        }.padding(.horizontal, 20).padding(.bottom, 16)
    }
    private func submit(preview: Bool) {
        let base = store.serverURL, text = draft
        busy = true; error = nil
        store.distillingSideSessionIds.insert(id)
        Task {
            defer { busy = false; store.distillingSideSessionIds.remove(id) }
            do {
                if preview {
                    let value = try await store.api.previewTakeaway(baseURL: base, sessionId: id)
                    if store.serverURL == base && draft == text { store.takeawayDrafts[id] = value }
                } else {
                    let result = try await store.api.bringBack(baseURL: base, sessionId: id, text: text)
                    guard store.serverURL == base else { return }
                    if let index = store.sideChats.firstIndex(where: { $0.id == id }) { store.sideChats[index] = result }
                    store.takeawayDrafts[id] = nil
                    if store.activeSideChatId == id { store.isDistillOpen = false; store.isHubOpen = false }
                }
            } catch { self.error = error.localizedDescription }
        }
    }
}

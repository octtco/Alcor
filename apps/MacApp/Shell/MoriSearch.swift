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
    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @AppStorage("mori.reduceMotion") private var appReduce = false
    private var still: Bool { sysReduce || appReduce }
    private var zh: Bool { store.language == .zh }
    private var text: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var terms: [String] { text.split(whereSeparator: \.isWhitespace).map(String.init).filter { !$0.isEmpty } }
    private struct Result: Identifiable {
        let id: String, category: String, title: String, detail: String, symbol: String
        let open: () -> Void
    }
    private func close() {
        if sideOnly { store.sideHistoryVisible = false; if store.activeSideChat == nil { store.isSideChatOpen = false } }
        else { store.isSearchOpen = false }
    }
    private func highlighted(_ string: String) -> Text {
        let tokens = terms
        guard !tokens.isEmpty, !string.isEmpty else { return Text(string) }
        var ranges: [Range<String.Index>] = []
        for token in tokens {
            var start = string.startIndex
            while start < string.endIndex,
                  let found = string.range(of: token, options: .caseInsensitive, range: start..<string.endIndex) {
                ranges.append(found)
                start = found.upperBound
            }
        }
        guard !ranges.isEmpty else { return Text(string) }
        ranges.sort { $0.lowerBound < $1.lowerBound }
        var merged: [Range<String.Index>] = []
        for r in ranges {
            if let last = merged.last, r.lowerBound <= last.upperBound {
                merged[merged.count - 1] = last.lowerBound..<max(last.upperBound, r.upperBound)
            } else {
                merged.append(r)
            }
        }
        var result = Text("")
        var pos = string.startIndex
        for r in merged {
            if pos < r.lowerBound { result = result + Text(string[pos..<r.lowerBound]) }
            result = result + Text(string[r]).foregroundColor(store.accent.textColor).fontWeight(.semibold)
            pos = r.upperBound
        }
        if pos < string.endIndex { result = result + Text(string[pos..<string.endIndex]) }
        return result
    }
    private func matchesAll(_ candidate: String) -> Bool {
        let tokens = terms
        guard !tokens.isEmpty else { return true }
        return tokens.allSatisfy { candidate.localizedCaseInsensitiveContains($0) }
    }
    private var results: [Result] {
        var items: [Result] = []
        let allSides = store.sideChats.sorted { ($0.updatedAt ?? "") > ($1.updatedAt ?? "") }
        if text.isEmpty {
            if sideOnly {
                return allSides.map { chat in
                    Result(id: "s" + chat.id, category: zh ? "旁聊" : "Side chats", title: chat.topic,
                           detail: store.sideDraftTextBySession[chat.id] ?? chat.distilledSummary ?? LocalTimestampFormatter.dialogueHeader(from: chat.updatedAt, isZh: zh),
                           symbol: "arrow.triangle.branch") {
                        close(); store.sideSearchTarget = nil; store.openSideChat(id: chat.id)
                    }
                }
            }
            if let main = store.mainMessages.last(where: { !$0.content.isEmpty }) {
                items.append(Result(id: "main" + main.id, category: zh ? "最近" : "Recent", title: zh ? "主对话" : "Conversation", detail: main.content, symbol: "bubble.left") {
                    close(); store.isHubOpen = false; store.isSideChatOpen = false
                    Task { await store.jumpToMainMessage(id: main.id) }
                })
            }
            if let file = store.workspaceFiles.sorted(by: { $0.updatedAt > $1.updatedAt }).first {
                items.append(Result(id: "rf" + file.path, category: zh ? "最近" : "Recent", title: file.basename, detail: file.path, symbol: "doc") {
                    close(); store.isSideChatOpen = false; store.inspectorPath = file.path
                })
            }
            if let chat = allSides.first {
                items.append(Result(id: "rs" + chat.id, category: zh ? "最近" : "Recent", title: chat.topic,
                                    detail: store.sideDraftTextBySession[chat.id] ?? chat.distilledSummary ?? LocalTimestampFormatter.dialogueHeader(from: chat.updatedAt, isZh: zh),
                                    symbol: "arrow.triangle.branch") {
                    close(); store.sideSearchTarget = nil; store.openSideChat(id: chat.id)
                })
            }
            if items.count < 3, let work = store.workSessions.first(where: { ["active", "running", "waiting_user"].contains($0.status) }) ?? store.workSessions.first {
                items.append(Result(id: "rw" + work.id, category: zh ? "最近" : "Recent", title: work.title, detail: workStatus(work.status, zh), symbol: "circle.dashed") {
                    close(); store.isSideChatOpen = false; store.openHub(section: .inbox); store.inspectorTask = work
                })
            }
            return Array(items.prefix(3))
        }

        if !sideOnly {
            for file in files.prefix(8) {
                items.append(Result(id: "f" + file.path, category: zh ? "文件" : "Files", title: file.basename, detail: file.path, symbol: "doc") {
                    close(); store.isSideChatOpen = false; store.inspectorPath = file.path
                })
            }
        }
        for chat in allSides where matchesAll(chat.topic + " " + (chat.distilledSummary ?? "")) {
            items.append(Result(id: "s" + chat.id, category: zh ? "旁聊" : "Side chats", title: chat.topic,
                                detail: store.sideDraftTextBySession[chat.id] ?? chat.distilledSummary ?? LocalTimestampFormatter.dialogueHeader(from: chat.updatedAt, isZh: zh),
                                symbol: "arrow.triangle.branch") {
                close(); store.sideSearchTarget = nil; store.openSideChat(id: chat.id)
            })
        }
        if !sideOnly {
            for work in store.workSessions where matchesAll(work.title) {
                items.append(Result(id: "w" + work.id, category: zh ? "任务" : "Tasks", title: work.title, detail: workStatus(work.status, zh), symbol: "circle.dashed") {
                    close(); store.isSideChatOpen = false; store.openHub(section: .inbox); store.inspectorTask = work
                })
            }
            for memory in store.memories where matchesAll(memory.content) {
                items.append(Result(id: "m" + memory.id, category: zh ? "记忆" : "Memory", title: memory.content, detail: zh ? "长期记忆" : "Memory", symbol: "pencil.line") {
                    close(); store.isSideChatOpen = false; store.inspectorMemory = memory.id
                })
            }
        }
        for hit in matches where !sideOnly || hit.isSideChat == true {
            let title = hit.isSideChat == true ? (hit.sessionTitle ?? (zh ? "旁聊" : "Side chat")) : (zh ? "主对话" : "Conversation")
            items.append(Result(id: "h" + hit.message.id, category: zh ? "对话" : "Messages", title: title, detail: hit.snippet ?? hit.message.content, symbol: hit.isSideChat == true ? "arrow.triangle.branch" : "bubble.left") {
                close(); store.isHubOpen = false
                if hit.isSideChat != true { store.isSideChatOpen = false }
                Task { await store.jumpToSearchHit(hit) }
            })
        }
        return items
    }

    var body: some View {
        let list = results
        let showGroups = !sideOnly && !text.isEmpty
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                Image(systemName: "magnifyingglass").font(.system(size: 13.5, weight: .light)).foregroundStyle(MoriStyle.quiet)
                TextField(sideOnly ? (zh ? "搜索旁聊" : "Search side chats") : (zh ? "搜索对话、文件、任务与记忆" : "Search chats, files, tasks and memories"), text: $query)
                    .textFieldStyle(.plain).font(.system(size: sideOnly ? 13 : 15)).focused($focused)
                    .onSubmit { if list.indices.contains(cursor) { list[cursor].open() } }
                    .onKeyPress(.upArrow) { cursor = max(0, cursor - 1); return .handled }
                    .onKeyPress(.downArrow) { cursor = min(max(0, list.count - 1), cursor + 1); return .handled }
                if working { ProgressView().controlSize(.mini) }
                if !query.isEmpty { MoriIconButton(symbol: "xmark", label: zh ? "清空" : "Clear") { query = ""; focused = true } }
                if !sideOnly { Button(zh ? "取消" : "Cancel", action: close).buttonStyle(.plain).font(.system(size: 12.5)).foregroundStyle(MoriStyle.quiet) }
            }.padding(.horizontal, 18).frame(height: sideOnly ? 42 : 56)
            if list.isEmpty {
                Text(failed ? (zh ? "搜索失败，请稍后再试" : "Search failed") : working ? "" : text.isEmpty ? (zh ? "暂无记录" : "No history") : (zh ? "没有找到相关内容" : "No matches"))
                    .font(.callout).foregroundStyle(MoriStyle.quiet).padding(20)
                if sideOnly { Spacer() }
            } else {
                ScrollViewReader { reader in
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 1) {
                            ForEach(Array(list.enumerated()), id: \.element.id) { i, item in
                                if showGroups && (i == 0 || list[i - 1].category != item.category) {
                                    Text(item.category)
                                        .font(.system(size: 11, weight: .medium))
                                        .foregroundStyle(MoriStyle.quiet)
                                        .padding(.horizontal, 12).padding(.top, i == 0 ? 4 : 10).padding(.bottom, 3)
                                }
                                Button(action: item.open) {
                                    HStack(spacing: 11) {
                                        Image(systemName: item.symbol).font(.system(size: 13.5, weight: .light)).frame(width: 18).foregroundStyle(MoriStyle.secondary)
                                        VStack(alignment: .leading, spacing: 3) {
                                            highlighted(item.title).font(.system(size: 13, weight: .medium)).lineLimit(1)
                                            highlighted(item.detail).font(.system(size: 11.5)).lineLimit(1).foregroundStyle(MoriStyle.quiet)
                                        }
                                        Spacer(minLength: 0)
                                    }.frame(height: 50).padding(.horizontal, 10).contentShape(Rectangle())
                                }
                                .buttonStyle(MoriRowStyle(selected: i == cursor))
                                .onHover { if $0 { cursor = i } }
                                .id(i)
                            }
                        }.padding(.horizontal, 8).padding(.bottom, 9)
                    }.onChange(of: cursor) { reader.scrollTo(cursor) }
                }.frame(height: sideOnly ? nil : min(392, CGFloat(list.count * 52 + (showGroups ? 36 : 10))))
            }
        }
        .frame(maxWidth: .infinity)
        .background(sideOnly ? MoriStyle.canvas : MoriStyle.elevated)
        .overlay {
            if !sideOnly {
                RoundedRectangle(cornerRadius: 19, style: .continuous).strokeBorder(MoriStyle.line, lineWidth: 0.75)
            }
        }
        .onKeyPress(.escape) {
            if query.isEmpty { close() } else { query = ""; focused = true }
            return .handled
        }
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
    var height: CGFloat = 60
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
                    .font(.system(size: 12)).buttonStyle(.plain).foregroundStyle(store.isDistillOpen ? store.accent.textColor : MoriStyle.secondary)
                    .disabled(store.activeSideMessages.isEmpty || store.isSendingSide)
            }
            MoriIconButton(symbol: "xmark", label: zh ? "关闭旁聊" : "Close", action: close)
        }.frame(height: height).padding(.horizontal, 14)
    }
}

struct MoriTakeaway: View {
    @ObservedObject var store: CompanionStore
    let id: String
    @State private var busy = false
    @State private var error: String?
    private var zh: Bool { store.language == .zh }
    private var draft: String { store.takeawayDrafts[id] ?? "" }
    private var canSubmit: Bool {
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        return !trimmed.isEmpty && trimmed.count <= 5000 && !busy && !store.isDistillingActiveSide && !store.isSendingSide
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(zh ? "仅带回下面的内容，不写入长期记忆。" : "Only this text is shared, not saved to memory.").font(.caption).foregroundStyle(MoriStyle.quiet)
            TextField(zh ? "写下结论，或先生成摘要…" : "Type or generate a summary…", text: Binding(get: { draft }, set: { store.takeawayDrafts[id] = $0 }), axis: .vertical)
                .lineLimit(2...6).textFieldStyle(.plain).font(.system(size: 13.5)).disabled(busy)
                .padding(.horizontal, 12).padding(.vertical, 9)
                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            if let error { Text(error).font(.caption).foregroundStyle(MoriStyle.danger) }
            HStack(spacing: 12) {
                Button(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? (zh ? "生成摘要" : "Summarize") : (zh ? "重新生成" : "Regenerate")) {
                    submit(preview: true)
                }
                if busy { ProgressView().controlSize(.mini) }
                Spacer()
                Button(zh ? "取消" : "Cancel") { store.isDistillOpen = false }
                Button { submit(preview: false) } label: {
                    Text(zh ? "确认带回" : "Confirm")
                        .padding(.horizontal, 13).frame(height: 27)
                        .foregroundStyle(canSubmit ? MoriStyle.canvas : MoriStyle.quiet)
                        .background(canSubmit ? MoriStyle.ink : MoriStyle.bubble, in: Capsule())
                }
                .disabled(!canSubmit)
            }.foregroundStyle(MoriStyle.secondary).disabled(busy || store.isDistillingActiveSide || store.isSendingSide).buttonStyle(.plain).font(.system(size: 12))
        }.padding(.horizontal, 16).padding(.bottom, 14)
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
                    if store.serverURL == base { store.takeawayDrafts[id] = value }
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

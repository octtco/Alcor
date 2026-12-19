#if os(iOS)
import SwiftUI

struct MoriIOSSearch: View {
    @ObservedObject var store: CompanionStore
    @ObservedObject var router: MoriIOSRouter
    let sideOnly: Bool
    let onClose: () -> Void

    @Environment(\.recordMoriVisit) private var recordVisit
    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @AppStorage("mori.reduceMotion") private var appReduce = false

    @State private var remoteMatches: [MessageSearchHitDTO] = []
    @State private var remoteFiles: [WorkspaceFileItemDTO] = []
    @State private var remoteResultsVersion: Int = 0
    @State private var isSearching = false
    @State private var searchFailed = false
    @State private var resultsCache = SearchResultsCache()
    @FocusState private var fieldFocused: Bool

    private var still: Bool { sysReduce || appReduce }
    private var zh: Bool { store.language == .zh }

    private var queryBinding: Binding<String> {
        Binding(
            get: { sideOnly ? router.sideSearchQuery : router.searchQuery },
            set: { value in
                if sideOnly { router.sideSearchQuery = value }
                else { router.searchQuery = value }
            }
        )
    }

    private var queryText: String {
        queryBinding.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var terms: [String] {
        queryText.split(whereSeparator: \.isWhitespace).map(String.init).filter { !$0.isEmpty }
    }

    private struct SearchItem: Identifiable {
        let id: String
        let category: String
        let title: String
        let detail: String
        let tag: String
        let symbol: String
        let titleMatchRank: Int
        let open: () -> Void
    }

    private struct SearchCacheKey: Equatable {
        let queryText: String
        let sideOnly: Bool
        let zh: Bool
        let remoteResultsVersion: Int
        let sideChats: [SideChatDTO]
        let workspaceFiles: [WorkspaceFileItemDTO]
        let approvals: [ApprovalDTO]
        let workSessions: [SessionDTO]
        let cognitiveDocs: [CognitiveDocDTO]
        let memories: [MemoryDTO]
        let sideDraftTextBySession: [String: String]
        let sideMessagesBySession: [String: [MessageDTO]]
        let mainMessages: [MessageDTO]
    }

    private final class SearchResultsCache {
        var key: SearchCacheKey?
        var items: [SearchItem] = []
    }

    private func cachedResults() -> [SearchItem] {
        let key = SearchCacheKey(
            queryText: queryText,
            sideOnly: sideOnly,
            zh: zh,
            remoteResultsVersion: remoteResultsVersion,
            sideChats: store.sideChats,
            workspaceFiles: sideOnly ? [] : store.workspaceFiles,
            approvals: sideOnly ? [] : store.approvals,
            workSessions: sideOnly ? [] : store.workSessions,
            cognitiveDocs: sideOnly ? [] : store.cognitiveDocs,
            memories: sideOnly ? [] : store.memories,
            sideDraftTextBySession: store.sideDraftTextBySession,
            sideMessagesBySession: store.sideMessagesBySession,
            mainMessages: sideOnly ? [] : store.mainMessages
        )
        if resultsCache.key == key {
            return resultsCache.items
        }
        let items = buildResults()
        resultsCache.key = key
        resultsCache.items = items
        return items
    }

    var body: some View {
        let list = cachedResults()
        let showCategoryHeaders = !sideOnly && !queryText.isEmpty

        VStack(alignment: .leading, spacing: 0) {
            // Frameless iPhone 05 search bar (57pt min height)
            HStack(spacing: 10) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 18, weight: .regular))
                    .foregroundStyle(store.accent.textColor)

                TextField(
                    sideOnly ? (zh ? "搜索旁聊…" : "Search side chats…") : (zh ? "搜索 Alcor…" : "Search Alcor…"),
                    text: queryBinding
                )
                .textFieldStyle(.plain)
                .font(.system(size: 16))
                .foregroundStyle(MoriStyle.ink)
                .tint(store.accent.color)
                .submitLabel(.search)
                .focused($fieldFocused)
                .onSubmit {
                    if let first = list.first {
                        first.open()
                    }
                }

                if isSearching {
                    ProgressView().controlSize(.mini)
                }

                if !queryBinding.wrappedValue.isEmpty {
                    Button {
                        ChromaticHaptics.soft()
                        queryBinding.wrappedValue = ""
                        fieldFocused = true
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 13, weight: .medium))
                            .foregroundStyle(MoriStyle.quiet)
                            .frame(width: 34, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(zh ? "清空" : "Clear")
                }

                Button {
                    ChromaticHaptics.soft()
                    fieldFocused = false
                    NativeKeyboard.dismiss()
                    onClose()
                } label: {
                    Text(zh ? "取消" : "Cancel")
                        .font(.system(size: 14))
                        .foregroundStyle(MoriStyle.secondary)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 20)
            .frame(minHeight: 57)

            ScrollView(.vertical, showsIndicators: false) {
                LazyVStack(alignment: .leading, spacing: 0) {
                    sectionHeading(
                        queryText.isEmpty
                            ? (sideOnly ? (zh ? "全部旁聊" : "All side chats") : (zh ? "最近使用" : "Recent"))
                            : (zh ? "\(list.count) 项结果" : "\(list.count) results")
                    )

                    if list.isEmpty {
                        emptyPlaceholder
                    } else {
                        ForEach(Array(list.enumerated()), id: \.element.id) { idx, item in
                            if showCategoryHeaders && (idx == 0 || list[idx - 1].category != item.category) {
                                Text(item.category)
                                    .font(.system(size: 12.5, weight: .medium))
                                    .foregroundStyle(MoriStyle.quiet)
                                    .padding(.top, idx == 0 ? 4 : 16)
                                    .padding(.bottom, 4)
                            }
                            resultRow(item)
                        }
                    }
                }
                .padding(.horizontal, 20)
                .padding(.bottom, 28)
            }
            .scrollIndicators(.hidden)
            .scrollDismissesKeyboard(.interactively)
        }
        .background(MoriStyle.canvas.ignoresSafeArea())
        .onAppear {
            if queryText.isEmpty {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.06) {
                    fieldFocused = true
                }
            }
        }
        .task(id: queryText) {
            if !remoteMatches.isEmpty || !remoteFiles.isEmpty {
                remoteMatches = []
                remoteFiles = []
                remoteResultsVersion &+= 1
            }
            searchFailed = false
            isSearching = false
            let q = queryText
            guard !q.isEmpty, let sid = store.mainSession?.id else { return }
            isSearching = true
            defer { if !Task.isCancelled { isSearching = false } }
            do {
                try await Task.sleep(for: .milliseconds(180))
                let hits = try await store.api.searchMessages(
                    baseURL: store.serverURL,
                    sessionId: sid,
                    query: q,
                    limit: sideOnly ? 50 : 30,
                    sideOnly: sideOnly
                )
                try Task.checkCancellation()
                remoteMatches = hits
                remoteResultsVersion &+= 1
                if !sideOnly {
                    let fileList = try await store.api.listWorkspaceFiles(baseURL: store.serverURL, query: q)
                    try Task.checkCancellation()
                    remoteFiles = fileList.files
                    remoteResultsVersion &+= 1
                }
            } catch {
                if !Task.isCancelled {
                    searchFailed = true
                }
            }
        }
    }

    // MARK: - Subviews

    private func sectionHeading(_ title: String) -> some View {
        HStack {
            Text(title)
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(MoriStyle.quiet)
            Spacer(minLength: 0)
        }
        .frame(minHeight: 38)
    }

    private var emptyPlaceholder: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(
                searchFailed
                    ? (zh ? "搜索失败，请稍后再试" : "Search failed, please try again")
                    : isSearching
                        ? (zh ? "正在搜索…" : "Searching…")
                        : queryText.isEmpty
                            ? (sideOnly ? (zh ? "暂无旁聊记录" : "No side chats yet") : (zh ? "暂无最近使用" : "Nothing recent yet"))
                            : (zh ? "没有找到相关内容" : "No matching results")
            )
            .font(.system(size: 14.5))
            .foregroundStyle(MoriStyle.quiet)
            .padding(.top, 12)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func resultRow(_ item: SearchItem) -> some View {
        let showDetail = !queryText.isEmpty || sideOnly
        return Button {
            ChromaticHaptics.soft()
            fieldFocused = false
            NativeKeyboard.dismiss()
            item.open()
        } label: {
            HStack(spacing: 12) {
                Image(systemName: item.symbol)
                    .font(.system(size: 16.5, weight: .light))
                    .foregroundStyle(MoriStyle.secondary)
                    .frame(width: 20)

                VStack(alignment: .leading, spacing: 3) {
                    highlighted(item.title, fontSize: 14.5)
                        .font(.system(size: 14.5, weight: sideOnly ? .medium : .regular))
                        .foregroundStyle(MoriStyle.ink)
                        .lineLimit(1)
                    if showDetail && !item.detail.isEmpty {
                        highlighted(snippetAroundMatch(item.detail), fontSize: 12.5)
                            .font(.system(size: 12.5))
                            .foregroundStyle(MoriStyle.quiet)
                            .lineLimit(1)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                if !sideOnly && !item.tag.isEmpty {
                    Text(item.tag)
                        .font(.system(size: 12))
                        .foregroundStyle(MoriStyle.quiet)
                        .lineLimit(1)
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 9)
            .frame(minHeight: 47)
            .contentShape(Rectangle())
        }
        .buttonStyle(MoriRowStyle())
        .padding(.horizontal, -8)
    }

    // MARK: - Highlighting & Contextual Snippets

    private func snippetAroundMatch(_ raw: String) -> String {
        let clean = raw.replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespacesAndNewlines)
        guard let firstTerm = terms.first,
              let range = clean.range(of: firstTerm, options: .caseInsensitive) else {
            return clean
        }
        let dist = clean.distance(from: clean.startIndex, to: range.lowerBound)
        guard dist > 9 else { return clean }
        let start = clean.index(range.lowerBound, offsetBy: -5, limitedBy: clean.startIndex) ?? clean.startIndex
        return "…" + String(clean[start...])
    }

    private func highlighted(_ string: String, fontSize: CGFloat) -> Text {
        let tokens = terms
        guard !tokens.isEmpty, !string.isEmpty else { return Text(string) }
        var ranges: [Range<String.Index>] = []
        for token in tokens {
            var pos = string.startIndex
            while pos < string.endIndex,
                  let found = string.range(of: token, options: .caseInsensitive, range: pos..<string.endIndex) {
                ranges.append(found)
                pos = found.upperBound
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
        var attributed = AttributedString(string)
        let highlightFont = Font.system(size: fontSize, weight: .medium)
        let highlightColor = store.accent.textColor
        for r in merged {
            if let start = AttributedString.Index(r.lowerBound, within: attributed),
               let end = AttributedString.Index(r.upperBound, within: attributed) {
                attributed[start..<end].foregroundColor = highlightColor
                attributed[start..<end].font = highlightFont
            }
        }
        return Text(attributed)
    }

    private func matchesAll(_ candidate: String) -> Bool {
        let tokens = terms
        guard !tokens.isEmpty else { return true }
        return tokens.allSatisfy { candidate.localizedCaseInsensitiveContains($0) }
    }

    private func titleRank(_ title: String) -> Int {
        let tokens = terms
        guard !tokens.isEmpty else { return 0 }
        return tokens.allSatisfy { title.localizedCaseInsensitiveContains($0) } ? 0 : 1
    }

    // MARK: - Search Result Assembly

    private func buildResults() -> [SearchItem] {
        let sortedSides = store.sideChats.sorted { ($0.updatedAt ?? "") > ($1.updatedAt ?? "") }

        if queryText.isEmpty {
            if sideOnly {
                return sortedSides.map { side in
                    let draft = store.sideDraftTextBySession[side.sessionId]?.trimmingCharacters(in: .whitespacesAndNewlines)
                    let detail = (draft?.isEmpty == false ? (zh ? "草稿 · \(draft!)" : "Draft · \(draft!)") : nil)
                        ?? side.distilledSummary
                        ?? store.sideMessagesBySession[side.sessionId]?.last?.content
                        ?? LocalTimestampFormatter.dialogueHeader(from: side.updatedAt, isZh: zh)
                    return SearchItem(
                        id: "side:\(side.sessionId)",
                        category: zh ? "旁聊" : "Side chats",
                        title: side.topic,
                        detail: detail,
                        tag: zh ? "旁聊" : "Side chat",
                        symbol: "arrow.triangle.branch",
                        titleMatchRank: 0
                    ) {
                        recordVisit(.side(side.sessionId))
                        store.sideSearchTarget = nil
                        router.openSideChat(id: side.sessionId, in: store)
                    }
                }
            }

            // Global empty query: recent 3 items
            var recent: [SearchItem] = []
            let sortedFiles = store.workspaceFiles.sorted { $0.updatedAt > $1.updatedAt }
            if let file = sortedFiles.first {
                recent.append(SearchItem(
                    id: "recent-file:\(file.path)",
                    category: zh ? "最近使用" : "Recent",
                    title: file.basename,
                    detail: file.path,
                    tag: zh ? "文件" : "File",
                    symbol: file.symbol,
                    titleMatchRank: 0
                ) {
                    recordVisit(.file(file.path))
                    router.push(file.isImage ? .photo(path: file.path) : .file(path: file.path))
                })
            }
            if let side = sortedSides.first {
                recent.append(SearchItem(
                    id: "recent-side:\(side.sessionId)",
                    category: zh ? "最近使用" : "Recent",
                    title: side.topic,
                    detail: side.distilledSummary ?? "",
                    tag: zh ? "旁聊" : "Side chat",
                    symbol: "arrow.triangle.branch",
                    titleMatchRank: 0
                ) {
                    recordVisit(.side(side.sessionId))
                    store.sideSearchTarget = nil
                    router.openSideChat(id: side.sessionId, in: store)
                })
            }
            if sortedFiles.count > 1 {
                let second = sortedFiles[1]
                recent.append(SearchItem(
                    id: "recent-file2:\(second.path)",
                    category: zh ? "最近使用" : "Recent",
                    title: second.basename,
                    detail: second.path,
                    tag: zh ? "文件" : "File",
                    symbol: second.symbol,
                    titleMatchRank: 0
                ) {
                    recordVisit(.file(second.path))
                    router.push(second.isImage ? .photo(path: second.path) : .file(path: second.path))
                })
            }
            if recent.count < 3, let work = store.workSessions.first(where: { ["active", "running", "paused"].contains($0.status) }) ?? store.workSessions.first {
                recent.append(SearchItem(
                    id: "recent-work:\(work.id)",
                    category: zh ? "最近使用" : "Recent",
                    title: work.title,
                    detail: workStatus(work.status, zh),
                    tag: zh ? "任务" : "Task",
                    symbol: "square.grid.2x2",
                    titleMatchRank: 0
                ) {
                    recordVisit(.work(work.id))
                    router.presentSheet(.workTask(id: work.id))
                })
            }
            if recent.count < 3, let main = store.mainMessages.last(where: { !$0.content.isEmpty }) {
                recent.append(SearchItem(
                    id: "recent-main:\(main.id)",
                    category: zh ? "最近使用" : "Recent",
                    title: zh ? "主对话" : "Main chat",
                    detail: main.content,
                    tag: zh ? "对话" : "Chat",
                    symbol: "bubble.left",
                    titleMatchRank: 0
                ) {
                    router.switchPage(.chat)
                    Task { await store.jumpToMainMessage(id: main.id) }
                })
            }
            return Array(recent.prefix(3))
        }

        var items: [SearchItem] = []

        // 1. Files
        if !sideOnly {
            var seenPaths: Set<String> = []
            let combinedFiles = remoteFiles + store.workspaceFiles.filter { matchesAll($0.basename + " " + $0.path) }
            let fileItems: [SearchItem] = combinedFiles.compactMap { file in
                guard seenPaths.insert(file.path).inserted else { return nil }
                return SearchItem(
                    id: "file:\(file.path)",
                    category: zh ? "文件" : "Files",
                    title: file.basename,
                    detail: file.path,
                    tag: zh ? "文件" : "File",
                    symbol: file.symbol,
                    titleMatchRank: titleRank(file.basename)
                ) {
                    recordVisit(.file(file.path))
                    router.push(file.isImage ? .photo(path: file.path) : .file(path: file.path))
                }
            }
            .sorted { $0.titleMatchRank < $1.titleMatchRank }
            items.append(contentsOf: fileItems.prefix(10))
        }

        // 2. Side Chats
        let sideItems: [SearchItem] = sortedSides.compactMap { side in
            let draft = store.sideDraftTextBySession[side.sessionId] ?? ""
            let haystack = "\(side.topic) \(side.distilledSummary ?? "") \(draft)"
            guard matchesAll(haystack) else { return nil }
            let detail = !draft.isEmpty ? draft : (side.distilledSummary ?? store.sideMessagesBySession[side.sessionId]?.last?.content ?? "")
            return SearchItem(
                id: "side:\(side.sessionId)",
                category: zh ? "旁聊" : "Side chats",
                title: side.topic,
                detail: detail,
                tag: zh ? "旁聊" : "Side chat",
                symbol: "arrow.triangle.branch",
                titleMatchRank: titleRank(side.topic)
            ) {
                recordVisit(.side(side.sessionId))
                store.sideSearchTarget = nil
                router.openSideChat(id: side.sessionId, in: store)
            }
        }
        .sorted { $0.titleMatchRank < $1.titleMatchRank }
        items.append(contentsOf: sideItems)

        // 3. Tasks & Pending Approvals
        if !sideOnly {
            var taskItems: [SearchItem] = []
            for app in store.approvals where app.status == "pending" && matchesAll(app.title + " " + app.summary) {
                taskItems.append(SearchItem(
                    id: "approval:\(app.id)",
                    category: zh ? "任务" : "Tasks",
                    title: app.reminderDraft != nil ? app.summary : app.title,
                    detail: app.summary,
                    tag: zh ? "任务" : "Task",
                    symbol: app.reminderDraft != nil ? "bell" : "hand.raised",
                    titleMatchRank: titleRank(app.reminderDraft != nil ? app.summary : app.title)
                ) {
                    if app.reminderDraft != nil {
                        router.presentSheet(.reminderDetail(approvalId: app.id))
                    } else {
                        router.presentSheet(.approval(id: app.id))
                    }
                })
            }
            for work in store.workSessions where matchesAll(work.title) {
                taskItems.append(SearchItem(
                    id: "work:\(work.id)",
                    category: zh ? "任务" : "Tasks",
                    title: work.title,
                    detail: workStatus(work.status, zh),
                    tag: zh ? "任务" : "Task",
                    symbol: "square.grid.2x2",
                    titleMatchRank: titleRank(work.title)
                ) {
                    recordVisit(.work(work.id))
                    router.presentSheet(.workTask(id: work.id))
                })
            }
            items.append(contentsOf: taskItems.sorted { $0.titleMatchRank < $1.titleMatchRank })

            // 4. Memory (Cognitive Vault docs + long-term memories)
            var memItems: [SearchItem] = []
            for doc in store.cognitiveDocs where matchesAll(doc.title + " " + doc.body + " " + doc.relPath) {
                memItems.append(SearchItem(
                    id: "cog:\(doc.id)",
                    category: zh ? "记忆" : "Memory",
                    title: doc.title,
                    detail: doc.body,
                    tag: zh ? "记忆" : "Memory",
                    symbol: "fanblades",
                    titleMatchRank: titleRank(doc.title)
                ) {
                    router.push(.cognitiveDoc(path: doc.relPath))
                })
            }
            for mem in store.memories where matchesAll(mem.content) {
                memItems.append(SearchItem(
                    id: "mem:\(mem.id)",
                    category: zh ? "记忆" : "Memory",
                    title: mem.content,
                    detail: zh ? "长期记忆" : "Memory",
                    tag: zh ? "记忆" : "Memory",
                    symbol: "fanblades",
                    titleMatchRank: titleRank(mem.content)
                ) {
                    recordVisit(.memory(mem.id))
                    router.push(.memory(id: mem.id))
                })
            }
            items.append(contentsOf: memItems.sorted { $0.titleMatchRank < $1.titleMatchRank }.prefix(12))
        }

        // 5. Dialogue Messages (remote searchMessages + local fallback)
        var seenMsgIds: Set<String> = []
        for hit in remoteMatches where !sideOnly || hit.isSideChat == true {
            guard seenMsgIds.insert(hit.message.id).inserted else { continue }
            let isSide = hit.isSideChat == true
            let title = isSide ? (hit.sessionTitle ?? (zh ? "旁聊" : "Side chat")) : (zh ? "主对话" : "Main chat")
            items.append(SearchItem(
                id: "msg:\(hit.message.id)",
                category: zh ? "对话" : "Messages",
                title: title,
                detail: hit.snippet ?? hit.message.content,
                tag: zh ? "对话" : "Chat",
                symbol: isSide ? "arrow.triangle.branch" : "bubble.left",
                titleMatchRank: 1
            ) {
                if isSide {
                    recordVisit(.side(hit.sessionId))
                    store.sideSearchTarget = hit.message.id
                    router.openSideChat(id: hit.sessionId, in: store)
                } else {
                    router.switchPage(.chat)
                    Task { await store.jumpToMainMessage(id: hit.message.id) }
                }
            })
        }

        if !sideOnly {
            for msg in store.mainMessages.reversed() where !msg.content.isEmpty && matchesAll(msg.content) {
                guard seenMsgIds.insert(msg.id).inserted else { continue }
                items.append(SearchItem(
                    id: "local-msg:\(msg.id)",
                    category: zh ? "对话" : "Messages",
                    title: msg.isUser ? (zh ? "你 · 主对话" : "You · Main chat") : "Alcor",
                    detail: msg.content,
                    tag: zh ? "对话" : "Chat",
                    symbol: "bubble.left",
                    titleMatchRank: 1
                ) {
                    router.switchPage(.chat)
                    Task { await store.jumpToMainMessage(id: msg.id) }
                })
                if seenMsgIds.count >= 24 { break }
            }
        }

        return items
    }
}
#endif

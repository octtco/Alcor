import Foundation
import SwiftUI
#if os(macOS)
import AppKit
#endif

public extension CompanionStore {
    // MARK: - Conversation history

    func loadOlderMainMessages() async -> String? {
        guard !isLoadingOlderMessages, mainHasMoreMessages, let cursor = mainOldestMessageId else { return nil }
        let firstId = mainMessages.first?.id, seq = historySeq
        isLoadingOlderMessages = true
        defer { isLoadingOlderMessages = false }
        do {
            let page = try await api.getMainChat(baseURL: serverURL, limit: 50, beforeId: cursor)
            guard seq == historySeq, page.session.id == mainSession?.id, !Task.isCancelled else { return nil }
            var seen = Set(mainMessages.map(\.id))
            mainMessages.insert(contentsOf: page.messages.filter { seen.insert($0.id).inserted }, at: 0)
            mainHasMoreMessages = page.hasMore ?? false
            mainOldestMessageId = page.oldestMessageId ?? mainMessages.first?.id
            return firstId
        } catch {
            if seq == historySeq && !Task.isCancelled { showToast(error.localizedDescription) }
            return nil
        }
    }

    func searchConversation(query: String) async {
        searchSeq &+= 1
        let seq = searchSeq, text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        searchResults = []
        guard !text.isEmpty, let sid = mainSession?.id else { isSearchingMessages = false; return }
        isSearchingMessages = true
        defer { if seq == searchSeq { isSearchingMessages = false } }
        do {
            try await Task.sleep(for: .milliseconds(250))
            guard seq == searchSeq else { return }
            let hits = try await api.searchMessages(baseURL: serverURL, sessionId: sid, query: text)
            guard seq == searchSeq, sid == mainSession?.id, !Task.isCancelled else { return }
            searchResults = hits
        } catch {
            if seq == searchSeq && !Task.isCancelled { showToast(error.localizedDescription) }
        }
    }

    func jumpToSearchHit(_ hit: MessageSearchHitDTO) async {
        isSearchOpen = false
        if hit.isSideChat == true {
            historySeq &+= 1
            let seq = historySeq
            if !sideChats.contains(where: { $0.sessionId == hit.sessionId }), let parent = mainSession?.id {
                // Bootstrap only loads the most recent 100 side chats.
                let sides = try? await api.listSideChats(baseURL: serverURL, parentSessionId: parent)
                guard seq == historySeq, let side = sides?.first(where: { $0.sessionId == hit.sessionId }) else { return }
                if !sideChats.contains(where: { $0.sessionId == hit.sessionId }) { sideChats.append(side) }
            }
            sideSearchTarget = hit.message.id
            sideHistoryVisible = false
            openSideChat(id: hit.sessionId)
            return
        }
        guard hit.sessionId == mainSession?.id else { return }
        await jumpToMainMessage(id: hit.message.id)
    }

    func jumpToMainMessage(id: String) async {
        guard !id.isEmpty, let mainId = mainSession?.id else { return }
        historySeq &+= 1
        let seq = historySeq
        if !mainMessages.contains(where: { $0.id == id }) {
            do {
                let previous = Dictionary(uniqueKeysWithValues: mainMessages.map { ($0.id, $0) })
                let page = try await api.getMainChat(baseURL: serverURL, fromId: id, contextBefore: 10)
                guard seq == historySeq, page.session.id == mainId, !Task.isCancelled else { return }
                guard page.messages.contains(where: { $0.id == id }) else {
                    showToast(language == .zh ? "消息已被替换" : "Message no longer available")
                    return
                }
                // Apply the complete timeline, then replay only local changes made during the fetch.
                let live = mainMessages.filter { previous[$0.id] != $0 || $0.systemErrorCode == "CLIENT_ERROR" }
                applyMainPage(page)
                for message in live { upsertMessage(sessionId: page.session.id, message: message) }
            } catch { showToast(error.localizedDescription); return }
        }
        let nonce = (scrollToMessageRequest?.nonce ?? 0) &+ 1
        highlightedMessageId = id
        scrollToMessageRequest = (id, nonce)
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(2))
            if self?.scrollToMessageRequest?.nonce == nonce { self?.highlightedMessageId = nil }
        }
    }

    func handleDeepLink(_ url: URL) async {
        guard url.scheme?.lowercased() == "personalagent" else { return }
        let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        let host = (components?.host ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let firstPath = url.pathComponents.first { $0 != "/" }?.lowercased() ?? ""
        let route = host.isEmpty ? firstPath : host
        let query = Dictionary(
            (components?.queryItems ?? []).compactMap { item in item.value.map { (item.name, $0) } },
            uniquingKeysWith: { _, latest in latest }
        )

        isSearchOpen = false
        isSideChatOpen = false
        isDistillOpen = false
        activeModal = nil
        presentedArtifact = nil

        switch route {
        case "inbox", "approval", "work":
            pendingDeepLinkMessageId = nil
            openHub(section: .inbox, source: "deeplink")
            if connectionState.isConnected {
                let workId = query["workId"]?.trimmingCharacters(in: .whitespacesAndNewlines)
                Task { await refreshInbox() }
                Task { await refreshWork((workId?.isEmpty == false) ? workId : nil) }
            }
        case "settings":
            pendingDeepLinkMessageId = nil
            openHub(section: .settings, source: "deeplink")
        case "files", "workspace":
            pendingDeepLinkMessageId = nil
            openHub(section: .files, source: "deeplink")
        default:
            isHubOpen = false
            if let messageId = query["messageId"]?.trimmingCharacters(in: .whitespacesAndNewlines), !messageId.isEmpty {
                pendingDeepLinkMessageId = messageId
                if mainSession != nil && connectionState.isConnected {
                    pendingDeepLinkMessageId = nil
                    await jumpToMainMessage(id: messageId)
                }
            } else {
                pendingDeepLinkMessageId = nil
            }
        }
    }

    // MARK: - Workspace files

    func refreshWorkspaceFiles(query: String? = nil) async {
        guard !isLoadingWorkspaceFiles || workspaceQuery != query else { return }
        workspaceSeq &+= 1
        let seq = workspaceSeq
        workspaceQuery = query
        isLoadingWorkspaceFiles = true
        defer { if seq == workspaceSeq { isLoadingWorkspaceFiles = false } }
        do {
            let result = try await api.listWorkspaceFiles(baseURL: serverURL, query: query)
            guard seq == workspaceSeq, !Task.isCancelled else { return }
            setIfChanged(\.workspaceRoot, result.workspaceRoot)
            setIfChanged(\.workspaceFiles, result.files)
        } catch {
            if seq == workspaceSeq && !Task.isCancelled { showToast(error.localizedDescription) }
        }
    }

    func loadWorkspaceFileDetail(path: String) async -> WorkspaceFileDetailDTO? {
        do { return try await api.getWorkspaceFile(baseURL: serverURL, path: path) }
        catch { if !Task.isCancelled { showToast(error.localizedDescription) }; return nil }
    }

    func downloadWorkspaceFileData(path: String) async -> Data? {
        do { return try await api.downloadWorkspaceFile(baseURL: serverURL, path: path) }
        catch { if !Task.isCancelled { showToast(error.localizedDescription) }; return nil }
    }

    func undoWorkspaceFile(path: String) async -> Bool {
        guard busyWorkspacePaths.insert(path).inserted else { return false }
        defer { busyWorkspacePaths.remove(path) }
        do {
            try await api.undoWorkspaceFile(baseURL: serverURL, path: path)
            isLoadingWorkspaceFiles = false
            await refreshWorkspaceFiles(query: workspaceQuery)
            return true
        } catch { showToast(error.localizedDescription); return false }
    }

    func saveWorkspaceFile(path: String, content: String) async -> WorkspaceFileDetailDTO? {
        guard busyWorkspacePaths.insert(path).inserted else { return nil }
        defer { busyWorkspacePaths.remove(path) }
        do {
            let updated = try await api.updateWorkspaceFile(baseURL: serverURL, path: path, content: content)
            isLoadingWorkspaceFiles = false
            await refreshWorkspaceFiles(query: workspaceQuery)
            return updated
        } catch {
            showToast(error.localizedDescription)
            return nil
        }
    }

    // MARK: - Attachments & Images

    func importFileURL(_ url: URL, forSideChat: Bool = false, sessionId: String? = nil) async {
        let targetSideSessionId = forSideChat ? (sessionId ?? activeSideChat?.sessionId) : nil
        guard !forSideChat || targetSideSessionId != nil else { return }
        isImportingFile = true
        defer { isImportingFile = false }
        let didAccess = url.startAccessingSecurityScopedResource()
        defer { if didAccess { url.stopAccessingSecurityScopedResource() } }
        do {
            let data = try Data(contentsOf: url)
            let imageExts: Set<String> = ["png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "tiff", "tif", "bmp"]
            if NativeImageCodec.isSupportedWireImage(data) || imageExts.contains(url.pathExtension.lowercased()) {
                await importImageDataInternal(data, filename: url.lastPathComponent, targetSideSessionId: targetSideSessionId)
                return
            }
            if data.count > 512_000 { showToast(language == .zh ? "文本文件超过 512 KB 上限" : "File exceeds 512 KB limit"); return }
            guard let text = String(data: data, encoding: .utf8), !text.contains("\0") else {
                showToast(language == .zh ? "仅支持图片或 UTF-8 文本/代码文件" : "Supports images or UTF-8 text files"); return
            }
            let imported = try await api.importUpload(baseURL: serverURL, filename: url.lastPathComponent, content: text)
            appendPendingAttachment(imported, targetSideSessionId: targetSideSessionId)
            showToast(language == .zh ? "已附带「\(imported.basename)」" : "Attached “\(imported.basename)”")
        } catch { showToast(error.localizedDescription) }
    }

    func importImageData(_ data: Data, filename: String, forSideChat: Bool = false, source: String = "picker", sessionId: String? = nil) async {
        let targetSideSessionId = forSideChat ? (sessionId ?? activeSideChat?.sessionId) : nil
        guard !forSideChat || targetSideSessionId != nil else { return }
        isImportingFile = true
        defer { isImportingFile = false }
        await importImageDataInternal(data, filename: filename, targetSideSessionId: targetSideSessionId)
    }

    private func importImageDataInternal(_ data: Data, filename: String, targetSideSessionId: String?) async {
        guard let norm = NativeImageCodec.normalizeForUpload(data, filename: filename) else {
            showToast(language == .zh ? "图片格式不受支持或超过 8 MB 限制" : "Unsupported image or > 8 MB"); return
        }
        do {
            let uploaded = try await api.importImage(baseURL: serverURL, filename: norm.filename, dataBase64: norm.data.base64EncodedString())
            WorkspaceImageCache.shared.store(data: norm.data, baseURL: serverURL, workspacePath: uploaded.workspacePath)
            if let sid = targetSideSessionId {
                var arr = pendingSideImagesBySession[sid] ?? []
                if !arr.contains(where: { $0.workspacePath == uploaded.workspacePath }) { arr.append(uploaded); pendingSideImagesBySession[sid] = arr }
            } else if !pendingMainImages.contains(where: { $0.workspacePath == uploaded.workspacePath }) { pendingMainImages.append(uploaded) }
            showToast(language == .zh ? "已附带图片「\(uploaded.basename)」" : "Attached “\(uploaded.basename)”")
        } catch { showToast(error.localizedDescription) }
    }

    @discardableResult
    func pasteClipboardImage(forSideChat: Bool = false) async -> Bool {
        let targetSideSessionId = forSideChat ? activeSideChat?.sessionId : nil
        guard !forSideChat || targetSideSessionId != nil else { return false }
        guard let pasted = NativeClipboard.readImageData() else {
            showToast(language == .zh ? "剪贴板中暂无图片" : "No image on clipboard"); return false
        }
        await importImageData(pasted.data, filename: pasted.filename, forSideChat: forSideChat, sessionId: targetSideSessionId)
        return true
    }

    func removePendingImage(_ wp: String, forSideChat: Bool = false) {
        if forSideChat, let sid = activeSideChat?.sessionId { pendingSideImagesBySession[sid]?.removeAll { $0.workspacePath == wp } }
        else if !forSideChat { pendingMainImages.removeAll { $0.workspacePath == wp } }
    }

    private func appendPendingAttachment(_ f: ImportedWorkspaceFileDTO, targetSideSessionId: String?) {
        if let sid = targetSideSessionId {
            var arr = pendingSideAttachmentsBySession[sid] ?? []
            if !arr.contains(where: { $0.workspacePath == f.workspacePath }) { arr.append(f); pendingSideAttachmentsBySession[sid] = arr }
        } else if !pendingMainAttachments.contains(where: { $0.workspacePath == f.workspacePath }) { pendingMainAttachments.append(f) }
    }

    func removePendingAttachment(_ wp: String, forSideChat: Bool = false) {
        if forSideChat, let sid = activeSideChat?.sessionId { pendingSideAttachmentsBySession[sid]?.removeAll { $0.workspacePath == wp } }
        else if !forSideChat { pendingMainAttachments.removeAll { $0.workspacePath == wp } }
    }

    private func composeWithAttachments(_ raw: String, attachments: [ImportedWorkspaceFileDTO]) -> String {
        let prompt = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !attachments.isEmpty else { return prompt }
        let lead = prompt.isEmpty ? (language == .zh ? "请阅读并结合我附带的文件回答。" : "Please read the attached file(s).") : prompt
        let blocks = attachments.map { f in
            let body = f.fullIncluded ? (f.content ?? f.preview) : f.preview
            let note = f.fullIncluded ? "（完整文本）" : "（前段预览；完整阅读请用 workspace_read）"
            return "[用户主动附带文件：\(f.basename)]\n工作区路径：\(f.workspacePath)\n大小：\(f.formattedSize) \(note)\n---\n\(body)\n---"
        }
        return ([lead] + blocks).joined(separator: "\n\n")
    }

    // MARK: - Dialogue, Steering & Side Chats

    @discardableResult
    func sendMainMessage(_ raw: String) async -> Bool {
        guard let sid = mainSession?.id else { showToast(language == .zh ? "未连接到本地服务" : "Not connected"); return false }
        return await dispatchMessage(raw, sessionId: sid, isSide: false)
    }

    @discardableResult
    func sendSideMessage(_ raw: String, sessionId: String? = nil) async -> Bool {
        guard let sid = sessionId ?? activeSideChat?.sessionId else { showToast(language == .zh ? "请先选择旁聊会话" : "No active side chat"); return false }
        return await dispatchMessage(raw, sessionId: sid, isSide: true)
    }

    func updateInlineCardValues(sessionId: String, messageId: String, digest: String, values: [String: Any], version: Int?) async {
        let key = "\(sessionId)|\(messageId)|\(digest)"
        let expectedServer = serverURL
        cardValueSaveSeq[key, default: 0] &+= 1
        let mySeq = cardValueSaveSeq[key] ?? 0
        cardValueSaveTasks[key]?.cancel()
        cardValueSaveTasks[key] = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(400))
            guard let self, !Task.isCancelled, self.serverURL == expectedServer, self.cardValueSaveSeq[key] == mySeq else { return }
            self.cardValueSaveTasks[key] = nil
            // Prefer the freshest known local card version so rapid debounced saves never reuse a stale version.
            let localMessage = (sessionId == self.mainSession?.id)
                ? self.mainMessages.first(where: { $0.id == messageId })
                : self.sideMessagesBySession[sessionId]?.first(where: { $0.id == messageId })
            let localVersion = localMessage?.metadata?["cardRecords"]?
                .objectValue?[digest]?
                .objectValue?["version"]?
                .numberValue
                .map { Int($0) }
            let trackedVersion = self.latestCardVersionByKey[key]
            let effectiveVersion = [localVersion, trackedVersion, version].compactMap { $0 }.max()
            do {
                let (status, res) = try await self.api.updateCardValues(
                    baseURL: expectedServer,
                    sessionId: sessionId,
                    messageId: messageId,
                    digest: digest,
                    values: values,
                    version: effectiveVersion
                )
                guard self.serverURL == expectedServer else { return }
                let isLatestRequest = (self.cardValueSaveSeq[key] == mySeq)
                if status == 200 {
                    let serverRecord = res.message?.metadata?["cardRecords"]?.objectValue?[digest] ?? res.record
                    if let nextVer = serverRecord?.objectValue?["version"]?.numberValue.map({ Int($0) }) {
                        self.latestCardVersionByKey[key] = max(self.latestCardVersionByKey[key] ?? 0, nextVer)
                    }
                    if isLatestRequest {
                        if let updated = res.message {
                            // Always upsert on 200 when no newer edit is pending so `metadata.cardRecords[digest].version`
                            // stays in sync even if the WebSocket `message.updated` frame was dropped.
                            self.upsertMessage(sessionId: sessionId, message: updated)
                        } else if let serverRecord {
                            self.patchLocalCardRecord(sessionId: sessionId, messageId: messageId, digest: digest, record: serverRecord)
                        }
                    }
                } else if status == 409 {
                    // Recover cleanly from optimistic concurrency conflict by syncing server state.
                    let conflictRec = res.message?.metadata?["cardRecords"]?.objectValue?[digest] ?? res.conflictRecord
                    if let nextVer = conflictRec?.objectValue?["version"]?.numberValue.map({ Int($0) }) {
                        self.latestCardVersionByKey[key] = max(self.latestCardVersionByKey[key] ?? 0, nextVer)
                    }
                    if let updated = res.message {
                        self.upsertMessage(sessionId: sessionId, message: updated)
                    } else if let conflictRecord = res.conflictRecord {
                        self.patchLocalCardRecord(sessionId: sessionId, messageId: messageId, digest: digest, record: conflictRecord)
                    } else if sessionId == self.mainSession?.id,
                              let page = try? await self.api.getMainChat(baseURL: expectedServer, limit: 50),
                              self.serverURL == expectedServer,
                              let fresh = page.messages.first(where: { $0.id == messageId }) {
                        self.upsertMessage(sessionId: sessionId, message: fresh)
                    }
                    self.showToast(res.error ?? (self.language == .zh ? "卡片已在别处更新，已同步最新状态" : "Card updated elsewhere; synced latest state"))
                } else if status == 400, let err = res.error {
                    self.showToast(err)
                }
            } catch {
                // Silent draft save failure should never interrupt reading.
            }
        }
    }

    private func patchLocalCardRecord(sessionId: String, messageId: String, digest: String, record: JSONValue) {
        let existing = (sessionId == mainSession?.id)
            ? mainMessages.first(where: { $0.id == messageId })
            : sideMessagesBySession[sessionId]?.first(where: { $0.id == messageId })
        guard let existing else { return }
        var meta = existing.metadata ?? [:]
        var records = meta["cardRecords"]?.objectValue ?? [:]
        records[digest] = record
        meta["cardRecords"] = .object(records)
        let patched = MessageDTO(
            id: existing.id,
            sessionId: existing.sessionId,
            role: existing.role,
            content: existing.content,
            status: existing.status,
            dataClass: existing.dataClass,
            metadata: meta,
            createdAt: existing.createdAt,
            updatedAt: existing.updatedAt
        )
        upsertMessage(sessionId: sessionId, message: patched)
    }

    func submitInlineCardAction(sessionId: String, messageId: String, digest: String, req: [String: Any]) async -> IntelligentCardActionOutcome {
        let key = "\(sessionId)|\(messageId)|\(digest)"
        // Cancel any pending debounced draft PATCH so it never races with the explicit action submit.
        cardValueSaveTasks[key]?.cancel()
        cardValueSaveTasks[key] = nil
        cardValueSaveSeq[key, default: 0] &+= 1
        var payload = req
        if let tracked = latestCardVersionByKey[key] {
            let reqVer = (payload["version"] as? Int) ?? (payload["version"] as? NSNumber)?.intValue
            payload["version"] = max(tracked, reqVer ?? 0)
        }
        let expectedServer = serverURL
        let locale = language == .zh ? "zh" : "en"
        do {
            let (status, res) = try await api.submitCardAction(
                baseURL: expectedServer,
                sessionId: sessionId,
                messageId: messageId,
                digest: digest,
                actionPayload: payload,
                locale: locale
            )
            guard serverURL == expectedServer else {
                return IntelligentCardActionOutcome(ok: false, message: language == .zh ? "服务地址已切换" : "Server changed")
            }
            let syncedRec = res.message?.metadata?["cardRecords"]?.objectValue?[digest] ?? res.conflictRecord ?? res.record
            if let nextVer = syncedRec?.objectValue?["version"]?.numberValue.map({ Int($0) }) {
                latestCardVersionByKey[key] = max(latestCardVersionByKey[key] ?? 0, nextVer)
            }
            if let updated = res.message {
                upsertMessage(sessionId: sessionId, message: updated)
            } else if status == 409, let conflictRecord = res.conflictRecord {
                patchLocalCardRecord(sessionId: sessionId, messageId: messageId, digest: digest, record: conflictRecord)
            }
            if status == 200 || status == 202 {
                if let userMsg = res.userMessage {
                    upsertMessage(sessionId: sessionId, message: userMsg)
                }
                if sessionId == mainSession?.id {
                    isSendingMain = true
                } else {
                    setSendingSide(true, for: sessionId)
                }
                return IntelligentCardActionOutcome(ok: true)
            }
            if status == 409 {
                let conflictJSON: String? = res.conflictRecord.flatMap { val in
                    (try? JSONEncoder().encode(val)).flatMap { String(data: $0, encoding: .utf8) }
                }
                return IntelligentCardActionOutcome(
                    ok: false,
                    message: res.error ?? (language == .zh ? "卡片状态已更新" : "Card already updated"),
                    conflictRecordJSON: conflictJSON
                )
            }
            return IntelligentCardActionOutcome(
                ok: false,
                message: res.error ?? (language == .zh ? "提交失败，请重试" : "Submission failed")
            )
        } catch {
            return IntelligentCardActionOutcome(ok: false, message: error.localizedDescription)
        }
    }

    private func mergeRestored<T>(_ items: [T], into target: inout [T], key: (T) -> String) {
        for item in items.reversed() where !target.contains(where: { key($0) == key(item) }) { target.insert(item, at: 0) }
    }

    func optionsForTurn(_ sessionId: String) -> [String: String]? {
        status?.chatControls == true ? (conversationOptions[sessionId] ?? [:]) : nil
    }

    func clearConversationOptions(for sessionId: String? = nil) {
        if let sessionId {
            conversationOptions[sessionId] = nil
        } else {
            conversationOptions.removeAll()
        }
    }

    private func dispatchMessage(_ raw: String, sessionId: String, isSide: Bool) async -> Bool {
        let chat = optionsForTurn(sessionId)
        let attachments = isSide ? (pendingSideAttachmentsBySession[sessionId] ?? []) : pendingMainAttachments
        let images = isSide ? (pendingSideImagesBySession[sessionId] ?? []) : pendingMainImages
        let text = composeWithAttachments(raw, attachments: attachments)
        guard !text.isEmpty || !images.isEmpty else { return false }
        if isSide { pendingSideAttachmentsBySession[sessionId] = []; pendingSideImagesBySession[sessionId] = [] }
        else { pendingMainAttachments = []; pendingMainImages = [] }

        let active = isSide ? sendingSideSessionIds.contains(sessionId) : isSendingMain
        if !active { if isSide { setSendingSide(true, for: sessionId) } else { isSendingMain = true } }
        let mutationKey = "mut_" + UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(16).lowercased()
        do {
            let res = active
                ? try await api.steerSession(baseURL: serverURL, sessionId: sessionId, content: text, images: images, chat: chat, idempotencyKey: mutationKey)
                : try await api.sendMessage(baseURL: serverURL, sessionId: sessionId, content: text, images: images, chat: chat, idempotencyKey: mutationKey)
            if let userMsg = res.userMessage { upsertMessage(sessionId: sessionId, message: userMsg) }
            if active {
                if res.mode == "steered" { showToast(language == .zh ? "已插话排队，当前步骤完成后立即切入" : "Steer queued for next step") }
                else if isSide { setSendingSide(true, for: sessionId) } else { isSendingMain = true }
            }
            return true
        } catch {
            if isSide {
                var a = pendingSideAttachmentsBySession[sessionId] ?? []; mergeRestored(attachments, into: &a, key: \.workspacePath); pendingSideAttachmentsBySession[sessionId] = a
                var im = pendingSideImagesBySession[sessionId] ?? []; mergeRestored(images, into: &im, key: \.workspacePath); pendingSideImagesBySession[sessionId] = im
                if !active { setSendingSide(false, for: sessionId) }
            } else {
                mergeRestored(attachments, into: &pendingMainAttachments, key: \.workspacePath)
                mergeRestored(images, into: &pendingMainImages, key: \.workspacePath)
                if !active { isSendingMain = false }
            }
            let errorId = appendLocalSystemError(sessionId: sessionId, detail: error.localizedDescription)
            failedSends[errorId] = FailedSend(prompt: raw, content: text, images: images, filePaths: Set(attachments.map(\.workspacePath)), idempotencyKey: mutationKey)
            return false
        }
    }

    @discardableResult
    func appendLocalSystemError(sessionId: String, detail: String) -> String {
        let id = "sys_err_\(UUID().uuidString)"
        upsertMessage(sessionId: sessionId, message: MessageDTO(
            id: id, sessionId: sessionId, role: "system", content: detail, status: "error", dataClass: "personal",
            metadata: ["systemError": .bool(true), "errorCode": .string("CLIENT_ERROR"), "errorMessage": .string(detail)],
            createdAt: LocalTimestampFormatter.isoString(from: Date()), updatedAt: nil
        ))
        return id
    }

    @discardableResult
    func retryMessage(_ message: MessageDTO, isSide: Bool) async -> Bool {
        await revise(message, action: "retry", isSide: isSide)
    }

    func regenerateMessage(_ message: MessageDTO, isSide: Bool) async {
        guard message.canRegenerate else { return }
        await revise(message, action: "regenerate", isSide: isSide)
    }

    func editAndResendMessage(_ message: MessageDTO, newContent: String, isSide: Bool) async -> Bool {
        var text = newContent.trimmingCharacters(in: .whitespacesAndNewlines)
        guard message.isUser, !message.isSystemContinuation, !text.isEmpty else { return false }
        if let start = message.content.range(of: "\n\n[用户主动附带文件") {
            text += message.content[start.lowerBound...]
        }
        return await revise(message, action: "edit", content: text, isSide: isSide)
    }

    @discardableResult
    private func revise(_ message: MessageDTO, action: String, content: String? = nil, isSide: Bool) async -> Bool {
        let sid = message.sessionId
        guard !(isSide ? sendingSideSessionIds.contains(sid) : isSendingMain) else {
            showToast(language == .zh ? "请等当前回复结束后再试" : "Wait for the current reply to finish")
            return false
        }
        if isSide { setSendingSide(true, for: sid) } else { isSendingMain = true }
        do {
            let res: SendMessageResponseDTO
            if action == "retry", message.systemErrorCode == "CLIENT_ERROR", message.id.hasPrefix("sys_err_") {
                let rows = isSide ? sideMessagesBySession[sid] ?? [] : mainMessages
                let previous = rows.prefix { $0.id != message.id }.last { $0.isUser && !$0.isSystemContinuation }
                let failed = failedSends[message.id]
                guard let text = failed?.content ?? previous?.content else {
                    if isSide { setSendingSide(false, for: sid) } else { isSendingMain = false }
                    showToast(language == .zh ? "未找到可重试的消息" : "No message to retry")
                    return false
                }
                let images = failed?.images ?? previous?.attachedImages ?? []
                res = try await api.sendMessage(
                    baseURL: serverURL, sessionId: sid, content: text, images: images,
                    chat: optionsForTurn(sid), idempotencyKey: failed?.idempotencyKey
                )
                removeMessages(sessionId: sid, ids: [message.id])
                if let failed {
                    let paths = Set(images.map(\.workspacePath))
                    if isSide {
                        if sideDraftTextBySession[sid] == failed.prompt { sideDraftTextBySession[sid] = nil }
                        pendingSideAttachmentsBySession[sid]?.removeAll { failed.filePaths.contains($0.workspacePath) }
                        pendingSideImagesBySession[sid]?.removeAll { paths.contains($0.workspacePath) }
                    } else {
                        pendingMainAttachments.removeAll { failed.filePaths.contains($0.workspacePath) }
                        pendingMainImages.removeAll { paths.contains($0.workspacePath) }
                    }
                }
            } else {
                res = try await api.reviseMessage(baseURL: serverURL, sessionId: sid, messageId: message.id, action: action, content: content)
                removeMessages(sessionId: sid, ids: res.supersededIds ?? [])
            }
            if let user = res.userMessage { upsertMessage(sessionId: sid, message: user) }
            return true
        } catch {
            if isSide { setSendingSide(false, for: sid) } else { isSendingMain = false }
            showToast(error.localizedDescription)
            return false
        }
    }

    func abortMainStream() async {
        guard let sid = mainSession?.id else { return }
        do {
            let aborted = try await api.abortSession(baseURL: serverURL, sessionId: sid)
            if !aborted, let main = try? await api.getMainChat(baseURL: serverURL, fromId: mainOldestMessageId, contextBefore: 0) {
                applyMainPage(main)
                applyActiveTurnSnapshot(sessionId: main.session.id, active: main.active, snapshot: main.activeTurn)
            }
        } catch { showToast(language == .zh ? "停止失败：\(error.localizedDescription)" : "Failed to stop: \(error.localizedDescription)") }
    }

    func abortSideStream() async {
        guard let sid = activeSideChat?.sessionId else { return }
        do {
            let aborted = try await api.abortSession(baseURL: serverURL, sessionId: sid)
            if !aborted { await loadSideChatMessages(sessionId: sid) }
        } catch { showToast(language == .zh ? "停止失败：\(error.localizedDescription)" : "Failed to stop: \(error.localizedDescription)") }
    }

    func openSideChat(id: String? = nil, source: String = "pill") {
        sideHistoryVisible = id == nil
        isDistillOpen = false
        inspectorPath = nil; inspectorMemory = nil
        if let id {
            guard sideChats.contains(where: { $0.id == id }) else {
                showToast(language == .zh ? "未找到原旁聊，已保留结论。" : "The original side chat is unavailable.")
                return
            }
            activeSideChatId = id
        }
        isSideChatOpen = true
        if sideHistoryVisible { return }
        if let targetId = activeSideChat?.sessionId { Task { await loadSideChatMessages(sessionId: targetId) } }
    }

    func selectSideChat(_ sessionId: String) {
        sideHistoryVisible = false
        activeSideChatId = sessionId; isDistillOpen = false
        Task { await loadSideChatMessages(sessionId: sessionId) }
    }

    func loadSideChatMessages(sessionId: String) async {
        let base = serverURL
        do {
            let res = try await api.getSessionMessages(baseURL: base, sessionId: sessionId)
            guard base == serverURL else { return }
            for message in sideMessagesBySession[sessionId] ?? [] where message.systemErrorCode == "CLIENT_ERROR" { failedSends[message.id] = nil }
            sideMessagesBySession[sessionId] = res.messages
            applyActiveTurnSnapshot(sessionId: sessionId, active: res.active, snapshot: res.activeTurn)
        } catch {
            if !Task.isCancelled && base == serverURL && activeSideChatId == sessionId { showToast(error.localizedDescription) }
        }
    }

    private static func isBlankSideChatTopic(_ raw: String) -> Bool {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty || trimmed == "新旁聊" { return true }
        let lowered = trimmed.lowercased()
        if lowered == "new side chat" { return true }
        return trimmed.range(
            of: #"^(?:旁聊|side chat)\s*[·•\-]\s*\d{1,2}:\d{2}$"#,
            options: [.regularExpression, .caseInsensitive]
        ) != nil
    }

    private func isReusableBlankSideChatCandidate(_ sc: SideChatDTO) -> Bool {
        guard sc.status == "active", !sc.isDistilled, sc.anchorMessageId == nil else { return false }
        if let mainId = mainSession?.id, sc.parentSessionId != mainId { return false }
        guard !sendingSideSessionIds.contains(sc.sessionId) else { return false }
        return Self.isBlankSideChatTopic(sc.topic)
    }

    private func findReusableBlankSideChat() async -> (sideChat: SideChatDTO, alreadyLoaded: Bool)? {
        // 1. Prefer an active, undistilled, un-anchored blank side chat already known to have 0 messages.
        if let cached = sideChats.first(where: { sc in
            isReusableBlankSideChatCandidate(sc) && (sideMessagesBySession[sc.sessionId]?.isEmpty == true)
        }) {
            return (cached, false)
        }

        // 2. Verify up to 3 most recent unloaded blank candidates against the server so existing
        //    0-message "新旁聊" sessions from earlier runs are reused instead of duplicated on disk.
        let base = serverURL
        let unloadedCandidates = sideChats.filter { sc in
            isReusableBlankSideChatCandidate(sc) && sideMessagesBySession[sc.sessionId] == nil
        }.prefix(3)

        for candidate in unloadedCandidates {
            guard base == serverURL, !Task.isCancelled else { return nil }
            guard let res = try? await api.getSessionMessages(baseURL: base, sessionId: candidate.sessionId),
                  base == serverURL else { continue }
            for message in sideMessagesBySession[candidate.sessionId] ?? [] where message.systemErrorCode == "CLIENT_ERROR" {
                failedSends[message.id] = nil
            }
            sideMessagesBySession[candidate.sessionId] = res.messages
            applyActiveTurnSnapshot(sessionId: candidate.sessionId, active: res.active, snapshot: res.activeTurn)
            if res.messages.isEmpty && res.active != true && res.activeTurn == nil {
                if let latest = sideChats.first(where: { $0.sessionId == candidate.sessionId }),
                   isReusableBlankSideChatCandidate(latest) {
                    return (latest, true)
                }
            }
        }
        return nil
    }

    private func focusSideChat(_ sc: SideChatDTO) {
        if !sideChats.contains(where: { $0.sessionId == sc.sessionId }) { sideChats.insert(sc, at: 0) }
        sideHistoryVisible = false; inspectorPath = nil
        activeSideChatId = sc.sessionId; isHubOpen = false; isSideChatOpen = true; isDistillOpen = false
    }

    func createSideChat(topic raw: String = "", anchorMessageId: String? = nil) async {
        guard !isCreatingSideChat else { return }
        isCreatingSideChat = true
        defer { isCreatingSideChat = false }
        let topic = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let base = serverURL
        if topic.isEmpty && anchorMessageId == nil,
           let reusable = await findReusableBlankSideChat() {
            guard base == serverURL else { return }
            focusSideChat(reusable.sideChat)
            if !reusable.alreadyLoaded {
                await loadSideChatMessages(sessionId: reusable.sideChat.sessionId)
            }
            return
        }
        guard base == serverURL else { return }
        do {
            let sc = try await api.createSideChat(baseURL: base, parentSessionId: mainSession?.id, topic: topic, anchorMessageId: anchorMessageId)
            guard base == serverURL else { return }
            focusSideChat(sc)
            await loadSideChatMessages(sessionId: sc.sessionId)
        } catch { showToast(error.localizedDescription) }
    }

    func distillActiveSideChat(summary raw: String, toMemory: Bool) async {
        guard let sid = activeSideChat?.sessionId else { return }
        guard !distillingSideSessionIds.contains(sid) else { return }
        distillingSideSessionIds.insert(sid)
        defer { distillingSideSessionIds.remove(sid) }
        do {
            let updated = try await api.distillSideChat(baseURL: serverURL, sessionId: sid, summary: raw.trimmingCharacters(in: .whitespacesAndNewlines), toMemory: toMemory)
            if let i = sideChats.firstIndex(where: { $0.sessionId == updated.sessionId }) { sideChats[i] = updated }
            isDistillOpen = false
            if toMemory, let mems = try? await api.listMemories(baseURL: serverURL) { memories = mems }
            showToast(language == .zh ? "已将旁聊结论沉淀回主对话" : "Distilled back into main dialogue")
        } catch { showToast(error.localizedDescription) }
    }

    // MARK: - Approvals, Unknown Side Effects & Work Control

    func openHub(section: HubSection? = nil, source: String = "avatar") {
        if let section { hubSection = section }
        if hubSection == .inbox { unseenWorkNoticeIds.removeAll() }
        isHubOpen = true
        Task {
            if let work = try? await api.listWorkSessions(baseURL: serverURL) {
                setIfChanged(\.workSessions, work.sessions)
                setIfChanged(\.workArtifacts, work.artifacts ?? [])
            }
            await refreshInbox()
        }
    }

    func presentNewSideChat(anchorMessageId: String?, anchorQuote: String?, source: String = "composer") {
        guard !isCreatingSideChat else { return }
        let derived: String = {
            guard let quote = anchorQuote?.trimmingCharacters(in: .whitespacesAndNewlines), !quote.isEmpty else { return "" }
            let firstLine = quote.components(separatedBy: .newlines)
                .map { $0.trimmingCharacters(in: CharacterSet(charactersIn: " #*-•>")) }
                .first { !$0.isEmpty } ?? ""
            guard !firstLine.isEmpty else { return "" }
            return firstLine.count <= 18 ? firstLine : String(firstLine.prefix(18)) + "…"
        }()
        Task { await createSideChat(topic: derived, anchorMessageId: anchorMessageId) }
    }

    @discardableResult
    func resolveApproval(
        _ approval: ApprovalDTO,
        approve: Bool,
        continueInChat: Bool = false,
        surface: String = "dialogue",
        allowSimilar: Bool = false,
        remember: Bool = false,
        optionId: String? = nil,
        applyNow: Bool = false,
        note: String? = nil
    ) async -> Bool {
        guard !busyApprovalIds.contains(approval.id) else { return false }
        busyApprovalIds.insert(approval.id)
        defer { busyApprovalIds.remove(approval.id) }
        let source = serverURL
        let preFinishSeq = approval.sessionId.map { turnFinishSeqBySession[$0] ?? 0 } ?? 0
        do {
            let res = try await api.resolveApproval(
                baseURL: serverURL,
                approval: approval,
                approve: approve,
                continueInChat: continueInChat,
                due: reminderDates[approval.id],
                allowSimilar: allowSimilar,
                remember: remember,
                optionId: optionId,
                applyNow: applyNow,
                note: note
            )
            guard source == serverURL else { return false }
            if remember {
                Task { await self.refreshPermissionPolicy() }
            }
            if approval.isSelfEvolutionMerge {
                var resolvedProposal = res?.proposal
                if let prop = resolvedProposal {
                    syncEvolutionProposalCache(prop)
                } else if let pid = res?.evolutionProposalId ?? approval.evolutionProposalId {
                    if let fetched = try? await api.getEvolutionProposal(baseURL: source, id: pid), source == serverURL {
                        syncEvolutionProposalCache(fetched)
                        resolvedProposal = fetched
                    }
                }
                let propStatus = resolvedProposal?.status
                let applyError = res?.error?.trimmingCharacters(in: .whitespacesAndNewlines)
                let hasApplyFailure = (applyError?.isEmpty == false)
                    || propStatus == "rollback_failed"
                    || resolvedProposal?.needsManualIntervention == true
                    || propStatus == "rolled_back"
                    || propStatus == "failed"
                let nextStatus: String
                if !approve {
                    nextStatus = "rejected"
                } else if hasApplyFailure {
                    nextStatus = "approved_failed"
                } else {
                    nextStatus = "approved"
                }
                inboxRefreshSeq &+= 1
                resolvedApprovalStatusById[approval.id] = nextStatus
                if let updated = res?.approval, let i = approvals.firstIndex(where: { $0.id == approval.id }) {
                    var copy = updated
                    copy.status = nextStatus
                    approvals[i] = copy
                } else if let i = approvals.firstIndex(where: { $0.id == approval.id }) {
                    approvals[i].status = nextStatus
                }

                if !approve {
                    showToast(language == .zh ? "已拒绝自进化提案" : "Self-evolution proposal rejected")
                } else if let prop = resolvedProposal, prop.needsManualIntervention {
                    let reason = prop.rollbackBlockedReason ?? prop.rollbackReason ?? applyError ?? (language == .zh ? "请立即人工检查仓库状态" : "Inspect repository state manually")
                    showToast(language == .zh ? "自动回滚失败：\(reason)" : "Rollback failed: \(reason)")
                } else if propStatus == "rolled_back" {
                    let reason = resolvedProposal?.rollbackReason ?? applyError ?? (language == .zh ? "合入后健康检查未通过" : "Post-merge health check failed")
                    showToast(language == .zh ? "已自动回滚：\(reason)" : "Auto rolled back: \(reason)")
                } else if let applyError, !applyError.isEmpty {
                    showToast(language == .zh ? "已批准，但自动合入失败：\(applyError)" : "Approved, merge failed: \(applyError)")
                } else if applyNow && (res?.applied == true || propStatus == "applied") {
                    showToast(language == .zh ? "已批准并合入主分支" : "Approved & merged")
                } else {
                    showToast(language == .zh ? "已批准自进化提案（尚未合入）" : "Proposal approved (not yet merged)")
                }
                await refreshInbox()
                return !approve || (!hasApplyFailure && (res?.applied != false || !applyNow))
            }
            if approval.reminderDraft != nil {
                if let updated = res?.approval {
                    if let index = approvals.firstIndex(where: { $0.id == approval.id }) { approvals[index] = updated }
                    else { approvals.insert(updated, at: 0) }
                }
                await refreshInbox()
                let status = res?.outcome?.execution?.status
                let ok = !approve || status == "completed"
                if ok { reminderDates[approval.id] = nil }
                else if approve, let err = res?.outcome?.execution?.errorText?.trimmingCharacters(in: .whitespacesAndNewlines), !err.isEmpty {
                    showToast(err)
                }
                return ok
            }
            let execStatus = res?.outcome?.execution?.status
            let execError = res?.outcome?.execution?.errorText?.trimmingCharacters(in: .whitespacesAndNewlines)
            let nextStatus = !approve ? "rejected"
                : (execStatus == "failed" || execStatus == "rejected" ? "approved_failed"
                   : (execStatus == "unknown" ? "approved_unknown" : "approved"))
            inboxRefreshSeq &+= 1
            resolvedApprovalStatusById[approval.id] = nextStatus
            if let i = approvals.firstIndex(where: { $0.id == approval.id }) { approvals[i].status = nextStatus }

            if let sid = res?.continuedSessionId, res?.continuationError == nil, res?.resumedWork != false,
               (turnFinishSeqBySession[sid] ?? 0) == preFinishSeq {
                if sid == mainSession?.id { isSendingMain = true }
                else if sideChats.contains(where: { $0.sessionId == sid }) { setSendingSide(true, for: sid) }
            }

            if approve, execStatus == "failed" || execStatus == "rejected" {
                let detail = (execError?.isEmpty == false ? execError! : (language == .zh ? "工具执行未成功" : "Tool execution failed"))
                showToast(language == .zh ? "执行失败：\(detail)" : "Execution failed: \(detail)")
                if res?.continuedSessionId == nil, let sid = approval.sessionId {
                    appendLocalSystemError(sessionId: sid, detail: language == .zh ? "已批准执行但工具失败：\(detail)" : "Approved execution failed: \(detail)")
                }
            } else if approve, execStatus == "unknown" {
                let detail = (execError?.isEmpty == false ? execError! : (language == .zh ? "执行超时或状态未知，请在待处理中核实外部结果" : "Execution timed out; verify external outcome in Inbox"))
                showToast(language == .zh ? "执行超时/状态未知：\(detail)" : "Outcome unknown: \(detail)")
                await refreshInbox()
            } else if let contErr = res?.continuationError, !contErr.isEmpty {
                showToast(contErr)
            } else {
                #if os(iOS)
                if res?.continuedSessionId != nil {
                    showToast(language == .zh ? "已批准执行，正在继续回复…" : "Approved, continuing…")
                } else if approve && allowSimilar {
                    showToast(language == .zh ? "已批准并放行本次任务同类命令" : "Approved & allowing similar in task")
                } else {
                    showToast(approve ? (language == .zh ? "已批准" : "Approved") : (language == .zh ? "已拒绝并归档" : "Rejected"))
                }
                #endif
            }
            return true
        } catch {
            await refreshInbox()
            if approval.isSelfEvolutionMerge, let pid = approval.evolutionProposalId {
                if let fetched = try? await api.getEvolutionProposal(baseURL: source, id: pid), source == serverURL {
                    syncEvolutionProposalCache(fetched)
                }
            }
            showToast(language == .zh ? "请求异常（\(error.localizedDescription)），请稍后重试" : "Request error (\(error.localizedDescription))")
            return false
        }
    }

    internal func syncEvolutionProposalCache(_ proposal: SelfEvolutionProposalDTO) {
        evolutionProposalsById[proposal.id] = proposal
        var next = evolutionProposals
        if let idx = next.firstIndex(where: { $0.id == proposal.id }) {
            next[idx] = proposal
        } else {
            next.append(proposal)
        }
        next.sort { lhs, rhs in
            let lt = lhs.updatedAt ?? lhs.createdAt ?? ""
            let rt = rhs.updatedAt ?? rhs.createdAt ?? ""
            if lt != rt { return lt > rt }
            return lhs.id > rhs.id
        }
        setIfChanged(\.evolutionProposals, next)
    }

    func refreshEvolutionProposals(silent: Bool = false) async {
        let base = serverURL
        evolutionRefreshSeq &+= 1
        let seq = evolutionRefreshSeq
        if !silent { isLoadingEvolutionProposals = true }
        defer { if !silent && seq == evolutionRefreshSeq { isLoadingEvolutionProposals = false } }

        async let proposalsTask: [SelfEvolutionProposalDTO]? = try? await api.listEvolutionProposals(baseURL: base)
        async let settingsTask: AutoEvolutionSettingsDTO? = try? await api.getAutoEvolutionSettings(baseURL: base)
        let (fetchedProposals, fetchedSettings) = await (proposalsTask, settingsTask)
        guard base == serverURL, seq == evolutionRefreshSeq else { return }

        if let fetchedProposals {
            hasLoadedEvolutionPanel = true
            let sorted = fetchedProposals.sorted { lhs, rhs in
                let lt = lhs.updatedAt ?? lhs.createdAt ?? ""
                let rt = rhs.updatedAt ?? rhs.createdAt ?? ""
                if lt != rt { return lt > rt }
                return lhs.id > rhs.id
            }
            var nextMap = evolutionProposalsById
            for prop in sorted { nextMap[prop.id] = prop }
            evolutionProposalsById = nextMap
            setIfChanged(\.evolutionProposals, sorted)
        }
        if let fetchedSettings {
            setIfChanged(\.autoEvolutionSettings, fetchedSettings)
        }
    }

    func refreshAutoEvolutionSettings() async {
        let base = serverURL
        if let settings = try? await api.getAutoEvolutionSettings(baseURL: base), base == serverURL {
            setIfChanged(\.autoEvolutionSettings, settings)
        }
    }

    @discardableResult
    func updateAutoEvolutionSettings(enabled: Bool? = nil, maxProposalsPerDay: Int? = nil) async -> Bool {
        guard !isSavingAutoEvolutionSettings else { return false }
        let base = serverURL
        isSavingAutoEvolutionSettings = true
        defer { isSavingAutoEvolutionSettings = false }
        do {
            let updated = try await api.updateAutoEvolutionSettings(
                baseURL: base,
                enabled: enabled,
                maxProposalsPerDay: maxProposalsPerDay
            )
            guard base == serverURL else { return false }
            setIfChanged(\.autoEvolutionSettings, updated)
            if let enabled {
                showToast(
                    enabled
                        ? (language == .zh ? "已开启夜间自动进化" : "Auto self-evolution enabled")
                        : (language == .zh ? "已暂停夜间自动进化" : "Auto self-evolution paused")
                )
            } else if let maxProposalsPerDay {
                showToast(
                    language == .zh
                        ? "已将每日进化提案上限调整为 \(maxProposalsPerDay) 次"
                        : "Daily proposal limit updated to \(maxProposalsPerDay)"
                )
            }
            return true
        } catch {
            showToast(error.localizedDescription)
            return false
        }
    }

    @discardableResult
    func retryEvolutionProposal(
        id: String,
        implementerAgentId: String? = nil,
        reviewerAgentId: String? = nil
    ) async -> SelfEvolutionProposalDTO? {
        let base = serverURL
        guard !busyEvolutionProposalIds.contains(id) else { return nil }
        busyEvolutionProposalIds.insert(id)
        defer { busyEvolutionProposalIds.remove(id) }
        do {
            let res = try await api.retrySelfEvolutionProposal(
                baseURL: base,
                token: apiToken.isEmpty ? nil : apiToken,
                id: id,
                implementerAgentId: implementerAgentId,
                reviewerAgentId: reviewerAgentId
            )
            guard base == serverURL else { return nil }
            if res.started {
                if let prop = res.proposal {
                    syncEvolutionProposalCache(prop)
                }
                let swapped = (implementerAgentId?.isEmpty == false) || (reviewerAgentId?.isEmpty == false)
                let fallbackMsg = swapped
                    ? (language == .zh ? "已更换代理重新运行进化提案，完成后会在主对话通知你" : "Retrying evolution proposal with new agents")
                    : (language == .zh ? "已重新启动进化任务，完成后会在主对话通知你" : "Evolution proposal re-run started")
                showToast((res.message?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false) ? res.message! : fallbackMsg)
                await refreshEvolutionProposals(silent: true)
                return res.proposal
            }
            let detail = friendlyEvolutionSkipMessage(
                skippedReason: res.skippedReason,
                rawError: res.error ?? res.message
            )
            showToast(detail)
            return nil
        } catch {
            showToast(error.localizedDescription)
            return nil
        }
    }

    private func friendlyEvolutionSkipMessage(skippedReason: String?, rawError: String?) -> String {
        let zh = language == .zh
        switch skippedReason {
        case "in_flight":
            return zh ? "当前已有进化任务正在运行，请等待本次完成后再试" : "Another evolution run is already in progress"
        case "restore_paused":
            return zh ? "系统当前处于恢复暂停状态，请先在通用设置中解除暂停" : "Background work is paused after restore"
        case "insufficient_distinct_agents":
            return zh ? "至少需要两个可用的外部编码代理，才能完成独立实现与评审" : "At least two ready coding agents are required for independent review"
        case "invalid_proposal_state":
            return zh ? "该提案当前状态不支持重新运行" : "This proposal cannot be retried in its current state"
        case "path_fence_violation":
            return zh ? "目标文件超出安全修改范围，无法自动重试" : "Target files are outside the allowed safety fence"
        default:
            if let clean = rawError?.trimmingCharacters(in: .whitespacesAndNewlines), !clean.isEmpty {
                return clean
            }
            return zh ? "未能启动重试，请稍后再试" : "Could not start retry"
        }
    }

    @discardableResult
    func rejectEvolutionProposal(id: String, reason: String? = nil) async -> SelfEvolutionProposalDTO? {
        let base = serverURL
        let lockKey = "evo:\(id)"
        guard !busyEvolutionProposalIds.contains(id), !busyApprovalIds.contains(lockKey) else { return nil }
        busyEvolutionProposalIds.insert(id)
        busyApprovalIds.insert(lockKey)
        defer {
            busyEvolutionProposalIds.remove(id)
            busyApprovalIds.remove(lockKey)
        }
        do {
            let prop = try await api.rejectEvolutionProposal(baseURL: base, id: id, reason: reason)
            guard base == serverURL else { return nil }
            syncEvolutionProposalCache(prop)
            showToast(language == .zh ? "已驳回该自主进化提案" : "Self-evolution proposal rejected")
            await refreshInbox()
            await refreshEvolutionProposals(silent: true)
            return prop
        } catch {
            if let fetched = try? await api.getEvolutionProposal(baseURL: base, id: id), base == serverURL {
                syncEvolutionProposalCache(fetched)
            }
            showToast(error.localizedDescription)
            return nil
        }
    }

    @discardableResult
    func applyEvolutionProposal(id: String, approvalId: String? = nil) async -> SelfEvolutionProposalDTO? {
        let base = serverURL
        let effectiveApprovalId = approvalId ?? evolutionProposalsById[id]?.approvalId
        let lockKey = effectiveApprovalId ?? "evo:\(id)"
        guard !busyEvolutionProposalIds.contains(id), !busyApprovalIds.contains(lockKey) else { return nil }

        // If the linked Inbox approval is still pending in local state, route through resolveApproval(..., applyNow: true)
        // so the server transitions the approval to "approved" and applies the patch atomically.
        if let aid = effectiveApprovalId,
           let pendingApproval = approvals.first(where: { $0.id == aid && $0.status == "pending" }) {
            busyEvolutionProposalIds.insert(id)
            defer { busyEvolutionProposalIds.remove(id) }
            _ = await resolveApproval(pendingApproval, approve: true, applyNow: true)
            await refreshEvolutionProposals(silent: true)
            return evolutionProposalsById[id]
        }

        busyEvolutionProposalIds.insert(id)
        busyApprovalIds.insert(lockKey)
        defer {
            busyEvolutionProposalIds.remove(id)
            busyApprovalIds.remove(lockKey)
        }

        // If approval wasn't loaded locally yet, try atomic approve+apply first; if already approved (409), fall through to direct apply.
        if let aid = effectiveApprovalId,
           approvals.first(where: { $0.id == aid })?.status != "approved" {
            do {
                let res = try await api.approveEvolutionMergeApproval(baseURL: base, approvalId: aid, applyNow: true)
                guard base == serverURL else { return nil }
                var resolved = res.proposal
                if resolved == nil {
                    resolved = try? await api.getEvolutionProposal(baseURL: base, id: id)
                }
                if let prop = resolved {
                    syncEvolutionProposalCache(prop)
                    notifyEvolutionApplyOutcome(prop, explicitError: res.error)
                } else if let errText = res.error?.trimmingCharacters(in: .whitespacesAndNewlines), !errText.isEmpty {
                    showToast(language == .zh ? "合入失败：\(errText)" : "Merge failed: \(errText)")
                } else {
                    showToast(language == .zh ? "自进化提案已合入" : "Proposal merged")
                }
                await refreshInbox()
                await refreshEvolutionProposals(silent: true)
                return resolved
            } catch let AssistantAPIError.httpError(statusCode, _) where statusCode == 409 {
                // Linked approval was already resolved to approved; proceed to direct /apply below.
            } catch {
                if let fetched = try? await api.getEvolutionProposal(baseURL: base, id: id), base == serverURL {
                    syncEvolutionProposalCache(fetched)
                }
                showToast(error.localizedDescription)
                return nil
            }
        }

        do {
            let prop = try await api.applyEvolutionProposal(baseURL: base, id: id, approvalId: effectiveApprovalId)
            guard base == serverURL else { return nil }
            syncEvolutionProposalCache(prop)
            notifyEvolutionApplyOutcome(prop, explicitError: nil)
            await refreshInbox()
            await refreshEvolutionProposals(silent: true)
            return prop
        } catch {
            if let fetched = try? await api.getEvolutionProposal(baseURL: base, id: id), base == serverURL {
                syncEvolutionProposalCache(fetched)
            }
            showToast(error.localizedDescription)
            return nil
        }
    }

    private func notifyEvolutionApplyOutcome(_ prop: SelfEvolutionProposalDTO, explicitError: String?) {
        let cleanErr = explicitError?.trimmingCharacters(in: .whitespacesAndNewlines)
        if prop.needsManualIntervention {
            let reason = prop.rollbackBlockedReason ?? prop.rollbackReason ?? cleanErr ?? (language == .zh ? "请人工检查仓库状态" : "Manual inspection required")
            showToast(language == .zh ? "自动回滚失败：\(reason)" : "Rollback failed: \(reason)")
        } else if prop.status == "rolled_back" {
            let reason = prop.rollbackReason ?? cleanErr ?? (language == .zh ? "合入后检查未通过" : "Post-merge check failed")
            showToast(language == .zh ? "合入后检查未通过，已自动回滚：\(reason)" : "Health check failed; rolled back: \(reason)")
        } else if let cleanErr, !cleanErr.isEmpty {
            showToast(language == .zh ? "合入失败：\(cleanErr)" : "Merge failed: \(cleanErr)")
        } else if prop.status == "applied" {
            showToast(language == .zh ? "自进化提案已批准并合入" : "Proposal approved & merged")
        }
    }

    @discardableResult
    func askAlcorToDiagnoseEvolutionProposal(
        _ proposal: SelfEvolutionProposalDTO,
        sendImmediately: Bool = true
    ) async -> Bool {
        let zh = language == .zh
        let statusText: String = {
            switch proposal.status {
            case "failed": return zh ? "已中止" : "failed"
            case "rejected": return zh ? "未通过" : "rejected"
            case "rolled_back": return zh ? "已自动回滚" : "rolled back"
            case "rollback_failed": return zh ? "回滚失败（需人工介入）" : "rollback failed"
            case "awaiting_approval": return zh ? "待审批" : "awaiting approval"
            default: return proposal.status
            }
        }()
        let imp = proposal.implementerAgentId ?? (zh ? "未指定" : "unset")
        let rev = proposal.reviewerAgentId ?? proposal.crossReview?.reviewerAgentId ?? (zh ? "未指定" : "unset")
        let rawReason = proposal.rollbackBlockedReason
            ?? proposal.rollbackReason
            ?? proposal.failureReason
            ?? proposal.rejectionReason
            ?? proposal.crossReview?.summary
            ?? (zh ? "暂无明确说明" : "not specified")

        let prompt: String = zh
            ? "帮我诊断一下自主进化提案「\(proposal.title)」（提案编号 \(proposal.id)）的情况：目前状态是「\(statusText)」，执行代理为 \(imp) → \(rev)，记录的原因是「\(rawReason)」。请帮我查一下对应的运行轨迹和真实根因，并用通俗的话告诉我下一步应该直接重试、更换代理重跑，还是先修复什么问题。"
            : "Please diagnose self-evolution proposal \"\(proposal.title)\" (ID: \(proposal.id)). Current status: \(statusText), agents: \(imp) -> \(rev), recorded reason: \"\(rawReason)\". Check the related execution trace and root cause, and tell me in plain language whether I should retry, swap agents, or fix something first."

        isHubOpen = false
        isSideChatOpen = false

        if sendImmediately, connectionState.isConnected, mainSession != nil {
            let sent = await sendMainMessage(prompt)
            if sent {
                showToast(zh ? "已让 Alcor 在主对话开始诊断" : "Asked Alcor to diagnose in Main Chat")
                #if os(macOS)
                bringMainChatWindowToFront()
                #endif
                return true
            }
        }

        pendingComposerRestore = prompt
        requestComposerFocus()
        showToast(zh ? "已填入主对话输入框" : "Drafted diagnosis prompt in Main Chat")
        #if os(macOS)
        bringMainChatWindowToFront()
        #endif
        return false
    }

    #if os(macOS)
    private func bringMainChatWindowToFront() {
        for win in NSApp.windows where win.canBecomeMain && win.isVisible {
            let id = win.identifier?.rawValue ?? ""
            if id.localizedCaseInsensitiveContains("settings") { continue }
            win.makeKeyAndOrderFront(nil)
            break
        }
    }
    #endif

    func refreshEvolutionAlerts() async {
        let base = serverURL
        if let failed = try? await api.listEvolutionProposals(baseURL: base, status: "rollback_failed"), base == serverURL {
            for prop in failed { syncEvolutionProposalCache(prop) }
        }
        let linkedIds = Set(approvals.compactMap(\.evolutionProposalId))
        for pid in linkedIds where evolutionProposalsById[pid] == nil {
            if let prop = try? await api.getEvolutionProposal(baseURL: base, id: pid), base == serverURL {
                syncEvolutionProposalCache(prop)
            }
        }
    }

    func resolveUnknownApproval(_ approval: ApprovalDTO, outcome: String) async {
        guard !busyApprovalIds.contains(approval.id) else { return }
        busyApprovalIds.insert(approval.id)
        defer { busyApprovalIds.remove(approval.id) }
        do {
            try await api.resolveUnknownApproval(baseURL: serverURL, approvalId: approval.id, outcome: outcome)
            inboxRefreshSeq &+= 1
            resolvedApprovalStatusById[approval.id] = "resolved"
            if let i = approvals.firstIndex(where: { $0.id == approval.id }) { approvals[i].status = "resolved" }
            showToast(outcome == "completed" ? (language == .zh ? "已标记为已生效" : "Marked as applied") : (language == .zh ? "已标记为未生效" : "Marked as not applied"))
            await refreshInbox()
        } catch { showToast(error.localizedDescription) }
    }

    internal func refreshWork(_ id: String? = nil) async {
        workListSeq &+= 1
        let seq = workListSeq
        if let work = try? await api.listWorkSessions(baseURL: serverURL), seq == workListSeq {
            setIfChanged(\.workSessions, work.sessions)
            setIfChanged(\.workArtifacts, work.artifacts ?? [])
        }
        if let id, openWorkSessionId == id { await loadWorkSessionDetail(id) }
    }

    @discardableResult
    func loadWorkSessionDetail(_ id: String) async -> WorkSessionDetailDTO? {
        openWorkSessionId = id
        workDetailSeq &+= 1
        let seq = workDetailSeq
        do {
            let detail = try await api.getWorkSessionDetail(baseURL: serverURL, id: id)
            guard openWorkSessionId == id, seq == workDetailSeq, !Task.isCancelled else { return nil }
            activeWorkDetail = detail
            return detail
        } catch {
            if !Task.isCancelled && seq == workDetailSeq { showToast(error.localizedDescription) }
            return nil
        }
    }

    @discardableResult
    func controlWorkSession(_ id: String, action: String, note: String? = nil) async -> WorkControlResultDTO? {
        guard !busyWorkSessionIds.contains(id) else { return nil }
        busyWorkSessionIds.insert(id)
        defer { busyWorkSessionIds.remove(id) }
        do {
            let result = try await api.controlWorkSession(baseURL: serverURL, id: id, action: action, note: note)
            if let result {
                #if os(macOS)
                let zh = language == .zh
                let effects = (result.disclosedSideEffects ?? []).map { effect in
                    let tool = effect.toolName ?? "—"
                    return (zh ? ToolDisplayHelper.friendlyTitle(for: tool) : tool) + " · " + workStatus(effect.status ?? "unknown", zh)
                }
                if !effects.isEmpty { showToast(effects.joined(separator: "\n")) }
                #else
                let text = action == "cancel" || action == "pause" ? result.disclosure : result.effectTiming
                if let text, !text.isEmpty { showToast(text) }
                #endif
            }
            await refreshWork(id)
            await refreshInbox()
            return result
        } catch { showToast(error.localizedDescription); return nil }
    }

    func replyToWorkClarification(workSessionId: String, answer: String) async -> Bool {
        let note = answer.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !note.isEmpty else { return false }
        return await controlWorkSession(workSessionId, action: "resume", note: note) != nil
    }

    func openArtifact(id: String) {
        if let cached = workArtifacts.first(where: { $0.id == id }) { presentedArtifact = cached; return }
        Task {
            await refreshWork()
            var artifact = workArtifacts.first { $0.id == id }
            // /api/work only includes the 100 latest artifacts across all sessions.
            if artifact == nil, let sid = mainMessages.first(where: { $0.workerDigestArtifactId == id })?.workerDigestSessionId {
                let detail = try? await api.getWorkSessionDetail(baseURL: serverURL, id: sid)
                artifact = detail?.artifacts?.first { $0.id == id }
            }
            guard !isHubOpen, presentedArtifact == nil else { return }
            presentedArtifact = artifact
            if artifact == nil { showToast(language == .zh ? "未找到此产物" : "Artifact not found") }
        }
    }

    // MARK: - Identity, FileMemory & Model Settings

    func saveIdentityDoc(docKey: String, content: String) async {
        guard !isSavingIdentityDoc else { return }
        isSavingIdentityDoc = true
        defer { isSavingIdentityDoc = false }
        do {
            try await api.updateIdentityDoc(baseURL: serverURL, docKey: docKey, content: content)
            if let i = identityDocs.firstIndex(where: { $0.docKey == docKey }) { identityDocs[i].content = content }
            if docKey == "SOUL.md" { hydrateCompanionProfile(from: identityDocs) }
            #if os(iOS)
            showToast(language == .zh ? "已保存 \(docKey)" : "Saved \(docKey)")
            #endif
        } catch { showToast(error.localizedDescription) }
    }

    @discardableResult
    func correctMemory(_ id: String, correctedTruth: String? = nil) async -> Bool {
        guard !busyMemoryIds.contains(id) else { return false }
        busyMemoryIds.insert(id)
        defer { busyMemoryIds.remove(id) }
        do {
            try await api.correctMemory(baseURL: serverURL, id: id, correctedTruth: correctedTruth)
            if let bundle = try? await api.listMemoryBundle(baseURL: serverURL) {
                memories = bundle.memories
                memoryCorrections = bundle.corrections ?? memoryCorrections
            }
            #if os(iOS)
            showToast(language == .zh ? "已纠正记忆并记入防复生清单" : "Memory corrected")
            #endif
            return true
        } catch { showToast(error.localizedDescription); return false }
    }

    func purgeMemory(_ id: String) async {
        guard !busyMemoryIds.contains(id) else { return }
        busyMemoryIds.insert(id)
        defer { busyMemoryIds.remove(id) }
        do {
            try await api.purgeMemory(baseURL: serverURL, id: id)
            memories.removeAll { $0.id == id }
            #if os(iOS)
            showToast(language == .zh ? "已从记忆及快照历史中隐私清除" : "Memory purged")
            #endif
        } catch { showToast(error.localizedDescription) }
    }

    func setReasoningEffort(_ effort: String, forSlot slot: String = "companion") async {
        let cap = reasoningCapability(forSlot: slot)
        let resolved = cap.isSupported ? MoriEffortCatalog.clampedEffort(effort, in: cap) : effort
        let prev = slot == "worker" ? workerReasoningEffort : companionReasoningEffort
        if slot == "worker" { workerReasoningEffort = resolved } else { companionReasoningEffort = resolved }
        do {
            let patch: [String: Any] = ["slotReasoning": [slot: ["reasoningEffort": resolved, "reasoningSummary": resolved != "off"] as [String: Any]] as [String: Any]]
            if let updated = try await api.updateModelSettings(baseURL: serverURL, patch: patch) { applyModelSettings(updated, fallbackStatus: status) }
        } catch {
            if slot == "worker" { workerReasoningEffort = prev } else { companionReasoningEffort = prev }
            showToast(error.localizedDescription)
        }
    }

    func saveModelSlotConfig(
        slot: String,
        protocolName: String,
        vendor: String?,
        model: String,
        baseUrl: String,
        secretName: String,
        apiKey: String,
        inheritCompanion: Bool,
        channelDataScope: String? = nil,
        allowCrossProviderRestricted: Bool? = nil,
        reasoningSupportedEfforts: [String]? = nil,
        clearCustomReasoningEfforts: Bool = false
    ) async -> Bool {
        do {
            let trimmedKey = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
            if !inheritCompanion && protocolName != "mock" && !trimmedKey.isEmpty {
                try await api.saveModelSecret(baseURL: serverURL, key: secretName, value: trimmedKey)
            }
            let patch: [String: Any]
            if inheritCompanion && slot != "companion" { patch = [slot: NSNull()] }
            else {
                let existing = modelSlots[slot]
                var cfg: [String: Any] = ["protocol": protocolName, "model": model.trimmingCharacters(in: .whitespacesAndNewlines), "secretName": secretName]
                let cleanURL = baseUrl.trimmingCharacters(in: .whitespacesAndNewlines)
                if !cleanURL.isEmpty { cfg["baseUrl"] = cleanURL }
                if let vendor, !vendor.isEmpty, protocolName != "anthropic", protocolName != "mock" { cfg["vendor"] = vendor }
                if let e = existing?.reasoningEffort { cfg["reasoningEffort"] = e }
                if let s = existing?.reasoningSummary { cfg["reasoningSummary"] = s }
                if let sc = channelDataScope ?? existing?.channelDataScope { cfg["channelDataScope"] = sc }
                if let ac = allowCrossProviderRestricted ?? existing?.allowCrossProviderRestricted { cfg["allowCrossProviderRestricted"] = ac }
                if clearCustomReasoningEfforts {
                    cfg["reasoningSupportedEfforts"] = NSNull()
                } else if let customEfforts = reasoningSupportedEfforts {
                    cfg["reasoningSupportedEfforts"] = MoriEffortCatalog.normalize(customEfforts)
                } else if let existingCustom = existing?.reasoningSupportedEfforts {
                    cfg["reasoningSupportedEfforts"] = existingCustom
                }
                patch = [slot: cfg]
            }
            if let updated = try await api.updateModelSettings(baseURL: serverURL, patch: patch) { applyModelSettings(updated, fallbackStatus: status) }
            if let st = try? await api.getStatus(baseURL: serverURL) { applyStatus(st) }
            #if os(iOS)
            showToast(language == .zh ? "模型与凭证配置已生效" : "Model & credentials saved")
            #endif
            return true
        } catch { showToast(error.localizedDescription); return false }
    }

    @discardableResult
    func updateModelPreferences(researchDailyBudgetUsd: Double? = nil, proactiveOutreachEnabled: Bool? = nil, proactiveDailyCap: Int? = nil, webUtilityDistillationEnabled: Bool? = nil) async -> Bool {
        guard !isSavingModelPreferences else { return false }
        isSavingModelPreferences = true
        defer { isSavingModelPreferences = false }
        var patch: [String: Any] = [:]
        if let b = researchDailyBudgetUsd { patch["researchDailyBudgetUsd"] = b }
        if let p = proactiveOutreachEnabled { patch["proactiveOutreachEnabled"] = p }
        if let c = proactiveDailyCap { patch["proactiveDailyCap"] = c }
        if let w = webUtilityDistillationEnabled { patch["webUtilityDistillationEnabled"] = w }
        guard !patch.isEmpty else { return true }
        do {
            if let updated = try await api.updateModelSettings(baseURL: serverURL, patch: patch) { applyModelSettings(updated, fallbackStatus: status) }
            if let st = try? await api.getStatus(baseURL: serverURL) { applyStatus(st) }
            return true
        } catch {
            showToast(error.localizedDescription)
            return false
        }
    }

    @discardableResult
    func rollbackIdentityDoc(docKey: String, targetVersion: Int) async -> Bool {
        guard !isSavingIdentityDoc else { return false }
        isSavingIdentityDoc = true
        defer { isSavingIdentityDoc = false }
        do {
            try await api.rollbackIdentityDoc(baseURL: serverURL, docKey: docKey, targetVersion: targetVersion)
            if let docs = try? await api.listIdentity(baseURL: serverURL) {
                identityDocs = docs
                if docKey == "SOUL.md" { hydrateCompanionProfile(from: docs) }
            }
            return true
        } catch {
            showToast(error.localizedDescription)
            return false
        }
    }

    func clearModelSecret(key: String) async {
        do {
            try await api.deleteModelSecret(baseURL: serverURL, key: key)
            if let updated = try? await api.getModelSettings(baseURL: serverURL) { applyModelSettings(updated, fallbackStatus: status) }
            #if os(iOS)
            showToast(language == .zh ? "已清除已保存密钥" : "Saved API key cleared")
            #endif
        } catch { showToast(error.localizedDescription) }
    }

    func discoverModels(
        protocolName: String,
        vendor: String?,
        baseUrl: String,
        secretName: String,
        apiKey: String,
        slot: String? = nil
    ) async throws -> DiscoverModelsResponseDTO {
        try await api.discoverModels(
            baseURL: serverURL,
            protocolName: protocolName,
            vendor: vendor,
            endpointBaseUrl: baseUrl,
            secretName: secretName,
            apiKey: apiKey,
            slot: slot
        )
    }

    @discardableResult
    func saveModelSecretOnly(key: String, value: String) async -> Bool {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        do {
            try await api.saveModelSecret(baseURL: serverURL, key: key, value: trimmed)
            if let updated = try? await api.getModelSettings(baseURL: serverURL) { applyModelSettings(updated, fallbackStatus: status) }
            return true
        } catch {
            showToast(error.localizedDescription)
            return false
        }
    }

    // MARK: - Browser & Tool Permissions

    private func applyBrowserPolicies(_ tools: [ToolDescriptorSummaryDTO]) {
        setIfChanged(\.allToolPolicies, tools)
        setIfChanged(\.browserReadPolicy, tools.first { $0.name == "browser_read" })
        setIfChanged(\.browserActPolicy, tools.first { $0.name == "browser_act" })
    }

    func refreshBrowserSettings() async {
        browserSettingsSeq &+= 1
        let seq = browserSettingsSeq, base = serverURL
        async let status = try? api.fetchBrowserStatus(baseURL: base)
        async let tools = try? api.fetchTools(baseURL: base)
        async let policyResp = try? api.fetchPermissionPolicy(baseURL: base)
        let (current, policies, perm) = await (status, tools, policyResp)
        guard seq == browserSettingsSeq, base == serverURL else { return }
        setIfChanged(\.browserStatus, current)
        if let perm {
            setIfChanged(\.permissionPolicy, perm.policy)
            applyBrowserPolicies(perm.tools ?? policies ?? [])
        } else {
            applyBrowserPolicies(policies ?? [])
        }
    }

    func updateBrowserToolPolicy(toolName: String, mode: String) async {
        await updateToolPolicy(toolName: toolName, mode: mode)
    }

    func updateToolPolicy(toolName: String, mode: String) async {
        guard !busyToolPolicyNames.contains(toolName),
              ["auto_allow", "scoped", "single_approval", "deny"].contains(mode) else { return }
        busyToolPolicyNames.insert(toolName)
        let base = serverURL
        defer { busyToolPolicyNames.remove(toolName) }
        do {
            let tools = try await api.updateToolPolicy(baseURL: base, name: toolName, mode: mode, enabled: mode != "deny")
            guard base == serverURL else { return }
            applyBrowserPolicies(tools)
            #if os(iOS)
            showToast(language == .zh ? "权限已更新" : "Permissions updated")
            #endif
        } catch {
            showToast(error.localizedDescription)
        }
    }

    // MARK: - Permission Policy v2

    func refreshPermissionPolicy() async {
        let base = serverURL
        guard let res = try? await api.fetchPermissionPolicy(baseURL: base), base == serverURL else { return }
        setIfChanged(\.permissionPolicy, res.policy)
        if let tools = res.tools { applyBrowserPolicies(tools) }
    }

    func updatePermissionProfile(_ profile: String) async {
        guard !isUpdatingPermissionProfile else { return }
        isUpdatingPermissionProfile = true
        let base = serverURL
        defer { isUpdatingPermissionProfile = false }
        do {
            let res = try await api.updatePermissionPolicyProfile(baseURL: base, profile: profile)
            guard base == serverURL else { return }
            setIfChanged(\.permissionPolicy, res.policy)
            if let tools = res.tools { applyBrowserPolicies(tools) }
            showToast(language == .zh ? "授权模式已切换" : "Permission mode updated")
        } catch {
            showToast(error.localizedDescription)
        }
    }

    @discardableResult
    func addPermissionRule(decision: String, pattern: String, note: String? = nil) async -> Bool {
        let clean = pattern.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return false }
        let base = serverURL
        do {
            let res = try await api.createPermissionRule(baseURL: base, decision: decision, pattern: clean, note: note)
            guard base == serverURL else { return false }
            setIfChanged(\.permissionPolicy, res.policy)
            showToast(language == .zh ? "已添加权限规则" : "Permission rule saved")
            return true
        } catch {
            showToast(error.localizedDescription)
            return false
        }
    }

    func deletePermissionRule(id: String) async {
        guard !busyPermissionRuleIds.contains(id) else { return }
        busyPermissionRuleIds.insert(id)
        let base = serverURL
        defer { busyPermissionRuleIds.remove(id) }
        do {
            let res = try await api.deletePermissionRule(baseURL: base, id: id)
            guard base == serverURL else { return }
            setIfChanged(\.permissionPolicy, res.policy)
            showToast(language == .zh ? "已撤销该条记忆规则" : "Rule removed")
        } catch {
            showToast(error.localizedDescription)
        }
    }

    // MARK: - Diagnostics & Full-Chain Traceability

    func refreshDiagnostics() async {
        guard !isRefreshingDiagnostics else { return }
        isRefreshingDiagnostics = true
        let base = serverURL
        defer { isRefreshingDiagnostics = false }
        async let budgetReq = try? api.fetchBudget(baseURL: base)
        async let settingsReq = try? api.fetchTraceSettings(baseURL: base)
        async let errorsReq = try? api.listRecentTraceErrors(baseURL: base, limit: 20)
        let (budget, settings, errors) = await (budgetReq, settingsReq, errorsReq)
        guard base == serverURL else { return }
        if let budget { setIfChanged(\.latestBudget, budget) }
        if let settings {
            setIfChanged(\.traceSettings, settings)
            if let h = settings.health { setIfChanged(\.traceHealth, h) }
        }
        if let errors { setIfChanged(\.recentTraceErrors, errors) }
    }

    func updateDebugWireCapture(_ mode: String) async {
        let base = serverURL
        do {
            let updated = try await api.updateTraceSettings(baseURL: base, debugWireCapture: mode)
            guard base == serverURL else { return }
            setIfChanged(\.traceSettings, updated)
            if let h = updated.health { setIfChanged(\.traceHealth, h) }
            showToast(language == .zh ? "抓包调试模式已更新" : "Debug capture updated")
        } catch {
            showToast(error.localizedDescription)
        }
    }

    func runTraceGc() async {
        guard !isRunningTraceGc else { return }
        isRunningTraceGc = true
        let base = serverURL
        defer { isRunningTraceGc = false }
        do {
            let report = try await api.runTraceGc(baseURL: base, dryRun: false)
            guard base == serverURL else { return }
            let runs = report?.deletedRuns ?? 0
            let blobs = report?.deletedBlobs ?? 0
            showToast(language == .zh ? "已清理 \(runs) 条旧追踪、\(blobs) 个缓存块" : "Cleaned \(runs) traces, \(blobs) blobs")
            await refreshDiagnostics()
        } catch {
            showToast(error.localizedDescription)
        }
    }

    func fetchMessageTraceTimeline(messageId: String) async -> TraceTimelineResponseDTO? {
        let base = serverURL
        do {
            let traces = try await api.findTracesByMessage(baseURL: base, messageId: messageId, limit: 5)
            guard base == serverURL, let first = traces.first else { return nil }
            let timeline = try await api.fetchTraceTimeline(baseURL: base, traceId: first.traceId)
            guard base == serverURL else { return nil }
            return timeline
        } catch {
            return nil
        }
    }

    // MARK: - Local Backups

    func refreshBackups() async {
        let base = serverURL
        guard let list = try? await api.listBackups(baseURL: base), base == serverURL else { return }
        setIfChanged(\.backups, list)
    }

    @discardableResult
    func createManualBackup() async -> Bool {
        guard !isManagingBackups else { return false }
        isManagingBackups = true
        defer { isManagingBackups = false }
        let base = serverURL
        do {
            let list = try await api.createBackup(baseURL: base, reason: "manual")
            guard base == serverURL else { return false }
            backups = list
            if let st = try? await api.getStatus(baseURL: base) { applyStatus(st) }
            return true
        } catch {
            showToast(error.localizedDescription)
            return false
        }
    }

    func verifyBackup(filename: String) async -> BackupVerificationDTO? {
        do { return try await api.verifyBackup(baseURL: serverURL, filename: filename) }
        catch { showToast(error.localizedDescription); return nil }
    }

    @discardableResult
    func restoreBackup(filename: String) async -> Bool {
        guard !isManagingBackups else { return false }
        isManagingBackups = true
        defer { isManagingBackups = false }
        let base = serverURL
        do {
            try await api.restoreBackup(baseURL: base, filename: filename)
            guard base == serverURL else { return false }
            await bootstrapAndConnect()
            await refreshBackups()
            return true
        } catch {
            showToast(error.localizedDescription)
            return false
        }
    }

    // MARK: - Notifications & Routines

    @discardableResult
    func saveBarkSettings(_ settings: BarkSettingsDTO, deviceKey: String = "", clearDeviceKey: Bool = false) async -> Bool {
        guard !isSavingNotifications, !isTestingBark else { return false }
        isSavingNotifications = true
        defer { isSavingNotifications = false }
        let base = serverURL
        var patch: [String: Any] = [
            "enabled": settings.enabled, "serverUrl": settings.serverUrl, "group": settings.group,
            "notifyOnWorkCompleted": settings.notifyOnWorkCompleted, "notifyOnWorkPaused": settings.notifyOnWorkPaused,
            "notifyOnApprovalRequired": settings.notifyOnApprovalRequired, "notifyOnClarification": settings.notifyOnClarification,
            "quietHoursStart": settings.quietHoursStart ?? "", "quietHoursEnd": settings.quietHoursEnd ?? "",
        ]
        if clearDeviceKey { patch["clearDeviceKey"] = true }
        else if !deviceKey.isEmpty { patch["deviceKey"] = deviceKey }
        do {
            let updated = try await api.updateNotificationSettings(baseURL: base, patch: patch)
            guard base == serverURL else { return false }
            barkSettings = updated
            showToast(language == .zh ? "已保存推送设置" : "Notifications saved")
            return true
        } catch { showToast(error.localizedDescription); return false }
    }

    func sendTestBarkPush() async {
        guard !isTestingBark, !isSavingNotifications else { return }
        isTestingBark = true
        defer { isTestingBark = false }
        do {
            _ = try await api.sendTestNotification(baseURL: serverURL)
            showToast(language == .zh ? "测试推送已发送" : "Test notification sent")
        } catch { showToast(error.localizedDescription) }
    }

    func refreshRoutines() async {
        let base = serverURL, revision = routineRevision
        guard routineRefreshBase != base else { return }
        routineRefreshBase = base
        defer { if routineRefreshBase == base { routineRefreshBase = nil } }
        if let list = try? await api.listRoutines(baseURL: base), base == serverURL, revision == routineRevision {
            setIfChanged(\.routines, list)
        }
    }

    private func mutateRoutine(_ id: String?, operation: () async throws -> RoutineDTO?) async -> Bool {
        if let id, !busyRoutineIds.insert(id).inserted { return false }
        defer { if let id { busyRoutineIds.remove(id) } }
        let base = serverURL
        do {
            let updated = try await operation()
            guard base == serverURL else { return false }
            routineRevision &+= 1
            if let updated {
                if let i = routines.firstIndex(where: { $0.id == updated.id }) { routines[i] = updated }
                else { routines.append(updated) }
            } else { routines.removeAll { $0.id == id } }
            return true
        } catch { showToast(error.localizedDescription); return false }
    }

    func saveRoutine(id: String?, title: String, goal: String, enabled: Bool, schedule: RoutineScheduleDTO, dataClass: String) async -> Bool {
        guard !isSavingRoutine else { return false }
        isSavingRoutine = true
        defer { isSavingRoutine = false }
        return await mutateRoutine(id) {
            let scheduleBody = try JSONSerialization.jsonObject(with: JSONEncoder().encode(schedule))
            let input: [String: Any] = ["title": title, "goal": goal, "enabled": enabled, "schedule": scheduleBody, "dataClass": dataClass]
            if let id { return try await api.updateRoutine(baseURL: serverURL, id: id, patch: input) }
            return try await api.createRoutine(baseURL: serverURL, input: input)
        }
    }

    func toggleRoutine(_ routine: RoutineDTO) async {
        _ = await mutateRoutine(routine.id) {
            try await api.updateRoutine(baseURL: serverURL, id: routine.id, patch: ["enabled": !routine.enabled])
        }
    }

    func deleteRoutine(_ routine: RoutineDTO) async -> Bool {
        await mutateRoutine(routine.id) {
            try await api.deleteRoutine(baseURL: serverURL, id: routine.id)
            return nil
        }
    }

    func runRoutineNow(_ routine: RoutineDTO) async {
        _ = await mutateRoutine(routine.id) {
            let result = try await api.runRoutineNow(baseURL: serverURL, id: routine.id)
            await refreshWork()
            return result.routine
        }
    }

    func toggleBackgroundPause() async {
        guard !isUpdatingSystemState else { return }
        isUpdatingSystemState = true
        defer { isUpdatingSystemState = false }
        let next = !backgroundPaused
        backgroundPaused = next
        do {
            try await api.setBackgroundPause(baseURL: serverURL, paused: next)
            if let work = try? await api.listWorkSessions(baseURL: serverURL) { workSessions = work.sessions; workArtifacts = work.artifacts ?? [] }
        } catch { backgroundPaused = !next; showToast(error.localizedDescription) }
    }

    func clearRestorePause() async {
        guard !isUpdatingSystemState else { return }
        isUpdatingSystemState = true
        defer { isUpdatingSystemState = false }
        do {
            try await api.clearRestorePause(baseURL: serverURL)
            restorePaused = false; restorePausedReason = nil
            showToast(language == .zh ? "已解除恢复暂停状态" : "Restore pause cleared")
        } catch { showToast(error.localizedDescription) }
    }

    // MARK: - Phase 1.5 Follow-Up Queue (Steer vs Follow-Up)

    func enqueueFollowUp(_ content: String, sessionId: String? = nil) {
        guard let sid = sessionId ?? mainSession?.id else { return }
        let trimmed = content.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        var list = queuedFollowUpsBySession[sid] ?? []
        list.append(QueuedFollowUpItem(content: trimmed))
        queuedFollowUpsBySession[sid] = list
    }

    func removeQueuedFollowUp(id: String, sessionId: String? = nil) {
        guard let sid = sessionId ?? mainSession?.id, var list = queuedFollowUpsBySession[sid] else { return }
        list.removeAll { $0.id == id }
        queuedFollowUpsBySession[sid] = list.isEmpty ? nil : list
    }

    @discardableResult
    func pullQueuedFollowUpForEdit(id: String, sessionId: String? = nil) -> String? {
        guard let sid = sessionId ?? mainSession?.id, var list = queuedFollowUpsBySession[sid],
              let idx = list.firstIndex(where: { $0.id == id }) else { return nil }
        let item = list.remove(at: idx)
        queuedFollowUpsBySession[sid] = list.isEmpty ? nil : list
        return item.content
    }

    func promoteFollowUpToSteer(id: String, sessionId: String? = nil) async {
        guard let sid = sessionId ?? mainSession?.id,
              let content = pullQueuedFollowUpForEdit(id: id, sessionId: sid) else { return }
        if sid == mainSession?.id { _ = await sendMainMessage(content) }
        else { _ = await sendSideMessage(content, sessionId: sid) }
    }

    // MARK: - Phase 1.5 If-Match Conflict-Aware Saves, 1C Vault, Learning Switch, Rail Prefs & Sync

    func saveWorkspaceFileChecked(path: String, content: String, expectedHash: String?, force: Bool = false) async -> SaveEditOutcome {
        guard busyWorkspacePaths.insert(path).inserted else { return .failed("正在保存中") }
        defer { busyWorkspacePaths.remove(path) }
        do {
            _ = try await api.updateWorkspaceFile(baseURL: serverURL, path: path, content: content, expectedHash: expectedHash, force: force)
            isLoadingWorkspaceFiles = false
            await refreshWorkspaceFiles(query: workspaceQuery)
            return .saved
        } catch let AssistantAPIError.conflict(payload) {
            return .conflict(payload)
        } catch {
            showToast(error.localizedDescription)
            return .failed(error.localizedDescription)
        }
    }

    func saveIdentityDocChecked(docKey: String, content: String, expectedHash: String?, force: Bool = false) async -> SaveEditOutcome {
        guard !isSavingIdentityDoc else { return .failed("正在保存中") }
        isSavingIdentityDoc = true
        defer { isSavingIdentityDoc = false }
        do {
            try await api.updateIdentityDoc(baseURL: serverURL, docKey: docKey, content: content, expectedHash: expectedHash, force: force)
            if let docs = try? await api.listIdentity(baseURL: serverURL) {
                identityDocs = docs
                hydrateCompanionProfile(from: docs)
            } else if let i = identityDocs.firstIndex(where: { $0.docKey == docKey }) {
                identityDocs[i].content = content
            }
            return .saved
        } catch let AssistantAPIError.conflict(payload) {
            return .conflict(payload)
        } catch {
            showToast(error.localizedDescription)
            return .failed(error.localizedDescription)
        }
    }

    func refreshCognitiveVault() async {
        let base = serverURL
        isLoadingCognitiveVault = true
        defer { isLoadingCognitiveVault = false }
        if let bundle = try? await api.listCognitiveVault(baseURL: base), base == serverURL {
            setIfChanged(\.cognitiveDocs, bundle.docs)
            setIfChanged(\.cognitiveConflicts, bundle.conflicts)
        }
    }

    func saveCognitiveDocChecked(id: String, title: String? = nil, body: String, expectedHash: String?, force: Bool = false) async -> SaveEditOutcome {
        do {
            let updated = try await api.updateCognitiveDoc(baseURL: serverURL, id: id, title: title, body: body, expectedHash: expectedHash, force: force)
            if let i = cognitiveDocs.firstIndex(where: { $0.id == updated.id }) { cognitiveDocs[i] = updated }
            else { cognitiveDocs.insert(updated, at: 0) }
            await refreshCognitiveVault()
            return .saved
        } catch let AssistantAPIError.conflict(payload) {
            await refreshCognitiveVault()
            return .conflict(payload)
        } catch {
            showToast(error.localizedDescription)
            return .failed(error.localizedDescription)
        }
    }

    @discardableResult
    func resolveCognitiveConflict(relPath: String, action: String, mergedBody: String? = nil) async -> Bool {
        do {
            try await api.resolveCognitiveConflict(baseURL: serverURL, conflictRelPath: relPath, action: action, mergedBody: mergedBody)
            await refreshCognitiveVault()
            if let bundle = try? await api.listMemoryBundle(baseURL: serverURL) {
                memories = bundle.memories
                memoryCorrections = bundle.corrections ?? memoryCorrections
            }
            return true
        } catch {
            showToast(error.localizedDescription)
            return false
        }
    }

    func refreshLearningSettings() async {
        let base = serverURL
        if let res = try? await api.getLearningSettings(baseURL: base), base == serverURL {
            setIfChanged(\.autoLearningEnabled, res.autoLearningEnabled)
            setIfChanged(\.learningOutboxPending, res.outboxPending ?? 0)
        }
    }

    func setAutoLearning(enabled: Bool) async {
        guard !isSavingLearningSettings else { return }
        isSavingLearningSettings = true
        let prev = autoLearningEnabled
        autoLearningEnabled = enabled
        defer { isSavingLearningSettings = false }
        do {
            let res = try await api.updateLearningSettings(baseURL: serverURL, autoLearningEnabled: enabled)
            autoLearningEnabled = res.autoLearningEnabled
            learningOutboxPending = res.outboxPending ?? 0
        } catch {
            autoLearningEnabled = prev
            showToast(error.localizedDescription)
        }
    }

    func refreshRailPrefs() async {
        let base = serverURL
        if let res = try? await api.getRailPrefs(baseURL: base), base == serverURL {
            setIfChanged(\.railPrefs, res.prefs)
            setIfChanged(\.registeredObjects, res.objects)
        }
    }

    func updateRailPref(
        objectId: String? = nil, kind: String? = nil, stableKey: String? = nil, currentPath: String? = nil,
        title: String? = nil, pinned: Bool? = nil, hidden: Bool? = nil, markVisited: Bool = false
    ) async {
        let base = serverURL
        if let res = try? await api.updateRailPref(
            baseURL: base, objectId: objectId, kind: kind, stableKey: stableKey, currentPath: currentPath,
            title: title, pinned: pinned, hidden: hidden, markVisited: markVisited
        ), base == serverURL {
            setIfChanged(\.railPrefs, res.prefs)
            setIfChanged(\.registeredObjects, res.objects)
        }
    }

    func refreshSyncStatus() async {
        let base = serverURL
        if let st = try? await api.getSyncStatus(baseURL: base), base == serverURL {
            setIfChanged(\.syncStatus, st)
        }
    }

    func refreshManifestBackups() async {
        let base = serverURL
        if let list = try? await api.listManifestBackups(baseURL: base), base == serverURL {
            setIfChanged(\.manifestBackups, list)
        }
    }

    func createManifestBackup(reason: String = "manual") async -> ManifestBackupSnapshotDTO? {
        guard !isManagingBackups else { return nil }
        isManagingBackups = true
        defer { isManagingBackups = false }
        let base = serverURL
        do {
            let snap = try await api.createManifestBackup(baseURL: base, reason: reason)
            guard base == serverURL else { return nil }
            await refreshManifestBackups()
            if let st = try? await api.getStatus(baseURL: base) { applyStatus(st) }
            return snap
        } catch {
            showToast(error.localizedDescription)
            return nil
        }
    }

    @discardableResult
    func restoreManifestBackup(name: String? = nil, snapshotDir: String? = nil) async -> ManifestRestoreResultDTO? {
        guard !isManagingBackups else { return nil }
        isManagingBackups = true
        defer { isManagingBackups = false }
        let base = serverURL
        do {
            let res = try await api.restoreManifestBackup(baseURL: base, name: name, snapshotDir: snapshotDir)
            guard base == serverURL else { return nil }
            if let updated = res.snapshots {
                setIfChanged(\.manifestBackups, updated)
            }
            if res.result.ok {
                await bootstrapAndConnect()
                await refreshManifestBackups()
            } else {
                let err = res.result.error ?? (language == .zh ? "清单校验未通过，未执行恢复" : "Manifest verification failed")
                showToast(err)
            }
            return res.result
        } catch {
            showToast(error.localizedDescription)
            return nil
        }
    }

    // MARK: - Phase 1 & 2 Unified ACP Multi-Agent Pool & Capability Roster

    func refreshExecutorSettings() async {
        let base = serverURL
        if let snap = try? await api.getExecutorSettings(baseURL: base), base == serverURL {
            setIfChanged(\.executorSettings, snap.settings)
            setIfChanged(\.acpExecutorStatus, snap.acpStatus)
            if let map = snap.acpStatuses, !map.isEmpty {
                setIfChanged(\.acpStatuses, map)
            } else {
                var merged = acpStatuses
                merged[snap.acpStatus.agentId] = snap.acpStatus
                setIfChanged(\.acpStatuses, merged)
            }
            if let presets = snap.acpPresets { setIfChanged(\.acpPresets, presets) }
        }
    }

    func updateExecutorSettings(_ patch: [String: Any]) async {
        guard !isSavingExecutorSettings else { return }
        isSavingExecutorSettings = true
        defer { isSavingExecutorSettings = false }
        let base = serverURL
        do {
            let snap = try await api.updateExecutorSettings(baseURL: base, patch: patch)
            guard base == serverURL else { return }
            setIfChanged(\.executorSettings, snap.settings)
            setIfChanged(\.acpExecutorStatus, snap.acpStatus)
            if let map = snap.acpStatuses, !map.isEmpty { setIfChanged(\.acpStatuses, map) }
            if let presets = snap.acpPresets { setIfChanged(\.acpPresets, presets) }
            await refreshExecutorRoster()
        } catch {
            showToast(error.localizedDescription)
        }
    }

    @discardableResult
    func updateAcpAgentProfile(agentId: String, patch: [String: Any]) async -> Bool {
        guard !isSavingExecutorSettings else { return false }
        isSavingExecutorSettings = true
        defer { isSavingExecutorSettings = false }
        let base = serverURL
        do {
            let snap = try await api.updateAcpAgentProfile(baseURL: base, agentId: agentId, patch: patch)
            guard base == serverURL else { return false }
            setIfChanged(\.executorSettings, snap.settings)
            setIfChanged(\.acpExecutorStatus, snap.acpStatus)
            if let map = snap.acpStatuses, !map.isEmpty { setIfChanged(\.acpStatuses, map) }
            if let presets = snap.acpPresets { setIfChanged(\.acpPresets, presets) }
            await refreshExecutorRoster()
            return true
        } catch {
            showToast(error.localizedDescription)
            return false
        }
    }

    func refreshExecutorRoster() async {
        rosterRefreshSeq &+= 1
        let seq = rosterRefreshSeq
        let base = serverURL
        if let snap = try? await api.getExecutorRoster(baseURL: base),
           seq == rosterRefreshSeq, base == serverURL {
            setIfChanged(\.acpRoster, snap)
        }
    }

    func refreshExecutorCapabilities(writeWiki: Bool = false) async {
        guard !isRefreshingAcpRoster else { return }
        isRefreshingAcpRoster = true
        defer { isRefreshingAcpRoster = false }
        let base = serverURL
        do {
            let snap = try await api.refreshExecutorCapabilities(baseURL: base, writeWiki: writeWiki)
            guard base == serverURL else { return }
            setIfChanged(\.acpRoster, snap)
            await refreshExecutorSettings()
            showToast(language == .zh ? "已刷新 \(snap.readyCount) / \(snap.entries.count) 个 ACP 代理状态" : "Refreshed \(snap.readyCount) / \(snap.entries.count) ACP agents")
        } catch {
            showToast(error.localizedDescription)
        }
    }

    func probeAcpExecutor(agentId: String? = nil) async {
        let targetId = agentId ?? executorSettings?.acpAgentId ?? "agy"
        probingAcpAgentIds.insert(targetId)
        defer { probingAcpAgentIds.remove(targetId) }
        let base = serverURL
        do {
            let st = try await api.probeAcpExecutor(baseURL: base, agentId: agentId)
            guard base == serverURL else { return }
            if agentId == nil || agentId == executorSettings?.acpAgentId {
                setIfChanged(\.acpExecutorStatus, st)
            }
            var merged = acpStatuses
            merged[st.agentId] = st
            setIfChanged(\.acpStatuses, merged)
            await refreshExecutorRoster()
        } catch {
            showToast(error.localizedDescription)
        }
    }

    // MARK: - Phase 3 Multi-Device Thin Nodes (alcor-node)

    func refreshNodes(sessionId: String? = nil) async {
        nodesRefreshSeq &+= 1
        let seq = nodesRefreshSeq
        let base = serverURL
        let sid = sessionId ?? mainSession?.id
        isLoadingNodes = true
        defer { if seq == nodesRefreshSeq && base == serverURL { isLoadingNodes = false } }
        if let snap = try? await api.listNodes(baseURL: base, sessionId: sid),
           seq == nodesRefreshSeq, base == serverURL {
            setIfChanged(\.nodesSnapshot, snap)
        }
    }

    func pairNode(nodeId: String, label: String? = nil) async -> NodePairResponseDTO? {
        guard !isMutatingNodes else { return nil }
        isMutatingNodes = true
        defer { isMutatingNodes = false }
        let base = serverURL
        do {
            let res = try await api.pairNode(baseURL: base, nodeId: nodeId, label: label)
            guard base == serverURL else { return nil }
            await refreshNodes()
            return res
        } catch {
            showToast(error.localizedDescription)
            return nil
        }
    }

    @discardableResult
    func revokeNode(nodeId: String, reason: String? = nil) async -> Bool {
        guard !isMutatingNodes else { return false }
        isMutatingNodes = true
        defer { isMutatingNodes = false }
        let base = serverURL
        do {
            _ = try await api.revokeNode(baseURL: base, nodeId: nodeId, reason: reason)
            guard base == serverURL else { return false }
            await refreshNodes()
            await refreshExecutorRoster()
            showToast(language == .zh ? "已吊销设备节点「\(nodeId)」" : "Revoked node “\(nodeId)”")
            return true
        } catch {
            showToast(error.localizedDescription)
            return false
        }
    }

    @discardableResult
    func drainNode(nodeId: String) async -> [String]? {
        guard !isMutatingNodes else { return nil }
        isMutatingNodes = true
        defer { isMutatingNodes = false }
        let base = serverURL
        do {
            let res = try await api.drainNode(baseURL: base, nodeId: nodeId)
            guard base == serverURL else { return nil }
            await refreshNodes()
            await refreshWork()
            let count = res.resumedWorkSessionIds.count
            showToast(
                count > 0
                    ? (language == .zh ? "已续跑 \(count) 项排队任务" : "Resumed \(count) queued task(s)")
                    : (language == .zh ? "当前无立即可续跑的排队任务" : "No queued tasks ready to resume")
            )
            return res.resumedWorkSessionIds
        } catch {
            showToast(error.localizedDescription)
            return nil
        }
    }

    // MARK: - Phase 2B Segmented Context Outline & Working State

    func refreshSessionContext(sessionId: String) async {
        guard !sessionId.isEmpty else { return }
        let base = serverURL
        isLoadingContextBySession.insert(sessionId)
        defer { isLoadingContextBySession.remove(sessionId) }
        async let outlineReq = try? api.getContextOutline(baseURL: base, sessionId: sessionId)
        async let stateReq = try? api.getContextWorkingState(baseURL: base, sessionId: sessionId)
        let (outline, workingState) = await (outlineReq, stateReq)
        guard base == serverURL else { return }
        if let outline, contextOutlineBySession[sessionId] != outline {
            contextOutlineBySession[sessionId] = outline
        }
        if let workingState, workingStateBySession[sessionId] != workingState {
            workingStateBySession[sessionId] = workingState
        }
    }

    func saveWorkingState(
        sessionId: String,
        goal: String? = nil,
        notes: [String]? = nil,
        todos: [ContextWorkingTodoDTO]? = nil,
        clear: Bool? = nil
    ) async -> WorkingStateSaveResult {
        guard !isSavingWorkingState else { return .failed(language == .zh ? "正在保存中…" : "Saving…") }
        isSavingWorkingState = true
        defer { isSavingWorkingState = false }
        let base = serverURL
        do {
            let updated = try await api.updateContextWorkingState(
                baseURL: base,
                sessionId: sessionId,
                goal: goal,
                notes: notes,
                todos: todos,
                clear: clear
            )
            guard base == serverURL else { return .staleServer }
            workingStateBySession[sessionId] = updated
            if let outline = try? await api.getContextOutline(baseURL: base, sessionId: sessionId), base == serverURL {
                contextOutlineBySession[sessionId] = outline
            }
            showToast(clear == true ? (language == .zh ? "已清空工作区状态" : "Working state cleared") : (language == .zh ? "已保存工作区状态" : "Working state saved"))
            return .saved
        } catch {
            guard base == serverURL else { return .staleServer }
            let raw = error.localizedDescription
            if raw.contains("BUDGET_EXCEEDED") {
                return .failed(language == .zh ? "超出工作区预算上限（最大 12 KB 且不超过 2048 tokens），请精简目标、要点或待办后重试。" : "Working state exceeds budget (max 12 KB and 2048 tokens). Trim goal, notes, or todos and retry.")
            }
            if raw.contains("SECRET_DETECTED") {
                return .failed(language == .zh ? "检测到疑似密钥或敏感凭证，工作区状态禁止写入密钥。" : "Possible secret detected. Working state cannot store credentials.")
            }
            if raw.contains("RESTRICTED_DENIED") {
                return .failed(language == .zh ? "当前工作区包含受限内容，需先授权受限访问。" : "Restricted content access denied.")
            }
            return .failed(raw)
        }
    }

    func readContextBlock(sessionId: String, blockId: String) async -> ContextReadRangeResultDTO? {
        let base = serverURL
        do {
            let result = try await api.readContextRange(baseURL: base, sessionId: sessionId, blockId: blockId)
            guard base == serverURL else { return nil }
            return result
        } catch {
            if base == serverURL { showToast(error.localizedDescription) }
            return nil
        }
    }
}

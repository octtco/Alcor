import SwiftUI

extension View {
    func moriComposer(active: Bool, radius: CGFloat) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        return background {
            shape.fill(active ? MoriStyle.canvas : MoriStyle.composer)
                .overlay(shape.strokeBorder(active ? MoriStyle.line : .clear, lineWidth: 0.8))
                .shadow(color: .black.opacity(active ? 0.055 : 0), radius: 16, y: 5)
        }
    }
}

struct MoriModelControls: View {
    @ObservedObject var store: CompanionStore
    let sessionID: String
    @State private var depth = false
    @Environment(\.openSettings) private var openSettings
    private var zh: Bool { store.language == .zh }
    private var keys: [String] { ["off", "low", "medium", "high"] }
    private var labels: [String] { zh ? ["关闭", "轻量", "均衡", "深度"] : ["Off", "Low", "Medium", "High"] }
    private var options: [String: String] { store.conversationOptions[sessionID] ?? [:] }
    private var slot: String { options["slot"] ?? "companion" }
    private var ready: Bool { store.status?.chatControls == true && store.connectionState.isConnected }
    private var index: Int {
        let effort = options["effort"] ?? store.modelSlots[slot]?.reasoningEffort ?? store.companionReasoningEffort
        return keys.firstIndex(of: effort) ?? 0
    }
    private var available: [String] {
        guard let base = store.modelSlots["companion"], base.channelDataScope == "full_trust" else { return ["companion"] }
        return ["companion"] + ["worker", "utility"].filter { key in
            guard let info = store.modelSlots[key] else { return false }
            return info.inherited == false && info.channelDataScope == "full_trust" && info.name == base.name && info.model != base.model
        }
    }
    var body: some View {
        HStack(spacing: 14) {
            MoriMenuButton(items: modelItems, width: 236, trailing: true) { open in
                HStack(spacing: 5) {
                    Text(options["model"] ?? store.primaryModelName).lineLimit(1).truncationMode(.middle)
                    Image(systemName: "chevron.down").font(.system(size: 9)).rotationEffect(.degrees(open ? 180 : 0))
                }.frame(height: 27).contentShape(Rectangle())
            }.accessibilityHint(zh ? "当前对话的模型" : "Model for this conversation")
            Button { depth.toggle() } label: {
                HStack(spacing: 6) {
                    Image(systemName: "circle.grid.cross.fill")
                    Text(labels[index]).fixedSize()
                }.frame(height: 27).contentShape(Rectangle())
            }.foregroundStyle(depth ? store.accent.color : MoriStyle.secondary)
            .popover(isPresented: $depth, arrowEdge: .top) {
                if ready {
                    MoriDepthWave(labels: labels, accent: store.accent.color, selected: Binding(get: { index }, set: { i in
                        store.conversationOptions[sessionID, default: [:]]["effort"] = keys[i]
                    })).padding(.horizontal, 10).frame(width: 266, height: 108)
                } else { unavailable }
            }
        }.buttonStyle(.plain).font(.system(size: 12)).foregroundStyle(MoriStyle.secondary)
            .disabled(sessionID.isEmpty)
    }
    private var unavailable: some View {
        Text(zh ? "请连接支持对话选项的新版服务。" : "Connect to an updated server for chat controls.")
            .font(.callout).padding(16).frame(maxWidth: 248)
    }
    private var modelItems: [MoriMenuItem] {
        var items = available.map { key in
            let info = store.modelSlots[key]
            return MoriMenuItem(title: info?.model ?? store.primaryModelName, enabled: ready, checked: slot == key) {
                var next = options
                next["slot"] = key == "companion" ? nil : key
                next["model"] = key == "companion" ? nil : info?.model
                next["provider"] = key == "companion" ? nil : info?.name
                store.conversationOptions[sessionID] = next
            }
        }
        if !options.isEmpty {
            items.append(MoriMenuItem(title: zh ? "恢复默认模型与深度" : "Reset model and depth", icon: "arrow.uturn.backward", startsGroup: true) {
                store.conversationOptions[sessionID] = nil
            })
        }
        items.append(MoriMenuItem(title: zh ? "管理模型与接入" : "Manage models", icon: "slider.horizontal.3", startsGroup: options.isEmpty) {
            openSettings()
        })
        return items
    }
}

struct MoriReplyHeader: View {
    let store: CompanionStore
    let message: MessageDTO
    var compact = false
    private var activity: String? {
        guard let running = store.liveActivitiesByMessage[message.id]?.last(where: { $0.stepStatus == .running }) else { return nil }
        let zh = store.language == .zh
        if ["workspace_read", "workspace_write"].contains(running.toolName), let colon = running.summary.firstIndex(of: "：") {
            let name = (String(running.summary[running.summary.index(after: colon)...]) as NSString).lastPathComponent
            if !name.isEmpty { return (zh ? "正在处理 " : "Working on ") + name }
        }
        return zh ? "正在处理…" : "Working…"
    }
    var body: some View {
        if message.status == "streaming" && (message.content.isEmpty || activity != nil) && store.inlineApprovals(for: message).isEmpty {
            MoriThinking(style: store.inkStyle(for: message.id), accent: store.accent.color, file: activity).id(message.id)
        } else {
            HStack(spacing: 6) {
                MoriMark().frame(width: compact ? 16 : 19)
                Text("Mori").font(.system(size: compact ? 13 : 14.5, weight: .medium))
            }
        }
    }
}

extension MessageDTO {
    func fileSnippet(_ path: String) -> String? {
        for entry in (metadata?["toolTrace"]?.arrayValue ?? []).reversed() {
            guard let tool = entry.objectValue, tool["toolName"]?.stringValue == "workspace_write",
                  tool["status"]?.stringValue == "completed", let raw = tool["argumentsJson"]?.stringValue,
                  let args = try? JSONDecoder().decode([String: JSONValue].self, from: Data(raw.utf8)),
                  args["path"]?.stringValue == path, let content = args["content"]?.stringValue else { continue }
            return Self.previewText(content, filename: (path as NSString).lastPathComponent)
        }
        return nil
    }

    static func previewText(_ content: String, filename: String) -> String? {
        let title = (filename as NSString).deletingPathExtension
        let trim = CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "#"))
        let lines = content.prefix(512).split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: trim) }.filter { !$0.isEmpty }
        let text = lines.dropFirst(lines.first == title ? 1 : 0).joined(separator: " ")
        return text.isEmpty ? nil : String(text.prefix(100))
    }

    var resultPaths: [String] {
        var seen: Set<String> = []
        return (metadata?["toolTrace"]?.arrayValue ?? []).compactMap { entry in
            guard let trace = entry.objectValue, trace["status"]?.stringValue == "completed",
                  trace["toolName"]?.stringValue == "workspace_write" else { return nil }
            let raw = trace["argumentsJson"]?.stringValue ?? trace["argsPreview"]?.stringValue ?? ""
            let args = try? JSONDecoder().decode([String: JSONValue].self, from: Data(raw.utf8))
            guard args?["action"]?.stringValue != "delete", let path = trace["workspacePath"]?.stringValue ?? args?["path"]?.stringValue,
                  !path.isEmpty, !path.hasPrefix("/"), path != "[redacted secret]", seen.insert(path).inserted else { return nil }
            return path
        }
    }
}

struct MoriFileResult: View {
    let store: CompanionStore
    let path: String
    var snippet: String?
    @State private var hovered = false
    @AppStorage("mori.minimal") private var simple = false
    @Environment(\.accessibilityReduceMotion) private var still
    @Environment(\.recordMoriVisit) private var record
    private var name: String { (path as NSString).lastPathComponent }
    var body: some View {
        Button {
            record(.file(path)); store.isSideChatOpen = false; store.inspectorPath = path
        } label: {
            HStack(spacing: 11) {
                if simple { Image(systemName: "doc.text").foregroundStyle(store.accent.color) }
                else {
                    ZStack {
                        page.rotationEffect(.degrees(9))
                        page.overlay(alignment: .topTrailing) {
                            Image(systemName: "paperclip").font(.system(size: 11)).foregroundStyle(store.accent.color)
                                .rotationEffect(.degrees(-34)).offset(x: -3, y: -3)
                        }
                            .rotationEffect(.degrees(hovered && !still ? -14 : -6)).offset(x: -3)
                    }.frame(width: 42, height: 46)
                }
                VStack(alignment: .leading, spacing: 5) {
                    Text(name).font(.system(size: 13.5, weight: .medium)).lineLimit(1).truncationMode(.middle)
                    if !simple { Text(snippet ?? (path == name ? (store.language == .zh ? "工作区文件" : "Workspace file") : path)).font(.system(size: 12)).lineLimit(1).truncationMode(.middle).foregroundStyle(MoriStyle.quiet) }
                }
                Spacer(minLength: 2)
                Image(systemName: "arrow.up.right").font(.system(size: 11)).foregroundStyle(MoriStyle.secondary)
            }.padding(.horizontal, simple ? 0 : 14).padding(.vertical, simple ? 4 : 11)
                .frame(maxWidth: 347).background(simple ? Color.clear : MoriStyle.surface, in: RoundedRectangle(cornerRadius: 15))
                .contentShape(Rectangle())
        }.buttonStyle(.plain).help(path).onHover { hovered = $0 }.animation(still ? nil : .easeOut(duration: 0.18), value: hovered)
    }
    private var page: some View {
        RoundedRectangle(cornerRadius: 4).fill(MoriStyle.canvas).frame(width: 31, height: 40)
            .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(MoriStyle.line, lineWidth: 0.7))
            .overlay(alignment: .leading) {
                Image(systemName: "text.alignleft").font(.system(size: 15, weight: .light))
                    .foregroundStyle(MoriStyle.ink.opacity(0.22)).padding(.leading, 6)
            }
            .shadow(color: .black.opacity(0.04), radius: 2, y: 2)
    }
}

struct MoriFileInspector: View {
    @ObservedObject var store: CompanionStore
    let path: String
    let open: () -> Void
    @State private var file: WorkspaceFileDetailDTO?
    @State private var failed = false
    @State private var attempt = 0
    private var zh: Bool { store.language == .zh }
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if let file {
                Text(file.basename).font(.system(size: 17, weight: .semibold)).textSelection(.enabled)
                Text(ByteFormatHelper.format(file.sizeBytes) + " · " + LocalTimestampFormatter.dialogueHeader(from: file.updatedAt, isZh: zh))
                    .font(.caption).foregroundStyle(MoriStyle.quiet)
                HStack(spacing: 15) {
                    Button(zh ? "展开" : "Expand", action: open)
                    Button(zh ? "引用" : "Quote") {
                        store.isHubOpen = false; store.quotedText = fileReference(file)
                    }
                    Button(zh ? "旁聊" : "Side chat") {
                        Task {
                            let ids = Set(store.sideChats.map(\.id))
                            await store.createSideChat(topic: String(file.basename.prefix(60)))
                            if let id = store.activeSideChatId, !ids.contains(id) { store.sideDraftTextBySession[id] = fileReference(file) + "\n" }
                        }
                    }.disabled(store.isCreatingSideChat)
                }.font(.system(size: 12)).buttonStyle(.plain).foregroundStyle(MoriStyle.secondary)
                if let text = file.content {
                    RichMarkdownView(content: String(text.prefix(12000)), accent: store.accent, isZh: zh, compact: true).textSelection(.enabled)
                    if text.count > 12000 || file.truncated == true { Text(zh ? "仅显示预览" : "Preview only").font(.caption).foregroundStyle(MoriStyle.quiet) }
                } else if file.isImage {
                    WorkspaceAsyncThumbnail(workspacePath: path, serverURL: store.serverURL, width: 210, height: 200, cornerRadius: 10)
                } else { Text(file.mimeType).foregroundStyle(MoriStyle.quiet) }
            } else if failed {
                Text(zh ? "文件暂时不可用" : "File unavailable")
                Button(zh ? "重试" : "Retry") { attempt += 1 }
            } else { ProgressView().controlSize(.small) }
        }.frame(maxWidth: .infinity, alignment: .leading).padding(20)
        .task(id: attempt) {
            failed = false
            let result = await store.loadWorkspaceFileDetail(path: path)
            guard !Task.isCancelled else { return }
            file = result; failed = result == nil
        }
    }
    private func fileReference(_ file: WorkspaceFileDetailDTO) -> String {
        "工作区文件：\(file.path)\n" + String((file.content ?? "").prefix(800))
    }
}

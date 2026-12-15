import SwiftUI

extension View {
    func moriComposer(active: Bool, radius: CGFloat) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        return background {
            shape.fill(active ? MoriStyle.canvas : MoriStyle.composer)
                .overlay(shape.strokeBorder(active ? MoriStyle.line : .clear, lineWidth: 0.8))
                .shadow(color: .black.opacity(active ? 0.035 : 0), radius: 7, y: 3)
                .shadow(color: .black.opacity(active ? 0.055 : 0), radius: 22, y: 10)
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
    private var slot: String {
        let raw = options["slot"] ?? "companion"
        return available.contains(raw) ? raw : "companion"
    }
    private var ready: Bool { store.status?.chatControls == true && store.connectionState.isConnected }
    private var defaultEffort: String {
        store.modelSlots[slot]?.reasoningEffort ?? store.companionReasoningEffort
    }
    private var hasEffortOverride: Bool {
        if let custom = options["effort"] { return custom != defaultEffort }
        return false
    }
    private var index: Int {
        let effort = options["effort"] ?? defaultEffort
        return keys.firstIndex(of: effort) ?? 0
    }
    private var activeModelName: String {
        if slot != "companion", let m = options["model"], !m.isEmpty { return m }
        return store.modelSlots[slot]?.model ?? store.primaryModelName
    }
    private var supportsDepth: Bool {
        activeModelName.lowercased() != "mock"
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
                    Text(activeModelName).lineLimit(1).truncationMode(.middle)
                    Image(systemName: "chevron.down").font(.system(size: 9)).rotationEffect(.degrees(open ? 180 : 0))
                }.frame(height: 27).contentShape(Rectangle())
            }.accessibilityHint(zh ? "当前对话的模型" : "Model for this conversation")
            if supportsDepth {
                Button { depth.toggle() } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "waveform").font(.system(size: 13, weight: .light))
                        Text(labels[index]).fixedSize()
                    }.frame(height: 27).contentShape(Rectangle())
                }.foregroundStyle(depth || hasEffortOverride ? store.accent.textColor : MoriStyle.secondary)
                .popover(isPresented: $depth, arrowEdge: .top) {
                    if ready {
                        VStack(spacing: 6) {
                            MoriDepthWave(labels: labels, accent: store.accent.color, selected: Binding(get: { index }, set: { i in
                                let chosen = keys[i]
                                var next = options
                                next["effort"] = chosen == defaultEffort ? nil : chosen
                                store.conversationOptions[sessionID] = next.isEmpty ? nil : next
                            }), zh: zh).padding(.horizontal, 10)
                            if hasEffortOverride {
                                Button(zh ? "恢复默认（\(labels[keys.firstIndex(of: defaultEffort) ?? 0])）" : "Reset to default") {
                                    var next = options
                                    next["effort"] = nil
                                    store.conversationOptions[sessionID] = next.isEmpty ? nil : next
                                }
                                .buttonStyle(.plain)
                                .font(.system(size: 11.5))
                                .foregroundStyle(MoriStyle.quiet)
                                .padding(.bottom, 6)
                            }
                        }
                        .padding(.top, 8).padding(.bottom, hasEffortOverride ? 4 : 8)
                        .frame(width: 266)
                        .background(MoriStyle.elevated)
                    } else { unavailable }
                }
            }
        }.buttonStyle(.plain).font(.system(size: 12)).foregroundStyle(MoriStyle.secondary)
            .disabled(sessionID.isEmpty)
            .onChange(of: available) { _, valid in
                if let chosen = options["slot"], !valid.contains(chosen) {
                    var next = options
                    next["slot"] = nil; next["model"] = nil; next["provider"] = nil
                    store.conversationOptions[sessionID] = next.isEmpty ? nil : next
                }
            }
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
                store.conversationOptions[sessionID] = next.isEmpty ? nil : next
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
    private static let fileTools: Set<String> = ["workspace_read", "workspace_write", "workspace_list", "workspace_delete", "workspace_undo"]
    private var activity: String? {
        guard let running = store.liveActivitiesByMessage[message.id]?.last(where: { $0.stepStatus == .running }) else { return nil }
        guard Self.fileTools.contains(running.toolName) || running.toolName.hasPrefix("workspace_") else { return nil }
        let zh = store.language == .zh
        let raw = running.summary
        if let sep = raw.firstIndex(of: "：") ?? raw.firstIndex(of: ":") {
            let tail = raw[raw.index(after: sep)...].trimmingCharacters(in: .whitespacesAndNewlines)
            let name = (tail as NSString).lastPathComponent
            if !name.isEmpty { return (zh ? "正在处理 " : "Working on ") + name }
        }
        return nil
    }
    var body: some View {
        if message.status == "streaming" && message.content.isEmpty && store.inlineApprovals(for: message).isEmpty {
            MoriThinking(style: store.inkStyle(for: message.id), accent: store.accent.color, file: activity, compact: compact).id(message.id)
        } else {
            HStack(spacing: 6) {
                MoriMark().frame(width: compact ? 16 : 19).rotationEffect(.degrees(10))
                Text("Mori").font(.system(size: compact ? 13 : 14.5, weight: .semibold))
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
    @AppStorage("mori.reduceMotion") private var appReduce = false
    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @Environment(\.recordMoriVisit) private var record
    private var still: Bool { sysReduce || appReduce }
    private var zh: Bool { store.language == .zh }
    private var name: String { (path as NSString).lastPathComponent }
    private var ext: String { (name as NSString).pathExtension.uppercased() }
    private var metaLine: String {
        if let snippet, !snippet.isEmpty { return snippet }
        var parts: [String] = []
        if !ext.isEmpty { parts.append(ext) }
        if let item = store.workspaceFiles.first(where: { $0.path == path }) {
            parts.append(LocalTimestampFormatter.dialogueHeader(from: item.updatedAt, isZh: zh))
        } else if path != name {
            parts.append(path)
        } else {
            parts.append(zh ? "工作区文件" : "Workspace file")
        }
        return parts.joined(separator: " · ")
    }
    var body: some View {
        HStack(spacing: 8) {
            Button {
                record(.file(path)); store.isSideChatOpen = false; store.inspectorPath = path
            } label: {
                HStack(spacing: 11) {
                    if simple {
                        Image(systemName: "doc.text").foregroundStyle(store.accent.textColor)
                    } else {
                        ZStack {
                            sheetBack.rotationEffect(.degrees(hovered && !still ? 11 : 8))
                            sheetFront.overlay(alignment: .topTrailing) {
                                Image(systemName: "paperclip").font(.system(size: 11)).foregroundStyle(store.accent.color)
                                    .rotationEffect(.degrees(-34)).offset(x: -3, y: -3)
                            }
                            .rotationEffect(.degrees(hovered && !still ? -13 : -6)).offset(x: -3)
                        }.frame(width: 42, height: 46)
                    }
                    VStack(alignment: .leading, spacing: 5) {
                        Text(name).font(.system(size: 13.5, weight: .medium)).lineLimit(1).truncationMode(.middle)
                        if !simple {
                            Text(metaLine).font(.system(size: 12)).lineLimit(1).truncationMode(.middle).foregroundStyle(MoriStyle.quiet)
                        }
                    }
                    Spacer(minLength: 2)
                }.contentShape(Rectangle())
            }.buttonStyle(.plain)

            if hovered && !simple {
                HStack(spacing: 4) {
                    Button {
                        store.isHubOpen = false
                        store.quotedText = (zh ? "工作区文件：\(path)\n" : "Workspace file: \(path)\n") + (snippet ?? "")
                    } label: {
                        Image(systemName: "quote.opening").font(.system(size: 11)).foregroundStyle(MoriStyle.secondary)
                            .frame(width: 24, height: 24).contentShape(Rectangle())
                    }.buttonStyle(MoriRowStyle()).help(zh ? "引用到输入框" : "Quote")
                    Button {
                        Task {
                            let ids = Set(store.sideChats.map(\.id))
                            await store.createSideChat(topic: String(name.prefix(60)))
                            if let id = store.activeSideChatId, !ids.contains(id) {
                                store.sideDraftTextBySession[id] = (zh ? "工作区文件：\(path)\n" : "Workspace file: \(path)\n") + (snippet ?? "")
                            }
                        }
                    } label: {
                        Image(systemName: "arrow.triangle.branch").font(.system(size: 11)).foregroundStyle(MoriStyle.secondary)
                            .frame(width: 24, height: 24).contentShape(Rectangle())
                    }.buttonStyle(MoriRowStyle()).disabled(store.isCreatingSideChat).help(zh ? "发起旁聊" : "Side chat")
                }
            } else {
                Image(systemName: "arrow.up.right").font(.system(size: 11)).foregroundStyle(MoriStyle.secondary)
            }
        }
        .padding(.horizontal, simple ? 0 : 15).padding(.vertical, simple ? 4 : 13)
        .frame(maxWidth: 347)
        .background(simple ? Color.clear : MoriStyle.surface, in: RoundedRectangle(cornerRadius: 15, style: .continuous))
        .help(path)
        .onHover { hovered = $0 }
        .animation(still ? nil : .easeOut(duration: 0.18), value: hovered)
    }

    private var sheetBack: some View {
        RoundedRectangle(cornerRadius: 4, style: .continuous).fill(MoriStyle.elevated).frame(width: 31, height: 40)
            .overlay(RoundedRectangle(cornerRadius: 4, style: .continuous).strokeBorder(MoriStyle.line, lineWidth: 0.7))
            .shadow(color: .black.opacity(0.035), radius: 2, y: 1.5)
    }

    private var sheetFront: some View {
        RoundedRectangle(cornerRadius: 4, style: .continuous).fill(MoriStyle.elevated).frame(width: 31, height: 40)
            .overlay(RoundedRectangle(cornerRadius: 4, style: .continuous).strokeBorder(MoriStyle.line, lineWidth: 0.7))
            .overlay(alignment: .topLeading) {
                if let snippet, !snippet.isEmpty {
                    Text(snippet)
                        .font(.system(size: 4.5, weight: .regular))
                        .lineSpacing(1.2)
                        .foregroundStyle(MoriStyle.quiet)
                        .lineLimit(5)
                        .padding(.horizontal, 4).padding(.top, 7)
                } else {
                    Text(ext.isEmpty ? "TXT" : String(ext.prefix(4)))
                        .font(.system(size: 7, weight: .semibold, design: .monospaced))
                        .foregroundStyle(MoriStyle.quiet)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .shadow(color: .black.opacity(0.045), radius: 2, y: 2)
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
                    WorkspaceAsyncThumbnail(workspacePath: path, serverURL: store.serverURL, width: 296, height: 320, cornerRadius: 10, fit: true)
                } else { Text(file.mimeType).foregroundStyle(MoriStyle.quiet) }
            } else if failed {
                Text(zh ? "文件暂时不可用" : "File unavailable").foregroundStyle(MoriStyle.secondary)
                Button(zh ? "重试" : "Retry") { attempt += 1 }
                    .buttonStyle(.plain).font(.system(size: 12.5, weight: .medium)).foregroundStyle(store.accent.textColor)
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
        let header = zh ? "工作区文件：\(file.path)\n" : "Workspace file: \(file.path)\n"
        return header + String((file.content ?? "").prefix(800))
    }
}

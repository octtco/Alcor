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
    private var options: [String: String] { store.conversationOptions[sessionID] ?? [:] }
    private var slot: String {
        let raw = options["slot"] ?? "companion"
        return available.contains(raw) ? raw : "companion"
    }
    private var ready: Bool { store.status?.chatControls == true && store.connectionState.isConnected }
    private var capability: MoriReasoningCapability { store.reasoningCapability(forSlot: slot) }
    private var keys: [String] { capability.supported }
    private var labels: [String] {
        MoriEffortCatalog.labels(for: capability, zh: zh, compact: keys.count >= 5)
    }
    private var defaultEffort: String {
        let raw = store.modelSlots[slot]?.reasoningEffort ?? (slot == "worker" ? store.workerReasoningEffort : store.companionReasoningEffort)
        return MoriEffortCatalog.clampedEffort(raw, in: capability)
    }
    private var activeEffort: String {
        let raw = options["effort"] ?? defaultEffort
        return MoriEffortCatalog.clampedEffort(raw, in: capability)
    }
    private var hasEffortOverride: Bool {
        if let custom = options["effort"], capability.isSupported {
            return MoriEffortCatalog.clampedEffort(custom, in: capability) != defaultEffort
        }
        return false
    }
    private var index: Int {
        MoriEffortCatalog.index(for: activeEffort, in: capability)
    }
    private var activeModelName: String {
        if slot != "companion", let m = options["model"], !m.isEmpty { return m }
        return store.modelSlots[slot]?.model ?? store.primaryModelName
    }
    private var supportsDepth: Bool {
        capability.isSupported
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
            if supportsDepth, !labels.isEmpty {
                Button { depth.toggle() } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "waveform").font(.system(size: 13, weight: .light))
                        Text(MoriEffortCatalog.label(for: activeEffort, in: capability, zh: zh, compact: false)).fixedSize()
                    }.frame(height: 27).contentShape(Rectangle())
                }.foregroundStyle(depth || hasEffortOverride ? store.accent.textColor : MoriStyle.secondary)
                .popover(isPresented: $depth, arrowEdge: .top) {
                    if ready {
                        VStack(spacing: 6) {
                            MoriDepthWave(labels: labels, accent: store.accent.color, selected: Binding(get: { index }, set: { i in
                                let chosen = MoriEffortCatalog.key(for: i, in: capability)
                                var next = options
                                next["effort"] = chosen == defaultEffort ? nil : chosen
                                store.conversationOptions[sessionID] = next.isEmpty ? nil : next
                            }), zh: zh).padding(.horizontal, 10)
                            if !capability.supportsOff {
                                Text(zh ? "当前模型不支持关闭思考" : "This model always uses thinking")
                                    .font(.system(size: 11))
                                    .foregroundStyle(MoriStyle.quiet)
                                    .padding(.bottom, hasEffortOverride ? 2 : 4)
                            }
                            if hasEffortOverride {
                                let defaultLabel = MoriEffortCatalog.label(for: defaultEffort, in: capability, zh: zh, compact: false)
                                Button(zh ? "恢复默认（\(defaultLabel)）" : "Reset to default (\(defaultLabel))") {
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
                        .frame(width: keys.count >= 5 ? 316 : 266)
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
                    let compCap = store.reasoningCapability(forSlot: "companion")
                    if let eff = next["effort"] {
                        if !compCap.isSupported {
                            next["effort"] = nil
                        } else {
                            let clamped = MoriEffortCatalog.clampedEffort(eff, in: compCap)
                            next["effort"] = clamped == store.companionReasoningEffort ? nil : clamped
                        }
                    }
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
                let nextCap = store.reasoningCapability(forSlot: key)
                let nextDefault = MoriEffortCatalog.clampedEffort(
                    store.modelSlots[key]?.reasoningEffort ?? (key == "worker" ? store.workerReasoningEffort : store.companionReasoningEffort),
                    in: nextCap
                )
                if let eff = next["effort"] {
                    if !nextCap.isSupported {
                        next["effort"] = nil
                    } else {
                        let clamped = MoriEffortCatalog.clampedEffort(eff, in: nextCap)
                        next["effort"] = clamped == nextDefault ? nil : clamped
                    }
                }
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

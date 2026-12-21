import SwiftUI

// MARK: - Observability Trace Health Degraded Strip

public struct MoriTraceDegradedNotice: View {
    @ObservedObject var store: CompanionStore

    public init(store: CompanionStore) {
        self.store = store
    }

    private var zh: Bool { store.language == .zh }

    public var body: some View {
        if store.traceDegraded {
            let reason = store.traceHealth?.reason ?? store.traceHealth?.lastDegradedReason
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 7) {
                    Image(systemName: "exclamationmark.triangle")
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(Color.orange)
                    Text(zh ? "追踪侧车库已降级，不影响正常对话" : "Trace sidecar degraded — normal chat is unaffected")
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(MoriStyle.ink)
                }
                if let reason, !reason.isEmpty {
                    Text(reason)
                        .font(.system(size: 11.5))
                        .foregroundStyle(MoriStyle.secondary)
                        .lineLimit(3)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.orange.opacity(0.08), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(Color.orange.opacity(0.28), lineWidth: 0.7))
        }
    }
}

// MARK: - Phase 3 Multi-Device Thin Nodes (alcor-node) & Offline Waiting Queue

public struct MoriDeviceNodesSection: View {
    @ObservedObject var store: CompanionStore

    @State private var showingPairSheet = false
    @State private var revokeTarget: DeviceNodeDTO?

    public init(store: CompanionStore) {
        self.store = store
    }

    private var zh: Bool { store.language == .zh }
    private var snapshot: NodesListResponseDTO? { store.nodesSnapshot }

    public var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                if let hub = snapshot?.hub {
                    let isLinuxHub = hub.mode == "linux_hub"
                    HStack(spacing: 6) {
                        Image(systemName: isLinuxHub ? "server.rack" : "desktopcomputer")
                            .font(.system(size: 12.5, weight: .light))
                            .foregroundStyle(store.accent.textColor)
                        Text(isLinuxHub ? "7×24 Linux Hub" : "macOS Hub")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(MoriStyle.ink)
                        Text("·")
                            .foregroundStyle(MoriStyle.quiet)
                        Text(hub.label)
                            .font(.system(size: 12))
                            .foregroundStyle(MoriStyle.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                } else {
                    Text(store.connectionState.isConnected
                         ? (zh ? "正在加载节点列表…" : "Loading nodes…")
                         : (zh ? "连接服务端后管理多设备节点" : "Connect to manage device nodes"))
                        .font(.system(size: 12.5))
                        .foregroundStyle(MoriStyle.quiet)
                }

                Spacer(minLength: 4)

                Button {
                    ChromaticHaptics.soft()
                    Task { await store.refreshNodes() }
                } label: {
                    Image(systemName: "arrow.clockwise")
                        .font(.system(size: 12.5, weight: .regular))
                        .foregroundStyle(MoriStyle.secondary)
                        #if os(iOS)
                        .frame(width: 34, height: 34)
                        #else
                        .frame(width: 26, height: 26)
                        #endif
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!store.connectionState.isConnected || store.isLoadingNodes)
                .accessibilityLabel(zh ? "刷新设备节点" : "Refresh nodes")

                Button {
                    ChromaticHaptics.soft()
                    showingPairSheet = true
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "plus")
                            .font(.system(size: 11, weight: .medium))
                        Text(zh ? "配对新设备" : "Pair device")
                            .font(.system(size: 12.5, weight: .medium))
                    }
                    .foregroundStyle(store.accent.textColor)
                    #if os(iOS)
                    .padding(.horizontal, 10)
                    .frame(minHeight: 34)
                    #else
                    .padding(.horizontal, 8)
                    .frame(height: 26)
                    #endif
                    .background(store.accent.color.opacity(0.10), in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(!store.connectionState.isConnected || store.isMutatingNodes)
            }

            if let nodes = snapshot?.nodes, !nodes.isEmpty {
                VStack(spacing: 8) {
                    ForEach(nodes) { node in
                        nodeCard(node)
                    }
                }
            }

            if let waiting = snapshot?.waitingWorkSessions, !waiting.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 6) {
                        Image(systemName: "wifi.slash")
                            .font(.system(size: 11.5))
                            .foregroundStyle(Color.orange)
                        Text(zh ? "离线等待队列（\(waiting.count)）" : "Offline waiting queue (\(waiting.count))")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(MoriStyle.secondary)
                    }
                    .padding(.top, 4)

                    ForEach(waiting) { task in
                        waitingTaskRow(task)
                    }
                }
            }
        }
        .sheet(isPresented: $showingPairSheet) {
            MoriPairNodeSheet(store: store)
                #if os(iOS)
                .presentationDetents([.large])
                .presentationDragIndicator(.hidden)
                .presentationCornerRadius(28)
                .presentationBackground(MoriStyle.canvas)
                #endif
        }
        .alert(
            zh ? "吊销设备节点？" : "Revoke device node?",
            isPresented: Binding(get: { revokeTarget != nil }, set: { if !$0 { revokeTarget = nil } }),
            presenting: revokeTarget
        ) { node in
            Button(zh ? "取消" : "Cancel", role: .cancel) {}
            Button(zh ? "确认吊销" : "Revoke", role: .destructive) {
                Task { _ = await store.revokeNode(nodeId: node.nodeId, reason: "Revoked from app settings") }
            }
        } message: { node in
            Text(
                zh
                    ? "将立即断开「\(node.label)」（\(node.nodeId)）并阻断重连；如需再次接入需要重新配对签发新 Token。"
                    : "Disconnects “\(node.label)” (\(node.nodeId)) immediately and blocks reconnection until re-paired."
            )
        }
    }

    private func nodeCard(_ node: DeviceNodeDTO) -> some View {
        let readyAgents = node.capabilities.acpAgents.filter { $0.available && $0.authenticated }.map(\.agentId)
        let waitingCount = (snapshot?.waitingWorkSessions ?? []).filter { $0.waitingForNodeId == node.nodeId }.count

        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 9) {
                Image(systemName: platformSymbol(node.platform))
                    .font(.system(size: 15, weight: .light))
                    .foregroundStyle(node.online ? store.accent.textColor : MoriStyle.quiet)
                    .frame(width: 20)

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(node.label)
                            .font(.system(size: 13.5, weight: .medium))
                            .foregroundStyle(MoriStyle.ink)
                            .lineLimit(1)
                        if node.isLocal {
                            Text(zh ? "本机" : "Local")
                                .font(.system(size: 10.5, weight: .medium))
                                .foregroundStyle(store.accent.textColor)
                                .padding(.horizontal, 6).padding(.vertical, 1.5)
                                .background(store.accent.color.opacity(0.11), in: Capsule())
                        }
                        if node.revoked {
                            Text(zh ? "已吊销" : "Revoked")
                                .font(.system(size: 10.5, weight: .medium))
                                .foregroundStyle(MoriStyle.danger)
                                .padding(.horizontal, 6).padding(.vertical, 1.5)
                                .background(MoriStyle.danger.opacity(0.10), in: Capsule())
                        }
                    }
                    HStack(spacing: 5) {
                        Text(node.nodeId)
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundStyle(MoriStyle.quiet)
                        if let ver = node.nodeVersion, !ver.isEmpty {
                            Text("· v\(ver)")
                                .font(.system(size: 11, design: .monospaced))
                                .foregroundStyle(MoriStyle.quiet)
                        }
                        if let seen = node.lastSeenAt, !seen.isEmpty, !node.online {
                            Text("· \(LocalTimestampFormatter.dialogueHeader(from: seen, isZh: zh))")
                                .font(.system(size: 11))
                                .foregroundStyle(MoriStyle.quiet)
                        }
                    }
                    .lineLimit(1)
                }

                Spacer(minLength: 6)

                HStack(spacing: 5) {
                    Circle()
                        .fill(node.online ? store.accent.color : MoriStyle.quiet)
                        .frame(width: 6, height: 6)
                    Text(node.online ? (zh ? "在线" : "Online") : (zh ? "离线" : "Offline"))
                        .font(.system(size: 11.5, weight: node.online ? .medium : .regular))
                        .foregroundStyle(node.online ? store.accent.textColor : MoriStyle.quiet)
                }
            }

            // Capability pills
            HStack(spacing: 6) {
                if !readyAgents.isEmpty {
                    capabilityChip("ACP: " + readyAgents.joined(separator: ", "))
                }
                if node.capabilities.pim {
                    capabilityChip(zh ? "日历/提醒" : "PIM")
                }
                if node.capabilities.worktree {
                    capabilityChip("Worktree")
                }
                if node.activeTaskCount > 0 {
                    capabilityChip(zh ? "运行中 \(node.activeTaskCount)" : "\(node.activeTaskCount) active", accent: true)
                }
                if waitingCount > 0 {
                    capabilityChip(zh ? "排队 \(waitingCount)" : "\(waitingCount) queued", warning: true)
                }
            }

            if !node.isLocal && !node.revoked {
                HStack(spacing: 12) {
                    if let masked = node.tokenMasked, !masked.isEmpty {
                        Text(masked)
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundStyle(MoriStyle.quiet)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 4)
                    if node.online || waitingCount > 0 {
                        Button {
                            ChromaticHaptics.soft()
                            Task { _ = await store.drainNode(nodeId: node.nodeId) }
                        } label: {
                            Text(zh ? "续跑队列" : "Drain queue")
                                .font(.system(size: 12, weight: .medium))
                                .foregroundStyle(store.accent.textColor)
                                #if os(iOS)
                                .frame(minHeight: 32)
                                #endif
                        }
                        .buttonStyle(.plain)
                        .disabled(!store.connectionState.isConnected || store.isMutatingNodes)
                    }
                    Button {
                        ChromaticHaptics.soft()
                        revokeTarget = node
                    } label: {
                        Text(zh ? "吊销" : "Revoke")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(MoriStyle.danger)
                            #if os(iOS)
                            .frame(minHeight: 32)
                            #endif
                    }
                    .buttonStyle(.plain)
                    .disabled(!store.connectionState.isConnected || store.isMutatingNodes)
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private func waitingTaskRow(_ task: WaitingWorkSessionDTO) -> some View {
        let targetOnline = task.waitingForNodeId != "any_online"
            && snapshot?.nodes.first(where: { $0.nodeId == task.waitingForNodeId })?.online == true

        return HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 3) {
                Text(task.title)
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(MoriStyle.ink)
                    .lineLimit(1)
                let metaParts: [String] = [
                    task.waitingForNodeId == "any_online"
                        ? (zh ? "等待任意在线设备" : "Any online node")
                        : (zh ? "目标：\(task.waitingForNodeId)" : "Target: \(task.waitingForNodeId)"),
                    task.agentId.map { "ACP: \($0)" },
                    task.since.flatMap { s in
                        let t = LocalTimestampFormatter.dialogueHeader(from: s, isZh: zh)
                        return t.isEmpty ? nil : t
                    }
                ].compactMap { $0 }
                Text(metaParts.joined(separator: " · "))
                    .font(.system(size: 11.5))
                    .foregroundStyle(MoriStyle.quiet)
                    .lineLimit(1)
                if let reason = task.reason, !reason.isEmpty {
                    Text(reason)
                        .font(.system(size: 11.5))
                        .foregroundStyle(MoriStyle.secondary)
                        .lineLimit(2)
                }
            }
            Spacer(minLength: 6)
            if targetOnline {
                Button(zh ? "续跑" : "Drain") {
                    Task { _ = await store.drainNode(nodeId: task.waitingForNodeId) }
                }
                .buttonStyle(.plain)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(store.accent.textColor)
                .disabled(store.isMutatingNodes)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.orange.opacity(0.06), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
    }

    private func capabilityChip(_ text: String, accent: Bool = false, warning: Bool = false) -> some View {
        Text(text)
            .font(.system(size: 10.5, weight: .medium))
            .foregroundStyle(warning ? Color.orange : (accent ? store.accent.textColor : MoriStyle.secondary))
            .lineLimit(1)
            .padding(.horizontal, 7)
            .padding(.vertical, 2.5)
            .background(
                warning
                    ? Color.orange.opacity(0.11)
                    : (accent ? store.accent.color.opacity(0.10) : MoriStyle.canvas),
                in: Capsule()
            )
    }

    private func platformSymbol(_ platform: String) -> String {
        switch platform.lowercased() {
        case "macos": return "desktopcomputer"
        case "ios": return "iphone"
        case "ipados": return "ipad"
        case "linux": return "server.rack"
        default: return "laptopcomputer"
        }
    }
}

// MARK: - Pair New Node Modal (One-Time Token Reveal, Zero Logging)

public struct MoriPairNodeSheet: View {
    @ObservedObject var store: CompanionStore
    @Environment(\.dismiss) private var dismiss

    @State private var nodeIdDraft = ""
    @State private var labelDraft = ""
    @State private var submitting = false
    @State private var validationError: String?
    @State private var pairResult: NodePairResponseDTO?
    @State private var copiedToken = false
    @State private var copiedCommand = false
    @State private var pairTask: Task<Void, Never>?
    @State private var isDismissed = false

    public init(store: CompanionStore) {
        self.store = store
    }

    private var zh: Bool { store.language == .zh }

    private var trimmedNodeId: String { nodeIdDraft.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var nodeIdError: String? {
        if trimmedNodeId.isEmpty { return nil }
        if trimmedNodeId.lowercased() == "local" {
            return zh ? "节点 ID 不能为 local" : "Node ID cannot be “local”"
        }
        let pattern = "^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$"
        if trimmedNodeId.range(of: pattern, options: .regularExpression) == nil {
            return zh ? "仅支持字母/数字开头，含字母、数字、点、横线与下划线（最长 80 位）" : "Must start with alphanumeric and contain only a-z, 0-9, ., _, - (max 80)"
        }
        return nil
    }

    private var canPair: Bool {
        !trimmedNodeId.isEmpty && nodeIdError == nil && !submitting && store.connectionState.isConnected
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Text(pairResult == nil ? (zh ? "配对新设备节点" : "Pair New Device Node") : (zh ? "保存节点凭证" : "Save Node Credentials"))
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(MoriStyle.ink)
                Spacer()
                Button {
                    clearSecretStateAndClipboard()
                    dismiss()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(MoriStyle.secondary)
                        .frame(width: 28, height: 28)
                        .background(MoriStyle.surface, in: Circle())
                }
                .buttonStyle(.plain)
            }

            if let res = pairResult {
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        HStack(alignment: .top, spacing: 8) {
                            Image(systemName: "exclamationmark.triangle.fill")
                                .font(.system(size: 14))
                                .foregroundStyle(Color.orange)
                                .padding(.top, 1)
                            Text(
                                zh
                                    ? "此明文 Token 仅展示这一次！服务端只保留加盐哈希，关闭此窗口后无法再查回明文。"
                                    : "This plaintext token is shown ONCE. The server stores only a salted hash — you cannot view it again after closing."
                            )
                            .font(.system(size: 12.5, weight: .medium))
                            .lineSpacing(3.5)
                            .foregroundStyle(MoriStyle.ink)
                        }
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color.orange.opacity(0.10), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(Color.orange.opacity(0.35), lineWidth: 0.8))

                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Text(zh ? "节点 Token（\(res.nodeId)）" : "Node Token (\(res.nodeId))")
                                    .font(.system(size: 12, weight: .medium))
                                    .foregroundStyle(MoriStyle.quiet)
                                Spacer()
                                Button {
                                    NativeClipboard.copySensitive(res.token, expireAfter: 90)
                                    copiedToken = true
                                    store.showToast(zh ? "已复制节点 Token（90 秒后自动清除）" : "Node token copied (auto-clears in 90s)")
                                } label: {
                                    Label(copiedToken ? (zh ? "已复制" : "Copied") : (zh ? "复制 Token" : "Copy token"), systemImage: copiedToken ? "checkmark" : "doc.on.doc")
                                        .font(.system(size: 12, weight: .medium))
                                        .foregroundStyle(store.accent.textColor)
                                }
                                .buttonStyle(.plain)
                            }
                            Text(verbatim: res.token)
                                .font(.system(size: 12, design: .monospaced))
                                .foregroundStyle(MoriStyle.ink)
                                .textSelection(.enabled)
                                .padding(10)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        }

                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Text(zh ? "节点完整启动命令" : "Full startup command")
                                    .font(.system(size: 12, weight: .medium))
                                    .foregroundStyle(MoriStyle.quiet)
                                Spacer()
                                Button {
                                    NativeClipboard.copySensitive(res.fullConnectCommand, expireAfter: 90)
                                    copiedCommand = true
                                    store.showToast(zh ? "已复制启动命令（90 秒后自动清除）" : "Startup command copied (auto-clears in 90s)")
                                } label: {
                                    Label(copiedCommand ? (zh ? "已复制" : "Copied") : (zh ? "复制命令" : "Copy command"), systemImage: copiedCommand ? "checkmark" : "terminal")
                                        .font(.system(size: 12, weight: .medium))
                                        .foregroundStyle(store.accent.textColor)
                                }
                                .buttonStyle(.plain)
                            }
                            Text(verbatim: res.fullConnectCommand)
                                .font(.system(size: 11.5, design: .monospaced))
                                .foregroundStyle(MoriStyle.secondary)
                                .textSelection(.enabled)
                                .padding(10)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        }

                        if copiedToken || copiedCommand {
                            HStack(spacing: 8) {
                                Text(zh ? "仅写入本机剪贴板（90 秒或关闭本窗口时自动清除，请先粘贴后再关闭）。" : "Copied locally only — auto-clears in 90s or when closing this window.")
                                    .font(.system(size: 11.5))
                                    .foregroundStyle(MoriStyle.quiet)
                                Spacer(minLength: 4)
                                Button(zh ? "立即清除" : "Clear now") {
                                    NativeClipboard.clearIfMatches([res.token, res.fullConnectCommand])
                                    copiedToken = false
                                    copiedCommand = false
                                    store.showToast(zh ? "已清除剪贴板中的节点凭证" : "Cleared node secret from clipboard")
                                }
                                .buttonStyle(.plain)
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(MoriStyle.secondary)
                            }
                        }
                    }
                }

                HStack {
                    Spacer()
                    Button {
                        clearSecretStateAndClipboard()
                        dismiss()
                    } label: {
                        Text(zh ? "我已保存，关闭" : "Done")
                            .font(.system(size: 13.5, weight: .medium))
                            .foregroundStyle(MoriStyle.canvas)
                            .padding(.horizontal, 18)
                            .frame(height: 36)
                            .background(MoriStyle.ink, in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
            } else {
                VStack(alignment: .leading, spacing: 12) {
                    VStack(alignment: .leading, spacing: 5) {
                        Text(zh ? "节点 ID（唯一标识）" : "Node ID")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(MoriStyle.quiet)
                        TextField("macbook-pro", text: $nodeIdDraft)
                            .textFieldStyle(.plain)
                            .font(.system(size: 13.5, design: .monospaced))
                            .autocorrectionDisabled()
                            #if os(iOS)
                            .textInputAutocapitalization(.never)
                            #endif
                            .padding(.horizontal, 12)
                            .frame(height: 38)
                            .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        if let err = nodeIdError {
                            Text(err)
                                .font(.system(size: 11.5))
                                .foregroundStyle(MoriStyle.danger)
                        }
                    }

                    VStack(alignment: .leading, spacing: 5) {
                        Text(zh ? "显示名称（可选）" : "Display label (optional)")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(MoriStyle.quiet)
                        TextField(zh ? "例如：书房 MacBook" : "e.g. Studio MacBook", text: $labelDraft)
                            .textFieldStyle(.plain)
                            .font(.system(size: 13.5))
                            .padding(.horizontal, 12)
                            .frame(height: 38)
                            .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }

                    if let validationError {
                        Text(validationError)
                            .font(.system(size: 12))
                            .foregroundStyle(MoriStyle.danger)
                    }

                    Text(zh ? "配对后会签发一次性出站连接 Token，用于在远端 Mac 或机器上运行 alcor-node 守护进程。" : "Issues a one-time outbound token for running alcor-node on a remote Mac or workstation.")
                        .font(.system(size: 12))
                        .lineSpacing(3.5)
                        .foregroundStyle(MoriStyle.quiet)
                }

                Spacer(minLength: 8)

                HStack(spacing: 10) {
                    Spacer()
                    Button(zh ? "取消" : "Cancel") { dismiss() }
                        .buttonStyle(.plain)
                        .font(.system(size: 13))
                        .foregroundStyle(MoriStyle.secondary)
                    Button {
                        submitPair()
                    } label: {
                        HStack(spacing: 6) {
                            if submitting { ProgressView().controlSize(.mini) }
                            Text(zh ? "生成配对凭证" : "Generate token")
                                .font(.system(size: 13, weight: .medium))
                        }
                        .foregroundStyle(canPair ? MoriStyle.canvas : MoriStyle.quiet)
                        .padding(.horizontal, 16)
                        .frame(height: 34)
                        .background(canPair ? MoriStyle.ink : MoriStyle.bubble, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .disabled(!canPair)
                }
            }
        }
        .padding(22)
        #if os(macOS)
        .frame(width: 470, height: 390)
        #endif
        .background(MoriStyle.canvas)
        .onDisappear {
            // Ensure plaintext token never lingers in memory or system clipboard after sheet closes.
            clearSecretStateAndClipboard()
        }
    }

    private func clearSecretStateAndClipboard() {
        isDismissed = true
        pairTask?.cancel()
        pairTask = nil
        if let res = pairResult {
            NativeClipboard.clearIfMatches([res.token, res.fullConnectCommand])
        }
        pairResult = nil
        copiedToken = false
        copiedCommand = false
    }

    private func submitPair() {
        guard canPair else { return }
        pairTask?.cancel()
        isDismissed = false
        submitting = true
        validationError = nil
        let nid = trimmedNodeId
        let lbl = labelDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        pairTask = Task {
            defer {
                submitting = false
                pairTask = nil
            }
            if let res = await store.pairNode(nodeId: nid, label: lbl.isEmpty ? nil : lbl) {
                guard !Task.isCancelled, !isDismissed else { return }
                pairResult = res
            }
        }
    }
}

// MARK: - Wave 1 · T6 Manifest Backups (Primary) + Legacy SQLite Fallback

public struct MoriManifestBackupsSection: View {
    @ObservedObject var store: CompanionStore

    @State private var statusBanner: String?
    @State private var statusIsError = false
    @State private var manifestRestoreTarget: ManifestBackupSnapshotDTO?
    @State private var showLegacySQLite = false
    @State private var legacyRestoreTarget: BackupInfoDTO?
    @State private var legacyVerifications: [String: BackupVerificationDTO] = [:]
    @State private var verifyingLegacy: Set<String> = []

    public init(store: CompanionStore) {
        self.store = store
    }

    private var zh: Bool { store.language == .zh }

    public var body: some View {
        let lastBackup = store.status?.lastBackupAt.map { LocalTimestampFormatter.dialogueHeader(from: $0, isZh: zh) }

        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(zh ? "一致性清单备份（T6 · 推荐）" : "Manifest snapshots (T6 · Recommended)")
                        .font(.system(size: 13.5, weight: .medium))
                        .foregroundStyle(MoriStyle.ink)
                    Text(
                        lastBackup.map { (zh ? "上次备份：" : "Last backup: ") + $0 }
                            ?? (zh ? "同步打包 SQLite、Markdown 记忆、人格档案、例程与 state.json（SHA-256 校验，重放遗忘墓碑）" : "Bundles SQLite, Markdown memory, identity, routines & state.json with SHA-256 verification")
                    )
                    .font(.system(size: 11.5))
                    .foregroundStyle(MoriStyle.quiet)
                }
                Spacer(minLength: 6)
                Button {
                    ChromaticHaptics.soft()
                    statusBanner = nil
                    statusIsError = false
                    Task {
                        #if os(iOS)
                        let reason = "ios_manual"
                        #else
                        let reason = "mac_manual"
                        #endif
                        if let snap = await store.createManifestBackup(reason: reason) {
                            statusBanner = zh ? "已生成清单快照（\(snap.fileCount) 个文件）" : "Manifest snapshot created (\(snap.fileCount) files)"
                            statusIsError = false
                        }
                    }
                } label: {
                    HStack(spacing: 5) {
                        if store.isManagingBackups { ProgressView().controlSize(.mini) }
                        Text(zh ? "创建快照" : "Create snapshot")
                            .font(.system(size: 12.5, weight: .medium))
                    }
                    .foregroundStyle(store.accent.textColor)
                    #if os(iOS)
                    .padding(.horizontal, 10)
                    .frame(minHeight: 34)
                    #else
                    .padding(.horizontal, 8)
                    .frame(height: 26)
                    #endif
                    .background(store.accent.color.opacity(0.10), in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(!store.connectionState.isConnected || store.isManagingBackups)
            }

            if let statusBanner {
                Text(statusBanner)
                    .font(.system(size: 12))
                    .foregroundStyle(statusIsError ? MoriStyle.danger : store.accent.textColor)
            }

            if store.manifestBackups.isEmpty {
                Text(
                    store.connectionState.isConnected
                        ? (zh ? "暂无 T6 清单快照，点击上方「创建快照」生成完整一致性备份。" : "No manifest snapshots yet.")
                        : (zh ? "连接服务端后可查看与恢复清单快照。" : "Connect to manage manifest snapshots.")
                )
                .font(.system(size: 12))
                .foregroundStyle(MoriStyle.quiet)
            } else {
                VStack(spacing: 6) {
                    ForEach(store.manifestBackups.prefix(8)) { snap in
                        HStack(spacing: 10) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(LocalTimestampFormatter.dialogueHeader(from: snap.createdAt, isZh: zh))
                                    .font(.system(size: 13, weight: .medium))
                                    .foregroundStyle(MoriStyle.ink)
                                let meta = [snap.reason ?? "manifest", zh ? "\(snap.fileCount) 个文件" : "\(snap.fileCount) files"].joined(separator: " · ")
                                Text(meta)
                                    .font(.system(size: 11.5))
                                    .foregroundStyle(MoriStyle.quiet)
                                    .lineLimit(1)
                            }
                            Spacer(minLength: 6)
                            Button {
                                ChromaticHaptics.soft()
                                manifestRestoreTarget = snap
                            } label: {
                                Text(zh ? "恢复" : "Restore")
                                    .font(.system(size: 12.5, weight: .medium))
                                    .foregroundStyle(store.accent.textColor)
                                    #if os(iOS)
                                    .frame(minWidth: 44, minHeight: 36)
                                    #endif
                            }
                            .buttonStyle(.plain)
                            .disabled(!store.connectionState.isConnected || store.isManagingBackups)
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 9)
                        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                    }
                }
            }

            // Collapsible Legacy SQLite Fallback (explicit warning about Phase 2B reset)
            VStack(alignment: .leading, spacing: 8) {
                Button {
                    withAnimation(.easeOut(duration: 0.16)) { showLegacySQLite.toggle() }
                    if showLegacySQLite && store.backups.isEmpty && store.connectionState.isConnected {
                        Task { await store.refreshBackups() }
                    }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: showLegacySQLite ? "chevron.down" : "chevron.right")
                            .font(.system(size: 10, weight: .medium))
                        Text(zh ? "高级：旧版纯 SQLite 备份（兼容兜底）" : "Advanced: Legacy SQLite backups")
                            .font(.system(size: 12))
                        Spacer()
                    }
                    .foregroundStyle(MoriStyle.quiet)
                    #if os(iOS)
                    .frame(minHeight: 34)
                    #endif
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                if showLegacySQLite {
                    Text(
                        zh
                            ? "注意：旧版纯 SQLite 恢复不会还原 Markdown 记忆与 state.json，且会清空 Phase 2B 分段压缩块与工作区状态。日常请优先使用上方 T6 清单备份。"
                            : "Warning: Legacy SQLite restore clears Phase 2B segmented context blocks and working state. Prefer T6 Manifest snapshots above."
                    )
                    .font(.system(size: 11.5))
                    .lineSpacing(3)
                    .foregroundStyle(Color.orange)
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.orange.opacity(0.07), in: RoundedRectangle(cornerRadius: 9, style: .continuous))

                    HStack {
                        Spacer()
                        Button(zh ? "创建纯 SQLite 热备" : "Create SQLite backup") {
                            Task {
                                if await store.createManualBackup() {
                                    statusBanner = zh ? "已完成旧版 SQLite 热备" : "Legacy SQLite backup created"
                                    statusIsError = false
                                }
                            }
                        }
                        .buttonStyle(.plain)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(MoriStyle.secondary)
                        .disabled(!store.connectionState.isConnected || store.isManagingBackups)
                    }

                    ForEach(store.backups.prefix(5)) { item in
                        HStack(spacing: 8) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(LocalTimestampFormatter.dialogueHeader(from: item.createdAt, isZh: zh))
                                    .font(.system(size: 12.5))
                                Text([item.reason ?? "sqlite", ByteFormatHelper.format(item.sizeBytes)].joined(separator: " · "))
                                    .font(.system(size: 11))
                                    .foregroundStyle(MoriStyle.quiet)
                            }
                            Spacer(minLength: 4)
                            if verifyingLegacy.contains(item.filename) {
                                ProgressView().controlSize(.mini)
                            } else if let v = legacyVerifications[item.filename] {
                                Text(v.ok ? (zh ? "完整" : "OK") : (zh ? "异常" : "Invalid"))
                                    .font(.system(size: 11.5))
                                    .foregroundStyle(v.ok ? store.accent.textColor : MoriStyle.danger)
                            } else {
                                Button(zh ? "校验" : "Verify") {
                                    Task {
                                        verifyingLegacy.insert(item.filename)
                                        if let v = await store.verifyBackup(filename: item.filename) {
                                            legacyVerifications[item.filename] = v
                                        }
                                        verifyingLegacy.remove(item.filename)
                                    }
                                }
                                .buttonStyle(.plain)
                                .font(.system(size: 12))
                                .foregroundStyle(MoriStyle.secondary)
                            }
                            Button(zh ? "恢复" : "Restore") { legacyRestoreTarget = item }
                                .buttonStyle(.plain)
                                .font(.system(size: 12))
                                .foregroundStyle(MoriStyle.quiet)
                                .disabled(store.isManagingBackups)
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 8)
                        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                    }
                }
            }
            .padding(.top, 4)
        }
        .alert(
            zh ? "从清单快照恢复数据？" : "Restore from manifest snapshot?",
            isPresented: Binding(get: { manifestRestoreTarget != nil }, set: { if !$0 { manifestRestoreTarget = nil } }),
            presenting: manifestRestoreTarget
        ) { snap in
            Button(zh ? "取消" : "Cancel", role: .cancel) {}
            Button(zh ? "确认恢复" : "Restore", role: .destructive) {
                Task {
                    if let res = await store.restoreManifestBackup(name: snap.name, snapshotDir: snap.snapshotDir) {
                        if res.ok {
                            let idx = res.rebuiltIndexCount ?? 0
                            statusBanner = zh
                                ? "已完整恢复（重建索引 \(idx) 条，已重放遗忘墓碑；后台任务已暂停待核实）"
                                : "Restored (\(idx) index entries rebuilt; background work paused)"
                            statusIsError = false
                        } else {
                            let missing = res.missingFiles?.count ?? 0
                            let corrupt = res.corruptedFiles?.count ?? 0
                            statusBanner = res.error ?? (zh ? "校验失败：缺失 \(missing) 项、损坏 \(corrupt) 项" : "Verification failed: \(missing) missing, \(corrupt) corrupted")
                            statusIsError = true
                        }
                    }
                }
            }
        } message: { snap in
            Text(
                zh
                    ? "将校验并还原「\(snap.displayName)」中的数据库、Markdown 记忆、人格档案与上下文状态，恢复前自动创建安全备份，恢复后后台任务默认暂停。"
                    : "Verifies and restores SQLite, Markdown memory, identity & context state from “\(snap.displayName)”. A safety backup is taken first."
            )
        }
        .alert(
            zh ? "从旧版纯 SQLite 备份恢复？" : "Restore from legacy SQLite backup?",
            isPresented: Binding(get: { legacyRestoreTarget != nil }, set: { if !$0 { legacyRestoreTarget = nil } }),
            presenting: legacyRestoreTarget
        ) { backup in
            Button(zh ? "取消" : "Cancel", role: .cancel) {}
            Button(zh ? "确认恢复" : "Restore", role: .destructive) {
                Task {
                    let ok = await store.restoreBackup(filename: backup.filename)
                    if ok {
                        statusBanner = zh ? "已从旧版 SQLite \(backup.filename) 恢复（分段上下文已重置）" : "Restored from legacy SQLite \(backup.filename)"
                        statusIsError = false
                    }
                }
            }
        } message: { _ in
            Text(zh ? "旧版恢复会重置 Phase 2B 分段上下文与工作区状态，并默认暂停后台任务。" : "Legacy restore resets Phase 2B context blocks and working state, and pauses background work.")
        }
    }
}

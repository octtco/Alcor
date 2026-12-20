import SwiftUI

// MARK: - Phase 1 & 2 Multi-ACP Dynamic Pool & Capability Roster (Shared Mac & iOS)

public struct MoriAcpPoolSection: View {
    @ObservedObject var store: CompanionStore

    @State private var editingAgent: EditingTarget?

    private struct EditingTarget: Identifiable {
        let agentId: String
        let displayName: String
        var id: String { agentId }
    }

    private static let presetOrder: [(id: String, fallbackName: String)] = [
        ("agy", "Antigravity CLI (agy)"),
        ("claude_code", "Claude Code (ACP)"),
        ("codex", "Codex CLI (ACP)"),
        ("opencode", "OpenCode (ACP)"),
        ("pi", "Pi Coding Agent (ACP)"),
        ("custom", "Custom ACP CLI"),
    ]

    public init(store: CompanionStore) {
        self.store = store
    }

    private var zh: Bool { store.language == .zh }

    private struct ResolvedAgentCard: Identifiable {
        let id: String
        let nodeId: String
        let agentId: String
        let displayName: String
        let enabled: Bool
        let isDefault: Bool
        let available: Bool
        let authenticated: Bool
        let ready: Bool
        let version: String?
        let previousVersion: String?
        let needsResearch: Bool
        let roleTag: String
        let mode: String
        let effort: String
        let model: String
        let detail: String?
        let installCommand: String?
        let stats: AcpEmpiricalStatsDTO?
    }

    private var resolvedCards: [ResolvedAgentCard] {
        let defaultAgent = store.executorSettings?.acpAgentId ?? store.acpRoster?.defaultAgentId ?? "agy"
        let profiles = store.executorSettings?.acpProfiles ?? [:]
        let presetById = Dictionary(uniqueKeysWithValues: store.acpPresets.map { ($0.id, $0) })

        if let roster = store.acpRoster, !roster.entries.isEmpty {
            return roster.entries.map { entry in
                let preset = presetById[entry.agentId]
                return ResolvedAgentCard(
                    id: entry.id,
                    nodeId: entry.nodeId,
                    agentId: entry.agentId,
                    displayName: entry.displayName,
                    enabled: entry.enabled,
                    isDefault: entry.nodeId == roster.defaultNodeId && entry.agentId == defaultAgent,
                    available: entry.available,
                    authenticated: entry.authenticated,
                    ready: entry.ready,
                    version: entry.version,
                    previousVersion: entry.previousVersion,
                    needsResearch: entry.needsResearch == true,
                    roleTag: entry.roleTag ?? "",
                    mode: entry.mode ?? "accept-edits",
                    effort: entry.effort ?? "",
                    model: entry.model ?? "",
                    detail: entry.detail,
                    installCommand: preset?.installCommand,
                    stats: entry.stats
                )
            }
        }

        return Self.presetOrder.map { item in
            let profile = profiles[item.id]
            let status = store.acpStatuses[item.id] ?? (store.acpExecutorStatus?.agentId == item.id ? store.acpExecutorStatus : nil)
            let preset = presetById[item.id]
            let avail = status?.available ?? false
            let auth = status?.authenticated ?? false
            return ResolvedAgentCard(
                id: "local::\(item.id)",
                nodeId: profile?.nodeId ?? "local",
                agentId: item.id,
                displayName: preset?.displayName ?? status?.displayName ?? item.fallbackName,
                enabled: profile?.enabled ?? (item.id == defaultAgent),
                isDefault: item.id == defaultAgent,
                available: avail,
                authenticated: auth,
                ready: avail && auth,
                version: status?.version,
                previousVersion: nil,
                needsResearch: false,
                roleTag: profile?.roleTag ?? "",
                mode: profile?.mode ?? store.executorSettings?.acpMode ?? "accept-edits",
                effort: profile?.effort ?? store.executorSettings?.acpEffort ?? "",
                model: profile?.model ?? store.executorSettings?.acpModel ?? "",
                detail: status?.detail,
                installCommand: status?.installCommand ?? preset?.installCommand,
                stats: nil
            )
        }
    }

    public var body: some View {
        let cards = resolvedCards
        let readyCount = store.acpRoster?.readyCount ?? cards.filter(\.ready).count
        let researchAgents = store.acpRoster?.needsResearchAgents ?? []

        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Text(zh ? "多代理编排池（\(readyCount) / \(cards.count) 就绪）" : "Multi-Agent Pool (\(readyCount) / \(cards.count) ready)")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(MoriStyle.secondary)
                Spacer(minLength: 4)
                Button {
                    ChromaticHaptics.soft()
                    Task { await store.refreshExecutorCapabilities() }
                } label: {
                    HStack(spacing: 5) {
                        if store.isRefreshingAcpRoster {
                            ProgressView().controlSize(.mini)
                        } else {
                            Image(systemName: "arrow.clockwise")
                                .font(.system(size: 11.5, weight: .medium))
                        }
                        Text(zh ? "刷新全部探测" : "Refresh all")
                            .font(.system(size: 12, weight: .medium))
                    }
                    .foregroundStyle(store.accent.textColor)
                    #if os(iOS)
                    .padding(.horizontal, 10)
                    .frame(minHeight: 32)
                    #else
                    .padding(.horizontal, 8)
                    .frame(height: 26)
                    #endif
                    .background(store.accent.color.opacity(0.10), in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(!store.connectionState.isConnected || store.isRefreshingAcpRoster)
            }

            if !researchAgents.isEmpty {
                HStack(alignment: .top, spacing: 7) {
                    Image(systemName: "sparkles")
                        .font(.system(size: 12))
                        .foregroundStyle(Color.orange)
                        .padding(.top, 1)
                    Text(
                        zh
                            ? "检测到 CLI 版本升级：\(researchAgents.joined(separator: "、"))，建议复核新版本特性或默认模型参数。"
                            : "CLI version changed for: \(researchAgents.joined(separator: ", ")). Review updated flags or defaults."
                    )
                    .font(.system(size: 11.5))
                    .lineSpacing(3)
                    .foregroundStyle(MoriStyle.secondary)
                }
                .padding(.horizontal, 11)
                .padding(.vertical, 8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.orange.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }

            VStack(spacing: 8) {
                ForEach(cards) { card in
                    agentCardView(card)
                }
            }
        }
        .sheet(item: $editingAgent) { target in
            MoriAcpProfileEditorSheet(store: store, agentId: target.agentId, displayName: target.displayName)
                #if os(iOS)
                .presentationDetents([.large])
                .presentationDragIndicator(.hidden)
                .presentationCornerRadius(28)
                .presentationBackground(MoriStyle.canvas)
                #endif
        }
    }

    private func agentCardView(_ card: ResolvedAgentCard) -> some View {
        let isProbing = store.probingAcpAgentIds.contains(card.agentId)
        let isRemote = card.nodeId != "local"
        let dotColor: Color = card.ready ? store.accent.color : (card.available ? Color.orange : MoriStyle.quiet)

        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Circle()
                    .fill(dotColor)
                    .frame(width: 7, height: 7)

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(card.displayName)
                            .font(.system(size: 13.5, weight: .medium))
                            .foregroundStyle(MoriStyle.ink)
                            .lineLimit(1)
                        if card.isDefault {
                            Text(zh ? "默认" : "Default")
                                .font(.system(size: 10.5, weight: .medium))
                                .foregroundStyle(store.accent.textColor)
                                .padding(.horizontal, 6).padding(.vertical, 1.5)
                                .background(store.accent.color.opacity(0.11), in: Capsule())
                        }
                        if isRemote {
                            Text(card.nodeId)
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundStyle(MoriStyle.secondary)
                                .padding(.horizontal, 6).padding(.vertical, 1.5)
                                .background(MoriStyle.canvas, in: Capsule())
                        }
                    }

                    HStack(spacing: 5) {
                        Text(statusSummary(card))
                            .font(.system(size: 11.5))
                            .foregroundStyle(MoriStyle.secondary)
                            .lineLimit(1)
                        if let ver = card.version, !ver.isEmpty {
                            Text("· \(ver)")
                                .font(.system(size: 11, design: .monospaced))
                                .foregroundStyle(MoriStyle.quiet)
                        }
                        if card.needsResearch {
                            Text(zh ? "版本已变" : "Updated")
                                .font(.system(size: 10, weight: .medium))
                                .foregroundStyle(Color.orange)
                                .padding(.horizontal, 5).padding(.vertical, 1)
                                .background(Color.orange.opacity(0.12), in: Capsule())
                        }
                    }
                }

                Spacer(minLength: 6)

                if !isRemote {
                    Toggle("", isOn: Binding(
                        get: { card.enabled },
                        set: { next in
                            Task { _ = await store.updateAcpAgentProfile(agentId: card.agentId, patch: ["enabled": next]) }
                        }
                    ))
                    .labelsHidden()
                    #if os(iOS)
                    .toggleStyle(MoriIOSToggleStyle(accent: store.accent.color))
                    #else
                    .toggleStyle(.switch)
                    .controlSize(.small)
                    #endif
                    .disabled(!store.connectionState.isConnected || store.isSavingExecutorSettings)
                }
            }

            // Config metadata & empirical scoreboard
            let tags: [String] = [
                card.roleTag.isEmpty ? nil : card.roleTag,
                card.mode,
                card.effort.isEmpty ? nil : "effort:\(card.effort)",
                card.model.isEmpty ? nil : card.model
            ].compactMap { $0 }

            if !tags.isEmpty {
                Text(tags.joined(separator: "  ·  "))
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(MoriStyle.quiet)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }

            if let stats = card.stats, stats.totalRuns > 0 {
                let passPct = Int((Double(stats.completedRuns) / Double(max(1, stats.totalRuns)) * 100.0).rounded())
                let avgSec = Int((stats.avgDurationMs / 1000.0).rounded())
                HStack(spacing: 10) {
                    Text(zh ? "战绩 \(stats.totalRuns) 次" : "\(stats.totalRuns) runs")
                    Text(zh ? "完成率 \(passPct)%" : "\(passPct)% pass")
                        .foregroundStyle(passPct >= 75 ? store.accent.textColor : Color.orange)
                    if stats.reworkCount > 0 {
                        Text(zh ? "返工 \(stats.reworkCount)" : "\(stats.reworkCount) rework")
                    }
                    if avgSec > 0 {
                        Text(zh ? "均耗 \(avgSec)s" : "avg \(avgSec)s")
                    }
                }
                .font(.system(size: 11))
                .monospacedDigit()
                .foregroundStyle(MoriStyle.quiet)
            }

            // Action footer
            if !isRemote {
                HStack(spacing: 12) {
                    if !card.isDefault && card.enabled {
                        Button(zh ? "设为默认" : "Set default") {
                            Task { await store.updateExecutorSettings(["acpAgentId": card.agentId]) }
                        }
                        .buttonStyle(.plain)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(MoriStyle.secondary)
                        .disabled(!store.connectionState.isConnected || store.isSavingExecutorSettings)
                    }
                    if !card.available, card.agentId != "custom", let cmd = card.installCommand, !cmd.isEmpty {
                        Button(zh ? "复制安装命令" : "Copy install") {
                            NativeClipboard.copy(cmd)
                            store.showToast(zh ? "已复制安装命令" : "Install command copied")
                        }
                        .buttonStyle(.plain)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(store.accent.textColor)
                    }
                    Spacer(minLength: 4)
                    if isProbing {
                        ProgressView().controlSize(.mini)
                    } else {
                        Button(zh ? "探测" : "Probe") {
                            ChromaticHaptics.soft()
                            Task { await store.probeAcpExecutor(agentId: card.agentId) }
                        }
                        .buttonStyle(.plain)
                        .font(.system(size: 12))
                        .foregroundStyle(MoriStyle.secondary)
                        .disabled(!store.connectionState.isConnected)
                    }
                    Button(zh ? "配置" : "Configure") {
                        ChromaticHaptics.soft()
                        editingAgent = EditingTarget(agentId: card.agentId, displayName: card.displayName)
                    }
                    .buttonStyle(.plain)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(store.accent.textColor)
                    .disabled(!store.connectionState.isConnected)
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private func statusSummary(_ card: ResolvedAgentCard) -> String {
        if card.ready { return zh ? "已就绪" : "Ready" }
        if card.available { return zh ? "已安装 · 待登录" : "Installed · login required" }
        return zh ? "未检测到 CLI" : "Not installed"
    }
}

// MARK: - Per-Agent ACP Profile Editor Sheet

private struct MoriAcpProfileEditorSheet: View {
    @ObservedObject var store: CompanionStore
    let agentId: String
    let displayName: String
    @Environment(\.dismiss) private var dismiss

    @State private var enabled = true
    @State private var roleTag = ""
    @State private var nodeId = "local"
    @State private var mode = "accept-edits"
    @State private var effort = ""
    @State private var model = ""
    @State private var binaryPath = ""
    @State private var customArgs = ""
    @State private var sandbox = true
    @State private var worktreeIsolation = true
    @State private var timeoutSecText = "900"
    @State private var errorMessage: String?
    @State private var saving = false

    private var zh: Bool { store.language == .zh }

    private static let secretPatterns: [String] = [
        "sk-[A-Za-z0-9_-]{12,}",
        "sk-ant-[A-Za-z0-9_-]{12,}",
        "AIza[A-Za-z0-9_-]{20,}",
        "(?i)--api[-_]?key\\s*=",
        "(?i)bearer\\s+[A-Za-z0-9._-]{16,}",
        "(?i)(?:OPENAI|ANTHROPIC|GEMINI|API)_?KEY\\s*=",
    ]

    private var containsInlineSecret: Bool {
        let target = customArgs
        return Self.secretPatterns.contains { target.range(of: $0, options: .regularExpression) != nil }
    }

    private var availableNodeIds: [String] {
        var ids = ["local"]
        for node in store.nodesSnapshot?.nodes ?? [] where !node.revoked && !ids.contains(node.nodeId) {
            ids.append(node.nodeId)
        }
        if !nodeId.isEmpty && !ids.contains(nodeId) { ids.append(nodeId) }
        return ids
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(displayName)
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(MoriStyle.ink)
                    Text(agentId)
                        .font(.system(size: 11.5, design: .monospaced))
                        .foregroundStyle(MoriStyle.quiet)
                }
                Spacer()
                Button { dismiss() } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(MoriStyle.secondary)
                        .frame(width: 28, height: 28)
                        .background(MoriStyle.surface, in: Circle())
                }
                .buttonStyle(.plain)
            }

            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Toggle(zh ? "启用该代理" : "Enable agent", isOn: $enabled)
                        #if os(iOS)
                        .toggleStyle(MoriIOSToggleStyle(accent: store.accent.color))
                        #endif

                    labeledField(zh ? "角色标签 (roleTag)" : "Role tag", placeholder: "general_coding / code_review / frontend", text: $roleTag, monospaced: true)
                    labeledField(zh ? "覆盖模型 (可选)" : "Model override (optional)", placeholder: zh ? "留空跟随代理默认" : "Blank = agent default", text: $model, monospaced: true)

                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(zh ? "权限模式" : "Mode").font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
                            Picker("", selection: $mode) {
                                Text("Accept Edits").tag("accept-edits")
                                Text("Default").tag("default")
                                Text("Auto").tag("auto")
                                Text("Plan").tag("plan")
                            }
                            .labelsHidden()
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)

                        VStack(alignment: .leading, spacing: 4) {
                            Text(zh ? "思考深度" : "Effort").font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
                            Picker("", selection: $effort) {
                                Text(zh ? "默认" : "Default").tag("")
                                Text("low").tag("low")
                                Text("medium").tag("medium")
                                Text("high").tag("high")
                                Text("xhigh").tag("xhigh")
                                Text("max").tag("max")
                            }
                            .labelsHidden()
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }

                    VStack(alignment: .leading, spacing: 4) {
                        Text(zh ? "目标执行节点 (nodeId)" : "Execution node").font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
                        Picker("", selection: $nodeId) {
                            ForEach(availableNodeIds, id: \.self) { nid in
                                Text(nid == "local" ? (zh ? "local（本机 Hub）" : "local (Hub)") : nid).tag(nid)
                            }
                        }
                        .labelsHidden()
                    }

                    Toggle(zh ? "启用终端沙箱 (--sandbox)" : "Terminal sandbox (--sandbox)", isOn: $sandbox)
                        #if os(iOS)
                        .toggleStyle(MoriIOSToggleStyle(accent: store.accent.color))
                        #endif

                    Toggle(zh ? "Git Worktree 隔离" : "Git Worktree isolation", isOn: $worktreeIsolation)
                        #if os(iOS)
                        .toggleStyle(MoriIOSToggleStyle(accent: store.accent.color))
                        #endif

                    labeledField(zh ? "超时秒数（30–3600）" : "Timeout seconds (30–3600)", placeholder: "900", text: $timeoutSecText, monospaced: true)
                    labeledField(zh ? "可执行文件路径（可选）" : "Binary path (optional)", placeholder: zh ? "留空自动从 PATH 查找" : "Blank = auto detect", text: $binaryPath, monospaced: true)
                    labeledField(zh ? "附加启动参数（禁止含 API Key / Token）" : "Custom args (no inline secrets)", placeholder: "--flag value", text: $customArgs, monospaced: true)

                    if containsInlineSecret {
                        Text(zh ? "检测到疑似内联密钥：请勿将 API Key 或 Token 写入启动参数。" : "Possible inline secret detected in custom args; remove secrets before saving.")
                            .font(.system(size: 12))
                            .foregroundStyle(MoriStyle.danger)
                    }
                    if let errorMessage {
                        Text(errorMessage)
                            .font(.system(size: 12))
                            .foregroundStyle(MoriStyle.danger)
                    }
                }
                .padding(.vertical, 2)
            }

            HStack(spacing: 10) {
                Spacer()
                Button(zh ? "取消" : "Cancel") { dismiss() }
                    .buttonStyle(.plain)
                    .font(.system(size: 13))
                    .foregroundStyle(MoriStyle.secondary)
                Button {
                    save()
                } label: {
                    HStack(spacing: 6) {
                        if saving { ProgressView().controlSize(.mini) }
                        Text(zh ? "保存配置" : "Save")
                            .font(.system(size: 13, weight: .medium))
                    }
                    .foregroundStyle(canSave ? MoriStyle.canvas : MoriStyle.quiet)
                    .padding(.horizontal, 16)
                    .frame(height: 34)
                    .background(canSave ? MoriStyle.ink : MoriStyle.bubble, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(!canSave)
            }
        }
        .padding(22)
        #if os(macOS)
        .frame(width: 470, height: 540)
        #endif
        .background(MoriStyle.canvas)
        .onAppear { hydrate() }
    }

    private var canSave: Bool {
        !saving && !containsInlineSecret && store.connectionState.isConnected
    }

    private func labeledField(_ title: String, placeholder: String, text: Binding<String>, monospaced: Bool) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.system(size: 12))
                .foregroundStyle(MoriStyle.quiet)
            TextField(placeholder, text: text)
                .textFieldStyle(.plain)
                .font(.system(size: 13, design: monospaced ? .monospaced : .default))
                .autocorrectionDisabled()
                #if os(iOS)
                .textInputAutocapitalization(.never)
                #endif
                .padding(.horizontal, 11)
                .frame(height: 36)
                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
    }

    private func hydrate() {
        let profile = store.executorSettings?.acpProfiles?[agentId]
        let rosterEntry = store.acpRoster?.entries.first { $0.nodeId == "local" && $0.agentId == agentId }
        enabled = profile?.enabled ?? rosterEntry?.enabled ?? true
        roleTag = profile?.roleTag ?? rosterEntry?.roleTag ?? ""
        nodeId = profile?.nodeId ?? "local"
        mode = profile?.mode ?? rosterEntry?.mode ?? store.executorSettings?.acpMode ?? "accept-edits"
        effort = profile?.effort ?? rosterEntry?.effort ?? store.executorSettings?.acpEffort ?? ""
        model = profile?.model ?? rosterEntry?.model ?? ""
        binaryPath = profile?.binaryPath ?? ""
        customArgs = profile?.customArgs ?? ""
        sandbox = profile?.sandbox ?? rosterEntry?.sandbox ?? true
        worktreeIsolation = profile?.worktreeIsolation ?? rosterEntry?.worktreeIsolation ?? true
        timeoutSecText = String(profile?.timeoutSec ?? store.executorSettings?.acpTimeoutSec ?? 900)
    }

    private func save() {
        guard canSave else { return }
        let parsedTimeout = Int(timeoutSecText.trimmingCharacters(in: .whitespacesAndNewlines)) ?? 900
        let clampedTimeout = max(30, min(3600, parsedTimeout))
        let patch: [String: Any] = [
            "enabled": enabled,
            "nodeId": nodeId.isEmpty ? "local" : nodeId,
            "roleTag": roleTag.trimmingCharacters(in: .whitespacesAndNewlines),
            "mode": mode,
            "effort": effort,
            "model": model.trimmingCharacters(in: .whitespacesAndNewlines),
            "binaryPath": binaryPath.trimmingCharacters(in: .whitespacesAndNewlines),
            "customArgs": customArgs.trimmingCharacters(in: .whitespacesAndNewlines),
            "sandbox": sandbox,
            "worktreeIsolation": worktreeIsolation,
            "timeoutSec": clampedTimeout,
        ]
        saving = true
        errorMessage = nil
        Task {
            defer { saving = false }
            let ok = await store.updateAcpAgentProfile(agentId: agentId, patch: patch)
            if ok {
                dismiss()
            } else {
                errorMessage = zh ? "保存失败，请检查参数格式（禁止内联密钥）" : "Save failed; check arguments and try again"
            }
        }
    }
}

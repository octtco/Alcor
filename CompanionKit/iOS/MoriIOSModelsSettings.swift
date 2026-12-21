#if os(iOS)
import SwiftUI

// MARK: - Model Roles & Providers (Wired to Real V1.3 Slots & Keychain Secrets)

private enum MoriIOSModelRole: String, CaseIterable, Identifiable {
    case companion, worker, utility

    var id: String { rawValue }

    func title(_ zh: Bool) -> String {
        switch self {
        case .companion: return zh ? "主对话" : "Conversation"
        case .worker: return zh ? "后台任务" : "Background tasks"
        case .utility: return zh ? "辅助模型" : "Utility"
        }
    }

    var defaultDataScope: String {
        switch self {
        case .companion: return "full_trust"
        case .worker: return "work_only"
        case .utility: return "public_only"
        }
    }
}

private enum MoriIOSProviderEntry: String, CaseIterable, Identifiable {
    case openai, anthropic, gemini, custom

    var id: String { rawValue }

    var secretName: String {
        switch self {
        case .openai: return "OPENAI_API_KEY"
        case .anthropic: return "ANTHROPIC_API_KEY"
        case .gemini: return "GEMINI_API_KEY"
        case .custom: return "CUSTOM_RELAY_API_KEY"
        }
    }

    var symbol: String {
        switch self {
        case .openai: return "circle.hexagongrid"
        case .anthropic: return "sparkle"
        case .gemini: return "diamond"
        case .custom: return "server.rack"
        }
    }

    func title(_ zh: Bool) -> String {
        switch self {
        case .openai: return "OpenAI"
        case .anthropic: return "Anthropic"
        case .gemini: return "Gemini"
        case .custom: return zh ? "自定义接入 / 第三方" : "Custom / Third-party"
        }
    }

    func subtitle(_ zh: Bool) -> String {
        switch self {
        case .openai: return zh ? "官方 API · Responses / Chat" : "Official API · Responses / Chat"
        case .anthropic: return zh ? "官方 API · Messages" : "Official API · Messages"
        case .gemini: return zh ? "官方 API · 兼容接口" : "Official API · OpenAI-compatible"
        case .custom: return zh ? "DeepSeek · OpenRouter · 自定义 Base URL" : "DeepSeek · OpenRouter · Custom URL"
        }
    }

    var defaultDialect: String {
        switch self {
        case .openai: return "openai_responses"
        case .anthropic: return "anthropic"
        case .gemini: return "chat_completions"
        case .custom: return "chat_completions"
        }
    }

    var defaultVendor: String {
        switch self {
        case .openai: return "openai"
        case .anthropic: return "anthropic"
        case .gemini: return "gemini"
        case .custom: return "custom_relay"
        }
    }

    var modelPlaceholder: String {
        switch self {
        case .openai: return "gpt-5 / gpt-4.1"
        case .anthropic: return "claude-sonnet-4-6"
        case .gemini: return "gemini-2.5-pro"
        case .custom: return "deepseek-chat / claude-sonnet-4-6"
        }
    }
}

private enum MoriDataScopeCatalog {
    static func options(_ zh: Bool) -> [MoriPickerOption] {
        [
            MoriPickerOption(
                id: "full_trust",
                title: zh ? "完整信任（含私密）" : "Full trust (restricted)",
                subtitle: zh ? "可发送个人与私密上下文" : "Permits personal and restricted context"
            ),
            MoriPickerOption(
                id: "work_only",
                title: zh ? "工作区与公开" : "Workspace & public",
                subtitle: zh ? "不发送标记为私密的个人内容" : "Excludes restricted personal data"
            ),
            MoriPickerOption(
                id: "public_only",
                title: zh ? "仅公开内容" : "Public only",
                subtitle: zh ? "仅限公开网页与非敏感文本" : "Only public pages and non-sensitive text"
            ),
        ]
    }

    static func shortLabel(_ raw: String, zh: Bool) -> String {
        switch raw {
        case "full_trust": return zh ? "完整信任" : "Full trust"
        case "work_only": return zh ? "工作区与公开" : "Work & public"
        case "public_only": return zh ? "仅公开" : "Public only"
        default: return raw
        }
    }
}

private func isValidCustomEndpoint(_ raw: String) -> Bool {
    let clean = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let url = URL(string: clean),
          let host = url.host, !host.isEmpty,
          url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
          url.scheme == "https" || (url.scheme == "http" && ["localhost", "127.0.0.1"].contains(host)) else {
        return false
    }
    return true
}

// MARK: - Category 1 · 模型 (iPhone 05 Airy Models Settings)

struct MoriIOSModelsSettingsView: View {
    @ObservedObject var store: CompanionStore
    let onBack: () -> Void

    @Environment(\.moriSettingsInset) private var inset
    @Environment(\.moriSettingsNarrow) private var narrow

    @State private var editingSlot: MoriIOSModelRole?
    @State private var editingProvider: MoriIOSProviderEntry?
    @State private var depthSheetSlot: DepthSlotTarget?
    @State private var scopeSheetRole: MoriIOSModelRole?
    @State private var activePicker: ModelsPicker?
    @State private var probingAcp = false
    @State private var savingScope = false

    private struct DepthSlotTarget: Identifiable {
        let slot: String
        let title: String
        var id: String { slot }
    }

    private enum ModelsPicker: String, Identifiable {
        case budget, acpPreset, acpMode, acpEffort
        var id: String { rawValue }
    }

    private var zh: Bool { store.language == .zh }
    private var mainInfo: ModelSlotInfoDTO? { store.modelSlots["companion"] }
    private var workerInfo: ModelSlotInfoDTO? { store.modelSlots["worker"] }
    private var utilityInfo: ModelSlotInfoDTO? { store.modelSlots["utility"] }

    var body: some View {
        VStack(spacing: 0) {
            MoriSettingsHeader(backTitle: zh ? "设置" : "Settings", onBack: onBack)

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 0) {
                    MoriSettingsChapterTitle(text: MoriIOSSettingsCategory.models.title(zh))

                    defaultsGroup
                    providersGroup
                    dataScopeAndCostGroup
                    acpExecutorGroup
                }
                .padding(.horizontal, inset)
                .padding(.bottom, 36)
            }
        }
        .background(MoriStyle.canvas)
        .scrollIndicators(.hidden)
        .task {
            guard store.connectionState.isConnected else { return }
            try? await Task.sleep(for: .milliseconds(280))
            guard !Task.isCancelled, store.connectionState.isConnected else { return }
            await store.refreshExecutorSettings()
            await store.refreshExecutorRoster()
            await store.refreshNodes()
        }
        .sheet(item: $depthSheetSlot) { target in
            MoriSettingsDepthSheet(store: store, slot: target.slot, title: target.title)
                .presentationDetents([.height(276), .medium])
                .presentationDragIndicator(.hidden)
                .presentationCornerRadius(28)
                .presentationBackground(MoriStyle.canvas)
        }
        .sheet(item: $editingSlot) { role in
            MoriIOSModelSlotSheet(store: store, role: role)
                .presentationDetents([.large])
                .presentationDragIndicator(.hidden)
                .presentationCornerRadius(28)
                .presentationBackground(MoriStyle.canvas)
        }
        .sheet(item: $editingProvider) { entry in
            MoriIOSProviderDetailSheet(store: store, entry: entry)
                .presentationDetents([.large])
                .presentationDragIndicator(.hidden)
                .presentationCornerRadius(28)
                .presentationBackground(MoriStyle.canvas)
        }
        .sheet(item: $scopeSheetRole) { role in
            let currentScope = effectiveDataScope(for: role)
            MoriSettingsPickerSheet(
                title: zh ? "\(role.title(zh))数据范围" : "\(role.title(zh)) data scope",
                options: MoriDataScopeCatalog.options(zh),
                selectedId: currentScope,
                accent: store.accent,
                zh: zh
            ) { nextScope in
                guard nextScope != currentScope else { return }
                Task { await saveSlotDataScope(role: role, scope: nextScope) }
            }
            .presentationDetents([.height(320)])
            .presentationDragIndicator(.hidden)
            .presentationCornerRadius(28)
            .presentationBackground(MoriStyle.canvas)
        }
        .sheet(item: $activePicker) { kind in
            pickerSheet(for: kind)
                .presentationDetents([pickerDetent(for: kind)])
                .presentationDragIndicator(.hidden)
                .presentationCornerRadius(28)
                .presentationBackground(MoriStyle.canvas)
        }
    }

    // MARK: - Group 1: 对话默认值

    private var defaultsGroup: some View {
        let companionCap = store.reasoningCapability(forSlot: "companion")
        let companionDepthIdx = MoriEffortCatalog.index(for: store.companionReasoningEffort, in: companionCap)
        let companionDepthLabel = MoriEffortCatalog.label(for: store.companionReasoningEffort, in: companionCap, zh: zh)
        let workerCap = store.reasoningCapability(forSlot: "worker")
        let workerDepthIdx = MoriEffortCatalog.index(for: store.workerReasoningEffort, in: workerCap)
        let workerDepthLabel = MoriEffortCatalog.label(for: store.workerReasoningEffort, in: workerCap, zh: zh)
        let workerFollows = workerInfo?.inherited != false
        let workerModelTitle = workerFollows ? (zh ? "与主对话共用" : "Shared") : (workerInfo?.model ?? store.primaryModelName)
        let utilityFollows = utilityInfo?.inherited != false
        let utilityModelTitle = utilityFollows ? (zh ? "与主对话共用" : "Shared") : (utilityInfo?.model ?? store.primaryModelName)

        return MoriSettingsGroup(
            title: zh ? "对话默认值" : "Conversation defaults",
            caption: zh ? "输入框里的临时选择不会改变这里的默认值。" : "Temporary selections in the composer do not change these defaults."
        ) {
            MoriSettingsNavRow(
                title: zh ? "主对话模型" : "Main chat model",
                subtitle: originLabel(for: mainInfo),
                value: store.primaryModelName
            ) {
                editingSlot = .companion
            }

            if companionCap.isSupported {
                MoriSettingsNavRow(
                    title: zh ? "主对话思考深度" : "Main chat depth",
                    subtitle: companionCap.supportsOff ? nil : (zh ? "当前模型不支持关闭思考" : "Always uses thinking"),
                    value: companionDepthLabel
                ) {
                    depthSheetSlot = DepthSlotTarget(slot: "companion", title: zh ? "思考深度" : "Thinking depth")
                } accessory: {
                    MoriMiniDepthWave(
                        depthIndex: companionDepthIdx,
                        totalLevels: companionCap.supported.count,
                        accent: store.accent.color,
                        compact: narrow
                    )
                }
            } else {
                MoriSettingsInfoRow(
                    title: zh ? "主对话思考深度" : "Main chat depth",
                    value: zh ? "不支持" : "Not supported"
                )
            }

            MoriSettingsNavRow(
                title: zh ? "后台任务模型" : "Background worker model",
                subtitle: workerFollows ? (zh ? "跟随主对话配置" : "Inherits main chat slot") : originLabel(for: workerInfo),
                value: workerModelTitle
            ) {
                editingSlot = .worker
            }

            if workerCap.isSupported {
                MoriSettingsNavRow(
                    title: zh ? "后台任务思考深度" : "Background worker depth",
                    subtitle: workerCap.supportsOff ? nil : (zh ? "当前模型不支持关闭思考" : "Always uses thinking"),
                    value: workerDepthLabel
                ) {
                    depthSheetSlot = DepthSlotTarget(slot: "worker", title: zh ? "后台任务思考深度" : "Worker thinking depth")
                } accessory: {
                    MoriMiniDepthWave(
                        depthIndex: workerDepthIdx,
                        totalLevels: workerCap.supported.count,
                        accent: store.accent.color,
                        compact: narrow
                    )
                }
            } else {
                MoriSettingsInfoRow(
                    title: zh ? "后台任务思考深度" : "Background worker depth",
                    value: zh ? "不支持" : "Not supported"
                )
            }

            MoriSettingsNavRow(
                title: zh ? "辅助模型" : "Utility model",
                subtitle: utilityFollows ? (zh ? "用于摘要、记忆整理与网页提炼" : "Used for summaries, memory & web distillation") : originLabel(for: utilityInfo),
                value: utilityModelTitle
            ) {
                editingSlot = .utility
            }
        }
    }

    // MARK: - Group 2: 服务商 (Always Visible)

    private var providersGroup: some View {
        var presentSlotSecrets = Set<String>()
        var assignedLists: [MoriIOSProviderEntry: [String]] = [:]
        for info in store.modelSlots.values where info.secretPresent == true {
            if let sec = info.secretName {
                presentSlotSecrets.insert(sec)
            }
        }
        for role in MoriIOSModelRole.allCases {
            guard let info = store.modelSlots[role.id],
                  info.inherited != true,
                  info.protocolName != "mock",
                  let entry = providerEntry(for: info) else {
                continue
            }
            let label = info.model.map { "\(role.title(zh)) · \($0)" } ?? role.title(zh)
            assignedLists[entry, default: []].append(label)
        }

        return MoriSettingsGroup(title: zh ? "服务商" : "Providers", topSpacing: 34) {
            ForEach(MoriIOSProviderEntry.allCases) { entry in
                providerRow(
                    entry,
                    slotHasSecret: presentSlotSecrets.contains(entry.secretName),
                    assigned: (assignedLists[entry] ?? []).joined(separator: " / ")
                )
            }

            MoriSettingsActionRow(
                title: zh ? "添加自定义接入" : "Add custom connection",
                symbol: "plus",
                accent: store.accent.textColor
            ) {
                editingProvider = .custom
            }
            .padding(.top, 4)
        }
    }

    private func providerRow(_ entry: MoriIOSProviderEntry, slotHasSecret: Bool, assigned: String) -> some View {
        let secretStatus = store.providerSecrets[entry.secretName]
        let hasKey = secretStatus?.present == true || slotHasSecret
        let subText = assigned.isEmpty ? entry.subtitle(zh) : assigned
        let statusText: String = {
            if hasKey {
                if let masked = secretStatus?.maskedPreview, !masked.isEmpty { return masked }
                return zh ? "已配置" : "Configured"
            }
            return zh ? "未配置" : "Not set"
        }()

        return MoriSettingsNavRow(
            title: entry.title(zh),
            subtitle: subText,
            value: statusText,
            symbol: entry.symbol,
            minHeight: 65
        ) {
            editingProvider = entry
        } accessory: {
            if hasKey {
                Circle()
                    .fill(store.accent.color)
                    .frame(width: 6, height: 6)
            }
        }
    }

    private func providerEntry(for info: ModelSlotInfoDTO) -> MoriIOSProviderEntry? {
        if let sec = info.secretName {
            switch sec {
            case MoriIOSProviderEntry.openai.secretName: return .openai
            case MoriIOSProviderEntry.anthropic.secretName: return .anthropic
            case MoriIOSProviderEntry.gemini.secretName: return .gemini
            case MoriIOSProviderEntry.custom.secretName: return .custom
            default: return nil
            }
        }
        if info.protocolName == "anthropic" { return .anthropic }
        if info.vendor == "gemini" { return .gemini }
        if (info.baseUrl?.isEmpty == false) || ["deepseek", "openrouter", "custom_relay"].contains(info.vendor ?? "") {
            return .custom
        }
        if info.protocolName == "openai_responses" || info.vendor == "openai" {
            return .openai
        }
        return nil
    }

    // MARK: - Group 3: 数据范围与成本

    private var dataScopeAndCostGroup: some View {
        let spent = store.status?.budget?.settledUsd
        let budgetSub: String? = spent.map {
            zh ? String(format: "今日已用 $%.2f", $0) : String(format: "Used $%.2f today", $0)
        }
        let budgetText = String(format: "$%.0f / %@", store.researchDailyBudgetUsd, zh ? "天" : "day")
        let workerCustom = workerInfo?.inherited == false
        let utilityCustom = utilityInfo?.inherited == false

        return MoriSettingsGroup(title: zh ? "数据范围与成本" : "Data scope & cost", topSpacing: 34) {
            ForEach(MoriIOSModelRole.allCases) { role in
                let slotInfo = store.modelSlots[role.id]
                let inherited = role != .companion && (slotInfo?.inherited != false)
                let isMockSlot = slotInfo == nil || slotInfo?.isMock == true || slotInfo?.protocolName == "mock" || (slotInfo?.model ?? "").isEmpty
                let scopeLabel = inherited
                    ? (zh ? "跟随主对话" : "Follows main")
                    : MoriDataScopeCatalog.shortLabel(effectiveDataScope(for: role), zh: zh)
                MoriSettingsNavRow(
                    title: zh ? "\(role.title(zh))数据范围" : "\(role.title(zh)) data scope",
                    subtitle: inherited ? (zh ? "使用独立模型后可单独设置数据信任范围" : "Configure independent slot to customize") : nil,
                    value: scopeLabel,
                    disabled: !store.connectionState.isConnected || savingScope
                ) {
                    if inherited || isMockSlot {
                        editingSlot = role
                    } else {
                        scopeSheetRole = role
                    }
                }
            }

            if workerCustom {
                MoriSettingsToggleRow(
                    title: zh ? "后台任务允许跨服务商传输私密内容" : "Worker cross-provider restricted data",
                    subtitle: zh ? "默认关闭以防私密上下文发往第三方 Worker 服务商" : "Off by default to protect restricted personal context",
                    isOn: Binding(
                        get: { workerInfo?.allowCrossProviderRestricted ?? false },
                        set: { next in Task { await saveCrossProviderRestricted(role: .worker, allow: next) } }
                    ),
                    accent: store.accent.color,
                    disabled: !store.connectionState.isConnected || savingScope
                )
            }

            if utilityCustom {
                MoriSettingsToggleRow(
                    title: zh ? "辅助模型允许跨服务商传输私密内容" : "Utility cross-provider restricted data",
                    subtitle: zh ? "仅在信任辅助模型服务商时开启" : "Enable only if you trust the utility provider with restricted data",
                    isOn: Binding(
                        get: { utilityInfo?.allowCrossProviderRestricted ?? false },
                        set: { next in Task { await saveCrossProviderRestricted(role: .utility, allow: next) } }
                    ),
                    accent: store.accent.color,
                    disabled: !store.connectionState.isConnected || savingScope
                )
            }

            MoriSettingsNavRow(
                title: zh ? "每日研究预算上限" : "Daily research budget",
                subtitle: budgetSub,
                value: budgetText,
                disabled: !store.connectionState.isConnected || store.isSavingModelPreferences
            ) {
                activePicker = .budget
            }

            MoriSettingsToggleRow(
                title: zh ? "网页内容由辅助模型摘要" : "Distill web pages with utility model",
                subtitle: zh ? "检索网页时优先使用辅助模型提炼正文，节省主对话上下文" : "Summarize fetched web pages with the utility slot",
                isOn: Binding(
                    get: { store.webUtilityDistillationEnabled },
                    set: { next in Task { await store.updateModelPreferences(webUtilityDistillationEnabled: next) } }
                ),
                accent: store.accent.color,
                disabled: !store.connectionState.isConnected || store.isSavingModelPreferences
            )
        }
    }

    // MARK: - Group 4: 外部编程执行器 (ACP)

    private var acpExecutorGroup: some View {
        let exec = store.executorSettings
        let acpEnabled = exec?.codingExecutor == "acp"
        let acpStatus = store.acpExecutorStatus

        return MoriSettingsGroup(
            title: zh ? "外部编程执行器 (ACP)" : "External Coding Executor (ACP)",
            caption: zh ? "通过标准 ACP v1 (JSON-RPC stdio) 编排外部编码代理，支持审批卡桥接、实时 Steer 与 Git Worktree 隔离。" : "Orchestrates local coding agents via ACP v1 with approval cards, live Steer, and Git worktree isolation.",
            topSpacing: 34
        ) {
            MoriSettingsToggleRow(
                title: zh ? "启用外部编程执行器 (ACP)" : "Enable ACP coding executor",
                subtitle: acpEnabled
                    ? (zh ? "编码任务路由到统一 ACP 外部代理" : "Routing coding tasks to ACP agent")
                    : (zh ? "当前使用内置 Worker（硬美元预算）" : "Currently using built-in Worker"),
                isOn: Binding(
                    get: { acpEnabled },
                    set: { next in
                        Task {
                            await store.updateExecutorSettings(["codingExecutor": next ? "acp" : "internal"])
                        }
                    }
                ),
                accent: store.accent.color,
                disabled: !store.connectionState.isConnected || store.isSavingExecutorSettings
            )

            if acpEnabled {
                MoriSettingsNavRow(
                    title: zh ? "默认 ACP 代理" : "Default ACP agent",
                    subtitle: acpStatus?.commandPreview ?? "agy acp --process-per-session",
                    value: acpPresetDisplayName(exec?.acpAgentId ?? "agy"),
                    disabled: !store.connectionState.isConnected || store.isSavingExecutorSettings
                ) {
                    activePicker = .acpPreset
                }

                MoriSettingsNavRow(
                    title: zh ? "权限模式" : "Permission mode",
                    value: acpModeLabel(exec?.acpMode ?? "accept-edits"),
                    disabled: !store.connectionState.isConnected || store.isSavingExecutorSettings
                ) {
                    activePicker = .acpMode
                }

                MoriSettingsNavRow(
                    title: zh ? "思考深度" : "Thinking level",
                    value: acpEffortLabel(exec?.acpEffort ?? ""),
                    disabled: !store.connectionState.isConnected || store.isSavingExecutorSettings
                ) {
                    activePicker = .acpEffort
                }

                MoriSettingsToggleRow(
                    title: zh ? "终端沙箱 (--sandbox)" : "Terminal sandbox (--sandbox)",
                    subtitle: zh ? "在系统容器内隔离外部代理子进程命令" : "Isolate agent subprocesses inside OS sandbox",
                    isOn: Binding(
                        get: { exec?.acpSandbox ?? true },
                        set: { next in Task { await store.updateExecutorSettings(["acpSandbox": next]) } }
                    ),
                    accent: store.accent.color,
                    disabled: !store.connectionState.isConnected || store.isSavingExecutorSettings
                )

                MoriSettingsToggleRow(
                    title: zh ? "Git Worktree 隔离" : "Git Worktree isolation",
                    subtitle: zh ? "在独立 worktree 中执行编码任务，不污染当前工作区" : "Execute coding work in an isolated Git worktree",
                    isOn: Binding(
                        get: { exec?.acpWorktreeIsolation ?? true },
                        set: { next in Task { await store.updateExecutorSettings(["acpWorktreeIsolation": next]) } }
                    ),
                    accent: store.accent.color,
                    disabled: !store.connectionState.isConnected || store.isSavingExecutorSettings
                )

                MoriAcpPoolSection(store: store)
                    .padding(.top, 12)
            }

            // Live Probe Card
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 8) {
                    Circle()
                        .fill(acpDotColor(acpStatus))
                        .frame(width: 7, height: 7)
                    Text(acpStatusHeadline(acpStatus))
                        .font(.system(size: 13.5, weight: .medium))
                        .foregroundStyle(MoriStyle.ink)
                    Spacer(minLength: 6)
                    if probingAcp {
                        ProgressView().controlSize(.small)
                    } else {
                        Button {
                            ChromaticHaptics.soft()
                            Task {
                                probingAcp = true
                                await store.probeAcpExecutor(agentId: exec?.acpAgentId)
                                probingAcp = false
                            }
                        } label: {
                            Text(zh ? "探针检测" : "Probe")
                                .font(.system(size: 13.5, weight: .medium))
                                .foregroundStyle(store.accent.textColor)
                                .frame(minHeight: 34)
                        }
                        .buttonStyle(.plain)
                        .disabled(!store.connectionState.isConnected)
                    }
                }

                if let detail = acpStatus?.detail, !detail.isEmpty {
                    Text(detail)
                        .font(.system(size: 12))
                        .lineSpacing(3)
                        .foregroundStyle(MoriStyle.quiet)
                }

                if let acpStatus, !acpStatus.available && acpStatus.agentId != "custom" && !acpStatus.installCommand.isEmpty {
                    Button {
                        ChromaticHaptics.soft()
                        NativeClipboard.copy(acpStatus.installCommand)
                        store.showToast(zh ? "已复制安装命令" : "Copied install command")
                    } label: {
                        Label(zh ? "复制安装命令" : "Copy install command", systemImage: "doc.on.doc")
                            .font(.system(size: 12.5, weight: .medium))
                            .foregroundStyle(store.accent.textColor)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .padding(.top, 8)
        }
    }

    // MARK: - Pickers & Helpers

    private func pickerDetent(for kind: ModelsPicker) -> PresentationDetent {
        switch kind {
        case .budget: return .height(430)
        case .acpPreset: return .height(410)
        case .acpMode: return .height(360)
        case .acpEffort: return .height(420)
        }
    }

    @ViewBuilder
    private func pickerSheet(for kind: ModelsPicker) -> some View {
        switch kind {
        case .budget:
            let options = ["1", "2", "5", "10", "20", "50"].map {
                MoriPickerOption(id: $0, title: "$\($0) / " + (zh ? "天" : "day"))
            }
            let current = String(Int(store.researchDailyBudgetUsd.rounded()))
            MoriSettingsPickerSheet(
                title: zh ? "每日研究预算上限" : "Daily research budget",
                options: options,
                selectedId: current,
                accent: store.accent,
                zh: zh
            ) { val in
                if let num = Double(val) {
                    Task { await store.updateModelPreferences(researchDailyBudgetUsd: num) }
                }
            }

        case .acpPreset:
            let presets: [MoriPickerOption] = store.acpPresets.isEmpty
                ? [
                    MoriPickerOption(id: "agy", title: "Antigravity CLI (agy acp)"),
                    MoriPickerOption(id: "claude_code", title: "Claude Code (ACP)"),
                    MoriPickerOption(id: "codex", title: "Codex CLI (ACP)"),
                    MoriPickerOption(id: "opencode", title: "OpenCode (ACP)"),
                    MoriPickerOption(id: "custom", title: zh ? "自定义 ACP CLI" : "Custom ACP CLI"),
                ]
                : store.acpPresets.map {
                    MoriPickerOption(id: $0.id, title: $0.displayName, subtitle: $0.description)
                }
            MoriSettingsPickerSheet(
                title: zh ? "默认 ACP 代理" : "Default ACP agent",
                options: presets,
                selectedId: store.executorSettings?.acpAgentId ?? "agy",
                accent: store.accent,
                zh: zh
            ) { val in
                Task { await store.updateExecutorSettings(["acpAgentId": val]) }
            }

        case .acpMode:
            let modes = [
                MoriPickerOption(id: "accept-edits", title: "Accept Edits", subtitle: zh ? "隔离目录改文件放行，命令走审批卡" : "Edits allowed; shell commands ask Inbox"),
                MoriPickerOption(id: "default", title: "Default", subtitle: zh ? "读写与命令全部走 Alcor 审批卡" : "All reads, writes & commands ask Inbox"),
                MoriPickerOption(id: "auto", title: "Auto", subtitle: zh ? "沙箱内自动，高危动作走审批卡" : "Sandboxed auto, high-risk asks Inbox"),
                MoriPickerOption(id: "plan", title: "Plan", subtitle: zh ? "只读规划模式" : "Read-only planning"),
            ]
            MoriSettingsPickerSheet(
                title: zh ? "ACP 权限模式" : "ACP permission mode",
                options: modes,
                selectedId: store.executorSettings?.acpMode ?? "accept-edits",
                accent: store.accent,
                zh: zh
            ) { val in
                Task { await store.updateExecutorSettings(["acpMode": val]) }
            }

        case .acpEffort:
            let efforts = [
                MoriPickerOption(id: "", title: zh ? "跟随代理默认" : "Agent default"),
                MoriPickerOption(id: "low", title: "Low"),
                MoriPickerOption(id: "medium", title: "Medium"),
                MoriPickerOption(id: "high", title: "High"),
                MoriPickerOption(id: "xhigh", title: "Extra (xhigh)"),
                MoriPickerOption(id: "max", title: "Max"),
            ]
            MoriSettingsPickerSheet(
                title: zh ? "思考深度 (thought_level)" : "Thinking level",
                options: efforts,
                selectedId: store.executorSettings?.acpEffort ?? "",
                accent: store.accent,
                zh: zh
            ) { val in
                Task { await store.updateExecutorSettings(["acpEffort": val]) }
            }
        }
    }

    private func effectiveDataScope(for role: MoriIOSModelRole) -> String {
        store.modelSlots[role.id]?.channelDataScope ?? role.defaultDataScope
    }

    private func saveSlotDataScope(role: MoriIOSModelRole, scope: String) async {
        guard let info = store.modelSlots[role.id] else { return }
        savingScope = true
        defer { savingScope = false }
        let proto = info.protocolName ?? "openai_responses"
        let model = info.model ?? store.primaryModelName
        let secret = info.secretName ?? "OPENAI_API_KEY"
        _ = await store.saveModelSlotConfig(
            slot: role.id,
            protocolName: proto,
            vendor: info.vendor,
            model: model,
            baseUrl: info.baseUrl ?? "",
            secretName: secret,
            apiKey: "",
            inheritCompanion: false,
            channelDataScope: scope,
            allowCrossProviderRestricted: role == .companion ? nil : info.allowCrossProviderRestricted
        )
    }

    private func saveCrossProviderRestricted(role: MoriIOSModelRole, allow: Bool) async {
        guard let info = store.modelSlots[role.id], info.inherited != true else { return }
        savingScope = true
        defer { savingScope = false }
        _ = await store.saveModelSlotConfig(
            slot: role.id,
            protocolName: info.protocolName ?? "openai_responses",
            vendor: info.vendor,
            model: info.model ?? store.primaryModelName,
            baseUrl: info.baseUrl ?? "",
            secretName: info.secretName ?? "OPENAI_API_KEY",
            apiKey: "",
            inheritCompanion: false,
            channelDataScope: info.channelDataScope ?? role.defaultDataScope,
            allowCrossProviderRestricted: allow
        )
    }

    private func originLabel(for info: ModelSlotInfoDTO?) -> String {
        guard let info else { return zh ? "未连接服务" : "Not connected" }
        if info.isMock == true || info.protocolName == "mock" { return zh ? "本地模拟" : "Local mock" }
        let vendorName: String = {
            switch info.vendor ?? info.protocolName ?? "" {
            case "openai", "openai_responses": return "OpenAI"
            case "anthropic": return "Anthropic"
            case "gemini": return "Gemini"
            case "deepseek": return "DeepSeek"
            case "openrouter": return "OpenRouter"
            default: return info.name ?? (zh ? "自定义" : "Custom")
            }
        }()
        let mode = (info.baseUrl?.isEmpty == false || info.vendor == "custom_relay")
            ? (zh ? "自定义地址" : "Custom URL")
            : (zh ? "官方 API" : "Official API")
        return "\(vendorName) · \(mode)"
    }

    private func acpPresetDisplayName(_ id: String) -> String {
        if let found = store.acpPresets.first(where: { $0.id == id }) {
            return found.displayName
        }
        switch id {
        case "agy": return "Antigravity CLI"
        case "claude_code": return "Claude Code"
        case "codex": return "Codex CLI"
        case "opencode": return "OpenCode"
        default: return id
        }
    }

    private func acpModeLabel(_ raw: String) -> String {
        switch raw {
        case "accept-edits": return "Accept Edits"
        case "default": return "Default"
        case "auto": return "Auto"
        case "plan": return "Plan"
        default: return raw
        }
    }

    private func acpEffortLabel(_ raw: String) -> String {
        raw.isEmpty ? (zh ? "跟随默认" : "Default") : raw
    }

    private func acpDotColor(_ status: AcpAgentStatusDTO?) -> Color {
        guard let status else { return MoriStyle.quiet }
        if status.available && status.authenticated { return store.accent.color }
        if status.available { return Color.orange }
        return MoriStyle.quiet
    }

    private func acpStatusHeadline(_ status: AcpAgentStatusDTO?) -> String {
        guard let status else {
            return store.connectionState.isConnected
                ? (zh ? "点击右侧进行 ACP 探针检测" : "Tap Probe to check ACP status")
                : (zh ? "服务未连接" : "Service offline")
        }
        if status.available && status.authenticated {
            return zh ? "ACP 已就绪 · \(status.version ?? status.displayName)" : "ACP Ready · \(status.version ?? status.displayName)"
        }
        if status.available {
            return zh ? "已安装但未登录（需在宿主机登录 CLI）" : "Installed · CLI login required"
        }
        return zh ? "未检测到 \(status.displayName)" : "\(status.displayName) not detected"
    }
}

// MARK: - Model Slot Editor Sheet (Companion / Worker / Utility)

private struct MoriIOSModelSlotSheet: View {
    @ObservedObject var store: CompanionStore
    let role: MoriIOSModelRole

    @Environment(\.dismiss) private var dismiss
    @AppStorage("mori.appearance") private var appearance = "system"

    @State private var inherit = false
    @State private var custom = false
    @State private var vendor = "openai"
    @State private var dialect = "openai_responses"
    @State private var model = ""
    @State private var address = ""
    @State private var apiKey = ""
    @State private var revealKey = false
    @State private var dataScope = "full_trust"
    @State private var allowCrossRestricted = false
    @State private var customReasoningMode = false
    @State private var customReasoningEfforts: Set<String> = []
    @State private var saving = false
    @State private var confirmClear = false
    @State private var failure: String?
    @State private var activePicker: SlotPicker?
    @StateObject private var discovery = MoriModelDiscoveryState()

    private enum SlotPicker: String, Identifiable {
        case provider, dialect, compatVendor, scope, discoveredModels
        var id: String { rawValue }
    }

    private var zh: Bool { store.language == .zh }
    private var info: ModelSlotInfoDTO? { store.modelSlots[role.id] }
    private var endpoint: String { address.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var preferredScheme: ColorScheme? {
        appearance == "dark" ? .dark : appearance == "light" ? .light : nil
    }

    private var secretName: String {
        if custom { return "CUSTOM_RELAY_API_KEY" }
        switch vendor {
        case "openai": return "OPENAI_API_KEY"
        case "anthropic": return "ANTHROPIC_API_KEY"
        case "gemini": return "GEMINI_API_KEY"
        default: return "CUSTOM_RELAY_API_KEY"
        }
    }

    private var hasSavedKey: Bool {
        store.providerSecrets[secretName]?.present == true
            || (info?.secretPresent == true && info?.secretName == secretName)
    }

    private var canFetchModels: Bool {
        MoriModelDiscoveryState.canFetch(
            connected: store.connectionState.isConnected,
            requiresCustomURL: custom,
            baseUrl: custom ? endpoint : ""
        )
    }

    private var valid: Bool {
        if inherit { return true }
        let trimmedModel = model.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (1...120).contains(trimmedModel.count) else { return false }
        if custom {
            guard isValidCustomEndpoint(endpoint) else { return false }
            if endpoint != info?.baseUrl && apiKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !hasSavedKey {
                return false
            }
        }
        return store.connectionState.isConnected
    }

    var body: some View {
        VStack(spacing: 0) {
            MoriSettingsSheetHeader(
                title: role.title(zh),
                doneLabel: zh ? "取消" : "Cancel",
                accentText: MoriStyle.secondary
            ) {
                dismiss()
            }

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 14) {
                    if role != .companion {
                        MoriSettingsToggleRow(
                            title: zh ? "与主对话共用模型" : "Inherit main chat model",
                            isOn: $inherit,
                            accent: store.accent.color
                        )
                    }

                    if !inherit {
                        MoriTabs(
                            titles: zh ? ["官方 API Key", "自定义地址"] : ["Official API", "Custom URL"],
                            index: custom ? 1 : 0,
                            accent: store.accent.color
                        ) { idx in
                            let nextCustom = (idx == 1)
                            guard custom != nextCustom else { return }
                            custom = nextCustom
                            apiKey = ""
                            failure = nil
                            chooseProvider(custom ? "custom_relay" : "openai")
                        }

                        if !custom {
                            MoriSettingsNavRow(
                                title: zh ? "服务商" : "Provider",
                                value: providerLabel(vendor),
                                minHeight: 52
                            ) { activePicker = .provider }
                        }

                        if custom || vendor == "openai" {
                            MoriSettingsNavRow(
                                title: zh ? "接口协议" : "Protocol",
                                value: dialectLabel(dialect),
                                minHeight: 52
                            ) { activePicker = .dialect }
                        }

                        if custom && dialect == "chat_completions" {
                            MoriSettingsNavRow(
                                title: zh ? "兼容格式" : "Compatibility",
                                value: providerLabel(vendor),
                                minHeight: 52
                            ) { activePicker = .compatVendor }
                        }

                        if custom {
                            MoriSettingsField(label: "Base URL") {
                                TextField("https://api.example.com/v1", text: $address)
                                    .textFieldStyle(.plain)
                                    .keyboardType(.URL)
                                    .textInputAutocapitalization(.never)
                                    .autocorrectionDisabled()
                            }
                        }

                        MoriSettingsField(
                            label: secretName == "CUSTOM_RELAY_API_KEY"
                                ? (zh ? "第三方共用 API Key" : "Shared custom API key")
                                : "API Key",
                            subtitle: hasSavedKey
                                ? (zh ? "已安全保存在钥匙串（\(store.providerSecrets[secretName]?.maskedPreview ?? "••••")），留空保持不变" : "Saved in Keychain. Leave blank to keep.")
                                : (zh ? "写入本机钥匙串，永不落盘明文" : "Saved in Keychain, never plaintext")
                        ) {
                            HStack(spacing: 8) {
                                Group {
                                    if revealKey {
                                        TextField(hasSavedKey ? "••••••••" : (zh ? "输入密钥" : "Enter key"), text: $apiKey)
                                    } else {
                                        SecureField(hasSavedKey ? "••••••••" : (zh ? "输入密钥" : "Enter key"), text: $apiKey)
                                    }
                                }
                                .textFieldStyle(.plain)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()

                                Button { revealKey.toggle() } label: {
                                    Image(systemName: revealKey ? "eye.slash" : "eye")
                                        .font(.system(size: 14))
                                        .foregroundStyle(MoriStyle.quiet)
                                        .frame(width: 34, height: 34)
                                }
                                .buttonStyle(.plain)

                                if hasSavedKey {
                                    Button(zh ? "清除" : "Clear") { confirmClear = true }
                                        .font(.system(size: 13))
                                        .foregroundStyle(MoriStyle.quiet)
                                        .buttonStyle(.plain)
                                }
                            }
                        }

                        VStack(alignment: .leading, spacing: 6) {
                            MoriSettingsField(label: zh ? "模型 ID" : "Model ID") {
                                HStack(spacing: 8) {
                                    TextField("gpt-5 / claude-sonnet-4-6", text: $model)
                                        .textFieldStyle(.plain)
                                        .textInputAutocapitalization(.never)
                                        .autocorrectionDisabled()

                                    if discovery.isLoading {
                                        ProgressView()
                                            .controlSize(.small)
                                            .frame(minWidth: 34, minHeight: 34)
                                    } else if !discovery.models.isEmpty {
                                        Button {
                                            ChromaticHaptics.soft()
                                            NativeKeyboard.dismiss()
                                            activePicker = .discoveredModels
                                        } label: {
                                            HStack(spacing: 3) {
                                                Text("\(discovery.models.count)")
                                                    .font(.system(size: 12.5, weight: .semibold, design: .monospaced))
                                                Image(systemName: "chevron.down")
                                                    .font(.system(size: 10, weight: .semibold))
                                            }
                                            .foregroundStyle(store.accent.textColor)
                                            .padding(.horizontal, 10)
                                            .frame(height: 30)
                                            .background(store.accent.soft, in: Capsule())
                                        }
                                        .buttonStyle(.plain)

                                        Button {
                                            ChromaticHaptics.soft()
                                            fetchAvailableModels()
                                        } label: {
                                            Image(systemName: "arrow.clockwise")
                                                .font(.system(size: 13, weight: .medium))
                                                .foregroundStyle(MoriStyle.quiet)
                                                .frame(width: 30, height: 30)
                                        }
                                        .buttonStyle(.plain)
                                        .disabled(!canFetchModels)
                                    } else {
                                        Button {
                                            ChromaticHaptics.soft()
                                            fetchAvailableModels()
                                        } label: {
                                            HStack(spacing: 4) {
                                                Image(systemName: "arrow.clockwise")
                                                    .font(.system(size: 11.5, weight: .medium))
                                                Text(zh ? "拉取" : "Fetch")
                                                    .font(.system(size: 12.5, weight: .medium))
                                            }
                                            .foregroundStyle(canFetchModels ? store.accent.textColor : MoriStyle.quiet)
                                            .padding(.horizontal, 10)
                                            .frame(height: 30)
                                            .background(canFetchModels ? store.accent.soft : MoriStyle.bubble, in: Capsule())
                                        }
                                        .buttonStyle(.plain)
                                        .disabled(!canFetchModels)
                                    }
                                }
                            }

                            if let err = discovery.errorMessage {
                                Text(err)
                                    .font(.system(size: 12))
                                    .foregroundStyle(MoriStyle.danger)
                                    .fixedSize(horizontal: false, vertical: true)
                            } else if !discovery.models.isEmpty {
                                Button {
                                    ChromaticHaptics.soft()
                                    NativeKeyboard.dismiss()
                                    activePicker = .discoveredModels
                                } label: {
                                    HStack(spacing: 6) {
                                        Image(systemName: "list.bullet")
                                            .font(.system(size: 11.5, weight: .medium))
                                        Text(zh ? "已从 URL 拉取 \(discovery.models.count) 个可用模型 · 点此选择" : "Fetched \(discovery.models.count) models · Tap to choose")
                                            .font(.system(size: 12.5, weight: .medium))
                                        Spacer()
                                        Image(systemName: "chevron.right")
                                            .font(.system(size: 11, weight: .medium))
                                    }
                                    .foregroundStyle(store.accent.textColor)
                                    .padding(.horizontal, 12)
                                    .frame(minHeight: 36)
                                    .background(store.accent.soft, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                }
                                .buttonStyle(MoriSettingsPressStyle())
                            }
                        }

                        reasoningLevelsSection

                        MoriSettingsNavRow(
                            title: zh ? "数据范围" : "Data scope",
                            value: MoriDataScopeCatalog.shortLabel(dataScope, zh: zh),
                            minHeight: 52
                        ) { activePicker = .scope }

                        if role != .companion {
                            MoriSettingsToggleRow(
                                title: zh ? "允许跨服务商传输私密内容" : "Allow restricted data across providers",
                                isOn: $allowCrossRestricted,
                                accent: store.accent.color
                            )
                        }
                    }

                    if let failure {
                        Text(failure)
                            .font(.system(size: 12.5))
                            .foregroundStyle(MoriStyle.danger)
                    }

                    Button { save() } label: {
                        HStack(spacing: 8) {
                            if saving { ProgressView().controlSize(.small).tint(MoriStyle.canvas) }
                            Text(zh ? "保存并生效" : "Save & apply")
                                .font(.system(size: 15.5, weight: .medium))
                        }
                        .foregroundStyle(valid ? MoriStyle.canvas : MoriStyle.quiet)
                        .frame(maxWidth: .infinity, minHeight: 48)
                        .background(valid ? MoriStyle.ink : MoriStyle.bubble, in: Capsule())
                    }
                    .buttonStyle(MoriSettingsPressStyle())
                    .disabled(!valid || saving)
                    .padding(.top, 10)
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 32)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .background(MoriStyle.canvas)
        .foregroundStyle(MoriStyle.ink)
        .scrollIndicators(.hidden)
        .preferredColorScheme(preferredScheme)
        .interactiveDismissDisabled(saving)
        .onAppear(perform: load)
        .onChange(of: address) { _, _ in discovery.reset() }
        .onChange(of: dialect) { _, _ in discovery.reset() }
        .onChange(of: vendor) { _, _ in discovery.reset() }
        .onChange(of: custom) { _, _ in discovery.reset() }
        .onDisappear { discovery.cancel() }
        .sheet(item: $activePicker) { kind in
            slotPickerSheet(kind)
                .presentationDetents(kind == .discoveredModels ? [.medium, .large] : [.height(340)])
                .presentationDragIndicator(.hidden)
                .presentationCornerRadius(28)
                .presentationBackground(MoriStyle.canvas)
        }
        .alert(zh ? "清除所有共用此密钥的模型凭证？" : "Clear this key for all models using it?", isPresented: $confirmClear) {
            Button(zh ? "取消" : "Cancel", role: .cancel) {}
            Button(zh ? "清除" : "Clear", role: .destructive) {
                Task { await store.clearModelSecret(key: secretName) }
            }
        }
    }

    @ViewBuilder
    private func slotPickerSheet(_ kind: SlotPicker) -> some View {
        switch kind {
        case .provider:
            MoriSettingsPickerSheet(
                title: zh ? "服务商" : "Provider",
                options: [
                    MoriPickerOption(id: "openai", title: "OpenAI"),
                    MoriPickerOption(id: "anthropic", title: "Anthropic"),
                    MoriPickerOption(id: "gemini", title: "Gemini"),
                    MoriPickerOption(id: "deepseek", title: "DeepSeek"),
                    MoriPickerOption(id: "openrouter", title: "OpenRouter"),
                ],
                selectedId: vendor,
                accent: store.accent,
                zh: zh
            ) { chooseProvider($0) }

        case .dialect:
            let opts: [MoriPickerOption] = custom
                ? [
                    MoriPickerOption(id: "openai_responses", title: "Responses"),
                    MoriPickerOption(id: "chat_completions", title: "Chat Completions"),
                    MoriPickerOption(id: "anthropic", title: "Anthropic Messages"),
                ]
                : [
                    MoriPickerOption(id: "openai_responses", title: "Responses"),
                    MoriPickerOption(id: "chat_completions", title: "Chat Completions"),
                ]
            MoriSettingsPickerSheet(
                title: zh ? "接口协议" : "Protocol",
                options: opts,
                selectedId: dialect,
                accent: store.accent,
                zh: zh
            ) { next in
                dialect = next
                if custom { vendor = "custom_relay" }
            }

        case .compatVendor:
            MoriSettingsPickerSheet(
                title: zh ? "兼容格式" : "Compatibility",
                options: [
                    MoriPickerOption(id: "custom_relay", title: zh ? "通用中转" : "Generic Relay"),
                    MoriPickerOption(id: "openai", title: "OpenAI"),
                    MoriPickerOption(id: "deepseek", title: "DeepSeek"),
                    MoriPickerOption(id: "gemini", title: "Gemini"),
                    MoriPickerOption(id: "openrouter", title: "OpenRouter"),
                ],
                selectedId: vendor,
                accent: store.accent,
                zh: zh
            ) { vendor = $0 }

        case .scope:
            MoriSettingsPickerSheet(
                title: zh ? "数据范围" : "Data scope",
                options: MoriDataScopeCatalog.options(zh),
                selectedId: dataScope,
                accent: store.accent,
                zh: zh
            ) { dataScope = $0 }

        case .discoveredModels:
            MoriIOSDiscoveredModelsSheet(
                discovery: discovery,
                selectedModel: model,
                accent: store.accent,
                zh: zh,
                onRefresh: { fetchAvailableModels() },
                onSelect: { picked in
                    model = picked.id
                }
            )
        }
    }

    private func providerLabel(_ id: String) -> String {
        switch id {
        case "openai": return "OpenAI"
        case "anthropic": return "Anthropic"
        case "gemini": return "Gemini"
        case "deepseek": return "DeepSeek"
        case "openrouter": return "OpenRouter"
        case "custom_relay": return zh ? "通用中转" : "Generic Relay"
        default: return id
        }
    }

    private func dialectLabel(_ id: String) -> String {
        switch id {
        case "openai_responses": return "Responses"
        case "chat_completions": return "Chat Completions"
        case "anthropic": return "Anthropic Messages"
        default: return id
        }
    }

    private func chooseProvider(_ id: String) {
        vendor = id
        apiKey = ""
        model = ""
        failure = nil
        dialect = id == "anthropic" ? "anthropic" : id == "openai" ? "openai_responses" : "chat_completions"
    }

    private func fetchAvailableModels() {
        NativeKeyboard.dismiss()
        discovery.fetch(
            store: store,
            protocolName: dialect,
            vendor: custom ? (dialect == "chat_completions" ? vendor : "custom_relay") : vendor,
            baseUrl: custom ? endpoint : "",
            secretName: secretName,
            apiKey: apiKey,
            slot: role.id,
            zh: zh
        ) {
            activePicker = .discoveredModels
        }
    }

    private var reasoningLevelsSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center) {
                Text(zh ? "思考档位" : "Thinking levels")
                    .font(.system(size: 13))
                    .foregroundStyle(MoriStyle.quiet)
                Spacer()
                HStack(spacing: 4) {
                    reasoningModePill(zh ? "自动识别" : "Auto", selected: !customReasoningMode) {
                        customReasoningMode = false
                    }
                    reasoningModePill(zh ? "自定义" : "Custom", selected: customReasoningMode) {
                        if !customReasoningMode && customReasoningEfforts.isEmpty {
                            let seed = MoriEffortCatalog.capability(for: info).supported
                            customReasoningEfforts = Set(seed)
                        }
                        customReasoningMode = true
                    }
                }
            }

            if !customReasoningMode {
                let trimmedModel = model.trimmingCharacters(in: .whitespacesAndNewlines)
                let matchesSavedModel = !trimmedModel.isEmpty && trimmedModel == (info?.model ?? "")
                let inferredSummary: String = {
                    if matchesSavedModel, let info, info.reasoningCapability?.source != "custom" {
                        let cap = MoriEffortCatalog.capability(for: info)
                        return cap.isSupported
                            ? (zh ? "当前识别：\(MoriEffortCatalog.summary(for: cap, zh: zh))" : "Inferred: \(MoriEffortCatalog.summary(for: cap, zh: zh))")
                            : (zh ? "当前识别：不支持思考深度调节" : "Inferred: thinking depth not supported")
                    }
                    return zh ? "保存后按模型 ID 自动识别可用思考档位" : "Supported levels will be inferred from model ID on save"
                }()

                Text(inferredSummary)
                    .font(.system(size: 12.5))
                    .lineSpacing(3)
                    .foregroundStyle(MoriStyle.quiet)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                let orderedCustom = MoriEffortCatalog.normalize(Array(customReasoningEfforts))

                LazyVGrid(
                    columns: [GridItem(.adaptive(minimum: 68), spacing: 8)],
                    alignment: .leading,
                    spacing: 8
                ) {
                    ForEach(MoriEffortCatalog.allKeys, id: \.self) { key in
                        let selected = customReasoningEfforts.contains(key)
                        Button {
                            ChromaticHaptics.soft()
                            if selected {
                                customReasoningEfforts.remove(key)
                            } else {
                                customReasoningEfforts.insert(key)
                            }
                        } label: {
                            Text(MoriEffortCatalog.label(for: key, zh: zh))
                                .font(.system(size: 13.5, weight: selected ? .semibold : .regular))
                                .foregroundStyle(selected ? store.accent.textColor : MoriStyle.secondary)
                                .lineLimit(1)
                                .frame(maxWidth: .infinity, minHeight: 36)
                                .padding(.horizontal, 8)
                                .background(
                                    Capsule()
                                        .fill(selected ? store.accent.soft : MoriStyle.surface)
                                )
                                .overlay(
                                    Capsule()
                                        .strokeBorder(selected ? store.accent.color.opacity(0.35) : Color.clear, lineWidth: 1)
                                )
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(selected ? .isSelected : [])
                    }
                }

                Text(
                    orderedCustom.isEmpty
                        ? (zh ? "未勾选任何档位：将作为非思考模型隐藏深度切换器。" : "None selected: hides thinking depth for non-reasoning models.")
                        : (zh
                           ? "已选 \(orderedCustom.count) 档：\(orderedCustom.map { MoriEffortCatalog.label(for: $0, zh: true) }.joined(separator: " / "))"
                           : "\(orderedCustom.count) selected: \(orderedCustom.map { MoriEffortCatalog.label(for: $0, zh: false) }.joined(separator: " / "))")
                )
                .font(.system(size: 12))
                .lineSpacing(3)
                .foregroundStyle(MoriStyle.quiet)
                .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.vertical, 6)
    }

    private func reasoningModePill(_ title: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button {
            ChromaticHaptics.soft()
            action()
        } label: {
            Text(title)
                .font(.system(size: 12.5, weight: selected ? .semibold : .regular))
                .foregroundStyle(selected ? store.accent.textColor : MoriStyle.secondary)
                .padding(.horizontal, 12)
                .frame(height: 30)
                .background(
                    Capsule().fill(selected ? store.accent.soft : MoriStyle.surface)
                )
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func load() {
        inherit = role != .companion && (info?.inherited ?? true)
        dataScope = info?.channelDataScope ?? role.defaultDataScope
        allowCrossRestricted = info?.allowCrossProviderRestricted ?? false
        if let savedCustom = info?.reasoningSupportedEfforts {
            customReasoningMode = true
            customReasoningEfforts = Set(MoriEffortCatalog.normalize(savedCustom))
        } else {
            customReasoningMode = false
            customReasoningEfforts = Set(MoriEffortCatalog.capability(for: info).supported)
        }
        guard let info, !inherit, info.protocolName != "mock", info.isMock != true || info.protocolName != nil else { return }
        address = info.baseUrl ?? ""
        model = info.model ?? ""
        custom = !address.isEmpty || info.vendor == "custom_relay"
        dialect = info.protocolName ?? "openai_responses"
        vendor = info.vendor ?? (custom ? "custom_relay" : dialect == "anthropic" ? "anthropic" : "openai")
    }

    private func save() {
        guard valid, !saving else { return }
        NativeKeyboard.dismiss()
        saving = true
        failure = nil
        let customEffortsToSave: [String]? = (!inherit && customReasoningMode)
            ? MoriEffortCatalog.normalize(Array(customReasoningEfforts))
            : nil
        let clearCustomEfforts = !inherit && !customReasoningMode
            && (info?.reasoningSupportedEfforts != nil || info?.reasoningCapability?.source == "custom")
        Task {
            let ok = await store.saveModelSlotConfig(
                slot: role.id,
                protocolName: dialect,
                vendor: dialect == "chat_completions" ? vendor : nil,
                model: model,
                baseUrl: custom ? endpoint : "",
                secretName: secretName,
                apiKey: apiKey,
                inheritCompanion: inherit,
                channelDataScope: dataScope,
                allowCrossProviderRestricted: role == .companion ? nil : allowCrossRestricted,
                reasoningSupportedEfforts: customEffortsToSave,
                clearCustomReasoningEfforts: clearCustomEfforts
            )
            saving = false
            if ok {
                apiKey = ""
                dismiss()
            } else {
                failure = store.toastMessage ?? (zh ? "未能保存，请重试。" : "Unable to save. Try again.")
            }
        }
    }
}

// MARK: - Provider Credential & Quick-Assign Sheet (设置 → 模型 → 服务商)

private struct MoriIOSProviderDetailSheet: View {
    @ObservedObject var store: CompanionStore
    let entry: MoriIOSProviderEntry

    @Environment(\.dismiss) private var dismiss
    @AppStorage("mori.appearance") private var appearance = "system"

    @State private var targetRole: MoriIOSModelRole = .companion
    @State private var dialect = "openai_responses"
    @State private var vendor = "openai"
    @State private var baseUrl = ""
    @State private var model = ""
    @State private var apiKey = ""
    @State private var revealKey = false
    @State private var saving = false
    @State private var confirmClear = false
    @State private var feedback: String?
    @State private var isError = false
    @State private var activePicker: ProviderPicker?
    @StateObject private var discovery = MoriModelDiscoveryState()

    private enum ProviderPicker: String, Identifiable {
        case dialect, vendor, discoveredModels
        var id: String { rawValue }
    }

    private var zh: Bool { store.language == .zh }
    private var secretStatus: ProviderSecretStatusDTO? { store.providerSecrets[entry.secretName] }
    private var hasSavedKey: Bool {
        secretStatus?.present == true || store.modelSlots.values.contains {
            $0.secretName == entry.secretName && $0.secretPresent == true
        }
    }
    private var cleanURL: String { baseUrl.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var cleanModel: String { model.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var cleanKey: String { apiKey.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var urlValid: Bool {
        guard entry == .custom else { return true }
        if cleanURL.isEmpty {
            return dialect == "chat_completions" && vendor != "custom_relay"
        }
        return isValidCustomEndpoint(cleanURL)
    }
    private var canSaveKeyOnly: Bool {
        !cleanKey.isEmpty && store.connectionState.isConnected
    }
    private var canFetchModels: Bool {
        let requiresURL = entry == .custom && (dialect != "chat_completions" || vendor == "custom_relay")
        return MoriModelDiscoveryState.canFetch(
            connected: store.connectionState.isConnected,
            requiresCustomURL: requiresURL,
            baseUrl: entry == .custom ? cleanURL : ""
        )
    }
    private var canApplyModel: Bool {
        !cleanModel.isEmpty && cleanModel.count <= 120 && urlValid && (hasSavedKey || !cleanKey.isEmpty) && store.connectionState.isConnected
    }
    private var preferredScheme: ColorScheme? {
        appearance == "dark" ? .dark : appearance == "light" ? .light : nil
    }

    var body: some View {
        let savedKeyPresent = hasSavedKey
        let maskedPreview = secretStatus?.maskedPreview ?? "••••"
        let trimmedModel = cleanModel
        let trimmedKey = cleanKey
        let connected = store.connectionState.isConnected
        let keyOnlyEnabled = !trimmedKey.isEmpty && connected
        let applyEnabled = !trimmedModel.isEmpty && trimmedModel.count <= 120 && urlValid && (savedKeyPresent || !trimmedKey.isEmpty) && connected
        let primaryEnabled = trimmedModel.isEmpty ? keyOnlyEnabled : applyEnabled

        return VStack(spacing: 0) {
            MoriSettingsSheetHeader(
                title: entry.title(zh),
                doneLabel: zh ? "完成" : "Done",
                accentText: store.accent.textColor
            ) {
                dismiss()
            }

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 18) {
                    Text(entry.subtitle(zh))
                        .font(.system(size: 13))
                        .foregroundStyle(MoriStyle.quiet)

                    // Section 1: Keychain API Key
                    MoriSettingsGroup(title: zh ? "钥匙串 API Key" : "Keychain API Key") {
                        MoriSettingsField(
                            label: entry.secretName,
                            subtitle: savedKeyPresent
                                ? (zh ? "已配置：\(maskedPreview)（仅显示掩码）" : "Configured: \(maskedPreview)")
                                : (zh ? "尚未配置密钥" : "Not configured yet")
                        ) {
                            HStack(spacing: 8) {
                                Group {
                                    if revealKey {
                                        TextField(savedKeyPresent ? (zh ? "输入新密钥以替换" : "New key to replace") : (zh ? "输入 API Key" : "Enter API key"), text: $apiKey)
                                    } else {
                                        SecureField(savedKeyPresent ? (zh ? "输入新密钥以替换" : "New key to replace") : (zh ? "输入 API Key" : "Enter API key"), text: $apiKey)
                                    }
                                }
                                .textFieldStyle(.plain)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()

                                Button { revealKey.toggle() } label: {
                                    Image(systemName: revealKey ? "eye.slash" : "eye")
                                        .font(.system(size: 14))
                                        .foregroundStyle(MoriStyle.quiet)
                                        .frame(width: 34, height: 34)
                                }
                                .buttonStyle(.plain)
                            }
                        }

                        HStack(spacing: 14) {
                            if keyOnlyEnabled {
                                Button {
                                    saveKeyOnly()
                                } label: {
                                    Text(zh ? "仅保存密钥" : "Save key only")
                                        .font(.system(size: 14, weight: .medium))
                                        .foregroundStyle(store.accent.textColor)
                                        .frame(minHeight: 38)
                                }
                                .buttonStyle(.plain)
                                .disabled(saving)
                            }
                            Spacer()
                            if savedKeyPresent {
                                Button {
                                    confirmClear = true
                                } label: {
                                    Text(zh ? "清除已保存密钥" : "Clear saved key")
                                        .font(.system(size: 14))
                                        .foregroundStyle(MoriStyle.danger)
                                        .frame(minHeight: 38)
                                }
                                .buttonStyle(.plain)
                                .disabled(saving)
                            }
                        }
                    }

                    // Section 2: Quick-apply to slot
                    MoriSettingsGroup(title: zh ? "快速应用到模型槽位" : "Quick-apply to slot", topSpacing: 8) {
                        MoriTabs(
                            titles: MoriIOSModelRole.allCases.map { $0.title(zh) },
                            index: MoriIOSModelRole.allCases.firstIndex(of: targetRole) ?? 0,
                            accent: store.accent.color
                        ) { idx in
                            targetRole = MoriIOSModelRole.allCases[idx]
                            loadMatchingSlot(targetRole)
                        }
                        .padding(.bottom, 6)

                        if entry == .openai || entry == .custom {
                            MoriSettingsNavRow(
                                title: zh ? "接口协议" : "Protocol",
                                value: dialectLabel(dialect),
                                minHeight: 52
                            ) { activePicker = .dialect }
                        }

                        if entry == .custom && dialect == "chat_completions" {
                            MoriSettingsNavRow(
                                title: zh ? "兼容格式" : "Format",
                                value: vendorLabel(vendor),
                                minHeight: 52
                            ) { activePicker = .vendor }
                        }

                        if entry == .custom {
                            MoriSettingsField(
                                label: "Base URL",
                                subtitle: (!trimmedModel.isEmpty && !urlValid)
                                    ? (zh ? "自定义中转需填写有效的 https://（或本机 http://）地址" : "Custom relay requires a valid https:// (or local http://) Base URL")
                                    : nil
                            ) {
                                TextField("https://api.example.com/v1", text: $baseUrl)
                                    .textFieldStyle(.plain)
                                    .keyboardType(.URL)
                                    .textInputAutocapitalization(.never)
                                    .autocorrectionDisabled()
                            }
                        }

                        VStack(alignment: .leading, spacing: 6) {
                            MoriSettingsField(label: zh ? "模型 ID" : "Model ID") {
                                HStack(spacing: 8) {
                                    TextField(entry.modelPlaceholder, text: $model)
                                        .textFieldStyle(.plain)
                                        .textInputAutocapitalization(.never)
                                        .autocorrectionDisabled()

                                    if discovery.isLoading {
                                        ProgressView()
                                            .controlSize(.small)
                                            .frame(minWidth: 34, minHeight: 34)
                                    } else if !discovery.models.isEmpty {
                                        Button {
                                            ChromaticHaptics.soft()
                                            NativeKeyboard.dismiss()
                                            activePicker = .discoveredModels
                                        } label: {
                                            HStack(spacing: 3) {
                                                Text("\(discovery.models.count)")
                                                    .font(.system(size: 12.5, weight: .semibold, design: .monospaced))
                                                Image(systemName: "chevron.down")
                                                    .font(.system(size: 10, weight: .semibold))
                                            }
                                            .foregroundStyle(store.accent.textColor)
                                            .padding(.horizontal, 10)
                                            .frame(height: 30)
                                            .background(store.accent.soft, in: Capsule())
                                        }
                                        .buttonStyle(.plain)

                                        Button {
                                            ChromaticHaptics.soft()
                                            fetchAvailableModels()
                                        } label: {
                                            Image(systemName: "arrow.clockwise")
                                                .font(.system(size: 13, weight: .medium))
                                                .foregroundStyle(MoriStyle.quiet)
                                                .frame(width: 30, height: 30)
                                        }
                                        .buttonStyle(.plain)
                                        .disabled(!canFetchModels)
                                    } else {
                                        Button {
                                            ChromaticHaptics.soft()
                                            fetchAvailableModels()
                                        } label: {
                                            HStack(spacing: 4) {
                                                Image(systemName: "arrow.clockwise")
                                                    .font(.system(size: 11.5, weight: .medium))
                                                Text(zh ? "拉取" : "Fetch")
                                                    .font(.system(size: 12.5, weight: .medium))
                                            }
                                            .foregroundStyle(canFetchModels ? store.accent.textColor : MoriStyle.quiet)
                                            .padding(.horizontal, 10)
                                            .frame(height: 30)
                                            .background(canFetchModels ? store.accent.soft : MoriStyle.bubble, in: Capsule())
                                        }
                                        .buttonStyle(.plain)
                                        .disabled(!canFetchModels)
                                    }
                                }
                            }

                            if let err = discovery.errorMessage {
                                Text(err)
                                    .font(.system(size: 12))
                                    .foregroundStyle(MoriStyle.danger)
                                    .fixedSize(horizontal: false, vertical: true)
                            } else if !discovery.models.isEmpty {
                                Button {
                                    ChromaticHaptics.soft()
                                    NativeKeyboard.dismiss()
                                    activePicker = .discoveredModels
                                } label: {
                                    HStack(spacing: 6) {
                                        Image(systemName: "list.bullet")
                                            .font(.system(size: 11.5, weight: .medium))
                                        Text(zh ? "已从 URL 拉取 \(discovery.models.count) 个可用模型 · 点此选择" : "Fetched \(discovery.models.count) models · Tap to choose")
                                            .font(.system(size: 12.5, weight: .medium))
                                        Spacer()
                                        Image(systemName: "chevron.right")
                                            .font(.system(size: 11, weight: .medium))
                                    }
                                    .foregroundStyle(store.accent.textColor)
                                    .padding(.horizontal, 12)
                                    .frame(minHeight: 36)
                                    .background(store.accent.soft, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                }
                                .buttonStyle(MoriSettingsPressStyle())
                            }
                        }
                    }

                    if !connected {
                        Text(zh ? "当前未连接服务，请先在「设备与同步」确认连接。" : "Backend offline. Check Devices & Sync.")
                            .font(.system(size: 12.5))
                            .foregroundStyle(MoriStyle.danger)
                    } else if let feedback {
                        Text(feedback)
                            .font(.system(size: 13))
                            .foregroundStyle(isError ? MoriStyle.danger : store.accent.textColor)
                    }

                    Button { applyToSlot() } label: {
                        HStack(spacing: 8) {
                            if saving { ProgressView().controlSize(.small).tint(MoriStyle.canvas) }
                            Text(trimmedModel.isEmpty
                                 ? (zh ? "保存密钥到钥匙串" : "Save key to Keychain")
                                 : (zh ? "保存并应用到\(targetRole.title(zh))" : "Save & apply to \(targetRole.title(zh))"))
                                .font(.system(size: 15.5, weight: .medium))
                        }
                        .foregroundStyle(primaryEnabled ? MoriStyle.canvas : MoriStyle.quiet)
                        .frame(maxWidth: .infinity, minHeight: 48)
                        .background(primaryEnabled ? MoriStyle.ink : MoriStyle.bubble, in: Capsule())
                    }
                    .buttonStyle(MoriSettingsPressStyle())
                    .disabled(!primaryEnabled || saving)
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 32)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .background(MoriStyle.canvas)
        .foregroundStyle(MoriStyle.ink)
        .scrollIndicators(.hidden)
        .preferredColorScheme(preferredScheme)
        .interactiveDismissDisabled(saving)
        .onAppear {
            dialect = entry.defaultDialect
            vendor = entry.defaultVendor
            loadMatchingSlot(targetRole)
        }
        .onChange(of: baseUrl) { _, _ in discovery.reset() }
        .onChange(of: dialect) { _, _ in discovery.reset() }
        .onChange(of: vendor) { _, _ in discovery.reset() }
        .onDisappear { discovery.cancel() }
        .sheet(item: $activePicker) { kind in
            providerPickerSheet(kind)
                .presentationDetents(kind == .discoveredModels ? [.medium, .large] : [.height(310)])
                .presentationDragIndicator(.hidden)
                .presentationCornerRadius(28)
                .presentationBackground(MoriStyle.canvas)
        }
        .alert(zh ? "清除此服务商在钥匙串中保存的密钥？" : "Clear this provider's saved key?", isPresented: $confirmClear) {
            Button(zh ? "取消" : "Cancel", role: .cancel) {}
            Button(zh ? "清除" : "Clear", role: .destructive) {
                Task {
                    await store.clearModelSecret(key: entry.secretName)
                    feedback = zh ? "已清除密钥" : "Key cleared"
                    isError = false
                }
            }
        }
    }

    @ViewBuilder
    private func providerPickerSheet(_ kind: ProviderPicker) -> some View {
        switch kind {
        case .dialect:
            let opts: [MoriPickerOption] = entry == .openai
                ? [
                    MoriPickerOption(id: "openai_responses", title: "Responses"),
                    MoriPickerOption(id: "chat_completions", title: "Chat Completions"),
                ]
                : [
                    MoriPickerOption(id: "chat_completions", title: "Chat Completions"),
                    MoriPickerOption(id: "openai_responses", title: "Responses"),
                    MoriPickerOption(id: "anthropic", title: "Anthropic Messages"),
                ]
            MoriSettingsPickerSheet(
                title: zh ? "接口协议" : "Protocol",
                options: opts,
                selectedId: dialect,
                accent: store.accent,
                zh: zh
            ) { dialect = $0 }

        case .vendor:
            MoriSettingsPickerSheet(
                title: zh ? "兼容格式" : "Format",
                options: [
                    MoriPickerOption(id: "custom_relay", title: zh ? "通用中转" : "Generic Relay"),
                    MoriPickerOption(id: "deepseek", title: "DeepSeek"),
                    MoriPickerOption(id: "openrouter", title: "OpenRouter"),
                    MoriPickerOption(id: "openai", title: "OpenAI"),
                    MoriPickerOption(id: "gemini", title: "Gemini"),
                ],
                selectedId: vendor,
                accent: store.accent,
                zh: zh
            ) { vendor = $0 }

        case .discoveredModels:
            MoriIOSDiscoveredModelsSheet(
                discovery: discovery,
                selectedModel: model,
                accent: store.accent,
                zh: zh,
                onRefresh: { fetchAvailableModels() },
                onSelect: { picked in
                    model = picked.id
                }
            )
        }
    }

    private func dialectLabel(_ id: String) -> String {
        switch id {
        case "openai_responses": return "Responses"
        case "chat_completions": return "Chat Completions"
        case "anthropic": return "Anthropic Messages"
        default: return id
        }
    }

    private func vendorLabel(_ id: String) -> String {
        switch id {
        case "custom_relay": return zh ? "通用中转" : "Generic Relay"
        case "deepseek": return "DeepSeek"
        case "openrouter": return "OpenRouter"
        case "openai": return "OpenAI"
        case "gemini": return "Gemini"
        default: return id
        }
    }

    private func loadMatchingSlot(_ role: MoriIOSModelRole) {
        guard let info = store.modelSlots[role.id], info.inherited != true, info.secretName == entry.secretName else {
            return
        }
        if let p = info.protocolName, p != "mock" { dialect = p }
        if let v = info.vendor, !v.isEmpty { vendor = v }
        if let u = info.baseUrl { baseUrl = u }
        if let m = info.model { model = m }
    }

    private func fetchAvailableModels() {
        NativeKeyboard.dismiss()
        let effectiveVendor: String? = entry == .custom
            ? (dialect == "chat_completions" ? vendor : "custom_relay")
            : entry.defaultVendor
        discovery.fetch(
            store: store,
            protocolName: dialect,
            vendor: effectiveVendor,
            baseUrl: entry == .custom ? cleanURL : "",
            secretName: entry.secretName,
            apiKey: cleanKey,
            slot: targetRole.id,
            zh: zh
        ) {
            activePicker = .discoveredModels
        }
    }

    private func saveKeyOnly() {
        guard canSaveKeyOnly, !saving else { return }
        NativeKeyboard.dismiss()
        saving = true
        feedback = nil
        isError = false
        Task {
            let ok = await store.saveModelSecretOnly(key: entry.secretName, value: cleanKey)
            saving = false
            if ok {
                apiKey = ""
                feedback = zh ? "密钥已安全存入钥匙串" : "Key saved to Keychain"
                isError = false
            } else {
                feedback = store.toastMessage ?? (zh ? "保存失败" : "Failed to save")
                isError = true
            }
        }
    }

    private func applyToSlot() {
        if cleanModel.isEmpty { saveKeyOnly(); return }
        guard canApplyModel, !saving else { return }
        NativeKeyboard.dismiss()
        saving = true
        feedback = nil
        isError = false
        Task {
            let ok = await store.saveModelSlotConfig(
                slot: targetRole.id,
                protocolName: dialect,
                vendor: dialect == "chat_completions" ? vendor : nil,
                model: cleanModel,
                baseUrl: entry == .custom ? cleanURL : "",
                secretName: entry.secretName,
                apiKey: cleanKey,
                inheritCompanion: false
            )
            saving = false
            if ok {
                apiKey = ""
                dismiss()
            } else {
                feedback = store.toastMessage ?? (zh ? "保存失败，请检查配置" : "Unable to save")
                isError = true
            }
        }
    }
}
#endif

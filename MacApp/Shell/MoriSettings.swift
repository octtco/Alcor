import SwiftUI

private enum MoriModelRole: String, CaseIterable, Identifiable {
    case companion, worker, utility
    var id: String { rawValue }
    func title(_ zh: Bool) -> String {
        switch self {
        case .companion: return zh ? "主对话" : "Conversation"
        case .worker: return zh ? "后台任务" : "Background tasks"
        case .utility: return zh ? "辅助模型" : "Utility"
        }
    }
}

private enum MoriProviderEntry: String, CaseIterable, Identifiable {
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
}

struct MoriSettings: View {
    @ObservedObject var store: CompanionStore
    @State private var page = Page.models
    @State private var profile: MoriProfile?
    @State private var editingProfile = false
    @State private var profileDraft = ""
    @State private var profileOriginal = ""
    @State private var savingProfile = false
    @State private var profileError = false
    @State private var confirmDiscardProfile = false
    @State private var showingVersions = false
    @State private var profileVersions: [IdentityVersionDTO] = []
    @State private var loadingVersions = false
    @State private var rollbackTarget: IdentityVersionDTO?
    @State private var showingChanges = false
    @State private var editing: MoriModelRole?
    @State private var editingProvider: MoriProviderEntry?
    @State private var showingBark = false
    @State private var menu: UUID?
    @State private var server = ""
    @State private var token = ""
    @State private var clearToken = false
    @State private var savingDepth = false
    @State private var pending: [MoriModelRole: String] = [:]
    @AppStorage("mori.minimal") private var minimal = false
    @AppStorage("mori.multi") private var multi = true
    @AppStorage(MoriMascotStyle.storageKey) private var mascotStyleRaw = MoriMascotStyle.classicBean.rawValue
    @AppStorage("mori.appearance") private var appearance = "system"
    @AppStorage("mori.fontSize") private var fontSize: Double = 15
    @AppStorage("mori.fontFamily") private var fontFamily: String = "system"
    @AppStorage("mori.reduceMotion") private var appReduceMotion = false
    @AppStorage("mori.showTimestamps") private var showTimestamps = true
    @AppStorage("mori.followMood") private var followMood = true
    @AppStorage("mori.fixedMood") private var fixedMood = "idle"
    @AppStorage("mori.sendMode") private var sendMode = "enter"
    @AppStorage("mori.hideStarterChips") private var hideStarterChips = false
    @State private var newRuleDecision = "allow"
    @State private var newRulePattern = ""
    @State private var newRuleNote = ""
    @State private var showHardRedLines = false
    private var zh: Bool { store.language == .zh }

    private enum Page: Int, CaseIterable {
        case models, memory, appearance, general, notifications, device, privacy
        var symbol: String { ["circle.hexagongrid", "fanblades", "paintpalette", "slider.horizontal.3", "bell", "desktopcomputer", "hand.raised"][rawValue] }
        func title(_ zh: Bool) -> String {
            let titles = zh ? ["模型", "人格与记忆", "外观", "通用", "通知", "设备与连接", "隐私与权限"] : ["Models", "Profiles", "Appearance", "General", "Notifications", "Connection", "Privacy"]
            return titles[rawValue]
        }
    }

    private var hasSubpage: Bool { profile != nil || showingBark || showingChanges }
    private var subpageTitle: String {
        if showingBark { return zh ? "Bark 推送" : "Bark Push" }
        if showingChanges { return zh ? "记忆变化" : "Memory changes" }
        if let profile {
            return editingProfile ? (zh ? "编辑 · " : "Edit · ") + profile.title(zh) : profile.title(zh)
        }
        return page.title(zh)
    }

    var body: some View {
        HStack(alignment: .top, spacing: 0) {
            navigation
            MoriStyle.line.frame(width: 0.5).padding(.vertical, 24)
            VStack(alignment: .leading, spacing: 14) {
                HStack(spacing: 8) {
                    if hasSubpage {
                        MoriIconButton(symbol: "chevron.left", label: zh ? "返回" : "Back") {
                            navigateBack()
                        }
                        .keyboardShortcut(.cancelAction)
                    }
                    Text(subpageTitle).font(.system(size: 19, weight: .semibold)).tracking(-0.2)
                    Spacer()
                    if let profile, !editingProfile {
                        MoriIconButton(symbol: "clock.arrow.circlepath", label: zh ? "历史版本" : "Version history") {
                            showingVersions.toggle()
                            if showingVersions { loadVersions(for: profile) }
                        }
                        .popover(isPresented: $showingVersions, arrowEdge: .bottom) {
                            versionPopover(for: profile)
                        }
                        MoriIconButton(symbol: "square.and.pencil", label: zh ? "编辑档案" : "Edit profile") {
                            beginProfileEdit(profile)
                        }
                        .disabled(store.identityDocs.first(where: { $0.id == profile.id }) == nil)
                    }
                }.frame(height: 36)

                if let profile {
                    if editingProfile {
                        profileEditor(profile)
                    } else {
                        MoriProfilePage(store: store, profile: profile).id(profile)
                    }
                } else if showingChanges {
                    MoriMemoryChangesView(store: store)
                } else {
                    ScrollViewReader { proxy in
                        ScrollView {
                            VStack(alignment: .leading, spacing: 0) {
                                Color.clear.frame(height: 0).id("settings-top")
                                switch page {
                                case .models: models
                                case .memory: profiles
                                case .appearance: appearancePage
                                case .general: general
                                case .notifications: notifications
                                case .device: connection
                                case .privacy: privacy
                                }
                            }.frame(maxWidth: .infinity, alignment: .leading).padding(.bottom, 28)
                        }
                        .onChange(of: page) { _, _ in proxy.scrollTo("settings-top", anchor: .top) }
                        .onChange(of: showingBark) { _, _ in proxy.scrollTo("settings-top", anchor: .top) }
                    }
                }
            }.padding(.horizontal, 36).padding(.top, 22)
        }
        .frame(width: 742, height: 616)
        .background(MoriStyle.canvas).foregroundStyle(MoriStyle.ink)
        .font(.system(size: 13.5)).tint(store.accent.color).controlSize(.small).toggleStyle(.switch)
        .moriMenus(store: store, selection: $menu)
        .onAppear { server = store.serverURL }
        .onChange(of: store.serverURL) { server = store.serverURL; token = ""; editing = nil; editingProvider = nil; pending = [:] }
        .onChange(of: page) { _, next in
            if next == .models {
                Task {
                    await store.refreshExecutorSettings()
                    await store.refreshExecutorRoster()
                    await store.refreshNodes()
                }
            }
            if next == .memory { Task { await store.refreshLearningSettings(); await store.refreshCognitiveVault() } }
            if next == .device {
                Task {
                    await store.refreshManifestBackups()
                    await store.refreshNodes()
                    await store.refreshSyncStatus()
                    await store.refreshDiagnostics()
                }
            }
            if next == .privacy { Task { await store.refreshBrowserSettings() } }
        }
        .sheet(item: $editing) { role in MoriProviderEditor(store: store, role: role) }
        .sheet(item: $editingProvider) { entry in MoriProviderDetailSheet(store: store, entry: entry) }
        .alert(zh ? "放弃未保存的修改？" : "Discard your changes?", isPresented: $confirmDiscardProfile) {
            Button(zh ? "继续编辑" : "Keep editing", role: .cancel) {}
            Button(zh ? "放弃" : "Discard", role: .destructive) {
                editingProfile = false; profileDraft = ""; profileOriginal = ""; profileError = false
            }
        }
        .alert(item: $rollbackTarget) { rev in
            Alert(
                title: Text(zh ? "回滚到版本 v\(rev.version)？" : "Roll back to v\(rev.version)?"),
                message: Text(zh ? "当前内容会自动保存为历史快照。" : "The current text will be kept in version history."),
                primaryButton: .destructive(Text(zh ? "确认回滚" : "Roll back")) {
                    guard let doc = profile else { return }
                    Task {
                        if await store.rollbackIdentityDoc(docKey: doc.id, targetVersion: rev.version) {
                            showingVersions = false
                        }
                    }
                },
                secondaryButton: .cancel()
            )
        }
    }

    private func loadVersions(for doc: MoriProfile) {
        loadingVersions = true
        Task {
            defer { loadingVersions = false }
            if let detail = try? await store.api.getIdentityDocDetail(baseURL: store.serverURL, docKey: doc.id) {
                profileVersions = (detail.versions ?? []).sorted { $0.version > $1.version }
            }
        }
    }

    private func versionPopover(for doc: MoriProfile) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(zh ? "历史版本" : "Versions").font(.system(size: 12.5, weight: .medium)).foregroundStyle(MoriStyle.secondary)
            if loadingVersions {
                ProgressView().controlSize(.small).frame(maxWidth: .infinity).padding(.vertical, 16)
            } else if profileVersions.isEmpty {
                Text(zh ? "暂无历史版本" : "No previous versions").font(.system(size: 12)).foregroundStyle(MoriStyle.quiet).padding(.vertical, 8)
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(profileVersions.prefix(12)) { rev in
                            HStack(spacing: 10) {
                                VStack(alignment: .leading, spacing: 2) {
                                    HStack(spacing: 6) {
                                        Text("v\(rev.version)").font(.system(size: 12.5, weight: .medium)).monospacedDigit()
                                        if rev.status == "active" {
                                            Text(zh ? "当前" : "Active").font(.system(size: 10.5)).foregroundStyle(store.accent.textColor)
                                        }
                                    }
                                    Text(LocalTimestampFormatter.dialogueHeader(from: rev.createdAt, isZh: zh))
                                        .font(.system(size: 11)).foregroundStyle(MoriStyle.quiet)
                                }
                                Spacer()
                                if rev.status != "active" {
                                    Button(zh ? "回滚" : "Restore") { rollbackTarget = rev }
                                        .buttonStyle(.plain).font(.system(size: 12)).foregroundStyle(store.accent.textColor)
                                }
                            }
                            .padding(.vertical, 6).padding(.horizontal, 8)
                            .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        }
                    }
                }.frame(maxHeight: 220)
            }
        }
        .padding(14).frame(width: 268).background(MoriStyle.elevated)
    }

    private func navigateBack() {
        if editingProfile {
            if profileDraft != profileOriginal { confirmDiscardProfile = true }
            else { editingProfile = false }
            return
        }
        profile = nil; showingBark = false; showingChanges = false
    }

    private func beginProfileEdit(_ doc: MoriProfile) {
        guard let text = store.identityDocs.first(where: { $0.id == doc.id })?.content else { return }
        profileOriginal = text; profileDraft = text; profileError = false; editingProfile = true
    }

    private func profileEditor(_ doc: MoriProfile) -> some View {
        let changed = profileDraft != profileOriginal
        let canSave = changed && !profileDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !savingProfile && !store.isSavingIdentityDoc
        return VStack(alignment: .leading, spacing: 12) {
            TextEditor(text: $profileDraft)
                .font(.system(size: 14)).lineSpacing(5).scrollContentBackground(.hidden)
                .padding(12).background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .disabled(savingProfile)
            if profileError {
                Text(zh ? "保存失败，草稿已保留。" : "Could not save. Draft preserved.")
                    .font(.system(size: 12)).foregroundStyle(MoriStyle.danger)
            }
            HStack(spacing: 14) {
                if savingProfile { ProgressView().controlSize(.mini) }
                else if changed { Text(zh ? "未保存" : "Unsaved").font(.system(size: 12)).foregroundStyle(MoriStyle.quiet) }
                Spacer()
                Button(zh ? "取消" : "Cancel") { navigateBack() }.foregroundStyle(MoriStyle.secondary)
                Button {
                    guard canSave else { return }
                    savingProfile = true; profileError = false
                    Task {
                        await store.saveIdentityDoc(docKey: doc.id, content: profileDraft)
                        savingProfile = false
                        if store.identityDocs.first(where: { $0.id == doc.id })?.content == profileDraft {
                            editingProfile = false; profileOriginal = profileDraft
                        } else { profileError = true }
                    }
                } label: {
                    Text(zh ? "保存" : "Save").padding(.horizontal, 15).frame(height: 30)
                        .foregroundStyle(canSave ? MoriStyle.canvas : MoriStyle.quiet)
                        .background(canSave ? MoriStyle.ink : MoriStyle.bubble, in: Capsule())
                }.keyboardShortcut("s").disabled(!canSave)
            }.buttonStyle(.plain).font(.system(size: 12.5)).padding(.bottom, 16)
        }
    }

    private var navigation: some View {
        VStack(spacing: 0) {
            VStack(spacing: 4) {
                ForEach(Page.allCases, id: \.self) { item in
                    let active = item == page
                    Button {
                        if editingProfile && profileDraft != profileOriginal { confirmDiscardProfile = true; return }
                        page = item; profile = nil; editingProfile = false; showingBark = false; showingChanges = false
                    } label: {
                        HStack(spacing: 0) {
                            MoriTabStop(active: active)
                            Image(systemName: item.symbol).font(.system(size: 15, weight: .light)).frame(width: 30)
                                .foregroundStyle(active ? store.accent.textColor : MoriStyle.secondary)
                            Text(item.title(zh)).font(.system(size: 13, weight: active ? .medium : .regular)).padding(.leading, 4)
                            Spacer(minLength: 0)
                        }.padding(.leading, 5).frame(height: 36).foregroundStyle(active ? MoriStyle.ink : MoriStyle.secondary).contentShape(Rectangle())
                    }.buttonStyle(MoriRowStyle(selected: active)).accessibilityAddTraits(active ? .isSelected : [])
                        .padding(.top, item == .appearance || item == .device ? 10 : 0)
                }
            }.moriJump(accent: store.accent.color, vertical: true)
            Spacer(minLength: 12)
            HStack(spacing: 7) {
                MoriMark(accent: store.accent.color).frame(width: 15, height: 15).rotationEffect(.degrees(10))
                Text("Alcor").font(.system(size: 12.5, weight: .semibold)).foregroundStyle(MoriStyle.secondary)
                Spacer()
            }.padding(.leading, 14).padding(.bottom, 18)
        }
        .padding(.horizontal, 12).padding(.top, 22).frame(width: 174)
    }

    private func row<C: View>(_ label: String, subtitle: String? = nil, @ViewBuilder control: () -> C) -> some View {
        HStack(spacing: 14) {
            VStack(alignment: .leading, spacing: 3) {
                Text(label).fixedSize()
                if let subtitle, !subtitle.isEmpty {
                    Text(subtitle).font(.system(size: 11.5)).foregroundStyle(MoriStyle.quiet)
                }
            }
            Spacer(minLength: 0)
            control()
        }.frame(minHeight: subtitle == nil ? 48 : 54)
    }

    private func heading(_ label: String, top: CGFloat = 24) -> some View {
        Text(label).font(.system(size: 12, weight: .medium)).foregroundStyle(MoriStyle.quiet).padding(.top, top).padding(.bottom, 6)
    }

    private func choice(_ selection: String, _ options: [(String, String)], change: @escaping (String) -> Void) -> some View {
        MoriMenuButton(items: options.map { id, name in
            MoriMenuItem(title: name, checked: id == selection) { if id != selection { change(id) } }
        }, trailing: true) { _ in
            HStack(spacing: 7) {
                Text(options.first { $0.0 == selection }?.1 ?? selection)
                Image(systemName: "chevron.down").font(.system(size: 10, weight: .medium))
            }.foregroundStyle(MoriStyle.secondary).frame(height: 30).contentShape(Rectangle())
        }
    }

    // MARK: - 1. 模型 (Mac 59 + v61 Star-Orbit Jump-Down Dial)

    private var models: some View {
        let mainCap = store.reasoningCapability(forSlot: MoriModelRole.companion.id)
        let workerCap = store.reasoningCapability(forSlot: MoriModelRole.worker.id)
        let mainEffort = pending[.companion] ?? store.companionReasoningEffort
        let workerEffort = pending[.worker] ?? store.workerReasoningEffort
        let mainIndex = MoriEffortCatalog.index(for: mainEffort, in: mainCap)
        let workerIndex = MoriEffortCatalog.index(for: workerEffort, in: workerCap)
        let utilityInfo = store.modelSlots[MoriModelRole.utility.id]
        let utilityFollows = utilityInfo?.inherited != false
        let utilityName = utilityInfo?.model ?? store.primaryModelName

        return VStack(alignment: .leading, spacing: 0) {
            MoriModelsDialStage(
                store: store,
                mainCapability: mainCap,
                workerCapability: workerCap,
                mainDepth: mainIndex,
                workerDepth: workerIndex,
                disabled: savingDepth || !store.connectionState.isConnected,
                onEditRole: { editing = $0 },
                onPickDepth: { role, idx in
                    let cap = role == .worker ? workerCap : mainCap
                    guard cap.isSupported else { return }
                    setDepth(MoriEffortCatalog.key(for: idx, in: cap), for: role)
                }
            )

            MoriStyle.line.frame(height: 0.5).padding(.top, 2)

            Button { editing = .utility } label: {
                HStack(spacing: 10) {
                    Image(systemName: "sparkles").font(.system(size: 15, weight: .light)).foregroundStyle(MoriStyle.quiet).frame(width: 22)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(MoriModelRole.utility.title(zh)).font(.system(size: 13.5, weight: .medium))
                        Text(utilityFollows ? (zh ? "与主对话共用模型 · 摘要与记忆整理" : "Shared model · summaries & memory") : utilityName)
                            .font(.system(size: 12)).foregroundStyle(MoriStyle.quiet).lineLimit(1)
                    }
                    Spacer()
                    Text(utilityFollows ? (zh ? "共用" : "Shared") : utilityName)
                        .font(.system(size: 12.5)).foregroundStyle(MoriStyle.secondary).lineLimit(1)
                    Image(systemName: "chevron.right").font(.system(size: 10, weight: .medium)).foregroundStyle(MoriStyle.quiet)
                }
                .padding(.vertical, 14).contentShape(Rectangle())
            }.buttonStyle(.plain).disabled(savingDepth)

            HStack {
                Text(zh ? "服务商" : "Providers").font(.system(size: 12, weight: .medium)).foregroundStyle(MoriStyle.quiet)
                Spacer()
                Button { editingProvider = .custom } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "plus").font(.system(size: 10.5, weight: .medium))
                        Text(zh ? "添加接入" : "Add connection")
                    }
                    .font(.system(size: 12, weight: .medium)).foregroundStyle(store.accent.textColor)
                }.buttonStyle(.plain)
            }
            .padding(.top, 20).padding(.bottom, 6)

            VStack(spacing: 2) {
                ForEach(MoriProviderEntry.allCases) { entry in
                    providerRow(entry)
                }
            }

            heading(zh ? "预算与网页摘要" : "Budget & Distillation", top: 22)
            let spent = store.status?.budget?.settledUsd
            let budgetSubtitle: String? = spent.map {
                zh ? String(format: "今日已用 $%.2f", $0) : String(format: "Used $%.2f today", $0)
            }
            let budgetOptions: [(String, String)] = ["1", "2", "5", "10", "20", "50"].map { ($0, "$\($0) / " + (zh ? "天" : "day")) }
            let currentBudgetKey = String(Int(store.researchDailyBudgetUsd.rounded()))
            row(zh ? "每日研究预算上限" : "Daily research budget", subtitle: budgetSubtitle) {
                choice(budgetOptions.contains(where: { $0.0 == currentBudgetKey }) ? currentBudgetKey : String(format: "%.0f", store.researchDailyBudgetUsd), budgetOptions) { val in
                    if let num = Double(val) {
                        Task { await store.updateModelPreferences(researchDailyBudgetUsd: num) }
                    }
                }
            }.disabled(!store.connectionState.isConnected || store.isSavingModelPreferences)

            row(zh ? "网页内容由辅助模型摘要" : "Distill web pages with utility model", subtitle: zh ? "检索网页时优先使用辅助模型提炼正文，节省主对话上下文" : "Summarize fetched pages using the utility model") {
                Toggle("", isOn: Binding(
                    get: { store.webUtilityDistillationEnabled },
                    set: { next in Task { await store.updateModelPreferences(webUtilityDistillationEnabled: next) } }
                )).labelsHidden()
            }.disabled(!store.connectionState.isConnected || store.isSavingModelPreferences)

            heading(zh ? "外部编码编排层（ACP v1 统一协议）" : "External Coding Orchestrator (ACP v1)", top: 22)
            let execSettings = store.executorSettings
            let acpStatus = store.acpExecutorStatus
            let execOptions: [(String, String)] = [
                ("internal", zh ? "内置 Worker（硬美元预算）" : "Built-in Worker (hard cap)"),
                ("acp", zh ? "外部编码助手（Claude Code / Codex 等）" : "External Coding Agents (Claude Code / Codex)"),
            ]
            row(
                zh ? "编码任务路由" : "Coding task routing",
                subtitle: acpStatus?.detail ?? (zh ? "调度本机已安装的编码助手协作写代码，支持审批确认、随时插话与独立工作分支隔离" : "Orchestrate local coding agents with approvals, live steering & isolated Git worktrees")
            ) {
                choice(execSettings?.codingExecutor ?? "internal", execOptions) { val in
                    Task { await store.updateExecutorSettings(["codingExecutor": val]) }
                }
            }.disabled(!store.connectionState.isConnected || store.isSavingExecutorSettings)

            if execSettings?.codingExecutor == "acp" {
                let presetOptions: [(String, String)] = store.acpPresets.isEmpty
                    ? [
                        ("agy", "Antigravity CLI (agy acp)"),
                        ("claude_code", "Claude Code (ACP)"),
                        ("codex", "Codex CLI (ACP)"),
                        ("opencode", "OpenCode (ACP)"),
                        ("custom", zh ? "自定义 ACP CLI" : "Custom ACP CLI"),
                    ]
                    : store.acpPresets.map { ($0.id, $0.displayName) }

                row(
                    zh ? "默认 ACP 代理" : "Default ACP agent",
                    subtitle: acpStatus?.commandPreview ?? "agy acp --process-per-session"
                ) {
                    choice(execSettings?.acpAgentId ?? "agy", presetOptions) { val in
                        Task { await store.updateExecutorSettings(["acpAgentId": val]) }
                    }
                }.disabled(!store.connectionState.isConnected || store.isSavingExecutorSettings)
            }

            if let acpStatus {
                HStack(spacing: 10) {
                    Circle()
                        .fill(acpStatus.available && acpStatus.authenticated ? store.accent.color : (acpStatus.available ? Color.orange : MoriStyle.quiet))
                        .frame(width: 6, height: 6)
                    Text(
                        acpStatus.available && acpStatus.authenticated
                            ? (zh ? "ACP v1 已就绪 · \(acpStatus.version ?? acpStatus.displayName)" : "ACP v1 Ready · \(acpStatus.version ?? acpStatus.displayName)")
                            : acpStatus.available
                                ? (zh ? "已安装但未登录（请先完成 CLI 登录）" : "Installed · CLI login required")
                                : (zh ? "未检测到 \(acpStatus.displayName)" : "\(acpStatus.displayName) not installed")
                    )
                    .font(.system(size: 12)).foregroundStyle(MoriStyle.secondary)
                    Spacer()
                    if !acpStatus.available && acpStatus.agentId != "custom" {
                        Button(zh ? "复制安装命令" : "Copy install cmd") {
                            NativeClipboard.copy(acpStatus.installCommand)
                            store.showToast(zh ? "已复制安装命令" : "Copied install command")
                        }.buttonStyle(.plain).font(.system(size: 12)).foregroundStyle(store.accent.textColor)
                    }
                    Button(zh ? "重新检测" : "Re-check") {
                        Task { await store.probeAcpExecutor(agentId: execSettings?.acpAgentId) }
                    }.buttonStyle(.plain).font(.system(size: 12)).foregroundStyle(MoriStyle.secondary)
                }
                .padding(.horizontal, 12).padding(.vertical, 8)
                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .padding(.vertical, 4)
            }

            if execSettings?.codingExecutor == "acp" {
                let modeOptions: [(String, String)] = [
                    ("accept-edits", zh ? "Accept Edits（隔离目录改文件放行，命令走审批卡）" : "Accept Edits (commands ask Inbox)"),
                    ("default", zh ? "Default（读写与命令全部走 Alcor 审批卡）" : "Default (all actions ask Inbox)"),
                    ("auto", zh ? "Auto（沙箱内自动，高危动作走审批卡）" : "Auto (sandboxed)"),
                    ("plan", zh ? "Plan（只读规划）" : "Plan (read-only)"),
                ]
                row(zh ? "ACP 权限模式" : "ACP permission mode") {
                    choice(execSettings?.acpMode ?? "accept-edits", modeOptions) { val in
                        Task { await store.updateExecutorSettings(["acpMode": val]) }
                    }
                }.disabled(!store.connectionState.isConnected || store.isSavingExecutorSettings)

                let effortOptions: [(String, String)] = [
                    ("", zh ? "跟随代理默认" : "Agent default"),
                    ("low", "Low"), ("medium", "Medium"), ("high", "High"), ("xhigh", "Extra (xhigh)"), ("max", "Max"),
                ]
                row(zh ? "思考深度" : "Thinking depth") {
                    choice(execSettings?.acpEffort ?? "", effortOptions) { val in
                        Task { await store.updateExecutorSettings(["acpEffort": val]) }
                    }
                }.disabled(!store.connectionState.isConnected || store.isSavingExecutorSettings)

                row(zh ? "启用终端沙箱（--sandbox）" : "Terminal sandbox (--sandbox)", subtitle: zh ? "使用 OS 级容器隔离外部代理子进程命令" : "Run agent commands inside OS terminal sandbox") {
                    Toggle("", isOn: Binding(
                        get: { execSettings?.acpSandbox ?? true },
                        set: { next in Task { await store.updateExecutorSettings(["acpSandbox": next]) } }
                    )).labelsHidden()
                }.disabled(!store.connectionState.isConnected || store.isSavingExecutorSettings)

                row(zh ? "Git Worktree 隔离" : "Git Worktree isolation", subtitle: zh ? "在独立 worktree 中执行编码任务，不污染当前脏工作区" : "Run coding tasks in a detached Git worktree") {
                    Toggle("", isOn: Binding(
                        get: { execSettings?.acpWorktreeIsolation ?? true },
                        set: { next in Task { await store.updateExecutorSettings(["acpWorktreeIsolation": next]) } }
                    )).labelsHidden()
                }.disabled(!store.connectionState.isConnected || store.isSavingExecutorSettings)

                MoriAcpPoolSection(store: store)
                    .padding(.top, 12)
            }
        }
    }

    private func providerRow(_ entry: MoriProviderEntry) -> some View {
        let secretStatus = store.providerSecrets[entry.secretName]
        let hasKey = secretStatus?.present == true || store.modelSlots.values.contains { $0.secretName == entry.secretName && $0.secretPresent == true }
        let activeRoles: [String] = MoriModelRole.allCases.compactMap { role in
            guard let info = store.modelSlots[role.id], info.inherited != true, info.protocolName != "mock" else { return nil }
            let matches: Bool = {
                if let sec = info.secretName { return sec == entry.secretName }
                if entry == .anthropic { return info.protocolName == "anthropic" }
                if entry == .gemini { return info.vendor == "gemini" }
                if entry == .custom { return (info.baseUrl?.isEmpty == false) || ["deepseek", "openrouter", "custom_relay"].contains(info.vendor ?? "") }
                return info.protocolName == "openai_responses" || info.vendor == "openai"
            }()
            guard matches else { return nil }
            return info.model.map { "\(role.title(zh)) · \($0)" } ?? role.title(zh)
        }
        let subText = activeRoles.isEmpty ? entry.subtitle(zh) : activeRoles.joined(separator: " / ")
        let statusText: String = {
            if hasKey {
                if let masked = secretStatus?.maskedPreview, !masked.isEmpty { return masked }
                return zh ? "已配置" : "Configured"
            }
            return zh ? "未配置" : "Not set"
        }()

        return Button { editingProvider = entry } label: {
            HStack(spacing: 11) {
                Image(systemName: entry.symbol).font(.system(size: 14, weight: .light))
                    .foregroundStyle(hasKey ? store.accent.textColor : MoriStyle.quiet)
                    .frame(width: 22)
                VStack(alignment: .leading, spacing: 2) {
                    Text(entry.title(zh)).font(.system(size: 13.5, weight: .medium))
                    Text(subText).font(.system(size: 11.5)).foregroundStyle(MoriStyle.quiet).lineLimit(1).truncationMode(.middle)
                }
                Spacer(minLength: 8)
                HStack(spacing: 6) {
                    if hasKey {
                        Circle().fill(store.accent.color).frame(width: 5, height: 5)
                    }
                    Text(statusText).font(.system(size: 12, design: hasKey && secretStatus?.maskedPreview != nil ? .monospaced : .default))
                        .foregroundStyle(hasKey ? MoriStyle.secondary : MoriStyle.quiet)
                    Image(systemName: "chevron.right").font(.system(size: 10, weight: .medium)).foregroundStyle(MoriStyle.quiet)
                }
            }
            .padding(.horizontal, 8).frame(minHeight: 50).contentShape(Rectangle())
        }
        .buttonStyle(MoriRowStyle()).padding(.horizontal, -8)
    }

    // Serialize full-settings responses; keep the last tap per role visible while saving.
    private func setDepth(_ value: String, for role: MoriModelRole) {
        pending[role] = value
        guard !savingDepth else { return }
        savingDepth = true
        Task {
            defer { savingDepth = false }
            while let (next, effort) = pending.first {
                await store.setReasoningEffort(effort, forSlot: next.id)
                if pending[next] == effort { pending[next] = nil }
            }
        }
    }

    // MARK: - 2. 人格与记忆

    private var profiles: some View {
        let capOptions = (1...10).map { ("\($0)", zh ? "\($0) 次 / 天" : "\($0) / day") }
        return VStack(alignment: .leading, spacing: 2) {
            heading(zh ? "相处档案" : "Core profiles", top: 6)
            ForEach(MoriProfile.allCases) { item in
                Button { profile = item } label: {
                    row(item.title(zh)) {
                        Text(item.rawValue).font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
                        Image(systemName: "chevron.right").font(.system(size: 10, weight: .medium)).foregroundStyle(MoriStyle.quiet)
                    }.padding(.horizontal, 8).contentShape(Rectangle())
                }.buttonStyle(MoriRowStyle()).padding(.horizontal, -8)
            }
            heading(zh ? "主动关怀与记忆" : "Outreach & Memory", top: 22)
            row(
                zh ? "自动学习与 Wiki 整理" : "Auto-learning & Wiki compiler",
                subtitle: store.learningOutboxPending > 0
                    ? (zh ? "后台待整理事件：\(store.learningOutboxPending) 条（关闭期间的新对话不会加入学习队列，已确认规则继续生效）" : "\(store.learningOutboxPending) pending events; messages sent while off are never queued")
                    : (zh ? "关闭期间的新对话不会加入学习队列，重新开启后仅学习新对话；现有规则和 Wiki 不受影响" : "Messages sent while off are not queued; existing rules and Wiki remain active")
            ) {
                Toggle("", isOn: Binding(
                    get: { store.autoLearningEnabled },
                    set: { next in Task { await store.setAutoLearning(enabled: next) } }
                )).labelsHidden()
            }.disabled(!store.connectionState.isConnected || store.isSavingLearningSettings)
            row(zh ? "允许 Alcor 主动发起关怀（开发中）" : "Proactive outreach (coming soon)", subtitle: zh ? "预留偏好项：主动触达调度将在后续阶段启用" : "Reserved preference: proactive scheduling will activate in a later phase") {
                Toggle("", isOn: Binding(
                    get: { store.proactiveOutreachEnabled },
                    set: { next in Task { await store.updateModelPreferences(proactiveOutreachEnabled: next) } }
                )).labelsHidden()
            }.disabled(!store.connectionState.isConnected || store.isSavingModelPreferences)
            if store.proactiveOutreachEnabled {
                row(zh ? "每日主动触达上限" : "Daily outreach limit") {
                    choice("\(max(1, min(10, store.proactiveDailyCap)))", capOptions) { val in
                        if let cap = Int(val) { Task { await store.updateModelPreferences(proactiveDailyCap: cap) } }
                    }
                }.disabled(!store.connectionState.isConnected || store.isSavingModelPreferences)
            }
            Button { showingChanges = true } label: {
                row(zh ? "记忆变化" : "Memory changes", subtitle: zh ? "查看已纠正的记忆与档案修改记录" : "Review corrections and profile revisions") {
                    if !store.memoryCorrections.isEmpty {
                        Text("\(store.memoryCorrections.count)").font(.system(size: 12)).monospacedDigit().foregroundStyle(MoriStyle.quiet)
                    }
                    Image(systemName: "chevron.right").font(.system(size: 10, weight: .medium)).foregroundStyle(MoriStyle.quiet)
                }.padding(.horizontal, 8).contentShape(Rectangle())
            }.buttonStyle(MoriRowStyle()).padding(.horizontal, -8)

            heading(zh ? "自主进化与反思" : "Self-Evolution & Reflection", top: 22)
            MoriSelfEvolutionSection(store: store)
                .padding(.top, 2)
        }
        .onAppear {
            guard store.connectionState.isConnected else { return }
            Task {
                await store.refreshEvolutionProposals(silent: !store.evolutionProposals.isEmpty)
                if store.acpRoster == nil {
                    await store.refreshExecutorRoster()
                }
            }
        }
    }

    // MARK: - 3. 外观

    private var appearancePage: some View {
        let sizeInt = Int(fontSize.rounded())
        return VStack(alignment: .leading, spacing: 0) {
            row(zh ? "外观模式" : "Appearance") {
                choice(appearance, [("system", zh ? "跟随系统" : "System"), ("light", zh ? "浅色" : "Light"), ("dark", zh ? "深色" : "Dark")]) { appearance = $0 }
            }
            row(zh ? "主题色" : "Accent") {
                HStack(spacing: 12) {
                    Text(zh ? store.accent.displayNameZh : store.accent.displayNameEn)
                        .font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
                    HStack(spacing: 9) {
                        ForEach(ChromaticAccent.allCases) { color in
                            Button { store.accent = color } label: {
                                if color == store.accent {
                                    MoriMark(accent: color.color).frame(width: 22, height: 22)
                                } else {
                                    Circle().fill(color.color).frame(width: 17, height: 17)
                                        .frame(width: 22, height: 22)
                                }
                            }.buttonStyle(.plain).accessibilityLabel(zh ? color.displayNameZh : color.displayNameEn)
                        }
                    }
                }
            }
            row(zh ? "卡片样式" : "Cards") {
                choice(minimal ? "minimal" : "standard", [("standard", zh ? "标准" : "Standard"), ("minimal", zh ? "简约" : "Minimal")]) { minimal = $0 == "minimal" }
            }
            row(zh ? "细节用色" : "Detail palette", subtitle: zh ? "思考动效与界面细节" : "Thinking motion and orbital accents") {
                choice(multi ? "multi" : "mono", [("multi", zh ? "多色" : "Multicolor"), ("mono", zh ? "单色" : "Monochrome")]) { multi = $0 == "multi" }
            }
            let activeMascot = MoriMascotStyle.resolve(mascotStyleRaw)
            row(zh ? "吉祥物" : "Mascot", subtitle: activeMascot.subtitle(zh: zh)) {
                choice(
                    activeMascot.rawValue,
                    MoriMascotStyle.allCases.map { ($0.rawValue, $0.displayName(zh: zh)) }
                ) { mascotStyleRaw = $0 }
            }
            HStack(spacing: 10) {
                ForEach(MoriMascotStyle.allCases, id: \.rawValue) { style in
                    let selected = style == activeMascot
                    Button {
                        mascotStyleRaw = style.rawValue
                    } label: {
                        VStack(spacing: 6) {
                            MoriMark(mood: .idle, accent: store.accent.color, orbital: true, styleOverride: style)
                                .frame(width: 62, height: 46)
                            HStack(spacing: 5) {
                                MoriMark(accent: store.accent.color, styleOverride: style)
                                    .frame(width: 14, height: 14)
                                Text(style.displayName(zh: zh))
                                    .font(.system(size: 11.5, weight: selected ? .semibold : .regular))
                                    .foregroundStyle(selected ? MoriStyle.ink : MoriStyle.secondary)
                                    .lineLimit(1)
                            }
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 10)
                        .padding(.horizontal, 8)
                        .background(
                            MoriStyle.surface,
                            in: RoundedRectangle(cornerRadius: 10, style: .continuous)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .stroke(selected ? store.accent.color.opacity(0.85) : MoriStyle.line, lineWidth: selected ? 1.25 : 0.5)
                        )
                        .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.top, 4).padding(.bottom, 6)

            heading(zh ? "文字" : "Typography", top: 20)
            row(zh ? "对话字号" : "Text size") {
                HStack(spacing: 6) {
                    Button { fontSize = max(13, fontSize - 1) } label: {
                        Image(systemName: "minus").font(.system(size: 11, weight: .medium))
                            .frame(width: 26, height: 26).contentShape(Rectangle())
                    }.buttonStyle(MoriRowStyle()).disabled(sizeInt <= 13).accessibilityLabel(zh ? "缩小字号" : "Smaller")
                    Text("\(sizeInt) pt").font(.system(size: 12.5)).monospacedDigit().foregroundStyle(MoriStyle.secondary).frame(minWidth: 40)
                    Button { fontSize = min(18, fontSize + 1) } label: {
                        Image(systemName: "plus").font(.system(size: 11, weight: .medium))
                            .frame(width: 26, height: 26).contentShape(Rectangle())
                    }.buttonStyle(MoriRowStyle()).disabled(sizeInt >= 18).accessibilityLabel(zh ? "放大字号" : "Larger")
                }
            }
            row(zh ? "阅读字体" : "Reading font") {
                choice(fontFamily, [("system", zh ? "系统默认" : "System"), ("pingfang", zh ? "苹方" : "PingFang SC")]) { fontFamily = $0 }
            }
            Text(zh ? "傍晚六点，面包店把灯打开了。" : "At six in the evening, the bakery turned on its lights.")
                .font(MoriStyle.readingFont(size: CGFloat(sizeInt), family: fontFamily))
                .foregroundStyle(MoriStyle.secondary)
                .padding(.horizontal, 14).padding(.vertical, 10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .padding(.top, 4).padding(.bottom, 6)

            heading(zh ? "交互" : "Motion", top: 18)
            row(zh ? "减弱动态效果" : "Reduce motion", subtitle: zh ? "停止呼吸漂浮、跳跃与粒子动效" : "Turn off orbital float, jumps, and particles") {
                Toggle("", isOn: $appReduceMotion).labelsHidden()
            }

            HStack {
                Spacer()
                Button(zh ? "恢复默认外观" : "Reset appearance") {
                    appearance = "system"; store.accent = .iris
                    minimal = false; multi = true; mascotStyleRaw = MoriMascotStyle.classicBean.rawValue
                    fontSize = 15; fontFamily = "system"; appReduceMotion = false
                }
                .buttonStyle(.plain).font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
            }.padding(.top, 18)
        }
    }

    // MARK: - 4. 通用

    private var general: some View {
        VStack(alignment: .leading, spacing: 0) {
            heading(zh ? "对话与状态" : "Conversation & Status", top: 6)
            row(zh ? "界面语言" : "Language") {
                choice(store.language.rawValue, [("zh", "中文"), ("en", "English")]) { if let lang = AppLanguage(rawValue: $0) { store.language = lang } }
            }
            row(zh ? "显示对话时间" : "Show message timestamps") {
                Toggle("", isOn: $showTimestamps).labelsHidden()
            }
            row(zh ? "让 Alcor 跟随任务切换状态" : "Follow task status with Alcor") {
                Toggle("", isOn: $followMood).labelsHidden()
            }
            if !followMood {
                row(zh ? "固定状态" : "Resting mood") {
                    choice(fixedMood, [
                        ("idle", zh ? "等你开口" : "Listening"),
                        ("happy", zh ? "开心" : "Happy"),
                        ("thinking", zh ? "思考中" : "Thinking"),
                        ("resting", zh ? "小憩中" : "Resting")
                    ]) { fixedMood = $0 }
                }
            }

            heading(zh ? "输入与交互" : "Input & interaction", top: 20)
            row(zh ? "发送快捷键" : "Send shortcut", subtitle: zh ? "使用 ⌘V 可直接粘贴截图与文件；回复中按 ⌥↩ 排队接力" : "⌘V pastes screenshots & files; ⌥↩ queues follow-ups while replying") {
                choice(sendMode, [
                    ("enter", zh ? "Enter 发送（⇧↩ 换行）" : "Enter sends (⇧↩ newline)"),
                    ("cmdEnter", zh ? "⌘↩ 发送（Enter 换行）" : "⌘↩ sends (Enter newline)")
                ]) { sendMode = $0 }
            }
            row(zh ? "空对话快捷建议" : "Empty chat quick starters", subtitle: zh ? "新对话空白页显示常用场景入口" : "Show everyday quick-action chips on an empty chat") {
                Toggle("", isOn: Binding(get: { !hideStarterChips }, set: { hideStarterChips = !$0 }))
                    .labelsHidden()
            }

            heading(zh ? "后台运行" : "Background execution", top: 20)
            row(zh ? "暂停所有后台任务" : "Pause all background work", subtitle: zh ? "暂停正在运行的任务，并阻止新任务启动" : "Pauses running tasks and prevents new ones") {
                Toggle("", isOn: Binding(get: { store.backgroundPaused }, set: { _ in Task { await store.toggleBackgroundPause() } }))
                    .labelsHidden().disabled(store.isUpdatingSystemState)
            }
            if store.restorePaused {
                HStack(spacing: 10) {
                    Text(store.restorePausedReason ?? (zh ? "数据恢复后，后台任务已暂停。" : "Background work paused after restore."))
                        .font(.system(size: 12)).foregroundStyle(MoriStyle.secondary)
                    Spacer()
                    Button(zh ? "解除暂停" : "Resume") { Task { await store.clearRestorePause() } }
                        .buttonStyle(.plain).font(.system(size: 12, weight: .medium)).foregroundStyle(store.accent.textColor)
                        .disabled(store.isUpdatingSystemState)
                }
                .padding(12).background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .padding(.top, 4)
            }

            heading(zh ? "键盘快捷键" : "Keyboard shortcuts", top: 22)
            VStack(spacing: 0) {
                shortcutRow(zh ? "聚焦输入框" : "Focus composer", "⌘ L")
                shortcutRow(zh ? "停止生成 / 关闭面板" : "Stop generation / Close panel", "⌘ . / Esc")
                shortcutRow(zh ? "切换 主对话 / 工作区 / 文件 / 记忆" : "Switch Chat / Workspace / Files / Memory", "⌘ 1–4")
                shortcutRow(zh ? "搜索对话" : "Search chats", "⌘ K")
                shortcutRow(zh ? "旁聊历史" : "Side chats", "⌘ B")
                shortcutRow(zh ? "新提醒" : "New reminder", "⇧ ⌘ R")
                shortcutRow(zh ? "重新连接服务" : "Reconnect server", "⌘ R")
                shortcutRow(zh ? "设置" : "Settings", "⌘ ,")
            }
        }
    }

    private func shortcutRow(_ label: String, _ keys: String) -> some View {
        HStack {
            Text(label).foregroundStyle(MoriStyle.secondary)
            Spacer()
            Text(keys).font(.system(size: 11.5, weight: .medium, design: .monospaced)).foregroundStyle(MoriStyle.quiet)
                .padding(.horizontal, 8).padding(.vertical, 3)
                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
        }.frame(height: 35)
    }

    // MARK: - 5. 通知

    @ViewBuilder private var notifications: some View {
        if showingBark, let settings = store.barkSettings {
            MoriBarkSubpage(store: store, draft: settings).id(store.serverURL)
        } else {
            VStack(alignment: .leading, spacing: 0) {
                heading(zh ? "桌面通知" : "Desktop notifications", top: 6)
                row(zh ? "启用 macOS 桌面通知" : "Enable macOS notifications", subtitle: zh ? "应用在后台时发送系统提醒" : "Show alerts when Alcor is in the background") {
                    Toggle("", isOn: $store.macNotificationsEnabled).labelsHidden()
                }
                if store.macNotificationsEnabled {
                    row(zh ? "待审批与确认" : "Approvals & reviews") {
                        Toggle("", isOn: $store.macNotifyApprovals).labelsHidden()
                    }
                    row(zh ? "任务完成与澄清" : "Task updates & clarifications") {
                        Toggle("", isOn: $store.macNotifyWorkEvents).labelsHidden()
                    }
                    row(zh ? "通知中显示内容摘要" : "Show preview in notifications", subtitle: zh ? "关闭后仅显示通知类型，隐私事务始终脱敏" : "Hide message bodies when off; private items are always masked") {
                        Toggle("", isOn: $store.macNotifyShowPreview).labelsHidden()
                    }
                    let hysteresisChoices = [
                        ("0", zh ? "立即" : "Immediate"),
                        ("3", zh ? "3 秒" : "3s"),
                        ("6", zh ? "6 秒（推荐）" : "6s (Recommended)"),
                        ("10", zh ? "10 秒" : "10s"),
                    ]
                    row(zh ? "焦点通知迟滞" : "Focus notification delay", subtitle: zh ? "窗口失焦且超过此时长仍未处理时才弹出桌面提醒，避免盯屏骚扰" : "Wait while unfocused before alerting so active work is never interrupted") {
                        choice("\(Int(store.macNotificationHysteresisSeconds.rounded()))", hysteresisChoices) { val in
                            if let sec = Double(val) { store.macNotificationHysteresisSeconds = sec }
                        }
                    }
                    row(zh ? "安静时段" : "Quiet hours", subtitle: zh ? "定时静音桌面推送（到点提醒不受影响）" : "Mute desktop notifications during scheduled hours") {
                        Toggle("", isOn: $store.macQuietHoursEnabled).labelsHidden()
                    }
                    if store.macQuietHoursEnabled {
                        HStack(spacing: 12) {
                            quietField(zh ? "开始" : "From", $store.macQuietHoursStart)
                            quietField(zh ? "结束" : "Until", $store.macQuietHoursEnd)
                        }.padding(.top, 4).padding(.bottom, 6)
                    }
                }

                heading(zh ? "移动端推送" : "Mobile push", top: 22)
                Button { showingBark = true } label: {
                    row(zh ? "Bark 推送" : "Bark push", subtitle: zh ? "通过自建或官方服务器推送到手机（支持独立安静时段）" : "Push alerts to iOS via Bark server") {
                        if let settings = store.barkSettings {
                            Text(settings.enabled ? (zh ? "已启用" : "On") : (zh ? "未启用" : "Off")).font(.system(size: 12.5)).foregroundStyle(settings.enabled ? store.accent.textColor : MoriStyle.quiet)
                            Image(systemName: "chevron.right").font(.system(size: 10, weight: .medium)).foregroundStyle(MoriStyle.quiet)
                        } else { Text(zh ? "服务未连接" : "Unavailable").font(.system(size: 12.5)).foregroundStyle(MoriStyle.quiet) }
                    }.padding(.horizontal, 8).contentShape(Rectangle())
                }.buttonStyle(MoriRowStyle()).padding(.horizontal, -8).disabled(store.barkSettings == nil)
            }
        }
    }

    private func quietField(_ label: String, _ text: Binding<String>) -> some View {
        HStack(spacing: 8) {
            Text(label).font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
            TextField("22:30", text: text)
                .textFieldStyle(.plain).font(.system(size: 12.5, design: .monospaced)).autocorrectionDisabled()
        }
        .padding(.horizontal, 12).frame(height: 34)
        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    // MARK: - 6. 设备与连接

    private var connection: some View {
        let canConnect = !server.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && store.connectionState != .connecting
        return VStack(alignment: .leading, spacing: 10) {
            MoriTraceDegradedNotice(store: store)
            row(zh ? "当前设备" : "This device") { Text(Host.current().localizedName ?? "Mac").foregroundStyle(MoriStyle.secondary) }
            row(zh ? "连接状态" : "Status") {
                HStack(spacing: 6) {
                    Circle().fill(store.connectionState.isConnected ? store.accent.color : MoriStyle.quiet).frame(width: 6, height: 6)
                    Text(store.connectionState.isConnected ? (store.isLocalBackend ? (zh ? "本地运行" : "Local") : (zh ? "已连接" : "Connected")) : store.connectionState == .connecting ? (zh ? "连接中" : "Connecting") : (zh ? "离线" : "Offline"))
                        .foregroundStyle(MoriStyle.secondary)
                }
            }
            if let sync = store.syncStatus {
                row(zh ? "本机同步标识" : "Device sync ID", subtitle: zh ? "用于多设备离线同步与变更对齐" : "Identity for multi-device offline sync") {
                    Text(sync.device.deviceId).font(.system(size: 11.5, design: .monospaced)).foregroundStyle(MoriStyle.secondary).textSelection(.enabled)
                }
                row(zh ? "在线设备与同步进度" : "Connected devices & sync") {
                    Text(zh ? "\(sync.connectedDevices.count) 台在线 · 序号 #\(sync.latestEventSeq)" : "\(sync.connectedDevices.count) online · #\(sync.latestEventSeq)")
                        .font(.system(size: 12)).foregroundStyle(MoriStyle.secondary)
                }
            }
            heading(zh ? "服务地址" : "Server URL", top: 14)
            TextField("http://127.0.0.1:3789", text: $server)
                .textFieldStyle(.plain).autocorrectionDisabled()
                .padding(.horizontal, 12).frame(height: 36)
                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            heading(zh ? "服务访问密钥" : "Server token", top: 12)
            HStack(spacing: 8) {
                SecureField(store.apiToken.isEmpty ? (zh ? "本机可留空" : "Optional locally") : "••••••••", text: $token)
                    .textFieldStyle(.plain)
                if !store.apiToken.isEmpty {
                    Button(zh ? "清除" : "Clear") { clearToken = true }
                        .buttonStyle(.plain).font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
                }
            }
            .padding(.horizontal, 12).frame(height: 36)
            .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))

            HStack {
                Spacer()
                Button {
                    let url = server.trimmingCharacters(in: .whitespacesAndNewlines)
                    let newToken = token.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !newToken.isEmpty { store.apiToken = newToken }
                    token = ""; store.serverURL = url
                    Task { await store.bootstrapAndConnect() }
                } label: {
                    Text(zh ? "保存并连接" : "Save and connect")
                        .font(.system(size: 12.5, weight: .medium))
                        .padding(.horizontal, 15).frame(height: 31)
                        .foregroundStyle(canConnect ? MoriStyle.canvas : MoriStyle.quiet)
                        .background(canConnect ? MoriStyle.ink : MoriStyle.bubble, in: Capsule())
                }
                .buttonStyle(.plain).disabled(!canConnect)
            }.padding(.top, 8)

            heading(zh ? "运行诊断与缓存" : "Diagnostics & Traces", top: 20)
            diagnosticsSection

            heading(zh ? "协作设备" : "Connected Devices", top: 20)
            MoriDeviceNodesSection(store: store)

            heading(zh ? "数据备份与恢复" : "Backups & Restore", top: 20)
            MoriManifestBackupsSection(store: store)
        }
        .onAppear {
            if store.connectionState.isConnected {
                Task {
                    await store.refreshNodes()
                    await store.refreshManifestBackups()
                    await store.refreshDiagnostics()
                }
            }
        }
        .alert(zh ? "清除本机保存的访问密钥？" : "Clear the saved access token?", isPresented: $clearToken) {
            Button(zh ? "取消" : "Cancel", role: .cancel) {}
            Button(zh ? "清除" : "Clear", role: .destructive) {
                token = ""; store.apiToken = ""; Task { await store.bootstrapAndConnect() }
            }
        }
    }

    private var diagnosticsSection: some View {
        let budget = store.latestBudget ?? store.status?.budget
        let health = store.traceSettings?.health ?? store.traceHealth
        let cacheRateText: String = {
            guard let rate = budget?.promptCacheHitRate else { return "—" }
            let pct = rate <= 1.0 ? rate * 100.0 : rate
            return String(format: "%.1f%%", pct)
        }()
        let spendText: String = {
            guard let settled = budget?.settledUsd else { return "—" }
            if let limit = budget?.dailyLimitUsd, limit > 0 {
                return String(format: "$%.3f / $%.2f", settled, limit)
            }
            return String(format: "$%.3f", settled)
        }()
        let wireMode = store.traceSettings?.debugWireCapture ?? health?.debugWireCapture ?? "off"

        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                diagnosticMetricCard(
                    title: zh ? "提示词缓存命中率" : "Prompt cache hit",
                    value: cacheRateText
                )
                diagnosticMetricCard(
                    title: zh ? "今日模型用量" : "Today's spend",
                    value: spendText
                )
                diagnosticMetricCard(
                    title: zh ? "追踪写入队列" : "Trace queue",
                    value: health.map { "\($0.queuedOps ?? 0) / \($0.droppedOps ?? 0) " + (zh ? "丢弃" : "drop") } ?? "—"
                )
            }

            row(zh ? "抓包排障记录" : "Debug wire capture", subtitle: zh ? "排查异常时可临时开启，记录完整脱敏请求" : "Temporarily record redacted payloads when troubleshooting") {
                HStack(spacing: 8) {
                    choice(wireMode, [
                        ("off", zh ? "关闭" : "Off"),
                        ("errors_only", zh ? "仅记录报错" : "Errors only"),
                        ("24h", zh ? "开启 24 小时" : "24 hours")
                    ]) { mode in
                        Task { await store.updateDebugWireCapture(mode) }
                    }
                    MoriIconButton(symbol: "arrow.clockwise", label: zh ? "刷新诊断" : "Refresh diagnostics") {
                        Task { await store.refreshDiagnostics() }
                    }
                }
            }

            HStack(spacing: 10) {
                if let spools = health?.spoolFiles, spools > 0 {
                    Text(zh ? "离线缓冲文件：\(spools) 个" : "Spool files: \(spools)")
                        .font(.system(size: 11.5)).foregroundStyle(MoriStyle.quiet)
                }
                Spacer(minLength: 0)
                Button {
                    Task { await store.runTraceGc() }
                } label: {
                    HStack(spacing: 5) {
                        if store.isRunningTraceGc { ProgressView().controlSize(.mini) }
                        Text(zh ? "清理过期追踪缓存" : "Clean old trace data")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(store.accent.textColor)
                    }
                }
                .buttonStyle(.plain)
                .disabled(store.isRunningTraceGc || !store.connectionState.isConnected)
            }
            .padding(.top, 2)

            if !store.recentTraceErrors.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text(zh ? "最近异常记录（\(store.recentTraceErrors.count)）" : "Recent errors (\(store.recentTraceErrors.count))")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(MoriStyle.quiet)
                        .padding(.top, 4)
                    ForEach(store.recentTraceErrors.prefix(5)) { errSpan in
                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 6) {
                                Circle().fill(MoriStyle.danger).frame(width: 5.5, height: 5.5)
                                Text(ToolDisplayHelper.friendlyTitle(for: errSpan.name.replacingOccurrences(of: "tool:", with: "")))
                                    .font(.system(size: 12, weight: .medium))
                                    .foregroundStyle(MoriStyle.ink)
                                    .lineLimit(1)
                                if let code = errSpan.errorCode, !code.isEmpty {
                                    Text(code)
                                        .font(.system(size: 10, design: .monospaced))
                                        .foregroundStyle(MoriStyle.danger)
                                        .padding(.horizontal, 5).padding(.vertical, 1)
                                        .background(MoriStyle.danger.opacity(0.12), in: Capsule())
                                }
                                Spacer(minLength: 4)
                                Text(LocalTimestampFormatter.dialogueHeader(from: errSpan.startedAt, isZh: zh))
                                    .font(.system(size: 10.5))
                                    .foregroundStyle(MoriStyle.quiet)
                            }
                            if let msg = errSpan.summary?["error"]?.stringValue ?? errSpan.summary?["message"]?.stringValue, !msg.isEmpty {
                                Text(msg)
                                    .font(.system(size: 11))
                                    .foregroundStyle(MoriStyle.secondary)
                                    .lineLimit(2)
                                    .textSelection(.enabled)
                            }
                        }
                        .padding(.horizontal, 10).padding(.vertical, 7)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                    }
                }
            }
        }
    }

    private func diagnosticMetricCard(title: String, value: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.system(size: 11)).foregroundStyle(MoriStyle.quiet).lineLimit(1)
            Text(value).font(.system(size: 13.5, weight: .semibold, design: .monospaced)).foregroundStyle(MoriStyle.ink).lineLimit(1)
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    // MARK: - 7. 隐私与权限

    private var privacy: some View {
        let managedOrder = [
            "workspace_read", "workspace_write",
            "calendar_list_events", "reminder_agent_inbox", "calendar_create_event",
            "web_search", "web_fetch",
            "memory_write"
        ]
        let orderedManaged = managedOrder.compactMap { name in store.allToolPolicies.first(where: { $0.name == name }) }
        let excludedNames = Set(managedOrder + ["browser_read", "browser_act"])
        let remainingTools = store.allToolPolicies.filter { !excludedNames.contains($0.name) }
        let extraTools = orderedManaged + remainingTools
        let currentProfile = store.permissionPolicy?.profile ?? "balanced"
        let rules = store.permissionPolicy?.rules ?? []
        let redLines = store.permissionPolicy?.hardRedLines ?? []

        return VStack(alignment: .leading, spacing: 2) {
            heading(zh ? "授权默契模式" : "Permission Trust Mode", top: 6)
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    ForEach([
                        ("strict", zh ? "谨慎" : "Strict", zh ? "多数写操作都会先问你" : "Asks before most writes"),
                        ("balanced", zh ? "平衡（推荐）" : "Balanced", zh ? "日常可逆操作顺滑执行，高风险必问" : "Smooth local work, asks on risk"),
                        ("autonomous", zh ? "自主" : "Autonomous", zh ? "除安全红线外尽量自动放行" : "Auto-allows except red lines")
                    ], id: \.0) { item in
                        let selected = currentProfile == item.0
                        Button {
                            Task { await store.updatePermissionProfile(item.0) }
                        } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                HStack(spacing: 5) {
                                    Circle()
                                        .fill(selected ? store.accent.color : MoriStyle.quiet.opacity(0.4))
                                        .frame(width: 6, height: 6)
                                    Text(item.1)
                                        .font(.system(size: 12.5, weight: selected ? .semibold : .medium))
                                        .foregroundStyle(selected ? MoriStyle.ink : MoriStyle.secondary)
                                }
                                Text(item.2)
                                    .font(.system(size: 11))
                                    .foregroundStyle(MoriStyle.quiet)
                                    .lineLimit(2)
                                    .multilineTextAlignment(.leading)
                            }
                            .padding(.horizontal, 11).padding(.vertical, 9)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(selected ? MoriStyle.elevated : MoriStyle.surface, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 11, style: .continuous)
                                    .strokeBorder(selected ? store.accent.color.opacity(0.75) : MoriStyle.line, lineWidth: selected ? 1.2 : 0.6)
                            )
                            .contentShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
                        }
                        .buttonStyle(.plain)
                        .disabled(store.isUpdatingPermissionProfile || !store.connectionState.isConnected)
                    }
                }
                if store.isUpdatingPermissionProfile {
                    HStack(spacing: 6) {
                        ProgressView().controlSize(.mini)
                        Text(zh ? "正在保存授权模式…" : "Saving trust mode…").font(.system(size: 11.5)).foregroundStyle(MoriStyle.quiet)
                    }
                }
            }
            .padding(.bottom, 10)

            heading(zh ? "已记住的权限规则（\(rules.count)）" : "Remembered Rules (\(rules.count))", top: 14)
            if rules.isEmpty {
                Text(zh ? "暂无永久规则。在审批卡片勾选「永久记住同类」或下方手动添加后，会出现在这里并可随时撤销。" : "No persistent rules yet. Check “Always remember similar” on any approval card or add one below.")
                    .font(.system(size: 12)).foregroundStyle(MoriStyle.quiet).padding(.vertical, 6)
            } else {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(rules) { rule in
                        let busy = store.busyPermissionRuleIds.contains(rule.id)
                        HStack(spacing: 8) {
                            Text(ruleDecisionLabel(rule.decision))
                                .font(.system(size: 10.5, weight: .semibold))
                                .foregroundStyle(rule.decision == "deny" ? MoriStyle.danger : (rule.decision == "allow" ? store.accent.textColor : Color.orange))
                                .padding(.horizontal, 7).padding(.vertical, 2)
                                .background(MoriStyle.canvas, in: Capsule())
                            VStack(alignment: .leading, spacing: 2) {
                                Text(rule.pattern)
                                    .font(.system(size: 12, design: .monospaced))
                                    .foregroundStyle(MoriStyle.ink)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                                if let note = rule.note, !note.isEmpty {
                                    Text(note).font(.system(size: 11)).foregroundStyle(MoriStyle.quiet).lineLimit(1)
                                }
                            }
                            Spacer(minLength: 6)
                            if busy {
                                ProgressView().controlSize(.mini)
                            } else {
                                Button(zh ? "撤销" : "Revoke") {
                                    Task { await store.deletePermissionRule(id: rule.id) }
                                }
                                .buttonStyle(.plain)
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(MoriStyle.danger)
                            }
                        }
                        .padding(.horizontal, 11).padding(.vertical, 8)
                        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                }
                .padding(.bottom, 6)
            }

            HStack(spacing: 8) {
                choice(newRuleDecision, [
                    ("allow", zh ? "允许" : "Allow"),
                    ("ask", zh ? "每次问" : "Ask"),
                    ("deny", zh ? "拒绝" : "Deny")
                ]) { newRuleDecision = $0 }
                TextField(zh ? "匹配模式，如 acp:execute:git:status" : "Pattern, e.g. acp:execute:git:status", text: $newRulePattern)
                    .textFieldStyle(.plain)
                    .font(.system(size: 12, design: .monospaced))
                    .padding(.horizontal, 10).frame(height: 30)
                    .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                Button(zh ? "添加" : "Add") {
                    let pat = newRulePattern
                    let dec = newRuleDecision
                    let note = newRuleNote
                    Task {
                        if await store.addPermissionRule(decision: dec, pattern: pat, note: note.isEmpty ? nil : note) {
                            newRulePattern = ""
                            newRuleNote = ""
                        }
                    }
                }
                .buttonStyle(.plain)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(newRulePattern.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? MoriStyle.quiet : store.accent.textColor)
                .disabled(newRulePattern.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !store.connectionState.isConnected)
            }
            .padding(.top, 4)

            if !redLines.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Button {
                        withAnimation(.easeOut(duration: 0.16)) { showHardRedLines.toggle() }
                    } label: {
                        HStack(spacing: 5) {
                            Image(systemName: "shield.lefthalf.filled")
                                .font(.system(size: 11.5))
                                .foregroundStyle(store.accent.textColor)
                            Text(zh ? "查看始终受保护的安全红线（\(redLines.count) 条）" : "Always-protected safety red lines (\(redLines.count))")
                                .font(.system(size: 12, weight: .medium))
                                .foregroundStyle(MoriStyle.secondary)
                            Image(systemName: showHardRedLines ? "chevron.down" : "chevron.right")
                                .font(.system(size: 9.5, weight: .semibold))
                                .foregroundStyle(MoriStyle.quiet)
                        }
                    }
                    .buttonStyle(.plain)
                    if showHardRedLines {
                        VStack(alignment: .leading, spacing: 5) {
                            ForEach(redLines, id: \.self) { line in
                                HStack(alignment: .top, spacing: 6) {
                                    Text("·").foregroundStyle(MoriStyle.quiet)
                                    Text(line).font(.system(size: 11.5)).foregroundStyle(MoriStyle.secondary).fixedSize(horizontal: false, vertical: true)
                                }
                            }
                        }
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                    }
                }
                .padding(.top, 10)
            }

            heading(zh ? "浏览器控制" : "Browser control", top: 20)
            row(zh ? "浏览器状态" : "Adapter") {
                HStack(spacing: 6) {
                    Circle().fill(store.browserStatus?.available == true ? store.accent.color : MoriStyle.quiet).frame(width: 6, height: 6)
                    Text(store.browserStatus?.available == true ? (store.browserStatus?.adapter == "ego_lite" ? "Ego Lite" : store.browserStatus?.adapter ?? "—") : (zh ? "不可用" : "Unavailable")).foregroundStyle(MoriStyle.secondary)
                    MoriIconButton(symbol: "arrow.clockwise", label: zh ? "刷新" : "Refresh") { Task { await store.refreshBrowserSettings() } }
                }
            }
            policy(zh ? "读取网页" : "Read pages", store.browserReadPolicy)
            policy(zh ? "网页交互" : "Interact", store.browserActPolicy)

            if !extraTools.isEmpty {
                heading(zh ? "工具与本机权限" : "Tools & Local Permissions", top: 22)
                ForEach(extraTools) { tool in
                    policy(toolLabel(tool.name), tool, allowScoped: tool.defaultPermission == "scoped")
                }
            }

            Text(zh ? "登录、验证码、二次验证和支付始终由你在浏览器中亲自完成，Alcor 不会代填凭据。核心人格文件修改始终需要你手动确认。" : "You always handle sign-in, verification, and payments directly in the browser. Core identity edits always require your confirmation.")
                .font(.system(size: 12)).lineSpacing(4).foregroundStyle(MoriStyle.quiet).padding(.top, 16)
        }
        .onAppear { if store.connectionState.isConnected { Task { await store.refreshBrowserSettings() } } }
    }

    private func ruleDecisionLabel(_ decision: String) -> String {
        switch decision {
        case "allow": return zh ? "自动允许" : "Allow"
        case "deny": return zh ? "始终拒绝" : "Deny"
        default: return zh ? "每次询问" : "Ask"
        }
    }

    private func toolLabel(_ name: String) -> String {
        switch name {
        case "workspace_read": return zh ? "读取工作区文件" : "Read workspace files"
        case "workspace_write": return zh ? "写入与修改工作区文件" : "Write workspace files"
        case "calendar_list_events": return zh ? "查看本机日历" : "Read calendar"
        case "reminder_agent_inbox": return zh ? "管理专属提醒列表" : "Manage reminders inbox"
        case "calendar_create_event": return zh ? "创建本机日历日程" : "Create calendar events"
        case "web_search": return zh ? "联网搜索" : "Web search"
        case "web_fetch": return zh ? "抓取网页正文" : "Fetch web pages"
        case "memory_write": return zh ? "写入长期记忆" : "Write long-term memory"
        default: return ToolDisplayHelper.friendlyTitle(for: name)
        }
    }

    private func policy(_ title: String, _ item: ToolDescriptorSummaryDTO?, allowScoped: Bool = false) -> some View {
        let isBusy = item.map { store.busyToolPolicyNames.contains($0.name) } ?? false
        return row(title) {
            if let item {
                var options: [(String, String)] = [
                    ("auto_allow", zh ? "自动允许" : "Automatic"),
                    ("single_approval", zh ? "每次询问" : "Ask every time"),
                    ("deny", zh ? "禁用" : "Off")
                ]
                if allowScoped {
                    options.insert(("scoped", zh ? "范围授权" : "Scoped"), at: 1)
                }
                let current = item.enabled ? item.effectiveMode : "deny"
                return AnyView(
                    HStack(spacing: 6) {
                        if isBusy { ProgressView().controlSize(.mini) }
                        choice(current, options) { mode in
                            Task { await store.updateToolPolicy(toolName: item.name, mode: mode) }
                        }
                        .disabled(isBusy)
                    }
                )
            } else {
                return AnyView(Text(zh ? "不可用" : "Unavailable").foregroundStyle(MoriStyle.quiet))
            }
        }
    }
}

// MARK: - v61 Star-Orbit Jump-Down Dial (设置 → 模型)

private struct MoriModelsDialStage: View {
    @ObservedObject var store: CompanionStore
    let mainCapability: MoriReasoningCapability
    let workerCapability: MoriReasoningCapability
    let mainDepth: Int
    let workerDepth: Int
    let disabled: Bool
    let onEditRole: (MoriModelRole) -> Void
    let onPickDepth: (MoriModelRole, Int) -> Void

    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @Environment(\.colorScheme) private var colorScheme
    @AppStorage("mori.reduceMotion") private var appReduce = false
    @AppStorage("mori.multi") private var multi = true
    @AppStorage("mori.minimal") private var simple = false
    @AppStorage(MoriMascotStyle.storageKey) private var mascotStyleRaw = MoriMascotStyle.classicBean.rawValue
    @Environment(\.scenePhase) private var scenePhase

    @State private var open = false
    @State private var role: Int = 0 // 0 = companion, 1 = worker
    @State private var phase: Double = 0
    @State private var poseX: Double
    @State private var poseY: Double = 0
    @State private var poseS: Double = 0
    @State private var poseR: Double = 0
    @State private var bars: [Double]
    @State private var tones: [Double]
    @State private var hoverX: Double = 0
    @State private var hoverY: Double = 0
    @State private var animTask: Task<Void, Never>?
    @State private var closeTask: Task<Void, Never>?
    @State private var dragging = false
    @State private var dragStartX: Double?
    @State private var wheelAt: Double = 0
    @FocusState private var rulerFocused: Bool

    init(
        store: CompanionStore,
        mainCapability: MoriReasoningCapability,
        workerCapability: MoriReasoningCapability,
        mainDepth: Int,
        workerDepth: Int,
        disabled: Bool,
        onEditRole: @escaping (MoriModelRole) -> Void,
        onPickDepth: @escaping (MoriModelRole, Int) -> Void
    ) {
        self.store = store
        self.mainCapability = mainCapability
        self.workerCapability = workerCapability
        self.mainDepth = mainDepth
        self.workerDepth = workerDepth
        self.disabled = disabled
        self.onEditRole = onEditRole
        self.onPickDepth = onPickDepth
        let stops = max(1, mainCapability.supported.count)
        let initialX = Self.clamp(Double(mainDepth), 0, Double(max(0, stops - 1)))
        self._poseX = State(initialValue: initialX)
        self._bars = State(initialValue: Self.samples(initialX, stops: stops))
        self._tones = State(initialValue: Self.toneSamples(initialX, stops: stops))
    }

    private static let count = 48
    private var still: Bool { sysReduce || appReduce }
    private var isDark: Bool { colorScheme == .dark }
    private var zh: Bool { store.language == .zh }

    private var mainInfo: ModelSlotInfoDTO? { store.modelSlots[MoriModelRole.companion.id] }
    private var workerInfo: ModelSlotInfoDTO? { store.modelSlots[MoriModelRole.worker.id] }
    private var mainModelName: String { mainInfo?.model ?? store.primaryModelName }
    private var mainCanDepth: Bool { mainCapability.isSupported }
    private var workerCanDepth: Bool { workerCapability.isSupported }
    private var mainLabels: [String] { MoriEffortCatalog.labels(for: mainCapability, zh: zh, compact: mainCapability.supported.count >= 5) }
    private var workerLabels: [String] { MoriEffortCatalog.labels(for: workerCapability, zh: zh, compact: workerCapability.supported.count >= 5) }
    private var activeCapability: MoriReasoningCapability { role == 1 ? workerCapability : mainCapability }
    private var activeLabels: [String] { role == 1 ? workerLabels : mainLabels }
    private var activeStopCount: Int { max(1, activeLabels.count) }
    private var workerFollows: Bool { workerInfo?.inherited != false }
    private var workerSubtitle: String {
        workerFollows ? (zh ? "共用主模型" : "Shared model") : (workerInfo?.model ?? store.primaryModelName)
    }
    private var mainOriginText: String {
        guard let info = mainInfo else { return zh ? "未连接服务" : "Not connected" }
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
        let mode = (info.baseUrl?.isEmpty == false || info.vendor == "custom_relay") ? (zh ? "自定义地址" : "Custom URL") : (zh ? "官方 API" : "Official API")
        return "\(vendorName) · \(mode)"
    }

    private func depthOf(_ r: Int) -> Int { r == 0 ? mainDepth : workerDepth }
    private func stopCount(for r: Int) -> Int { max(1, (r == 1 ? workerCapability : mainCapability).supported.count) }
    private func label(for cap: MoriReasoningCapability, index: Int) -> String {
        guard cap.isSupported else { return zh ? "无思考档位" : "Not supported" }
        let key = MoriEffortCatalog.key(for: index, in: cap)
        return MoriEffortCatalog.label(for: key, in: cap, zh: zh, compact: false)
    }

    // Math primitives generalized from v61 createDial61() for 2–7 stops
    private static func clamp(_ x: Double, _ a: Double, _ b: Double) -> Double { max(a, min(b, x)) }
    private static func unit(_ t: Double) -> Double { clamp(t, 0, 1) }
    private static func mix(_ a: Double, _ b: Double, _ t: Double) -> Double { a + (b - a) * t }
    private static func ease(_ t: Double) -> Double { t * t * (3 - 2 * t) }
    private static func soft(_ t: Double) -> Double { ease(unit(t)) }
    private static func pulse(_ t: Double) -> Double { let s = sin(.pi * unit(t)); return s * s }
    private static func pos(_ i: Double, stops: Int = 4) -> Double { (i + 0.5) / Double(max(1, stops)) }
    private static func wing(_ v: Double, _ x: Double, stops: Int = 4) -> Double { exp(-96 * pow(v - pos(x, stops: stops), 2)) }
    private static func peak(_ v: Double, _ x: Double, stops: Int = 4) -> Double {
        let pCenter = pos(x, stops: stops)
        let d = abs(v - pCenter)
        let scaledX = stops > 1 ? (x / Double(stops - 1)) * 3.0 : 1.5
        let peakVal = exp(-90 * d * d)
        let ring = pow(0.5 + 0.5 * cos(d * 29), 2)
        let ripple = (4.0 + scaledX * 2.1) * ring * exp(-d * 3.0)
        let rawH = 3.2 + ripple + 13.5 * peakVal + 1.8 * pow(sin(v * 38.0 + scaledX), 2)
        return max(3.5, rawH * (26.0 / 26.5))
    }
    private static func samples(_ x: Double, stops: Int = 4) -> [Double] {
        (0..<count).map { peak(Double($0) / Double(count - 1), x, stops: stops) }
    }
    private static func toneAt(_ v: Double, _ x: Double, stops: Int = 4) -> Double {
        let d = abs(v - pos(x, stops: stops))
        let peakVal = exp(-90 * d * d)
        let ring = pow(0.5 + 0.5 * cos(d * 29), 2)
        return unit(0.90 * peakVal + 0.10 * ring + 0.20 * exp(-d * 5.0) * (1.0 - peakVal))
    }
    private static func toneSamples(_ x: Double, stops: Int = 4) -> [Double] {
        (0..<count).map { toneAt(Double($0) / Double(count - 1), x, stops: stops) }
    }

    // Exact 8-lobe scalloped Mori contour from v61 face61()
    private static let moriContour: Path = {
        func pt(_ a: Double, _ r: Double) -> CGPoint {
            CGPoint(x: 50 + r * cos(a), y: 50 + r * sin(a))
        }
        var p = Path()
        p.move(to: pt(-.pi / 8, 39))
        for i in 0..<8 {
            let a = Double(i) * .pi / 4
            p.addCurve(to: pt(a, 49), control1: pt(a - 0.18, 39), control2: pt(a - 0.205, 49))
            p.addCurve(to: pt(a + .pi / 8, 39), control1: pt(a + 0.205, 49), control2: pt(a + 0.18, 39))
        }
        p.closeSubpath()
        return p
    }()

    private struct StageMetrics {
        let restCX: Double, restCY: Double, restRX: Double, restRY: Double, span: Double
        let slot0: CGRect, slot1: CGRect
        func slot(_ r: Int) -> CGRect { r == 1 ? slot1 : slot0 }
    }

    private func metrics(width: CGFloat) -> StageMetrics {
        let w = max(280.0, Double(width))
        let skyW = w * 0.55
        let skyX = w - skyW
        let skyY = 2.0
        let skyH = 126.0
        let restCX = skyX + 0.59 * skyW
        let restCY = skyY + (skyH - 24) * 0.45
        let restRX = min(76.0, skyW * 0.32)
        let restRY = min(23.0, skyW * 0.098)
        let slot0 = CGRect(x: skyX + 2, y: skyY + skyH * 0.5 - 49, width: skyW - 4, height: 98)
        let workerW = min(246.0, w * 0.58)
        let workerX = w - workerW
        let workerCenterY = 133.0 + 42.0
        let slot1 = CGRect(x: workerX + 2, y: workerCenterY - 49, width: workerW - 4, height: 98)
        return StageMetrics(restCX: restCX, restCY: restCY, restRX: restRX, restRY: restRY, span: skyW, slot0: slot0, slot1: slot1)
    }

    var body: some View {
        GeometryReader { geo in
            let m = metrics(width: geo.size.width)
            let activeSlot = m.slot(role)
            ZStack(alignment: .topLeading) {
                // Click-outside catcher when dial is open
                if open {
                    Color.clear.contentShape(Rectangle())
                        .onTapGesture { foldHome() }
                }

                // Content rows
                VStack(spacing: 0) {
                    // Top Hero Row (主对话)
                    HStack(alignment: .center, spacing: 0) {
                        VStack(alignment: .leading, spacing: 5) {
                            Text(MoriModelRole.companion.title(zh))
                                .font(.system(size: 12, weight: .medium)).foregroundStyle(MoriStyle.quiet)
                            Button {
                                if open { foldHome() }
                                onEditRole(.companion)
                            } label: {
                                HStack(spacing: 7) {
                                    Text(mainModelName)
                                        .font(.system(size: 21, weight: .semibold)).tracking(-0.5)
                                        .lineLimit(1).truncationMode(.middle)
                                    Image(systemName: "chevron.down")
                                        .font(.system(size: 11, weight: .medium)).foregroundStyle(MoriStyle.quiet)
                                }.contentShape(Rectangle())
                            }.buttonStyle(.plain).help(zh ? "配置主对话模型" : "Configure conversation model")
                            Text(mainOriginText)
                                .font(.system(size: 12)).foregroundStyle(MoriStyle.quiet).lineLimit(1)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)

                        // Right Sky Summon Trigger
                        ZStack(alignment: .bottom) {
                            if mainCanDepth {
                                let mainLabel = label(for: mainCapability, index: mainDepth)
                                Button { toggleDial(0) } label: {
                                    HStack(spacing: 5) {
                                        Text(zh ? "思考深度" : "Depth").foregroundStyle(MoriStyle.quiet)
                                        Text(mainLabel).fontWeight(.semibold).foregroundStyle(MoriStyle.ink)
                                        Image(systemName: "chevron.down").font(.system(size: 9.5, weight: .medium)).foregroundStyle(MoriStyle.quiet)
                                    }
                                    .font(.system(size: 12))
                                    .padding(.leading, geo.size.width * 0.08)
                                    .padding(.bottom, 6)
                                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .opacity(1 - Self.soft(phase * 2))
                                .allowsHitTesting(!open && !disabled)
                                .disabled(disabled)
                                .onContinuousHover { hoverPhase in
                                    guard !still && !open && animTask == nil else { return }
                                    switch hoverPhase {
                                    case .active(let pt):
                                        let w = max(1, geo.size.width * 0.55)
                                        hoverX = (Double(pt.x) - Double(w) * 0.6) * 0.065
                                        hoverY = (Double(pt.y) - 126 * 0.42) * 0.064
                                    case .ended:
                                        returnHover()
                                    }
                                }
                                .accessibilityLabel((zh ? "主对话思考深度：" : "Main depth: ") + mainLabel)
                            } else {
                                Text(zh ? "无思考档位" : "Not supported")
                                    .font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
                                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
                                    .padding(.bottom, 8)
                            }
                        }
                        .frame(width: geo.size.width * 0.55, height: 126)
                    }
                    .frame(height: 132)

                    // Subtle fading hairline
                    LinearGradient(colors: [MoriStyle.line, MoriStyle.line, .clear], startPoint: .leading, endPoint: .trailing)
                        .frame(height: 0.75)

                    // Worker Row (后台任务)
                    HStack(spacing: 12) {
                        Button {
                            if open { foldHome() }
                            onEditRole(.worker)
                        } label: {
                            HStack(spacing: 10) {
                                Image(systemName: "square.grid.2x2").font(.system(size: 15, weight: .light)).foregroundStyle(MoriStyle.quiet).frame(width: 22)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(MoriModelRole.worker.title(zh)).font(.system(size: 13.5, weight: .medium))
                                    Text(workerSubtitle).font(.system(size: 12)).foregroundStyle(MoriStyle.quiet).lineLimit(1)
                                }
                            }
                            .opacity(open && role == 1 ? 0.8 : 1)
                            .contentShape(Rectangle())
                        }.buttonStyle(.plain).help(zh ? "配置后台任务模型" : "Configure background task model")

                        Spacer(minLength: 8)

                        if workerCanDepth {
                            let workerLabel = label(for: workerCapability, index: workerDepth)
                            Button { toggleDial(1) } label: {
                                HStack(spacing: 6) {
                                    Image(systemName: "waveform").font(.system(size: 13, weight: .light)).foregroundStyle(MoriStyle.quiet)
                                    Text(workerLabel).font(.system(size: 12.5, weight: .medium)).foregroundStyle(MoriStyle.secondary)
                                    Image(systemName: "chevron.down").font(.system(size: 9.5, weight: .medium)).foregroundStyle(MoriStyle.quiet)
                                }
                                .padding(.horizontal, 8).frame(height: 32).contentShape(Rectangle())
                            }
                            .buttonStyle(MoriRowStyle())
                            .opacity(role == 1 ? 1 - Self.soft(phase * 2) : 1)
                            .allowsHitTesting(!(open && role == 1) && !disabled)
                            .disabled(disabled)
                            .accessibilityLabel((zh ? "后台任务思考深度：" : "Worker depth: ") + workerLabel)
                        } else {
                            Text(zh ? "无思考档位" : "Not supported")
                                .font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
                                .padding(.horizontal, 8)
                        }
                    }
                    .frame(height: 84)
                }

                // Cosmos + 65-bar morph + Jumping Mori Comet Canvas
                let idleAnimate = !still && !open && phase == 0 && animTask == nil && scenePhase == .active
                TimelineView(.animation(minimumInterval: 1 / 30, paused: !idleAnimate)) { tick in
                    Canvas { ctx, _ in
                        paintCosmos(&ctx, metrics: m, time: idleAnimate ? tick.date.timeIntervalSinceReferenceDate : 0)
                    }
                }
                .allowsHitTesting(false)
                .accessibilityHidden(true)

                // Interactive Dynamic 2–7 Level Ruler Overlay (stop markers + single centered active readout)
                if (open || phase > 0.45), !activeLabels.isEmpty {
                    let rulerOpacity = Self.soft((phase - 0.48) / 0.52)
                    let stops = activeLabels.count
                    let activeIdx = min(stops - 1, max(0, Int(poseX.rounded())))
                    rulerOverlayView(labels: activeLabels, slotSize: activeSlot.size, activeIdx: activeIdx)
                    .contentShape(Rectangle())
                    .gesture(DragGesture(minimumDistance: 0)
                        .onChanged { g in
                            guard open else { return }
                            closeTask?.cancel()
                            rulerFocused = true
                            if dragStartX == nil { dragStartX = Double(g.startLocation.x); dragging = false }
                            guard dragging || abs(Double(g.location.x) - (dragStartX ?? 0)) > 3 else { return }
                            dragging = true
                            animTask?.cancel(); animTask = nil
                            phase = 1
                            let maxIdx = Double(max(0, stops - 1))
                            poseX = Self.clamp(Double(g.location.x) / Double(max(1, activeSlot.width)) * Double(stops) - 0.5, 0, maxIdx)
                            poseY = still ? 0 : 3; poseR = 0; poseS = 0
                            bars = Self.samples(poseX, stops: stops)
                            tones = Self.toneSamples(poseX, stops: stops)
                        }
                        .onEnded { g in
                            guard open else { dragStartX = nil; dragging = false; return }
                            let wasDrag = dragging
                            dragStartX = nil; dragging = false
                            let maxIdx = Double(max(0, stops - 1))
                            let target = Int(Self.clamp(Double(g.location.x) / Double(max(1, activeSlot.width)) * Double(stops) - 0.5, 0, maxIdx).rounded())
                            pickLevel(target, snap: wasDrag, keyboard: false)
                        }
                    )
                    .overlay(MoriWheel { delta in
                        guard open, !dragging else { return }
                        let now = ProcessInfo.processInfo.systemUptime
                        guard now - wheelAt > 0.16 else { return }
                        wheelAt = now
                        pickLevel(depthOf(role) + (delta > 0 ? 1 : -1), snap: false, keyboard: false)
                    })
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(store.accent.color.opacity(rulerFocused ? 0.35 : 0), lineWidth: 1.2))
                    .focusable().focused($rulerFocused).focusEffectDisabled()
                    .onMoveCommand { dir in
                        guard open else { return }
                        pickLevel(depthOf(role) + (dir == .left || dir == .down ? -1 : 1), snap: false, keyboard: true)
                    }
                    .onKeyPress(.escape) {
                        guard open else { return .ignored }
                        foldHome()
                        return .handled
                    }
                    .opacity(rulerOpacity)
                    .offset(x: activeSlot.minX, y: activeSlot.minY + CGFloat(8 * (1 - phase)))
                    .allowsHitTesting(open && phase > 0.5)
                }
            }
        }
        .frame(height: 224)
        .onAppear {
            syncDialWithoutAnimation(x: Double(mainDepth), stops: stopCount(for: 0))
        }
        .onChange(of: mainDepth) { _, next in
            if !open && role == 0 {
                syncDialWithoutAnimation(x: Double(next), stops: stopCount(for: 0))
            }
        }
        .onChange(of: workerDepth) { _, next in
            if !open && role == 1 {
                syncDialWithoutAnimation(x: Double(next), stops: stopCount(for: 1))
            }
        }
        .onChange(of: mainCapability) { _, cap in
            if open && role == 0 && !cap.isSupported { foldHome(); return }
            if role == 0 {
                syncDialWithoutAnimation(x: Double(mainDepth), stops: max(1, cap.supported.count))
            }
        }
        .onChange(of: workerCapability) { _, cap in
            if open && role == 1 && !cap.isSupported { foldHome(); return }
            if role == 1 {
                syncDialWithoutAnimation(x: Double(workerDepth), stops: max(1, cap.supported.count))
            }
        }
        .onDisappear {
            animTask?.cancel(); closeTask?.cancel()
        }
    }

    private func syncDialWithoutAnimation(x: Double, stops: Int) {
        let clampedX = Self.clamp(x, 0, Double(max(0, stops - 1)))
        var tx = Transaction()
        tx.disablesAnimations = true
        withTransaction(tx) {
            poseX = clampedX
            bars = Self.samples(clampedX, stops: stops)
            tones = Self.toneSamples(clampedX, stops: stops)
        }
    }

    // MARK: - Minimalist Top Readout & Stop Markers

    private func rulerOverlayView(labels: [String], slotSize: CGSize, activeIdx: Int) -> some View {
        ZStack(alignment: .topLeading) {
            Text(labels[activeIdx])
                .font(.system(size: 12.5, weight: .semibold))
                .foregroundStyle(MoriStyle.ink)
                .lineLimit(1)
                .contentTransition(.numericText())
                .animation(still ? nil : .easeOut(duration: 0.16), value: activeIdx)
                .frame(width: slotSize.width, height: 18, alignment: .center)
                .offset(y: 4)

            HStack(spacing: 0) {
                ForEach(0..<labels.count, id: \.self) { idx in
                    let current = idx == activeIdx
                    Capsule()
                        .fill(current ? MoriStyle.ink : MoriStyle.ink.opacity(0.20))
                        .frame(width: current ? 10 : 3, height: 3)
                        .frame(maxWidth: .infinity)
                        .frame(height: 12)
                }
            }
            .offset(y: 85)
            .animation(still ? nil : .spring(response: 0.28, dampingFraction: 0.82), value: activeIdx)
        }
        .frame(width: slotSize.width, height: slotSize.height)
    }

    // MARK: - Canvas Painting (v61 orbit + fixed-spectrum slender lantern reveal)

    private func paletteColor(_ j: Int) -> Color {
        if !multi { return store.accent.color }
        let colors = store.accent.sparkColors
        return colors[j % colors.count]
    }

    private func paintCosmos(_ ctx: inout GraphicsContext, metrics m: StageMetrics, time: Double) {
        let p = phase
        let s = m.slot(role)
        let accent = store.accent.color
        let a = 1 - p
        let baseY = Double(s.minY) + 78.0
        let midPos = Self.pos(poseX, stops: activeStopCount)
        let peakX = Double(s.minX) + Double(s.width) * midPos
        let mono = MoriSkyWavePalette.monoRamp(accent: accent, isDark: isDark)

        func target(_ i: Double) -> Double {
            Double(s.minX) + 5.0 + (Double(s.width) - 10.0) * i / Double(Self.count - 1)
        }
        func orbit(_ u: Double) -> CGPoint {
            let th = u * .pi * 2 + 2.54
            let ex = m.restRX * cos(th), ey = m.restRY * sin(th)
            return CGPoint(x: m.restCX + 0.95 * ex + 0.31 * ey, y: m.restCY - 0.31 * ex + 0.95 * ey)
        }
        func trace(_ u: Double) -> CGPoint {
            let t = Self.soft(u)
            return CGPoint(x: m.restCX + m.span * (u * 0.91 - 0.67), y: m.restCY + 31 - 62 * t + 4 * sin(u * 6.28))
        }
        func inkPath(_ start: Double, _ end: Double, alpha: Double, width: CGFloat, fn: (Double) -> CGPoint) {
            var path = Path()
            for k in 0...76 {
                let pt = fn(Self.mix(start, end, Double(k) / 76.0))
                if k == 0 { path.move(to: pt) } else { path.addLine(to: pt) }
            }
            ctx.stroke(path, with: .color(accent.opacity(alpha)), style: StrokeStyle(lineWidth: width, lineCap: .round))
        }
        func spark(_ x: Double, _ y: Double, _ r: Double, _ alpha: Double, _ col: Color) {
            guard r > 0.1 && alpha > 0.005 else { return }
            var sp = Path()
            sp.move(to: CGPoint(x: x, y: y - r))
            for i in 0..<4 {
                let ang = .pi * Double(i) / 2.0
                sp.addQuadCurve(to: CGPoint(x: x + cos(ang) * r, y: y + sin(ang) * r), control: CGPoint(x: x, y: y))
            }
            ctx.fill(sp, with: .color(col.opacity(alpha)))
        }

        // 1. Star orbit trails, 42 stardust dots, and ambient sparkles
        if a > 0.005 {
            inkPath(0, 1, alpha: 0.24 * a, width: 0.78) { t in
                let xy = orbit(t)
                return CGPoint(x: Self.mix(xy.x, target(t * Double(Self.count - 1)), p), y: Self.mix(xy.y, baseY - 5, p))
            }
            inkPath(0.04, 1, alpha: 0.42 * a, width: 0.88) { u in
                let xy = trace(u)
                return CGPoint(x: Self.mix(xy.x, target(u * Double(Self.count - 1)), p), y: Self.mix(xy.y, baseY - 3, p))
            }
            inkPath(0.17, 0.97, alpha: 0.15 * a, width: 0.72) { u in
                let xy = trace(u)
                return CGPoint(x: Self.mix(xy.x, target(u * Double(Self.count - 1)), p), y: Self.mix(xy.y + 7 * sin(6 * u), baseY, p))
            }
            for j in 0..<42 {
                let u = (Double(j) + 0.1) / 42.0
                let xy = trace(u)
                let dx = Self.mix(xy.x, target(u * Double(Self.count - 1)), p)
                let dy = Self.mix(xy.y + sin(245 * u) * 9 * sin(u * .pi), baseY, p)
                let rad = 0.52 + 0.35 * Double(j % 3)
                let sVal = sin(Double(j) * 18.0)
                let alpha = a * (0.19 + 0.26 * sVal * sVal)
                ctx.fill(Path(ellipseIn: CGRect(x: dx - rad, y: dy - rad, width: rad * 2, height: rad * 2)),
                         with: .color(paletteColor(j).opacity(alpha)))
            }
            let ambientSparks: [(Double, Double, Double)] = [
                (-0.54, 27, 2.8), (-0.36, 15, 4.1), (-0.16, -27, 2.8),
                (0.113, -34, 4.3), (0.26, 8, 3.1), (0.154, 26, 2.3), (-0.18, 33, 1.9)
            ]
            for (idx, item) in ambientSparks.enumerated() {
                let (u, v, r) = item
                spark(Self.mix(m.restCX + m.span * u, Double(s.minX) + Double(s.width) * (u + 0.62), p),
                      Self.mix(m.restCY + v, baseY - 6, p), r * a, 0.74 * a, paletteColor(idx))
            }
        }

        // 2. Slender 2.4pt fixed-spectrum bars illuminated via tone47 lantern reveal when open
        let barW = simple ? 2.0 : 2.4
        for j in 0..<Self.count {
            let u = Double(j) / Double(Self.count - 1)
            let o = orbit(0.59 - u * 0.54)
            let t = Self.soft((p - 0.14 * abs(0.5 - u) * 2.0) / 0.86)
            let x = Self.mix(o.x, target(Double(j)), t)
            let y = Self.mix(o.y, baseY, t)
            let high = max(3.5, j < bars.count ? bars[j] : 4.0)
            let tone = j < tones.count ? tones[j] : Self.toneAt(u, poseX, stops: activeStopCount)
            let lw = Self.mix(1.1 + Double(j % 3) * 0.35, barW, t)
            let sVal = sin(Double(j) * 8.61)

            if t < 0.995 {
                let orbitAlpha = (0.23 + 0.42 * sVal * sVal) * (1 - t)
                var seg = Path()
                seg.move(to: CGPoint(x: x, y: y))
                seg.addLine(to: CGPoint(x: x, y: y - 0.1 - high * t))
                ctx.stroke(seg, with: .color(paletteColor(j).opacity(orbitAlpha)), style: StrokeStyle(lineWidth: lw, lineCap: .round))
            }
            if t > 0.005 {
                let ht = max(lw, high * t)
                let top = y - ht
                let barPath = Path(roundedRect: CGRect(x: x - lw / 2, y: top, width: lw, height: ht), cornerRadius: lw / 2)
                ctx.fill(barPath, with: .color(MoriStyle.ink.opacity(0.10 * (1.0 - tone) * t)))

                if tone > 0.008 {
                    let barTime = MoriSkyWavePalette.fixedBarTime(at: u)
                    let upperColor = MoriSkyWavePalette.ink(time: barTime, u: u, multi: multi, mono: mono, isDark: isDark)
                    ctx.fill(barPath, with: .color(upperColor.opacity(tone * t)))

                    if !simple {
                        let altColor = MoriSkyWavePalette.ink(time: barTime + 94.0, u: min(1.0, u + 0.14), multi: multi, mono: mono, isDark: isDark)
                        var clipped = ctx
                        clipped.clip(to: barPath)
                        let h1 = ht * (0.35 + 0.22 * cos(barTime * 0.037))
                        clipped.fill(Path(CGRect(x: x - lw / 2, y: y - h1, width: lw, height: h1 + 1)), with: .color(altColor.opacity(tone * t)))
                        let h2 = ht * (0.15 + 0.10 * cos(barTime * 0.064))
                        clipped.fill(Path(CGRect(x: x - lw / 2, y: y - h2, width: lw, height: h2 + 1)), with: .color(altColor.opacity(tone * t * 0.58)))

                        let distFromPeak = abs(x - peakX)
                        if t > 0.65 && tone > 0.22 && distFromPeak > 14 && distFromPeak < 66 {
                            let glintFade = tone * Self.soft((t - 0.65) / 0.35)
                            for k in 1...3 {
                                let rVal = (sin(Double(j) * 27.11 + Double(k) * 91.5) + 1.0) * 0.5
                                guard rVal >= 0.34 else { continue }
                                let sq = 1.0 + rVal * 0.4
                                let py = top - Double(k) * (2.2 + rVal * 3.0)
                                ctx.fill(Path(CGRect(x: x - sq / 2, y: py - sq / 2, width: sq, height: sq)), with: .color(upperColor.opacity(glintFade * (0.78 - 0.18 * Double(k)))))
                            }
                        }
                    }
                }
            }
        }

        // 3 petite delicate concave 4-point stars flanking Mori's active illuminated crest
        if !simple && p > 0.55 {
            let openFade = Self.soft((p - 0.55) / 0.45)
            let minX = Double(s.minX) + 8.0
            let maxX = Double(s.maxX) - 8.0
            let innerW = max(1.0, Double(s.width) - 10.0)
            let skyTop = baseY - 34.0
            for (dx, yFrac, rawR) in [(-34.0, 0.40, 2.5), (-17.0, 0.18, 2.1), (25.0, 0.24, 2.9)] {
                let sx = peakX + dx
                guard sx >= minX && sx <= maxX else { continue }
                let edgeFade = Self.unit(min(sx - minX, maxX - sx) / 14.0)
                let alpha = openFade * edgeFade
                guard alpha > 0.05 else { continue }
                let sp = Self.unit((sx - (Double(s.minX) + 5.0)) / innerW)
                let col = MoriSkyWavePalette.ink(time: MoriSkyWavePalette.fixedBarTime(at: sp), u: sp, multi: multi, mono: mono, isDark: isDark)
                MoriSkyWavePalette.drawStar(&ctx, at: CGPoint(x: sx, y: skyTop + yFrac * 26.0), radius: rawR, color: col, opacity: alpha)
            }
        }

        // 3. Front orbital anchor sparks
        if a > 0.001 {
            let s1 = orbit(0.17)
            spark(s1.x, s1.y, 4.8 * a, 0.86 * a, accent)
            let s2 = orbit(0.68)
            spark(s2.x, s2.y, 2.2 * a, 0.85 * a, paletteColor(1))
        }

        // 4. Alcor Comet Character (winking bean eyes in orbit → open bean eyes jumping onto waveform)
        let mascotStyle = MoriMascotStyle.resolve(mascotStyleRaw)
        let idleFloat = (p < 0.01 && !still && time > 0) ? 2.2 * sin(2 * .pi * time / MoriStyle.floatPeriod) : 0
        let cx = Self.mix(m.restCX + hoverX, Double(s.minX) + Double(s.width) * Self.pos(poseX, stops: activeStopCount), p)
        let cy = Self.mix(m.restCY + hoverY + idleFloat, baseY - 37.0, p) - poseY
        let restSize: Double = mascotStyle == .cs1 ? 52.0 : 46.0
        let rideSize: Double = mascotStyle == .cs1 ? 20.5 : 18.5
        let size = Self.mix(restSize, rideSize, p)
        let scaleUnit = size / 100.0
        let restAngle = mascotStyle == .classicBean ? 9.0 + hoverX * 0.7 : 5.0 + hoverX * 0.65
        let rideAngle = mascotStyle == .classicBean ? 5.0 : 3.0
        let angle = Self.mix(restAngle, rideAngle, p) + poseR

        var face = ctx
        face.translateBy(x: cx, y: cy)
        face.rotate(by: .degrees(angle))
        face.scaleBy(x: scaleUnit * (1 + poseS), y: scaleUnit * (1 - 1.32 * poseS))

        let blinkPeriod = 5.8
        let blink = (time > 0 && !still && p < 0.01) ? min(1.0, abs(time.truncatingRemainder(dividingBy: blinkPeriod) - 4.18) * 14.0) : 1.0
        let eyeScaleY = max(0.08, blink)

        face.fill(MoriMark.contourPath(for: mascotStyle), with: .color(MoriStyle.ink))
        MoriMark.drawEyes(
            in: &face,
            style: mascotStyle,
            mood: .idle,
            blink: p > 0.38 ? 1.0 : eyeScaleY,
            orbital: p <= 0.38,
            small: size < 22
        )
    }

    // MARK: - Animation & Interaction Engine (1:1 v61 physics)

    private func cancelAnim() {
        animTask?.cancel(); animTask = nil
        closeTask?.cancel(); closeTask = nil
    }

    private func play(ms duration: Double, step: @escaping (Double) -> Void, done: (() -> Void)? = nil) {
        cancelAnim()
        if still || duration <= 0 {
            step(1); done?(); return
        }
        let began = ProcessInfo.processInfo.systemUptime
        animTask = Task { @MainActor in
            while !Task.isCancelled {
                let elapsed = (ProcessInfo.processInfo.systemUptime - began) * 1000.0
                let t = Self.unit(elapsed / duration)
                step(t)
                if t >= 1 {
                    animTask = nil
                    done?()
                    return
                }
                try? await Task.sleep(for: .milliseconds(16))
            }
        }
    }

    private func toggleDial(_ targetRole: Int) {
        if open && role == targetRole { foldHome(); return }
        guard (targetRole == 1 ? workerCanDepth : mainCanDepth) else { return }
        cancelAnim()
        let stops = stopCount(for: targetRole)
        let clampedX = Self.clamp(Double(depthOf(targetRole)), 0, Double(max(0, stops - 1)))
        var tx = Transaction()
        tx.disablesAnimations = true
        withTransaction(tx) {
            open = true; role = targetRole; phase = 0
            poseX = clampedX
            poseY = 0; poseS = 0; poseR = 0
            bars = Self.samples(clampedX, stops: stops)
            tones = Self.toneSamples(clampedX, stops: stops)
        }
        fold(enter: true)
    }

    private func fold(enter: Bool, done: (() -> Void)? = nil) {
        let start = phase, end = enter ? 1.0 : 0.0
        let baseY = poseY, baseR = poseR
        let dur = role == 1 ? 565.0 : 490.0
        let arcHeight = role == 1 ? 35.0 : 24.0
        let stops = activeStopCount
        play(ms: dur) { t in
            let u = Self.unit((t - 0.09) / 0.73)
            let takeoff = Self.pulse(t / 0.2)
            let land = Self.pulse((t - 0.725) / 0.18)
            let echo = Self.pulse((t - 0.85) / 0.15)
            let arc = 4 * u * (1 - u)
            phase = Self.mix(start, end, Self.ease(u))
            poseY = baseY * (1 - u) + arcHeight * arc - 3 * takeoff - 3 * land + echo
            poseR = baseR * (1 - u) + (enter ? -13.0 : 14.0) * arc
            poseS = 0.105 * takeoff - 0.045 * arc + 0.115 * land - 0.045 * echo
            let baseBars = Self.samples(poseX, stops: stops)
            bars = baseBars.enumerated().map { j, n in
                n + (2 * arc - 4 * land + echo) * Self.wing(Double(j) / Double(Self.count - 1), poseX, stops: stops)
            }
        } done: {
            done?()
        }
    }

    private func foldHome() {
        guard open else { return }
        cancelAnim(); open = false; dragging = false; dragStartX = nil
        fold(enter: false) {
            hoverX = 0; hoverY = 0
        }
    }

    private func returnHover() {
        guard !open && animTask == nil else { return }
        let sx = hoverX, sy = hoverY
        play(ms: 220) { t in
            let r = 1 - Self.ease(t)
            hoverX = sx * r; hoverY = sy * r
        }
    }

    private func planClose() {
        closeTask?.cancel()
        let delayMs = still ? 320 : 610
        closeTask = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(delayMs))
            guard !Task.isCancelled, open, !dragging else { return }
            foldHome()
        }
    }

    private func pickLevel(_ next: Int, snap: Bool, keyboard: Bool) {
        guard open else { return }
        phase = 1
        let stops = activeStopCount
        let val = Int(Self.clamp(Double(next), 0, Double(max(0, stops - 1))))
        let fromX = poseX, fromY = poseY, fromR = poseR, fromS = poseS
        let initial = bars
        let initialTones = tones
        let endTones = Self.toneSamples(Double(val), stops: stops)
        let d = Double(val) - fromX
        let redirect = animTask != nil
        onPickDepth(role == 1 ? .worker : .companion, val)

        let pre = redirect ? 0.0 : 44.0
        let flight = 185.0 + 36.0 * (abs(d) - 1.0)
        let total = pre + flight + 192.0
        play(ms: snap ? 125.0 : total) { t in
            let ms = t * total
            let u = snap ? 1 - pow(1 - t, 3) : Self.unit((ms - pre) / flight)
            let v = 1 - u
            let land = ms - pre - flight
            let load = (pre > 0 && !snap) ? Self.soft(ms / pre) * (1 - Self.soft(u / 0.16)) : 0
            let arc = 4 * u * v
            let fall = snap ? 0 : Self.pulse(land / 95.0)
            let spring = snap ? 0 : Self.pulse((land - 79.0) / 103.0)
            let impact = 5 * fall - 1.7 * spring
            poseX = fromX + d * (snap ? u : 0.38 * u + 0.62 * Self.ease(u))
            let hop = snap ? 0 : max(0, min(13, 9 + abs(d)) * min(1, abs(d) * 1.7) - fromY * v)
            poseY = fromY * v * v + arc * hop - 2.7 * load - impact
            let signD = d > 0 ? 1.0 : d < 0 ? -1.0 : 0.0
            poseR = fromR * v * v + (snap ? 0 : 11 * signD * arc)
            poseS = fromS * v * v + 0.11 * load - (snap ? 0 : 0.043 * arc) + 0.13 * fall - 0.044 * spring

            let release = 1 - Self.soft(u / 0.59)
            let rise = Self.soft((u - 0.42) / 0.55)
            let ripple = Self.unit((land - 18.0) / 165.0)
            var nextBars = [Double](repeating: 3.5, count: Self.count)
            var nextTones = [Double](repeating: 0, count: Self.count)
            for j in 0..<Self.count {
                let x = Double(j) / Double(Self.count - 1)
                if snap {
                    nextBars[j] = Self.peak(x, poseX, stops: stops)
                    nextTones[j] = Self.toneAt(x, poseX, stops: stops)
                } else {
                    let val0 = j < initial.count ? initial[j] : 4.0
                    let tone0 = j < initialTones.count ? initialTones[j] : 0.0
                    let delta = abs(x - Self.pos(Double(val), stops: stops))
                    let sFloor = sin(Double(j) * 0.8)
                    let floorVal = 3.6 + 1.4 * sFloor * sFloor
                    let echo = 3.7 * Self.pulse(ripple) * exp(-450 * pow(delta - 0.04 - ripple * 0.31, 2))
                    nextBars[j] = max(3.5, floorVal + (val0 - floorVal) * release + (Self.peak(x, Double(val), stops: stops) - floorVal) * rise - impact * Self.wing(x, Double(val), stops: stops) + echo)
                    nextTones[j] = Self.unit(tone0 * release + endTones[j] * rise + echo * 0.06)
                }
            }
            bars = nextBars
            tones = nextTones
        } done: {
            bars = Self.samples(Double(val), stops: stops)
            tones = endTones
            if !keyboard { planClose() }
        }
    }
}

// MARK: - Native Mori Bark Push Subpage

private struct MoriBarkSubpage: View {
    @ObservedObject var store: CompanionStore
    @State var draft: BarkSettingsDTO
    @State private var deviceKey = ""
    @State private var clearKey = false
    @State private var feedback: String?
    private var zh: Bool { store.language == .zh }
    private var busy: Bool { store.isSavingNotifications || store.isTestingBark }
    private var hasUnsavedEndpoint: Bool {
        !deviceKey.isEmpty || draft.serverUrl != store.barkSettings?.serverUrl || clearKey
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                VStack(alignment: .leading, spacing: 3) {
                    Text(zh ? "启用 Bark 推送" : "Enable Bark push")
                    Text(zh ? "通过自建或官方服务器将重要提醒推送到手机" : "Push important alerts to your phone via Bark")
                        .font(.system(size: 11.5)).foregroundStyle(MoriStyle.quiet)
                }
                Spacer()
                Toggle("", isOn: $draft.enabled).labelsHidden()
            }.frame(minHeight: 52)

            MoriStyle.line.frame(height: 0.5).padding(.vertical, 6)

            field(zh ? "服务器地址" : "Server URL") {
                TextField("https://api.day.app", text: $draft.serverUrl)
            }
            field(zh ? "设备密钥" : "Device key") {
                HStack(spacing: 8) {
                    SecureField(draft.deviceKeyPresent && !clearKey ? (draft.deviceKeyMasked ?? "••••••••") : (zh ? "输入设备密钥" : "Enter device key"), text: $deviceKey)
                        .disabled(clearKey)
                    if draft.deviceKeyPresent && !clearKey && draft.deviceKeySource != "env" {
                        Button(zh ? "清除" : "Clear") { deviceKey = ""; clearKey = true }
                            .buttonStyle(.plain).font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
                    } else if clearKey {
                        Button(zh ? "撤销清除" : "Undo") { clearKey = false }
                            .buttonStyle(.plain).font(.system(size: 12)).foregroundStyle(store.accent.textColor)
                    }
                }
            }
            field(zh ? "通知分组" : "Group") {
                TextField("Alcor", text: $draft.group)
            }

            Text(zh ? "提醒事件" : "Events")
                .font(.system(size: 12, weight: .medium)).foregroundStyle(MoriStyle.quiet)
                .padding(.top, 18).padding(.bottom, 4)

            toggleRow(zh ? "任务完成" : "Task completed", $draft.notifyOnWorkCompleted)
            toggleRow(zh ? "任务暂停或异常" : "Task paused or failed", $draft.notifyOnWorkPaused)
            toggleRow(zh ? "等待审批" : "Approval required", $draft.notifyOnApprovalRequired)
            toggleRow(zh ? "需要澄清回复" : "Clarification needed", $draft.notifyOnClarification)

            Text(zh ? "安静时段（到点提醒除外）" : "Quiet hours (scheduled reminders excluded)")
                .font(.system(size: 12, weight: .medium)).foregroundStyle(MoriStyle.quiet)
                .padding(.top, 18).padding(.bottom, 8)

            HStack(spacing: 12) {
                timeInput(zh ? "开始（如 22:30）" : "Start (22:30)", $draft.quietHoursStart)
                timeInput(zh ? "结束（如 08:00）" : "End (08:00)", $draft.quietHoursEnd)
            }

            if let feedback {
                Text(feedback).font(.system(size: 12)).foregroundStyle(store.accent.textColor).padding(.top, 12)
            } else if hasUnsavedEndpoint {
                Text(zh ? "修改地址或密钥后请先保存，再发送测试推送。" : "Save URL or key changes before sending a test.")
                    .font(.system(size: 11.5)).foregroundStyle(MoriStyle.quiet).padding(.top, 10)
            }

            HStack(spacing: 14) {
                Button {
                    feedback = nil
                    Task {
                        await store.sendTestBarkPush()
                        feedback = zh ? "已发出测试推送" : "Test push sent"
                    }
                } label: {
                    HStack(spacing: 6) {
                        if store.isTestingBark { ProgressView().controlSize(.mini) }
                        Text(zh ? "发送测试推送" : "Send test")
                    }
                    .font(.system(size: 12.5)).foregroundStyle(MoriStyle.secondary)
                }
                .buttonStyle(.plain)
                .disabled(!draft.deviceKeyPresent || hasUnsavedEndpoint || busy)

                Spacer()

                Button {
                    feedback = nil
                    Task {
                        if await store.saveBarkSettings(draft, deviceKey: deviceKey, clearDeviceKey: clearKey) {
                            draft = store.barkSettings ?? draft
                            deviceKey = ""; clearKey = false
                            feedback = zh ? "已保存" : "Saved"
                        }
                    }
                } label: {
                    HStack(spacing: 6) {
                        if store.isSavingNotifications { ProgressView().controlSize(.mini) }
                        Text(zh ? "保存" : "Save")
                    }
                    .font(.system(size: 12.5, weight: .medium))
                    .padding(.horizontal, 16).frame(height: 31)
                    .foregroundStyle(MoriStyle.canvas).background(MoriStyle.ink, in: Capsule())
                }
                .buttonStyle(.plain).disabled(busy)
            }.padding(.top, 18)
        }
        .disabled(busy)
    }

    private func toggleRow(_ title: String, _ binding: Binding<Bool>) -> some View {
        HStack {
            Text(title)
            Spacer()
            Toggle("", isOn: binding).labelsHidden()
        }.frame(height: 40)
    }

    private func field<C: View>(_ label: String, @ViewBuilder content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(.system(size: 12)).foregroundStyle(MoriStyle.secondary)
            content()
                .textFieldStyle(.plain).autocorrectionDisabled()
                .padding(.horizontal, 12).frame(height: 36)
                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }.padding(.top, 12)
    }

    private func timeInput(_ placeholder: String, _ binding: Binding<String?>) -> some View {
        TextField(placeholder, text: Binding(get: { binding.wrappedValue ?? "" }, set: { binding.wrappedValue = $0 }))
            .textFieldStyle(.plain).autocorrectionDisabled()
            .padding(.horizontal, 12).frame(height: 36)
            .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }
}

// MARK: - Provider Editor Sheet (Mac 59 borderless surface fields + MoriMenuButton)

private struct MoriProviderEditor: View {
    @ObservedObject var store: CompanionStore
    let role: MoriModelRole
    @Environment(\.dismiss) private var dismiss
    @State private var editorMenu: UUID?
    @State private var inherit = false
    @State private var vendor = "openai"
    @State private var dialect = "openai_responses"
    @State private var model = ""
    @State private var address = ""
    @State private var key = ""
    @State private var revealKey = false
    @State private var scope = "full_trust"
    @State private var allowCrossRestricted = false
    @State private var useCustomReasoning = false
    @State private var customEfforts: Set<String> = []
    @State private var custom = false
    @State private var saving = false
    @State private var confirmClear = false
    @State private var failure: String?
    @StateObject private var discovery = MoriModelDiscoveryState()
    @State private var showModelsPopover = false
    private var zh: Bool { store.language == .zh }
    private var info: ModelSlotInfoDTO? { store.modelSlots[role.id] }
    private var endpoint: String { address.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var providers: [(String, String)] {
        [("openai", "OpenAI"), ("anthropic", "Anthropic"), ("gemini", "Gemini"), ("deepseek", "DeepSeek"), ("openrouter", "OpenRouter")]
    }
    private var formats: [(String, String)] {
        [("openai_responses", "Responses"), ("chat_completions", "Chat Completions"), ("anthropic", "Anthropic Messages")]
    }
    private var secret: String {
        if custom { return "CUSTOM_RELAY_API_KEY" }
        switch vendor {
        case "openai": return "OPENAI_API_KEY"
        case "anthropic": return "ANTHROPIC_API_KEY"
        case "gemini": return "GEMINI_API_KEY"
        default: return "CUSTOM_RELAY_API_KEY"
        }
    }
    private var saved: Bool {
        store.providerSecrets[secret]?.present == true || (info?.secretPresent == true && info?.secretName == secret)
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
        guard (1...120).contains(model.trimmingCharacters(in: .whitespacesAndNewlines).count) else { return false }
        if custom {
            guard let url = URL(string: endpoint), let host = url.host, !host.isEmpty,
                  url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
                  url.scheme == "https" || (url.scheme == "http" && ["localhost", "127.0.0.1"].contains(host)) else { return false }
            if endpoint != info?.baseUrl && key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return false }
        }
        return true
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Text(role.title(zh)).font(.system(size: 17, weight: .semibold))
                Spacer()
                MoriIconButton(symbol: "xmark", label: zh ? "取消" : "Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
            }
            if role != .companion {
                HStack {
                    Text(zh ? "与主对话共用模型" : "Use conversation model")
                    Spacer()
                    Toggle("", isOn: $inherit).labelsHidden().toggleStyle(.switch).controlSize(.small)
                }.frame(height: 36)
            }
            if !inherit {
                MoriTabs(titles: zh ? ["官方 API Key", "自定义地址"] : ["Official API key", "Custom URL"], index: custom ? 1 : 0, accent: store.accent.color) { i in
                    guard custom != (i == 1) else { return }
                    custom = i == 1; key = ""; failure = nil
                    chooseProvider(custom ? "custom_relay" : "openai")
                }
                VStack(alignment: .leading, spacing: 10) {
                    if !custom { picker(zh ? "服务商" : "Provider", providers, vendor, chooseProvider) }
                    if custom || vendor == "openai" {
                        picker(zh ? "协议" : "Protocol", custom ? formats : Array(formats.prefix(2)), dialect) { next in
                            dialect = next
                            if custom { vendor = "custom_relay" }
                        }
                    }
                    if custom && dialect == "chat_completions" {
                        picker(zh ? "兼容格式" : "Compatibility", [("custom_relay", zh ? "通用" : "Generic")] + providers.filter { $0.0 != "anthropic" }, vendor) { vendor = $0 }
                    }
                    if custom { field("Base URL") { TextField("https://…", text: $address) } }
                    field("API Key") {
                        HStack(spacing: 6) {
                            Group {
                                if revealKey {
                                    TextField(saved && (!custom || endpoint == info?.baseUrl) ? "••••••••" : (zh ? "输入密钥" : "Enter key"), text: $key)
                                } else {
                                    SecureField(saved && (!custom || endpoint == info?.baseUrl) ? "••••••••" : (zh ? "输入密钥" : "Enter key"), text: $key)
                                }
                            }
                            Button { revealKey.toggle() } label: {
                                Image(systemName: revealKey ? "eye.slash" : "eye").font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
                            }.buttonStyle(.plain).help(revealKey ? (zh ? "隐藏" : "Hide") : (zh ? "显示" : "Show"))
                            if saved {
                                Button(zh ? "清除" : "Clear") { confirmClear = true }
                                    .buttonStyle(.plain).font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
                            }
                        }
                    }
                    VStack(alignment: .leading, spacing: 5) {
                        field(zh ? "模型 ID" : "Model ID") {
                            HStack(spacing: 6) {
                                TextField(zh ? "输入或从 URL 拉取模型" : "Enter or fetch model ID", text: $model)
                                if discovery.isLoading {
                                    ProgressView().controlSize(.mini)
                                } else if !discovery.models.isEmpty {
                                    Button {
                                        showModelsPopover.toggle()
                                    } label: {
                                        HStack(spacing: 3) {
                                            Text("\(discovery.models.count)")
                                                .font(.system(size: 11.5, weight: .medium, design: .monospaced))
                                            Image(systemName: "chevron.down")
                                                .font(.system(size: 9.5, weight: .semibold))
                                        }
                                        .foregroundStyle(store.accent.textColor)
                                        .padding(.horizontal, 7)
                                        .frame(height: 24)
                                        .background(store.accent.soft, in: Capsule())
                                    }
                                    .buttonStyle(.plain)
                                    .help(zh ? "选择已拉取的模型" : "Pick from fetched models")
                                    Button {
                                        fetchAvailableModels()
                                    } label: {
                                        Image(systemName: "arrow.clockwise")
                                            .font(.system(size: 11.5))
                                            .foregroundStyle(MoriStyle.quiet)
                                    }
                                    .buttonStyle(.plain)
                                    .disabled(!canFetchModels)
                                    .help(zh ? "重新从 URL 拉取模型" : "Re-fetch models from URL")
                                } else {
                                    Button {
                                        fetchAvailableModels()
                                    } label: {
                                        HStack(spacing: 4) {
                                            Image(systemName: "arrow.clockwise")
                                                .font(.system(size: 10.5, weight: .medium))
                                            Text(zh ? "拉取" : "Fetch")
                                                .font(.system(size: 11.5, weight: .medium))
                                        }
                                        .foregroundStyle(canFetchModels ? store.accent.textColor : MoriStyle.quiet)
                                        .padding(.horizontal, 8)
                                        .frame(height: 24)
                                        .background(canFetchModels ? store.accent.soft : MoriStyle.bubble, in: Capsule())
                                    }
                                    .buttonStyle(.plain)
                                    .disabled(!canFetchModels)
                                    .help(zh ? "从当前地址拉取可用模型列表" : "Fetch available models from URL")
                                }
                            }
                            .popover(isPresented: $showModelsPopover, arrowEdge: .bottom) {
                                MoriMacDiscoveredModelsPopover(
                                    discovery: discovery,
                                    selectedModel: model,
                                    accent: store.accent,
                                    zh: zh,
                                    onRefresh: { fetchAvailableModels() },
                                    onSelect: { picked in
                                        model = picked.id
                                        showModelsPopover = false
                                    }
                                )
                            }
                        }
                        if let err = discovery.errorMessage {
                            HStack(spacing: 12) {
                                Spacer().frame(width: 84)
                                Text(err)
                                    .font(.caption)
                                    .foregroundStyle(MoriStyle.danger)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        } else if !discovery.models.isEmpty {
                            HStack(spacing: 12) {
                                Spacer().frame(width: 84)
                                Button { showModelsPopover = true } label: {
                                    Text(zh ? "已拉取 \(discovery.models.count) 个可用模型 · 点击选择" : "Fetched \(discovery.models.count) models · Click to choose")
                                        .font(.caption)
                                        .foregroundStyle(store.accent.textColor)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                    picker(zh ? "数据范围" : "Data scope", [
                        ("full_trust", zh ? "完整信任（含私密）" : "Full trust"),
                        ("work_only", zh ? "工作区与公开" : "Workspace & public"),
                        ("public_only", zh ? "仅公开内容" : "Public only")
                    ], scope) { scope = $0 }
                    if role != .companion {
                        HStack {
                            Text(zh ? "允许跨服务商传输私密内容" : "Allow restricted data across providers")
                                .font(.system(size: 12.5)).foregroundStyle(MoriStyle.secondary)
                            Spacer()
                            Toggle("", isOn: $allowCrossRestricted).labelsHidden().toggleStyle(.switch).controlSize(.small)
                        }.frame(height: 32)
                    }
                    reasoningOverrideRow
                }
                if secret == "CUSTOM_RELAY_API_KEY" {
                    Text(zh ? "第三方接入共用一个密钥。保存新密钥会同时更新其他使用它的模型。" : "Third-party connections share a key. Replacing it affects all models using it.")
                        .font(.caption).foregroundStyle(MoriStyle.quiet).fixedSize(horizontal: false, vertical: true)
                }
            }
            if let failure { Text(failure).font(.caption).foregroundStyle(MoriStyle.danger).lineLimit(2) }
            HStack(spacing: 12) {
                Spacer()
                if saving { ProgressView().controlSize(.small) }
                Button(zh ? "取消" : "Cancel") { dismiss() }.buttonStyle(.plain).font(.system(size: 12.5)).foregroundStyle(MoriStyle.secondary)
                Button { save() } label: {
                    Text(zh ? "保存" : "Save").font(.system(size: 12.5, weight: .medium))
                        .padding(.horizontal, 16).frame(height: 31)
                        .foregroundStyle(valid ? MoriStyle.canvas : MoriStyle.quiet)
                        .background(valid ? MoriStyle.ink : MoriStyle.bubble, in: Capsule())
                }
                .buttonStyle(.plain).keyboardShortcut(.defaultAction).disabled(!valid)
            }.padding(.top, 6)
        }
        .padding(26).frame(width: 468).background(MoriStyle.canvas).foregroundStyle(MoriStyle.ink).tint(store.accent.color)
        .moriMenus(store: store, selection: $editorMenu)
        .interactiveDismissDisabled(saving).disabled(saving).onAppear(perform: load)
        .onChange(of: address) { _, _ in discovery.reset(); showModelsPopover = false }
        .onChange(of: dialect) { _, _ in discovery.reset(); showModelsPopover = false }
        .onChange(of: vendor) { _, _ in discovery.reset(); showModelsPopover = false }
        .onChange(of: custom) { _, _ in discovery.reset(); showModelsPopover = false }
        .onDisappear { discovery.cancel() }
        .alert(zh ? "清除所有共用此密钥的模型凭证？" : "Clear this key for all models using it?", isPresented: $confirmClear) {
            Button(zh ? "取消" : "Cancel", role: .cancel) {}
            Button(zh ? "清除" : "Clear", role: .destructive) { Task { await store.clearModelSecret(key: secret) } }
        }
    }

    private func field<C: View>(_ title: String, @ViewBuilder content: () -> C) -> some View {
        HStack(spacing: 12) {
            Text(title).font(.system(size: 12.5)).foregroundStyle(MoriStyle.secondary).frame(width: 84, alignment: .leading)
            content()
                .textFieldStyle(.plain).autocorrectionDisabled()
                .padding(.horizontal, 12).frame(height: 36)
                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
    }

    private func picker(_ title: String, _ options: [(String, String)], _ value: String, _ action: @escaping (String) -> Void) -> some View {
        HStack(spacing: 12) {
            Text(title).font(.system(size: 12.5)).foregroundStyle(MoriStyle.secondary).frame(width: 84, alignment: .leading)
            MoriMenuButton(items: options.map { id, label in
                MoriMenuItem(title: label, checked: id == value) { if id != value { action(id) } }
            }, width: 220, trailing: true) { _ in
                HStack {
                    Text(options.first { $0.0 == value }?.1 ?? value).font(.system(size: 13))
                    Spacer()
                    Image(systemName: "chevron.down").font(.system(size: 10, weight: .medium)).foregroundStyle(MoriStyle.quiet)
                }
                .padding(.horizontal, 12).frame(maxWidth: .infinity).frame(height: 36)
                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .contentShape(Rectangle())
            }
        }
    }

    @ViewBuilder
    private var reasoningOverrideRow: some View {
        let cap = store.reasoningCapability(forSlot: role.id)
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                Text(zh ? "思考档位" : "Thinking").font(.system(size: 12.5)).foregroundStyle(MoriStyle.secondary).frame(width: 84, alignment: .leading)
                HStack(spacing: 4) {
                    ForEach([(false, zh ? "自动识别" : "Auto"), (true, zh ? "自定义" : "Custom")], id: \.0) { isCustomOpt, title in
                        let active = useCustomReasoning == isCustomOpt
                        Button {
                            useCustomReasoning = isCustomOpt
                            if isCustomOpt && customEfforts.isEmpty && cap.isSupported {
                                customEfforts = Set(cap.supported)
                            }
                        } label: {
                            Text(title)
                                .font(.system(size: 12, weight: active ? .medium : .regular))
                                .foregroundStyle(active ? MoriStyle.ink : MoriStyle.secondary)
                                .padding(.horizontal, 10).frame(height: 28)
                                .background(active ? MoriStyle.elevated : .clear, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                                .contentShape(Rectangle())
                        }.buttonStyle(.plain)
                    }
                }
                .padding(3)
                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                Spacer()
            }
            if useCustomReasoning {
                HStack(spacing: 6) {
                    Spacer().frame(width: 90)
                    HStack(spacing: 5) {
                        ForEach(MoriEffortCatalog.allKeys, id: \.self) { effort in
                            let selected = customEfforts.contains(effort)
                            Button {
                                if selected { customEfforts.remove(effort) } else { customEfforts.insert(effort) }
                            } label: {
                                Text(MoriEffortCatalog.label(for: effort, zh: zh, compact: true))
                                    .font(.system(size: 11.5, weight: selected ? .medium : .regular))
                                    .foregroundStyle(selected ? MoriStyle.canvas : MoriStyle.secondary)
                                    .padding(.horizontal, 8).frame(height: 24)
                                    .background(selected ? store.accent.color : MoriStyle.surface, in: Capsule())
                            }.buttonStyle(.plain)
                        }
                    }
                }
                HStack(spacing: 12) {
                    Spacer().frame(width: 84)
                    Text(customEfforts.isEmpty
                         ? (zh ? "未勾选任何档位时将视为不支持思考的模型" : "Leave empty for non-reasoning models")
                         : (zh ? "将按所选档位动态显示思考拨盘" : "Depth dial adapts to selected levels"))
                        .font(.caption).foregroundStyle(MoriStyle.quiet)
                }
            } else {
                HStack(spacing: 12) {
                    Spacer().frame(width: 84)
                    Text(MoriEffortCatalog.summary(for: cap, zh: zh))
                        .font(.caption).foregroundStyle(MoriStyle.quiet)
                }
            }
        }
    }

    private func chooseProvider(_ id: String) {
        vendor = id; key = ""; model = ""; failure = nil
        dialect = id == "anthropic" ? "anthropic" : id == "openai" ? "openai_responses" : "chat_completions"
    }

    private func fetchAvailableModels() {
        discovery.fetch(
            store: store,
            protocolName: dialect,
            vendor: custom ? (dialect == "chat_completions" ? vendor : "custom_relay") : vendor,
            baseUrl: custom ? endpoint : "",
            secretName: secret,
            apiKey: key,
            slot: role.id,
            zh: zh
        ) {
            showModelsPopover = true
        }
    }

    private func load() {
        inherit = role != .companion && (info?.inherited ?? true)
        scope = info?.channelDataScope ?? (role == .companion ? "full_trust" : role == .worker ? "work_only" : "public_only")
        allowCrossRestricted = info?.allowCrossProviderRestricted ?? false
        if let customList = info?.reasoningSupportedEfforts {
            useCustomReasoning = true
            customEfforts = Set(MoriEffortCatalog.normalize(customList))
        } else if info?.reasoningCapability?.source == "custom" {
            useCustomReasoning = true
            customEfforts = Set(info?.reasoningCapability?.supported ?? [])
        } else {
            useCustomReasoning = false
            customEfforts = Set(store.reasoningCapability(forSlot: role.id).supported)
        }
        guard let info, !inherit, info.protocolName != "mock", info.isMock != true || info.protocolName != nil else { return }
        address = info.baseUrl ?? ""; model = info.model ?? ""
        custom = !address.isEmpty || info.vendor == "custom_relay"
        dialect = info.protocolName ?? "openai_responses"
        vendor = info.vendor ?? (custom ? "custom_relay" : dialect == "anthropic" ? "anthropic" : "openai")
    }

    private func save() {
        guard valid, !saving else { return }
        saving = true
        let hadCustom = info?.reasoningSupportedEfforts != nil || info?.reasoningCapability?.source == "custom"
        Task {
            let ok = await store.saveModelSlotConfig(
                slot: role.id, protocolName: dialect, vendor: dialect == "chat_completions" ? vendor : nil,
                model: model, baseUrl: custom ? endpoint : "", secretName: secret, apiKey: key, inheritCompanion: inherit,
                channelDataScope: scope, allowCrossProviderRestricted: role == .companion ? nil : allowCrossRestricted,
                reasoningSupportedEfforts: useCustomReasoning ? MoriEffortCatalog.normalize(Array(customEfforts)) : nil,
                clearCustomReasoningEfforts: !useCustomReasoning && hadCustom
            )
            saving = false
            if ok { key = ""; dismiss() } else { failure = store.toastMessage ?? (zh ? "未能保存，请重试。" : "Unable to save. Try again.") }
        }
    }
}

// MARK: - Provider Credential & Quick-Assign Sheet (from 设置 → 模型 → 服务商)

private struct MoriProviderDetailSheet: View {
    @ObservedObject var store: CompanionStore
    let entry: MoriProviderEntry
    @Environment(\.dismiss) private var dismiss
    @State private var sheetMenu: UUID?
    @State private var targetRole: MoriModelRole = .companion
    @State private var dialect: String = "openai_responses"
    @State private var vendor: String = "openai"
    @State private var baseUrl: String = ""
    @State private var model: String = ""
    @State private var apiKey: String = ""
    @State private var revealKey = false
    @State private var saving = false
    @State private var confirmClear = false
    @State private var feedback: String?
    @State private var isError = false
    @StateObject private var discovery = MoriModelDiscoveryState()
    @State private var showModelsPopover = false

    private var zh: Bool { store.language == .zh }
    private var secretStatus: ProviderSecretStatusDTO? { store.providerSecrets[entry.secretName] }
    private var hasSavedKey: Bool {
        secretStatus?.present == true || store.modelSlots.values.contains { $0.secretName == entry.secretName && $0.secretPresent == true }
    }
    private var cleanURL: String { baseUrl.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var cleanModel: String { model.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var cleanKey: String { apiKey.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var urlValid: Bool {
        guard entry == .custom && !cleanURL.isEmpty else { return true }
        guard let url = URL(string: cleanURL), let host = url.host, !host.isEmpty,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              url.scheme == "https" || (url.scheme == "http" && ["localhost", "127.0.0.1"].contains(host)) else { return false }
        return true
    }
    private var canApplyModel: Bool {
        !cleanModel.isEmpty && cleanModel.count <= 120 && urlValid && (hasSavedKey || !cleanKey.isEmpty) && store.connectionState.isConnected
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

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 10) {
                Image(systemName: entry.symbol).font(.system(size: 16, weight: .light)).foregroundStyle(store.accent.textColor)
                VStack(alignment: .leading, spacing: 2) {
                    Text(entry.title(zh)).font(.system(size: 17, weight: .semibold))
                    Text(entry.subtitle(zh)).font(.system(size: 11.5)).foregroundStyle(MoriStyle.quiet)
                }
                Spacer()
                MoriIconButton(symbol: "xmark", label: zh ? "关闭" : "Close") { dismiss() }.keyboardShortcut(.cancelAction)
            }

            // Section 1: Keychain API Key
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text("API Key").font(.system(size: 12, weight: .medium)).foregroundStyle(MoriStyle.quiet)
                    Spacer()
                    if hasSavedKey {
                        HStack(spacing: 6) {
                            Circle().fill(store.accent.color).frame(width: 5, height: 5)
                            Text(secretStatus?.maskedPreview ?? (zh ? "已保存在钥匙串" : "Saved in Keychain"))
                                .font(.system(size: 11.5, design: .monospaced)).foregroundStyle(MoriStyle.secondary)
                            Button(zh ? "清除" : "Clear") { confirmClear = true }
                                .buttonStyle(.plain).font(.system(size: 11.5)).foregroundStyle(MoriStyle.quiet)
                        }
                    } else {
                        Text(zh ? "尚未配置" : "Not configured").font(.system(size: 11.5)).foregroundStyle(MoriStyle.quiet)
                    }
                }
                HStack(spacing: 6) {
                    Group {
                        if revealKey { TextField(hasSavedKey ? (zh ? "输入新密钥以替换" : "Enter new key to replace") : (zh ? "输入 API Key" : "Enter API key"), text: $apiKey) }
                        else { SecureField(hasSavedKey ? (zh ? "输入新密钥以替换" : "Enter new key to replace") : (zh ? "输入 API Key" : "Enter API key"), text: $apiKey) }
                    }
                    .textFieldStyle(.plain).autocorrectionDisabled()
                    Button { revealKey.toggle() } label: {
                        Image(systemName: revealKey ? "eye.slash" : "eye").font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
                    }.buttonStyle(.plain)
                }
                .padding(.horizontal, 12).frame(height: 36)
                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }

            MoriStyle.line.frame(height: 0.5)

            // Section 2: Quick-apply to a role slot
            VStack(alignment: .leading, spacing: 10) {
                Text(zh ? "应用到模型槽位" : "Apply to slot").font(.system(size: 12, weight: .medium)).foregroundStyle(MoriStyle.quiet)
                MoriTabs(
                    titles: MoriModelRole.allCases.map { $0.title(zh) },
                    index: MoriModelRole.allCases.firstIndex(of: targetRole) ?? 0,
                    accent: store.accent.color
                ) { idx in
                    targetRole = MoriModelRole.allCases[idx]
                    loadMatchingSlot(targetRole)
                }

                if entry == .openai || entry == .custom {
                    let protocols: [(String, String)] = entry == .openai
                        ? [("openai_responses", "Responses"), ("chat_completions", "Chat Completions")]
                        : [("chat_completions", "Chat Completions"), ("openai_responses", "Responses"), ("anthropic", "Anthropic Messages")]
                    pickerRow(zh ? "接口协议" : "Protocol", protocols, dialect) { dialect = $0 }
                }
                if entry == .custom && dialect == "chat_completions" {
                    let vendors: [(String, String)] = [
                        ("custom_relay", zh ? "通用中转" : "Generic Relay"),
                        ("deepseek", "DeepSeek"),
                        ("openrouter", "OpenRouter"),
                        ("openai", "OpenAI"),
                        ("gemini", "Gemini")
                    ]
                    pickerRow(zh ? "兼容格式" : "Format", vendors, vendor) { vendor = $0 }
                }
                if entry == .custom {
                    inputRow("Base URL") { TextField("https://api.example.com/v1", text: $baseUrl) }
                }
                VStack(alignment: .leading, spacing: 5) {
                    inputRow(zh ? "模型 ID" : "Model ID") {
                        HStack(spacing: 6) {
                            TextField(modelPlaceholder, text: $model)
                            if discovery.isLoading {
                                ProgressView().controlSize(.mini)
                            } else if !discovery.models.isEmpty {
                                Button {
                                    showModelsPopover.toggle()
                                } label: {
                                    HStack(spacing: 3) {
                                        Text("\(discovery.models.count)")
                                            .font(.system(size: 11.5, weight: .medium, design: .monospaced))
                                        Image(systemName: "chevron.down")
                                            .font(.system(size: 9.5, weight: .semibold))
                                    }
                                    .foregroundStyle(store.accent.textColor)
                                    .padding(.horizontal, 7)
                                    .frame(height: 24)
                                    .background(store.accent.soft, in: Capsule())
                                }
                                .buttonStyle(.plain)
                                .help(zh ? "选择已拉取的模型" : "Pick from fetched models")
                                Button {
                                    fetchAvailableModels()
                                } label: {
                                    Image(systemName: "arrow.clockwise")
                                        .font(.system(size: 11.5))
                                        .foregroundStyle(MoriStyle.quiet)
                                }
                                .buttonStyle(.plain)
                                .disabled(!canFetchModels)
                                .help(zh ? "重新从 URL 拉取模型" : "Re-fetch models from URL")
                            } else {
                                Button {
                                    fetchAvailableModels()
                                } label: {
                                    HStack(spacing: 4) {
                                        Image(systemName: "arrow.clockwise")
                                            .font(.system(size: 10.5, weight: .medium))
                                        Text(zh ? "拉取" : "Fetch")
                                            .font(.system(size: 11.5, weight: .medium))
                                    }
                                    .foregroundStyle(canFetchModels ? store.accent.textColor : MoriStyle.quiet)
                                    .padding(.horizontal, 8)
                                    .frame(height: 24)
                                    .background(canFetchModels ? store.accent.soft : MoriStyle.bubble, in: Capsule())
                                }
                                .buttonStyle(.plain)
                                .disabled(!canFetchModels)
                                .help(zh ? "从当前地址拉取可用模型列表" : "Fetch available models from URL")
                            }
                        }
                        .popover(isPresented: $showModelsPopover, arrowEdge: .bottom) {
                            MoriMacDiscoveredModelsPopover(
                                discovery: discovery,
                                selectedModel: model,
                                accent: store.accent,
                                zh: zh,
                                onRefresh: { fetchAvailableModels() },
                                onSelect: { picked in
                                    model = picked.id
                                    showModelsPopover = false
                                }
                            )
                        }
                    }
                    if let err = discovery.errorMessage {
                        HStack(spacing: 12) {
                            Spacer().frame(width: 80)
                            Text(err)
                                .font(.caption)
                                .foregroundStyle(MoriStyle.danger)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    } else if !discovery.models.isEmpty {
                        HStack(spacing: 12) {
                            Spacer().frame(width: 80)
                            Button { showModelsPopover = true } label: {
                                Text(zh ? "已拉取 \(discovery.models.count) 个可用模型 · 点击选择" : "Fetched \(discovery.models.count) models · Click to choose")
                                    .font(.caption)
                                    .foregroundStyle(store.accent.textColor)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }

            if !store.connectionState.isConnected {
                Text(zh ? "当前未连接本地服务，请先在「设备与连接」确认服务已启动。" : "Local backend offline. Check Connection settings.")
                    .font(.caption).foregroundStyle(MoriStyle.danger)
            } else if let feedback {
                Text(feedback).font(.caption).foregroundStyle(isError ? MoriStyle.danger : store.accent.textColor)
            }

            HStack(spacing: 12) {
                if canSaveKeyOnly && cleanModel.isEmpty {
                    Button(zh ? "仅保存密钥" : "Save key only") { saveKeyOnly() }
                        .buttonStyle(.plain).font(.system(size: 12.5)).foregroundStyle(store.accent.textColor)
                }
                Spacer()
                if saving { ProgressView().controlSize(.small) }
                Button(zh ? "取消" : "Cancel") { dismiss() }
                    .buttonStyle(.plain).font(.system(size: 12.5)).foregroundStyle(MoriStyle.secondary)
                Button { applyToSlot() } label: {
                    Text(cleanModel.isEmpty ? (zh ? "保存密钥" : "Save key") : (zh ? "保存并应用到\(targetRole.title(zh))" : "Save & apply"))
                        .font(.system(size: 12.5, weight: .medium))
                        .padding(.horizontal, 16).frame(height: 31)
                        .foregroundStyle((cleanModel.isEmpty ? canSaveKeyOnly : canApplyModel) ? MoriStyle.canvas : MoriStyle.quiet)
                        .background((cleanModel.isEmpty ? canSaveKeyOnly : canApplyModel) ? MoriStyle.ink : MoriStyle.bubble, in: Capsule())
                }
                .buttonStyle(.plain).keyboardShortcut(.defaultAction)
                .disabled(cleanModel.isEmpty ? !canSaveKeyOnly : !canApplyModel)
            }.padding(.top, 4)
        }
        .padding(26).frame(width: 472).background(MoriStyle.canvas).foregroundStyle(MoriStyle.ink).tint(store.accent.color)
        .moriMenus(store: store, selection: $sheetMenu)
        .interactiveDismissDisabled(saving).disabled(saving)
        .onAppear {
            dialect = entry.defaultDialect
            vendor = entry.defaultVendor
            loadMatchingSlot(targetRole)
        }
        .onChange(of: baseUrl) { _, _ in discovery.reset(); showModelsPopover = false }
        .onChange(of: dialect) { _, _ in discovery.reset(); showModelsPopover = false }
        .onChange(of: vendor) { _, _ in discovery.reset(); showModelsPopover = false }
        .onDisappear { discovery.cancel() }
        .alert(zh ? "清除此服务商在钥匙串中保存的密钥？" : "Clear this provider's saved key?", isPresented: $confirmClear) {
            Button(zh ? "取消" : "Cancel", role: .cancel) {}
            Button(zh ? "清除" : "Clear", role: .destructive) {
                Task {
                    await store.clearModelSecret(key: entry.secretName)
                    feedback = zh ? "已清除密钥" : "Key cleared"; isError = false
                }
            }
        }
    }

    private var modelPlaceholder: String {
        switch entry {
        case .openai: return "gpt-5 / gpt-4.1"
        case .anthropic: return "claude-sonnet-4-6"
        case .gemini: return "gemini-2.5-pro"
        case .custom: return "deepseek-chat / claude-sonnet-4-6"
        }
    }

    private func inputRow<C: View>(_ label: String, @ViewBuilder content: () -> C) -> some View {
        HStack(spacing: 12) {
            Text(label).font(.system(size: 12.5)).foregroundStyle(MoriStyle.secondary).frame(width: 80, alignment: .leading)
            content()
                .textFieldStyle(.plain).autocorrectionDisabled()
                .padding(.horizontal, 12).frame(height: 36)
                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
    }

    private func pickerRow(_ label: String, _ options: [(String, String)], _ value: String, _ onChange: @escaping (String) -> Void) -> some View {
        HStack(spacing: 12) {
            Text(label).font(.system(size: 12.5)).foregroundStyle(MoriStyle.secondary).frame(width: 80, alignment: .leading)
            MoriMenuButton(items: options.map { id, title in
                MoriMenuItem(title: title, checked: id == value) { if id != value { onChange(id) } }
            }, width: 220, trailing: true) { _ in
                HStack {
                    Text(options.first { $0.0 == value }?.1 ?? value).font(.system(size: 13))
                    Spacer()
                    Image(systemName: "chevron.down").font(.system(size: 10, weight: .medium)).foregroundStyle(MoriStyle.quiet)
                }
                .padding(.horizontal, 12).frame(maxWidth: .infinity).frame(height: 36)
                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .contentShape(Rectangle())
            }
        }
    }

    private func loadMatchingSlot(_ role: MoriModelRole) {
        guard let info = store.modelSlots[role.id], info.inherited != true, info.secretName == entry.secretName else {
            return
        }
        if let p = info.protocolName, p != "mock" { dialect = p }
        if let v = info.vendor, !v.isEmpty { vendor = v }
        if let u = info.baseUrl { baseUrl = u }
        if let m = info.model { model = m }
    }

    private func fetchAvailableModels() {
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
            showModelsPopover = true
        }
    }

    private func saveKeyOnly() {
        guard canSaveKeyOnly, !saving else { return }
        saving = true; feedback = nil; isError = false
        Task {
            let ok = await store.saveModelSecretOnly(key: entry.secretName, value: cleanKey)
            saving = false
            if ok { apiKey = ""; feedback = zh ? "密钥已存入钥匙串" : "Key saved"; isError = false }
            else { feedback = store.toastMessage ?? (zh ? "保存失败" : "Failed to save"); isError = true }
        }
    }

    private func applyToSlot() {
        if cleanModel.isEmpty { saveKeyOnly(); return }
        guard canApplyModel, !saving else { return }
        saving = true; feedback = nil; isError = false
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
            if ok { apiKey = ""; dismiss() }
            else { feedback = store.toastMessage ?? (zh ? "保存失败，请检查配置" : "Unable to save"); isError = true }
        }
    }
}

import SwiftUI

struct HubSettingsView<CaptureSection: View>: View {
    @ObservedObject var store: CompanionStore
    @ViewBuilder let captureSection: () -> CaptureSection

    #if os(macOS)
    @AppStorage("mori.minimal") private var minimal = false
    @AppStorage("mori.multi") private var multi = true
    #endif
    @State private var serverDraft: String = ""
    @State private var tokenDraft: String = ""
    @State private var isModelConfigPresented: Bool = false
    private var isZh: Bool { store.language == .zh }

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            section(isZh ? "模型与连接" : "Model & Connection") {
                row(isZh ? "模型与 API" : "Model & API", subtitle: endpointSummary) {
                    HStack(spacing: 8) {
                        Text(store.primaryModelName).font(.system(size: 12, design: .monospaced)).foregroundStyle(ChromaticPalette.fgSecondary).lineLimit(1)
                        Button { ChromaticHaptics.light(); isModelConfigPresented = true } label: {
                            Text(isZh ? "配置" : "Configure").font(.system(size: 11.5, weight: .medium)).foregroundStyle(ChromaticPalette.fgPrimary)
                                .padding(.horizontal, 11).frame(height: 26).background(Capsule().fill(ChromaticPalette.bgWell))
                        }
                        .buttonStyle(.plain)
                    }
                }
                hairline
                let compCap = store.reasoningCapability(forSlot: "companion")
                let workerCap = store.reasoningCapability(forSlot: "worker")
                row(
                    isZh ? "主对话思考深度" : "Companion Reasoning",
                    subtitle: !compCap.isSupported
                        ? (isZh ? "当前模型不支持思考深度调节" : "Not supported by the active model")
                        : (!compCap.supportsOff
                            ? (isZh ? "当前模型不支持关闭思考" : "This model always uses thinking")
                            : (isZh ? "关闭可降低延迟，中/高档开启深度推理" : "Reasoning effort for main chat"))
                ) {
                    effortPicker(selection: store.companionReasoningEffort, capability: compCap) { next in
                        Task { await store.setReasoningEffort(next, forSlot: "companion") }
                    }
                }
                hairline
                row(
                    isZh ? "后台 Worker 思考深度" : "Worker Reasoning",
                    subtitle: !workerCap.isSupported
                        ? (isZh ? "当前模型不支持思考深度调节" : "Not supported by the worker model")
                        : (!workerCap.supportsOff
                            ? (isZh ? "当前模型不支持关闭思考" : "This model always uses thinking")
                            : (isZh ? "用于多步骤后台任务推理" : "Reasoning effort for background workers"))
                ) {
                    effortPicker(selection: store.workerReasoningEffort, capability: workerCap) { next in
                        Task { await store.setReasoningEffort(next, forSlot: "worker") }
                    }
                }
                hairline
                fieldRow(isZh ? "服务地址" : "Backend URL", subtitle: connectionSubtitle) {
                    HStack(spacing: 6) {
                        serverURLField
                        Button { saveAndConnect() } label: {
                            Text(store.connectionState == .connecting ? (isZh ? "连接中…" : "Connecting…") : (isZh ? "连接" : "Connect"))
                                .font(.system(size: 11.5, weight: .medium)).foregroundStyle(ChromaticPalette.fgOnAccent)
                                .padding(.horizontal, 11).frame(height: 28).background(Capsule().fill(store.accent.color.opacity(store.connectionState == .connecting ? 0.65 : 1)))
                        }
                        .buttonStyle(.plain).disabled(store.connectionState == .connecting)
                    }
                }
                hairline
                fieldRow(isZh ? "访问密钥 (API Token)" : "API Token", subtitle: store.apiToken.isEmpty ? (isZh ? "本机可留空；公网隧道必填（存钥匙串）" : "Optional locally; required for tunnel") : (isZh ? "已保存在本机钥匙串" : "Saved in Keychain")) {
                    HStack(spacing: 6) {
                        apiTokenField
                        if !tokenDraft.isEmpty || !store.apiToken.isEmpty {
                            Button {
                                tokenDraft = ""
                                store.apiToken = ""
                                Task { await store.bootstrapAndConnect() }
                            } label: {
                                Text(isZh ? "清除" : "Clear").font(.system(size: 11, weight: .medium)).foregroundStyle(ChromaticPalette.fgSecondary)
                                    .padding(.horizontal, 9).frame(height: 28).background(Capsule().fill(ChromaticPalette.bgWell))
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }

            section(isZh ? "通知与 Bark 推送" : "Notifications & Bark") {
                #if os(macOS)
                row(isZh ? "macOS 桌面通知" : "macOS notifications", subtitle: nil) {
                    toggleSwitch(isOn: store.macNotificationsEnabled) { store.macNotificationsEnabled.toggle() }
                }
                hairline
                #endif
                if let settings = store.barkSettings {
                    BarkSettingsForm(store: store, draft: settings).id(store.serverURL)
                } else {
                    Text(isZh ? "未读取到 Bark 设置，请检查后端连接。" : "Bark settings unavailable. Check your connection.")
                        .font(.caption).foregroundStyle(ChromaticPalette.fgMuted).padding(.vertical, 12)
                }
            }

            browserSection

            section(isZh ? "外观与运行控制" : "Appearance & Safety") {
                row(isZh ? "点缀色" : "Accent", subtitle: store.accent.displayNameZh) {
                    HStack(spacing: 8) {
                        ForEach(ChromaticAccent.allCases) { item in
                            Button { ChromaticHaptics.soft(); store.accent = item } label: {
                                Circle().fill(item.color).frame(width: 18, height: 18).padding(2)
                                    .overlay(Circle().strokeBorder(store.accent == item ? ChromaticPalette.fgPrimary : .clear, lineWidth: 1.6))
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                hairline
                #if os(macOS)
                row(isZh ? "简约卡片" : "Minimal cards", subtitle: nil) { Toggle("", isOn: $minimal).labelsHidden().toggleStyle(.switch) }
                hairline
                row(isZh ? "多色细节" : "Multicolor details", subtitle: nil) { Toggle("", isOn: $multi).labelsHidden().toggleStyle(.switch) }
                hairline
                #endif
                row(isZh ? "界面语言" : "Language", subtitle: nil) {
                    segmented(store.language.rawValue, [("zh", "中文"), ("en", "EN")]) { next in
                        if let lang = AppLanguage(rawValue: next) { store.language = lang }
                    }
                }
                hairline
                row(isZh ? "暂停所有后台事务" : "Pause Background Work", subtitle: isZh ? "开启后立即暂停运行中的 Worker 并阻止新任务启动" : "Immediately pauses active workers and blocks new spawns") {
                    toggleSwitch(isOn: store.backgroundPaused) { Task { await store.toggleBackgroundPause() } }
                        .disabled(store.isUpdatingSystemState).opacity(store.isUpdatingSystemState ? 0.6 : 1)
                }
            }

            captureSection()
        }
        .onAppear { serverDraft = store.serverURL; tokenDraft = store.apiToken }
        .sheet(isPresented: $isModelConfigPresented) { ModelConfigSheetView(store: store) }
    }

    private var browserSection: some View {
        let status = store.browserStatus
        let available = status?.available == true
        let adapter = status?.adapter ?? "ego_lite"
        let missing = isZh ? "未检测到 ego-browser" : "ego-browser not detected"
        let unknown = isZh ? "无法读取状态，请检查后端连接或版本。" : "Check backend connection or version."
        return section(isZh ? "浏览器控制" : "Browser Control") {
            row(adapter == "ego_lite" ? "Ego Lite" : adapter,
                subtitle: available ? status?.version : (status == nil ? unknown : (isZh ? status?.detail ?? missing : missing))) {
                Circle().fill(available ? Color.green : Color.orange).frame(width: 8, height: 8)
                    .accessibilityLabel(available ? (isZh ? "可用" : "Available") : (isZh ? "不可用" : "Unavailable"))
                Button { Task { await store.refreshBrowserSettings() } } label: {
                    Image(systemName: "arrow.clockwise").foregroundStyle(ChromaticPalette.fgMuted).padding(6)
                }
                .buttonStyle(.plain).accessibilityLabel(isZh ? "刷新浏览器状态" : "Refresh browser status")
            }
            hairline
            browserPolicyRow(store.browserReadPolicy, interaction: false)
            hairline
            browserPolicyRow(store.browserActPolicy, interaction: true)
            Text(isZh ? "登录、验证码、二次验证和支付始终交由你在浏览器中完成。" : "You handle sign-in, CAPTCHA, 2FA and payments in the browser.")
                .font(.caption).foregroundStyle(ChromaticPalette.fgMuted).fixedSize(horizontal: false, vertical: true).padding(.bottom, 8)
        }
        .disabled(store.isUpdatingBrowserPolicy).opacity(store.isUpdatingBrowserPolicy ? 0.65 : 1)
    }

    private func browserPolicyRow(_ policy: ToolDescriptorSummaryDTO?, interaction: Bool) -> some View {
        let title = interaction ? (isZh ? "网页交互" : "Interaction") : (isZh ? "读取与快照" : "Read & snapshot")
        let auto = ("auto_allow", isZh ? "自动" : "Auto")
        let ask = ("single_approval", isZh ? "审批" : "Ask")
        let off = ("deny", isZh ? "禁用" : "Off")
        return row(title, subtitle: interaction ? "browser_act" : "browser_read") {
            if let policy {
                let mode = policy.enabled ? policy.effectiveMode : "deny"
                segmented(mode, interaction ? [ask, auto, off] : [auto, ask, off]) { next in
                    if next != mode { Task { await store.updateBrowserToolPolicy(toolName: policy.name, mode: next) } }
                }
            } else {
                Text(isZh ? "不可用" : "Unavailable").font(.caption).foregroundStyle(ChromaticPalette.fgMuted)
            }
        }
    }

    private var connectionSubtitle: String {
        switch store.connectionState {
        case .connected: return isZh ? "已连接" : "Connected"
        case .connecting: return isZh ? "连接中…" : "Connecting…"
        case .offline(let reason):
            let short = reason.trimmingCharacters(in: .whitespacesAndNewlines)
            if short.isEmpty { return isZh ? "离线" : "Offline" }
            return isZh ? "离线 · \(short)" : "Offline · \(short)"
        }
    }

    private func saveAndConnect() {
        let clean = serverDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        NativeKeyboard.dismiss()
        store.serverURL = clean
        store.apiToken = tokenDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        Task { await store.bootstrapAndConnect() }
    }

    @ViewBuilder
    private var serverURLField: some View {
        let base = TextField("http://127.0.0.1:3789", text: $serverDraft)
            .textFieldStyle(.plain)
            .font(.system(size: 12, design: .monospaced))
            .foregroundStyle(ChromaticPalette.fgPrimary)
            .autocorrectionDisabled(true)
            .onSubmit { saveAndConnect() }
            .padding(.horizontal, 9)
        #if os(iOS)
        base.textInputAutocapitalization(.never).keyboardType(.URL)
            .frame(maxWidth: .infinity, minHeight: 32, maxHeight: 32)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(ChromaticPalette.bgCanvas).overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(ChromaticPalette.hairline, lineWidth: 1)))
        #else
        base.frame(minWidth: 160, maxWidth: 220, minHeight: 28, maxHeight: 28)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(ChromaticPalette.bgCanvas).overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(ChromaticPalette.hairline, lineWidth: 1)))
        #endif
    }

    @ViewBuilder
    private var apiTokenField: some View {
        let base = SecureField(isZh ? "与 ASSISTANT_API_TOKEN 一致" : "Bearer token", text: $tokenDraft)
            .textFieldStyle(.plain)
            .font(.system(size: 12, design: .monospaced))
            .foregroundStyle(ChromaticPalette.fgPrimary)
            .autocorrectionDisabled(true)
            .onSubmit { saveAndConnect() }
            .padding(.horizontal, 9)
        #if os(iOS)
        base.textInputAutocapitalization(.never)
            .frame(maxWidth: .infinity, minHeight: 32, maxHeight: 32)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(ChromaticPalette.bgCanvas).overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(ChromaticPalette.hairline, lineWidth: 1)))
        #else
        base.frame(minWidth: 160, maxWidth: 220, minHeight: 28, maxHeight: 28)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(ChromaticPalette.bgCanvas).overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(ChromaticPalette.hairline, lineWidth: 1)))
        #endif
    }

    @ViewBuilder
    private func fieldRow<C: View>(_ title: String, subtitle: String?, @ViewBuilder control: () -> C) -> some View {
        #if os(iOS)
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 13, weight: .medium)).foregroundStyle(ChromaticPalette.fgPrimary)
                if let subtitle, !subtitle.isEmpty { Text(subtitle).font(.system(size: 11)).foregroundStyle(ChromaticPalette.fgMuted).lineLimit(2) }
            }
            control()
        }
        .padding(.vertical, 10)
        #else
        row(title, subtitle: subtitle, control: control)
        #endif
    }

    private var endpointSummary: String? {
        guard let c = store.modelSlots["companion"] else { return nil }
        return [c.protocolName, c.baseUrl].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    private func section<C: View>(_ title: String, @ViewBuilder content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.system(size: 12, weight: .semibold)).foregroundStyle(ChromaticPalette.fgMuted).padding(.leading, 4)
            VStack(spacing: 0) { content() }
                .padding(.horizontal, 16).padding(.vertical, 6)
                .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)
        }
    }

    private func row<C: View>(_ title: String, subtitle: String?, @ViewBuilder control: () -> C) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 13, weight: .medium)).foregroundStyle(ChromaticPalette.fgPrimary)
                if let subtitle, !subtitle.isEmpty { Text(subtitle).font(.system(size: 11)).foregroundStyle(ChromaticPalette.fgMuted).lineLimit(1) }
            }
            Spacer(minLength: 8)
            control()
        }
        .padding(.vertical, 10)
    }

    private var hairline: some View { Rectangle().fill(ChromaticPalette.hairline).frame(height: 1) }

    @ViewBuilder
    private func effortPicker(
        selection: String,
        capability: MoriReasoningCapability,
        onSelect: @escaping (String) -> Void
    ) -> some View {
        if capability.isSupported {
            let compact = capability.supported.count >= 5
            let labels = MoriEffortCatalog.labels(for: capability, zh: isZh, compact: compact)
            let options = Array(zip(capability.supported, labels))
            let clamped = MoriEffortCatalog.clampedEffort(selection, in: capability)
            segmented(clamped, options, onSelect: onSelect)
        } else {
            Text(isZh ? "无思考档位" : "Not supported")
                .font(.system(size: 11.5))
                .foregroundStyle(ChromaticPalette.fgMuted)
        }
    }

    private func segmented(_ selection: String, _ options: [(String, String)], onSelect: @escaping (String) -> Void) -> some View {
        HStack(spacing: 2) {
            ForEach(options, id: \.0) { id, label in
                let active = selection == id
                Button { ChromaticHaptics.soft(); onSelect(id) } label: {
                    Text(label).font(.system(size: 11, weight: active ? .semibold : .medium))
                        .foregroundStyle(active ? ChromaticPalette.fgPrimary : ChromaticPalette.fgSecondary)
                        .padding(.horizontal, 9).frame(height: 24)
                        .background(Capsule().fill(active ? ChromaticPalette.bgWhite : .clear).shadow(color: active ? Color(hex: 0x141822).opacity(0.08) : .clear, radius: 2, x: 0, y: 1))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(2.5).background(Capsule().fill(ChromaticPalette.bgWell))
    }

    private func toggleSwitch(isOn: Bool, action: @escaping () -> Void) -> some View {
        Button { ChromaticHaptics.soft(); action() } label: {
            ZStack(alignment: isOn ? .trailing : .leading) {
                Capsule().fill(isOn ? store.accent.color : Color(hex: 0xD6DAE2)).frame(width: 36, height: 21)
                Circle().fill(Color.white).frame(width: 17, height: 17).shadow(color: Color(hex: 0x141822).opacity(0.14), radius: 2, x: 0, y: 1).padding(2)
            }
            .animation(.spring(response: 0.22, dampingFraction: 0.78), value: isOn)
        }
        .buttonStyle(.plain)
    }
}

// MARK: - Model Slot, Base URL & Keychain API Key Sheet

struct ModelConfigSheetView: View {
    @ObservedObject var store: CompanionStore
    @Environment(\.dismiss) private var dismiss

    @State private var selectedSlot = "companion"
    @State private var inheritCompanion = false
    @State private var protocolName = "openai_responses"
    @State private var vendor = "openai"
    @State private var modelName = ""
    @State private var baseUrl = ""
    @State private var secretName = "OPENAI_API_KEY"
    @State private var apiKeyDraft = ""
    @State private var revealKey = false
    @State private var isSaving = false

    private var isZh: Bool { store.language == .zh }
    private var currentSlot: ModelSlotInfoDTO? { store.modelSlots[selectedSlot] }
    #if os(macOS)
    @State private var custom = false
    @State private var confirmRemoval = false
    private var officialKey: String {
        if protocolName == "anthropic" { return "ANTHROPIC_API_KEY" }
        if protocolName == "chat_completions" {
            if vendor == "gemini" { return "GEMINI_API_KEY" }
            if vendor != "openai" { return "CUSTOM_RELAY_API_KEY" }
        }
        return "OPENAI_API_KEY"
    }
    private func changeProvider() {
        secretName = custom ? "CUSTOM_RELAY_API_KEY" : officialKey
        apiKeyDraft = ""; revealKey = false
    }
    #endif
    private var canSave: Bool {
        if selectedSlot != "companion" && inheritCompanion { return true }
        #if os(macOS)
        if custom {
            guard let url = URL(string: baseUrl.trimmingCharacters(in: .whitespacesAndNewlines)),
                  let host = url.host, !host.isEmpty, url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
                  url.scheme == "https" || (url.scheme == "http" && ["localhost", "127.0.0.1"].contains(host)) else { return false }
        }
        #endif
        return !modelName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(isZh ? "模型与 API 凭证" : "Model & API Credentials").font(.system(size: 15.5, weight: .semibold)).foregroundStyle(ChromaticPalette.fgPrimary)
                    #if os(iOS)
                    Text(isZh ? "API Key 写入本机钥匙串（Keychain），永不落盘明文" : "API keys stored in macOS Keychain").font(.system(size: 11.5)).foregroundStyle(ChromaticPalette.fgMuted)
                    #endif
                }
                Spacer()
                Button { dismiss() } label: {
                    Image(systemName: "xmark").font(.system(size: 11.5, weight: .semibold)).foregroundStyle(ChromaticPalette.fgMuted)
                        .frame(width: 28, height: 28).background(Circle().fill(ChromaticPalette.bgWell))
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 22).padding(.top, 18).padding(.bottom, 12)

            pillTabs(selectedSlot, [("companion", isZh ? "主对话" : "Companion"), ("worker", "Worker"), ("utility", "Utility")]) { id in
                selectedSlot = id; loadSlot(id)
            }
            .padding(.horizontal, 22).padding(.bottom, 12)
            Rectangle().fill(ChromaticPalette.hairline).frame(height: 1)

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 14) {
                    if selectedSlot != "companion" {
                        Toggle(isZh ? "跟随主对话模型配置" : "Inherit Companion Model", isOn: $inheritCompanion)
                            .font(.system(size: 13, weight: .medium)).tint(store.accent.color)
                    }
                    if !inheritCompanion || selectedSlot == "companion" {
                        #if os(macOS)
                        labeled(isZh ? "接入方式" : "Connection") {
                            pillTabs(custom ? "custom" : "official", [("official", isZh ? "官方 API Key" : "Official API key"), ("custom", isZh ? "自定义地址" : "Custom URL")]) { id in
                                guard custom != (id == "custom") else { return }
                                custom = id == "custom"; baseUrl = ""
                                if !custom && vendor == "custom_relay" { vendor = "openai" }
                                changeProvider()
                            }
                        }
                        #endif
                        labeled(isZh ? "接口协议" : "Protocol") {
                            pillTabs(protocolName, [("openai_responses", "Responses"), ("chat_completions", "Chat Completions"), ("anthropic", "Anthropic")]) { id in
                                protocolName = id
                                #if os(macOS)
                                changeProvider()
                                #else
                                if id == "anthropic" && secretName == "OPENAI_API_KEY" { secretName = "ANTHROPIC_API_KEY" }
                                #endif
                            }
                        }
                        if protocolName == "chat_completions" {
                            labeled(isZh ? "供应商适配" : "Vendor") {
                                #if os(macOS)
                                let vendors = [("openai", "OpenAI"), ("deepseek", "DeepSeek"), ("gemini", "Gemini"), ("openrouter", "OpenRouter")]
                                pillTabs(vendor, custom ? vendors + [("custom_relay", isZh ? "中转" : "Relay")] : vendors) { vendor = $0; changeProvider() }
                                #else
                                pillTabs(vendor, [("openai", "OpenAI"), ("deepseek", "DeepSeek"), ("gemini", "Gemini"), ("openrouter", "OpenRouter"), ("custom_relay", isZh ? "中转" : "Relay")]) { vendor = $0 }
                                #endif
                            }
                        }
                        #if os(macOS)
                        if custom {
                            labeled("Base URL") { monoField("https://…", text: $baseUrl) }
                                .onChange(of: baseUrl) { _, url in
                                    if url != currentSlot?.baseUrl && secretName != "CUSTOM_RELAY_API_KEY" { changeProvider() }
                                }
                        }
                        #else
                        labeled("Base URL") { monoField("https://api.openai.com/v1", text: $baseUrl) }
                        #endif
                        labeled(isZh ? "模型名称 (Model)" : "Model Name") { monoField("gpt-5 / claude-sonnet-4-6", text: $modelName) }
                        VStack(alignment: .leading, spacing: 8) {
                            HStack {
                                #if os(macOS)
                                Text(secretName == "CUSTOM_RELAY_API_KEY" ? (isZh ? "第三方共用 API Key" : "Shared third-party API key") : "API Key").font(.system(size: 12)).foregroundStyle(MoriStyle.secondary)
                                #else
                                Text(isZh ? "钥匙串凭证槽位" : "Keychain Slot").font(.system(size: 11.5, weight: .semibold)).foregroundStyle(ChromaticPalette.fgSecondary)
                                #endif
                                Spacer()
                                if currentSlot?.secretName == secretName && currentSlot?.secretPresent == true {
                                    HStack(spacing: 6) {
                                        Circle().fill(store.accent.color).frame(width: 5.5, height: 5.5)
                                        Text(isZh ? "已存凭证" : "Saved").font(.system(size: 11)).foregroundStyle(ChromaticPalette.fgSecondary)
                                        Button(isZh ? "清除" : "Clear") {
                                            #if os(macOS)
                                            confirmRemoval = true
                                            #else
                                            Task { await store.clearModelSecret(key: secretName) }
                                            #endif
                                        }
                                            .font(.system(size: 11)).foregroundStyle(ChromaticPalette.fgMuted).buttonStyle(.plain)
                                    }
                                }
                            }
                            #if os(iOS)
                            pillTabs(secretName, [("OPENAI_API_KEY", "OpenAI"), ("ANTHROPIC_API_KEY", "Anthropic"), ("GEMINI_API_KEY", "Gemini"), ("CUSTOM_RELAY_API_KEY", isZh ? "中转站" : "Relay")]) { secretName = $0 }
                            #endif
                            HStack(spacing: 6) {
                                Group {
                                    if revealKey { TextField(isZh ? "输入新 Key（留空沿用现有）" : "New API key (blank keeps current)", text: $apiKeyDraft) }
                                    else { SecureField(isZh ? "输入新 Key（留空沿用现有）" : "New API key (blank keeps current)", text: $apiKeyDraft) }
                                }
                                .textFieldStyle(.plain).font(.system(size: 12.5, design: .monospaced)).foregroundStyle(ChromaticPalette.fgPrimary)
                                Button { revealKey.toggle() } label: {
                                    Image(systemName: revealKey ? "eye.slash" : "eye").font(.system(size: 12)).foregroundStyle(ChromaticPalette.fgMuted).frame(width: 26, height: 26)
                                }
                                .buttonStyle(.plain)
                            }
                            .padding(.horizontal, 11).frame(height: 36).background(inputWell)
                        }
                    }
                }
                .padding(.horizontal, 22).padding(.vertical, 16)
                .contentShape(Rectangle())
                #if os(iOS)
                .onTapGesture { NativeKeyboard.dismiss() }
                #endif
            }
            .scrollIndicators(.hidden)
            .scrollDismissesKeyboard(.interactively)

            Rectangle().fill(ChromaticPalette.hairline).frame(height: 1)
            HStack {
                Spacer()
                Button(isZh ? "取消" : "Cancel") { dismiss() }
                    .font(.system(size: 12.5, weight: .medium)).foregroundStyle(ChromaticPalette.fgSecondary)
                    .padding(.horizontal, 14).frame(height: 32).background(Capsule().fill(ChromaticPalette.bgWell)).buttonStyle(.plain)
                Button {
                    Task {
                        isSaving = true
                        let ok = await store.saveModelSlotConfig(
                            slot: selectedSlot, protocolName: protocolName, vendor: protocolName == "chat_completions" ? vendor : nil,
                            model: modelName, baseUrl: baseUrl, secretName: secretName, apiKey: apiKeyDraft, inheritCompanion: inheritCompanion
                        )
                        isSaving = false
                        if ok { apiKeyDraft = ""; dismiss() }
                    }
                } label: {
                    HStack(spacing: 6) {
                        if isSaving { ProgressView().controlSize(.mini).tint(ChromaticPalette.fgOnAccent) }
                        Text(isZh ? "保存并生效" : "Save & Apply").font(.system(size: 12.5, weight: .medium)).foregroundStyle(ChromaticPalette.fgOnAccent)
                    }
                    .padding(.horizontal, 16).frame(height: 32).background(Capsule().fill(store.accent.color.opacity(canSave ? 1.0 : 0.45)))
                }
                .buttonStyle(.plain).disabled(!canSave || isSaving)
            }
            .padding(.horizontal, 22).padding(.vertical, 12)
        }
        .background(ChromaticPalette.bgWhite)
        #if os(macOS)
        .frame(width: 502, height: 594).disabled(isSaving).interactiveDismissDisabled(isSaving)
        .alert(isZh ? "清除共用此密钥的所有模型的凭证？" : "Clear this key for all models using it?", isPresented: $confirmRemoval) {
            Button(isZh ? "取消" : "Cancel", role: .cancel) {}
            Button(isZh ? "清除" : "Clear", role: .destructive) { Task { await store.clearModelSecret(key: secretName) } }
        }
        #endif
        .onAppear { loadSlot(selectedSlot) }
    }

    private func labeled<C: View>(_ title: String, @ViewBuilder content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.system(size: 11.5, weight: .semibold)).foregroundStyle(ChromaticPalette.fgSecondary)
            content()
        }
    }

    private func monoField(_ placeholder: String, text: Binding<String>) -> some View {
        TextField(placeholder, text: text).textFieldStyle(.plain).font(.system(size: 12.5, design: .monospaced))
            .foregroundStyle(ChromaticPalette.fgPrimary).padding(.horizontal, 11).frame(height: 36).background(inputWell)
    }

    private func pillTabs(_ selection: String, _ items: [(String, String)], onSelect: @escaping (String) -> Void) -> some View {
        #if os(macOS)
        HStack(spacing: 16) {
            ForEach(items, id: \.0) { id, label in
                Button { if id != selection { onSelect(id) } } label: {
                    Text(label).font(.system(size: 12.5, weight: id == selection ? .medium : .regular))
                        .foregroundStyle(id == selection ? store.accent.color : MoriStyle.secondary).frame(height: 28)
                }.buttonStyle(.plain).accessibilityAddTraits(id == selection ? .isSelected : [])
            }
        }
        #else
        HStack(spacing: 2) {
            ForEach(items, id: \.0) { id, label in
                let active = selection == id
                Button { ChromaticHaptics.soft(); onSelect(id) } label: {
                    Text(label).font(.system(size: 11, weight: active ? .semibold : .medium))
                        .foregroundStyle(active ? ChromaticPalette.fgPrimary : ChromaticPalette.fgSecondary)
                        .frame(maxWidth: .infinity).frame(height: 26)
                        .background(Capsule().fill(active ? ChromaticPalette.bgWhite : .clear).shadow(color: active ? Color(hex: 0x141822).opacity(0.08) : .clear, radius: 2, x: 0, y: 1))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(2.5).background(Capsule().fill(ChromaticPalette.bgWell))
        #endif
    }

    private var inputWell: some View {
        RoundedRectangle(cornerRadius: 10, style: .continuous).fill(ChromaticPalette.bgCanvas)
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(ChromaticPalette.hairline, lineWidth: 1))
    }

    private func loadSlot(_ slot: String) {
        apiKeyDraft = ""; revealKey = false
        let info = store.modelSlots[slot]
        inheritCompanion = (slot != "companion") && (info?.inherited ?? true)
        protocolName = info?.protocolName ?? (store.modelSlots["companion"]?.protocolName ?? "openai_responses")
        if protocolName == "mock" { protocolName = "openai_responses" }
        vendor = info?.vendor ?? "openai"; modelName = info?.model ?? ""; baseUrl = info?.baseUrl ?? ""
        #if os(macOS)
        custom = !baseUrl.isEmpty || vendor == "custom_relay"
        changeProvider()
        if let savedKey = info?.secretName { secretName = savedKey }
        #else
        secretName = info?.secretName ?? (protocolName == "anthropic" ? "ANTHROPIC_API_KEY" : vendor == "gemini" ? "GEMINI_API_KEY" : vendor == "openai" ? "OPENAI_API_KEY" : "CUSTOM_RELAY_API_KEY")
        #endif
    }
}


struct BarkSettingsForm: View {
    @ObservedObject var store: CompanionStore
    @State var draft: BarkSettingsDTO
    @State private var deviceKey = ""
    @State private var clearKey = false
    private var isZh: Bool { store.language == .zh }
    private var busy: Bool { store.isSavingNotifications || store.isTestingBark }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Toggle(isZh ? "Bark 移动端推送" : "Bark mobile push", isOn: $draft.enabled)
            VStack(alignment: .leading, spacing: 5) {
                Text(isZh ? "Bark 服务地址" : "Bark server")
                TextField("https://api.day.app", text: $draft.serverUrl)
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .keyboardType(.URL).textInputAutocapitalization(.never)
                    #endif
                LabeledContent(isZh ? "分组" : "Group") { TextField("PersonalAgent", text: $draft.group) }
            }
            HStack {
                Text("Device Key")
                if draft.deviceKeyPresent && !clearKey {
                    Text("\(draft.deviceKeySource == "keychain" ? "Keychain" : draft.deviceKeySource) · \(draft.deviceKeyMasked ?? "••••")")
                        .font(.caption.monospaced()).padding(5).background(ChromaticPalette.bgWell, in: Capsule())
                    Spacer()
                    if draft.deviceKeySource != "env" {
                        Button(isZh ? "清除" : "Clear", role: .destructive) { deviceKey = ""; clearKey = true }
                    }
                } else if clearKey {
                    Text(isZh ? "保存后清除" : "Clear on save").foregroundStyle(.secondary)
                    Button(isZh ? "撤销" : "Undo") { clearKey = false }
                }
            }
            SecureField(isZh ? "留空保留原密钥" : "Leave blank to keep current key", text: $deviceKey).disabled(clearKey)
            Divider()
            Toggle(isZh ? "任务完成" : "Completed", isOn: $draft.notifyOnWorkCompleted)
            Toggle(isZh ? "任务暂停或异常" : "Paused or failed", isOn: $draft.notifyOnWorkPaused)
            Toggle(isZh ? "待审批" : "Approval required", isOn: $draft.notifyOnApprovalRequired)
            Toggle(isZh ? "待澄清" : "Clarification needed", isOn: $draft.notifyOnClarification)
            HStack(spacing: 12) {
                timeField(isZh ? "免打扰开始" : "Quiet hours start", $draft.quietHoursStart)
                timeField(isZh ? "结束" : "End", $draft.quietHoursEnd)
            }
            HStack {
                Button {
                    Task {
                        if await store.saveBarkSettings(draft, deviceKey: deviceKey, clearDeviceKey: clearKey) {
                            draft = store.barkSettings ?? draft
                            deviceKey = ""; clearKey = false
                        }
                    }
                } label: {
                    if store.isSavingNotifications { ProgressView().controlSize(.small) }
                    else { Text(isZh ? "保存推送设置" : "Save settings") }
                }.buttonStyle(.borderedProminent)
                Button { Task { await store.sendTestBarkPush() } } label: {
                    if store.isTestingBark { ProgressView().controlSize(.small) }
                    else { Text(isZh ? "发送测试推送" : "Send test") }
                }.buttonStyle(.bordered)
                .disabled(!draft.deviceKeyPresent || clearKey || !deviceKey.isEmpty || draft.serverUrl != store.barkSettings?.serverUrl)
            }
            if !deviceKey.isEmpty || draft.serverUrl != store.barkSettings?.serverUrl || clearKey {
                Text(isZh ? "地址或密钥有未保存更改，请先保存再发送测试推送。" : "Save URL or key changes before sending a test push.")
                    .font(.system(size: 11)).foregroundStyle(ChromaticPalette.fgMuted)
            }
        }
        .font(.system(size: 13, weight: .medium)).foregroundStyle(ChromaticPalette.fgPrimary)
        .textFieldStyle(.roundedBorder).toggleStyle(.switch).tint(store.accent.color)
        .controlSize(.small).padding(.vertical, 10).disabled(busy)
    }

    private func timeField(_ title: String, _ value: Binding<String?>) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title)
            TextField(isZh ? "HH:MM（可选）" : "HH:MM (optional)", text: Binding(
                get: { value.wrappedValue ?? "" }, set: { value.wrappedValue = $0 }
            ))
        }
    }
}

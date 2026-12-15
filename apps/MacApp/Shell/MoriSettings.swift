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

struct MoriSettings: View {
    @ObservedObject var store: CompanionStore
    @State private var page = Page.models
    @State private var profile: MoriProfile?
    @State private var editing: MoriModelRole?
    @State private var showingBark = false
    @State private var depthRole: MoriModelRole?
    @State private var menu: UUID?
    @State private var server = ""
    @State private var token = ""
    @State private var clearToken = false
    @State private var savingDepth = false
    @State private var pending: [MoriModelRole: String] = [:]
    @AppStorage("mori.minimal") private var minimal = false
    @AppStorage("mori.multi") private var multi = true
    @AppStorage("mori.appearance") private var appearance = "system"
    private var zh: Bool { store.language == .zh }

    private enum Page: Int, CaseIterable {
        case models, memory, appearance, general, notifications, device, privacy
        var symbol: String { ["circle.hexagongrid", "fanblades", "paintpalette", "slider.horizontal.3", "bell", "desktopcomputer", "hand.raised"][rawValue] }
        func title(_ zh: Bool) -> String {
            let titles = zh ? ["模型", "人格与记忆", "外观", "通用", "通知", "设备与连接", "隐私与权限"] : ["Models", "Profiles", "Appearance", "General", "Notifications", "Connection", "Privacy"]
            return titles[rawValue]
        }
    }

    var body: some View {
        HStack(alignment: .top, spacing: 0) {
            navigation
            MoriStyle.line.frame(width: 0.5).padding(.vertical, 26)
            VStack(alignment: .leading, spacing: 18) {
                HStack(spacing: 8) {
                    if profile != nil || showingBark {
                        MoriIconButton(symbol: "chevron.left", label: zh ? "返回" : "Back") { profile = nil; showingBark = false }
                            .keyboardShortcut(.cancelAction)
                    }
                    Text(showingBark ? "Bark" : profile?.title(zh) ?? page.title(zh)).font(.system(size: 19, weight: .semibold))
                    Spacer()
                    if let profile { MoriEditButton(store: store, target: .profile(profile)) }
                }.frame(height: 36)
                if let profile { MoriProfilePage(store: store, profile: profile).id(profile) }
                else {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 0) {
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
                    }.id(page)
                }
            }.padding(.horizontal, 38).padding(.top, 24)
        }.frame(width: 730, height: 506).background(MoriStyle.canvas).foregroundStyle(MoriStyle.ink)
            .font(.system(size: 13.5)).tint(store.accent.color).controlSize(.small).toggleStyle(.switch)
            .moriMenus(store: store, selection: $menu)
            .onAppear { server = store.serverURL }
            .onChange(of: store.serverURL) { server = store.serverURL; token = ""; editing = nil; pending = [:]; depthRole = nil }
            .sheet(item: $editing) { role in MoriProviderEditor(store: store, role: role) }
            .overlay(alignment: .bottom) {
                if let notice = store.toastMessage, editing == nil {
                    Text(notice).font(.callout).lineLimit(2).padding(10).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12)).padding(16)
                }
            }
    }

    private var navigation: some View {
        VStack(spacing: 5) {
            ForEach(Page.allCases, id: \.self) { item in
                let active = item == page
                Button { page = item; profile = nil; showingBark = false; depthRole = nil } label: {
                    HStack(spacing: 0) {
                        MoriTabStop(active: active)
                        Image(systemName: item.symbol).font(.system(size: 15, weight: .light)).frame(width: 31)
                        Text(item.title(zh)).font(.system(size: 13, weight: active ? .medium : .regular)).padding(.leading, 4)
                        Spacer(minLength: 0)
                    }.padding(.leading, 5).frame(height: 36).foregroundStyle(active ? MoriStyle.ink : MoriStyle.secondary).contentShape(Rectangle())
                }.buttonStyle(MoriRowStyle()).accessibilityAddTraits(active ? .isSelected : [])
                    .padding(.top, item == .appearance || item == .device ? 11 : 0)
            }
        }.moriJump(accent: store.accent.color, vertical: true)
            .padding(.horizontal, 12).padding(.top, 24).frame(width: 172)
    }

    private func row<C: View>(_ label: String, @ViewBuilder control: () -> C) -> some View {
        HStack(spacing: 14) {
            Text(label).fixedSize()
            Spacer(minLength: 0)
            control()
        }.frame(minHeight: 48)
    }
    private func heading(_ label: String) -> some View {
        Text(label).font(.system(size: 12, weight: .medium)).foregroundStyle(MoriStyle.quiet).padding(.top, 28).padding(.bottom, 8)
    }
    private func choice(_ selection: String, _ options: [(String, String)], change: @escaping (String) -> Void) -> some View {
        MoriMenuButton(items: options.map { id, name in
            MoriMenuItem(title: name, checked: id == selection) { if id != selection { change(id) } }
        }, trailing: true) { _ in
            HStack(spacing: 8) {
                Text(options.first { $0.0 == selection }?.1 ?? selection)
                Image(systemName: "chevron.down").font(.system(size: 10, weight: .medium))
            }.foregroundStyle(MoriStyle.secondary).frame(height: 30).contentShape(Rectangle())
        }
    }
    private var models: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(MoriModelRole.allCases) { role in
                let info = store.modelSlots[role.id]
                let follows = role != .companion && info?.inherited == true
                let name = info?.model ?? (role == .companion ? store.primaryModelName : (zh ? "选择模型" : "Choose model"))
                HStack(alignment: .center, spacing: 16) {
                    Button { editing = role } label: {
                        VStack(alignment: .leading, spacing: 8) {
                            HStack(spacing: 7) {
                                Text(role.title(zh))
                                if follows {
                                    Image(systemName: "link").font(.system(size: 10))
                                        .help(zh ? "与主对话共用模型，思考深度单独设置" : "Shared model, independent reasoning depth")
                                }
                            }.font(.system(size: 12)).foregroundStyle(MoriStyle.secondary)
                            HStack(spacing: 8) {
                                Text(name).font(.system(size: 17, weight: .medium)).lineLimit(1).truncationMode(.middle)
                                Image(systemName: "chevron.right").font(.system(size: 10, weight: .medium)).foregroundStyle(MoriStyle.quiet)
                            }
                        }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                    }.buttonStyle(.plain).disabled(savingDepth).help(zh ? "配置服务商与模型" : "Configure provider and model")
                    if role != .utility {
                        depth(role).padding(.top, 22).overlay(alignment: .topTrailing) {
                            if role == .companion {
                                Text(zh ? "思考深度" : "Reasoning depth").font(.system(size: 12)).foregroundStyle(MoriStyle.secondary).fixedSize()
                            }
                        }
                    }
                }.padding(.vertical, 20)
                if role != .utility { MoriStyle.line.frame(height: 0.5) }
            }
        }
    }

    private func depth(_ role: MoriModelRole) -> some View {
        let keys = ["off", "low", "medium", "high"]
        let labels = zh ? ["关闭", "轻量", "均衡", "深度"] : ["Off", "Low", "Medium", "High"]
        let index = Binding<Int>(get: {
            let current = role == .worker ? store.workerReasoningEffort : store.companionReasoningEffort
            return keys.firstIndex(of: pending[role] ?? current) ?? 0
        }, set: { next in setDepth(keys[next], for: role) })
        return Button { depthRole = role } label: {
            HStack(spacing: 7) {
                Image(systemName: "waveform").font(.system(size: 13, weight: .light))
                Text(labels[index.wrappedValue])
                Image(systemName: "chevron.down").font(.system(size: 9, weight: .medium))
            }.font(.system(size: 12.5)).foregroundStyle(depthRole == role ? store.accent.color : MoriStyle.secondary)
                .frame(height: 31).contentShape(Rectangle())
        }.buttonStyle(.plain).disabled(!store.connectionState.isConnected)
            .help(zh ? "默认思考深度" : "Default reasoning depth")
            .accessibilityLabel(role.title(zh) + (zh ? "思考深度" : " reasoning depth")).accessibilityValue(labels[index.wrappedValue])
            .popover(isPresented: Binding(get: { depthRole == role }, set: { if !$0 && depthRole == role { depthRole = nil } }), arrowEdge: .bottom) {
                MoriDepthWave(labels: labels, accent: store.accent.color, selected: index)
                    .padding(.horizontal, 10).frame(width: 266, height: 108)
            }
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

    private var profiles: some View {
        ForEach(MoriProfile.allCases) { item in
            Button { profile = item } label: {
                row(item.title(zh)) {
                    Text(item.rawValue).font(.system(size: 12)).foregroundStyle(MoriStyle.quiet)
                    Image(systemName: "chevron.right").font(.caption).foregroundStyle(MoriStyle.quiet)
                }.contentShape(Rectangle())
            }.buttonStyle(MoriRowStyle())
        }
    }
    private var appearancePage: some View {
        Group {
            row(zh ? "外观模式" : "Appearance") {
                choice(appearance, [("system", zh ? "跟随系统" : "System"), ("light", zh ? "浅色" : "Light"), ("dark", zh ? "深色" : "Dark")]) { appearance = $0 }
            }
            row(zh ? "点缀色" : "Accent") {
                HStack(spacing: 12) {
                    ForEach(ChromaticAccent.allCases) { color in
                        Button { store.accent = color } label: {
                            Circle().fill(color.color).frame(width: 19, height: 19).overlay {
                                if color == store.accent { Image(systemName: "checkmark").font(.system(size: 10, weight: .bold)).foregroundStyle(MoriStyle.canvas) }
                            }
                        }.buttonStyle(.plain).accessibilityLabel(zh ? color.displayNameZh : color.rawValue)
                    }
                }
            }
            row(zh ? "卡片样式" : "Cards") {
                choice(minimal ? "minimal" : "standard", [("minimal", zh ? "简约" : "Minimal"), ("standard", zh ? "标准" : "Standard")]) { minimal = $0 == "minimal" }
            }
            row(zh ? "多色细节" : "Multicolor details") { Toggle("", isOn: $multi).labelsHidden() }
        }
    }
    private var general: some View {
        Group {
            row(zh ? "界面语言" : "Language") {
                choice(store.language.rawValue, [("zh", "中文"), ("en", "English")]) { if let lang = AppLanguage(rawValue: $0) { store.language = lang } }
            }
            row(zh ? "暂停所有后台任务" : "Pause all background work") {
                Toggle("", isOn: Binding(get: { store.backgroundPaused }, set: { _ in Task { await store.toggleBackgroundPause() } }))
                    .labelsHidden().disabled(store.isUpdatingSystemState)
            }
            Text(zh ? "暂停正在运行的任务，并阻止新任务启动。" : "Stops running tasks and prevents new ones from starting.").font(.caption).foregroundStyle(MoriStyle.quiet)
            heading(zh ? "键盘快捷键" : "Keyboard shortcuts")
            Group {
                row(zh ? "搜索对话" : "Search chats") { Text("⌘ K") }
                row(zh ? "旁聊历史" : "Side chats") { Text("⌘ B") }
                row(zh ? "新提醒" : "New reminder") { Text("⇧ ⌘ R") }
                row(zh ? "设置" : "Settings") { Text("⌘ ,") }
            }.foregroundStyle(MoriStyle.secondary)
        }
    }
    @ViewBuilder private var notifications: some View {
        if !showingBark { row(zh ? "桌面通知" : "Desktop notifications") { Toggle("", isOn: $store.macNotificationsEnabled).labelsHidden() } }
        if showingBark, let settings = store.barkSettings {
            BarkSettingsForm(store: store, draft: settings).id(store.serverURL)
        } else {
            Button { showingBark = true } label: {
                row(zh ? "Bark 移动端推送" : "Bark mobile push") {
                    if let settings = store.barkSettings {
                        Text(settings.enabled ? (zh ? "开启" : "On") : (zh ? "关闭" : "Off")).foregroundStyle(MoriStyle.secondary)
                        Image(systemName: "chevron.right").font(.caption).foregroundStyle(MoriStyle.quiet)
                    } else { Text(zh ? "不可用" : "Unavailable").foregroundStyle(MoriStyle.quiet) }
                }.contentShape(Rectangle())
            }.buttonStyle(.plain).disabled(store.barkSettings == nil)
        }
    }
    private var connection: some View {
        VStack(alignment: .leading, spacing: 12) {
            row(zh ? "当前设备" : "This device") { Text(Host.current().localizedName ?? "Mac").foregroundStyle(MoriStyle.secondary) }
            row(zh ? "连接状态" : "Status") {
                Text(store.connectionState.isConnected ? (zh ? "已连接" : "Connected") : store.connectionState == .connecting ? (zh ? "连接中" : "Connecting") : (zh ? "离线" : "Offline")).foregroundStyle(MoriStyle.secondary)
            }
            heading(zh ? "服务地址" : "Server URL")
            TextField("http://127.0.0.1:3789", text: $server).textFieldStyle(.plain).autocorrectionDisabled()
            MoriStyle.line.frame(height: 1)
            heading(zh ? "服务访问密钥" : "Server token")
            HStack {
                SecureField(store.apiToken.isEmpty ? (zh ? "本机可留空" : "Optional locally") : "••••••••", text: $token).textFieldStyle(.plain)
                if !store.apiToken.isEmpty {
                    Button(zh ? "清除" : "Clear") { clearToken = true }.buttonStyle(.plain)
                }
            }
            MoriStyle.line.frame(height: 1)
            Button(zh ? "保存并连接" : "Save and connect") {
                let url = server.trimmingCharacters(in: .whitespacesAndNewlines)
                let newToken = token.trimmingCharacters(in: .whitespacesAndNewlines)
                if !newToken.isEmpty || store.serverURL != url { store.apiToken = newToken }
                token = ""; store.serverURL = url
                Task { await store.bootstrapAndConnect() }
            }.buttonStyle(.plain).foregroundStyle(store.accent.color).padding(.top, 14)
                .disabled(server.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || store.connectionState == .connecting)
        }.alert(zh ? "清除本机保存的访问密钥？" : "Clear the saved access token?", isPresented: $clearToken) {
            Button(zh ? "取消" : "Cancel", role: .cancel) {}
            Button(zh ? "清除" : "Clear", role: .destructive) {
                token = ""; store.apiToken = ""; Task { await store.bootstrapAndConnect() }
            }
        }
    }
    private var privacy: some View {
        VStack(alignment: .leading, spacing: 4) {
            row(zh ? "浏览器控制" : "Browser control") {
                Text(store.browserStatus?.available == true ? (store.browserStatus?.adapter == "ego_lite" ? "Ego Lite" : store.browserStatus?.adapter ?? "—") : (zh ? "不可用" : "Unavailable")).foregroundStyle(MoriStyle.secondary)
                MoriIconButton(symbol: "arrow.clockwise", label: zh ? "刷新" : "Refresh") { Task { await store.refreshBrowserSettings() } }
            }
            policy(zh ? "读取网页" : "Read pages", store.browserReadPolicy)
            policy(zh ? "网页交互" : "Interact", store.browserActPolicy)
            Text(zh ? "登录、验证码、二次验证和支付始终由你在浏览器中完成。" : "You handle sign-in, verification and payments in the browser.")
                .font(.caption).foregroundStyle(MoriStyle.quiet).padding(.top, 14)
        }.disabled(store.isUpdatingBrowserPolicy)
    }
    private func policy(_ title: String, _ item: ToolDescriptorSummaryDTO?) -> some View {
        row(title) {
            if let item {
                choice(item.enabled ? item.effectiveMode : "deny", [("single_approval", zh ? "每次询问" : "Ask every time"), ("auto_allow", zh ? "自动" : "Automatic"), ("deny", zh ? "禁用" : "Off")]) { mode in
                    Task { await store.updateBrowserToolPolicy(toolName: item.name, mode: mode) }
                }
            } else { Text(zh ? "不可用" : "Unavailable").foregroundStyle(MoriStyle.quiet) }
        }
    }
}

private struct MoriProviderEditor: View {
    @ObservedObject var store: CompanionStore
    let role: MoriModelRole
    @Environment(\.dismiss) private var dismiss
    @State private var inherit = false
    @State private var vendor = "openai"
    @State private var dialect = "openai_responses"
    @State private var model = ""
    @State private var address = ""
    @State private var key = ""
    @State private var custom = false
    @State private var saving = false
    @State private var confirmClear = false
    @State private var failure: String?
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
    private var saved: Bool { info?.secretPresent == true && info?.secretName == secret }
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
                Toggle(zh ? "与主对话共用模型" : "Use conversation model", isOn: $inherit).toggleStyle(.switch).controlSize(.small)
            }
            if !inherit {
                MoriTabs(titles: zh ? ["官方 API Key", "自定义地址"] : ["Official API key", "Custom URL"], index: custom ? 1 : 0, accent: store.accent.color) { i in
                    guard custom != (i == 1) else { return }
                    custom = i == 1; key = ""; failure = nil
                    chooseProvider(custom ? "custom_relay" : "openai")
                }
                VStack(alignment: .leading, spacing: 0) {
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
                    field(zh ? "模型 ID" : "Model ID") { TextField(zh ? "输入模型名称" : "Enter model name", text: $model) }
                    field("API Key") {
                        SecureField(saved && (!custom || endpoint == info?.baseUrl) ? "••••••••" : (zh ? "输入密钥" : "Enter key"), text: $key)
                        if saved { Button(zh ? "清除" : "Clear") { confirmClear = true }.buttonStyle(.plain) }
                    }
                }
                if secret == "CUSTOM_RELAY_API_KEY" {
                    Text(zh ? "第三方接入共用一个密钥。保存新密钥会同时更新其他使用它的模型。" : "Third-party connections share a key. Replacing it affects all models using it.")
                        .font(.caption).foregroundStyle(MoriStyle.quiet).fixedSize(horizontal: false, vertical: true)
                }
            }
            if let failure { Text(failure).font(.caption).foregroundStyle(.red).lineLimit(2) }
            HStack {
                Spacer()
                if saving { ProgressView().controlSize(.small) }
                Button(zh ? "保存" : "Save") { save() }.buttonStyle(.plain).foregroundStyle(store.accent.color).fontWeight(.medium)
                    .keyboardShortcut(.defaultAction).disabled(!valid)
            }.padding(.top, 6)
        }.padding(28).frame(width: 464).background(MoriStyle.canvas).foregroundStyle(MoriStyle.ink).tint(store.accent.color)
            .interactiveDismissDisabled(saving).disabled(saving).onAppear(perform: load)
            .alert(zh ? "清除所有共用此密钥的模型凭证？" : "Clear this key for all models using it?", isPresented: $confirmClear) {
                Button(zh ? "取消" : "Cancel", role: .cancel) {}
                Button(zh ? "清除" : "Clear", role: .destructive) { Task { await store.clearModelSecret(key: secret) } }
            }
    }
    private func field<C: View>(_ title: String, @ViewBuilder content: () -> C) -> some View {
        HStack(spacing: 12) {
            Text(title).foregroundStyle(MoriStyle.secondary).frame(width: 96, alignment: .leading)
            content()
        }.frame(height: 44).textFieldStyle(.plain).autocorrectionDisabled()
    }
    private func picker(_ title: String, _ options: [(String, String)], _ value: String, _ action: @escaping (String) -> Void) -> some View {
        field(title) {
            Menu {
                ForEach(options, id: \.0) { id, label in Button(label) { if id != value { action(id) } } }
            } label: {
                HStack {
                    Text(options.first { $0.0 == value }?.1 ?? value); Spacer()
                    Image(systemName: "chevron.down").font(.caption).foregroundStyle(MoriStyle.quiet)
                }.contentShape(Rectangle())
            }.menuStyle(.borderlessButton).menuIndicator(.hidden).frame(maxWidth: .infinity, alignment: .leading)
        }
    }
    private func chooseProvider(_ id: String) {
        vendor = id; key = ""; model = ""; failure = nil
        dialect = id == "anthropic" ? "anthropic" : id == "openai" ? "openai_responses" : "chat_completions"
    }
    private func load() {
        inherit = role != .companion && (info?.inherited ?? true)
        guard let info, !inherit, info.protocolName != "mock", info.isMock != true || info.protocolName != nil else { return }
        address = info.baseUrl ?? ""; model = info.model ?? ""
        custom = !address.isEmpty || info.vendor == "custom_relay"
        dialect = info.protocolName ?? "openai_responses"
        vendor = info.vendor ?? (custom ? "custom_relay" : dialect == "anthropic" ? "anthropic" : "openai")
    }
    private func save() {
        guard valid, !saving else { return }
        saving = true
        Task {
            let ok = await store.saveModelSlotConfig(slot: role.id, protocolName: dialect, vendor: dialect == "chat_completions" ? vendor : nil,
                                                     model: model, baseUrl: custom ? endpoint : "", secretName: secret, apiKey: key, inheritCompanion: inherit)
            saving = false
            if ok { key = ""; dismiss() } else { failure = store.toastMessage ?? (zh ? "未能保存，请重试。" : "Unable to save. Try again.") }
        }
    }
}

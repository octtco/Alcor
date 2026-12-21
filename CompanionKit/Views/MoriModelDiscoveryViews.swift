import SwiftUI

// MARK: - Shared Model Discovery State & Validation

@MainActor
public final class MoriModelDiscoveryState: ObservableObject {
    @Published public var models: [DiscoveredModelDTO] = []
    @Published public var endpoint: String?
    @Published public var isLoading = false
    @Published public var errorMessage: String?
    @Published public var hasFetched = false

    private var requestSeq: UInt64 = 0
    private var activeTask: Task<Void, Never>?

    public init() {}

    public static func isValidEndpointURL(_ raw: String) -> Bool {
        let clean = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: clean),
              let host = url.host, !host.isEmpty,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              url.scheme == "https" || (url.scheme == "http" && ["localhost", "127.0.0.1", "::1"].contains(host.lowercased())) else {
            return false
        }
        return true
    }

    public static func canFetch(
        connected: Bool,
        requiresCustomURL: Bool,
        baseUrl: String
    ) -> Bool {
        guard connected else { return false }
        let trimmed = baseUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            return !requiresCustomURL
        }
        return isValidEndpointURL(trimmed)
    }

    public func cancel() {
        activeTask?.cancel()
        activeTask = nil
        requestSeq &+= 1
        isLoading = false
    }

    public func reset() {
        cancel()
        models = []
        endpoint = nil
        errorMessage = nil
        hasFetched = false
    }

    public func fetch(
        store: CompanionStore,
        protocolName: String,
        vendor: String?,
        baseUrl: String,
        secretName: String,
        apiKey: String,
        slot: String? = nil,
        zh: Bool,
        onFetchedNonEmpty: @escaping () -> Void = {}
    ) {
        let trimmedURL = baseUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        guard store.connectionState.isConnected else {
            errorMessage = zh ? "服务未连接，请先确认本地服务已启动。" : "Backend offline. Check connection settings."
            return
        }
        if !trimmedURL.isEmpty && !Self.isValidEndpointURL(trimmedURL) {
            errorMessage = zh ? "Base URL 须为有效的 https://（或本机 http://）地址。" : "Base URL must be a valid https:// (or localhost http://) URL."
            return
        }

        activeTask?.cancel()
        requestSeq &+= 1
        let seq = requestSeq
        let expectedServer = store.serverURL
        isLoading = true
        errorMessage = nil

        activeTask = Task { [weak self] in
            guard let self else { return }
            do {
                let res = try await store.discoverModels(
                    protocolName: protocolName,
                    vendor: vendor,
                    baseUrl: trimmedURL,
                    secretName: secretName,
                    apiKey: apiKey,
                    slot: slot
                )
                guard !Task.isCancelled, self.requestSeq == seq, store.serverURL == expectedServer else { return }
                self.models = res.models
                self.endpoint = res.endpoint
                self.hasFetched = true
                self.isLoading = false
                if res.models.isEmpty {
                    self.errorMessage = zh
                        ? "连接成功，但该地址返回了 0 个模型，请手动输入模型 ID。"
                        : "Connected, but the endpoint returned 0 models."
                } else {
                    self.errorMessage = nil
                    onFetchedNonEmpty()
                }
            } catch is CancellationError {
                return
            } catch {
                guard !Task.isCancelled, self.requestSeq == seq, store.serverURL == expectedServer else { return }
                self.isLoading = false
                self.errorMessage = Self.localizedError(error, zh: zh)
            }
        }
    }

    private static func localizedError(_ error: Error, zh: Bool) -> String {
        let raw = error.localizedDescription
        guard zh else { return raw }
        if raw.localizedCaseInsensitiveContains("Missing API key") {
            return "请先输入 API Key 或保存密钥后再拉取模型。"
        }
        if raw.localizedCaseInsensitiveContains("Cannot send saved") {
            return "出于安全限制，不能将官方服务商密钥发往未保存的自定义地址，请直接输入对应 API Key。"
        }
        if raw.localizedCaseInsensitiveContains("Base URL is required") {
            return "请先填写 Base URL 再拉取模型。"
        }
        if raw.localizedCaseInsensitiveContains("Invalid Base URL")
            || raw.localizedCaseInsensitiveContains("must use https://") {
            return "Base URL 无效，请填写 https://（或本机 http://）地址。"
        }
        if raw.localizedCaseInsensitiveContains("timed out") {
            return "拉取模型超时，请检查地址与网络连接。"
        }
        if raw.localizedCaseInsensitiveContains("authentication failed") {
            return "认证失败，请检查 API Key 是否有效（\(raw)）。"
        }
        if raw.localizedCaseInsensitiveContains("redirected to another host") {
            return "地址重定向到了其他域名，请直接填写最终的 Base URL。"
        }
        return raw
    }
}

// MARK: - Search Filter Helper

private func filterDiscoveredModels(_ models: [DiscoveredModelDTO], query: String) -> [DiscoveredModelDTO] {
    let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return models }
    return models.filter { item in
        item.id.localizedCaseInsensitiveContains(trimmed)
            || (item.displayName?.localizedCaseInsensitiveContains(trimmed) == true)
            || (item.ownedBy?.localizedCaseInsensitiveContains(trimmed) == true)
    }
}

private func modelMetaSubtitle(_ item: DiscoveredModelDTO) -> String? {
    var parts: [String] = []
    if let displayName = item.displayName?.trimmingCharacters(in: .whitespacesAndNewlines),
       !displayName.isEmpty,
       displayName != item.id {
        parts.append(displayName)
    }
    if let ownedBy = item.ownedBy?.trimmingCharacters(in: .whitespacesAndNewlines),
       !ownedBy.isEmpty {
        parts.append(ownedBy)
    }
    return parts.isEmpty ? nil : parts.joined(separator: " · ")
}

// MARK: - macOS Searchable Model Popover

#if os(macOS)
public struct MoriMacDiscoveredModelsPopover: View {
    @ObservedObject var discovery: MoriModelDiscoveryState
    let selectedModel: String
    let accent: ChromaticAccent
    let zh: Bool
    let onRefresh: () -> Void
    let onSelect: (DiscoveredModelDTO) -> Void

    @State private var query = ""
    @State private var hoveredId: String?

    public init(
        discovery: MoriModelDiscoveryState,
        selectedModel: String,
        accent: ChromaticAccent,
        zh: Bool,
        onRefresh: @escaping () -> Void,
        onSelect: @escaping (DiscoveredModelDTO) -> Void
    ) {
        self.discovery = discovery
        self.selectedModel = selectedModel
        self.accent = accent
        self.zh = zh
        self.onRefresh = onRefresh
        self.onSelect = onSelect
    }

    private var filtered: [DiscoveredModelDTO] {
        filterDiscoveredModels(discovery.models, query: query)
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Text(zh ? "可用模型" : "Available Models")
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(MoriStyle.ink)
                Text("\(filtered.count)")
                    .font(.system(size: 11, weight: .medium, design: .monospaced))
                    .foregroundStyle(MoriStyle.secondary)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(MoriStyle.surface, in: Capsule())
                Spacer()
                Button(action: onRefresh) {
                    if discovery.isLoading {
                        ProgressView().controlSize(.mini)
                    } else {
                        Image(systemName: "arrow.clockwise")
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(MoriStyle.secondary)
                    }
                }
                .buttonStyle(.plain)
                .disabled(discovery.isLoading)
                .help(zh ? "重新拉取" : "Refresh")
            }

            if let endpoint = discovery.endpoint, !endpoint.isEmpty {
                Text(endpoint)
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundStyle(MoriStyle.quiet)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }

            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 11.5))
                    .foregroundStyle(MoriStyle.quiet)
                TextField(zh ? "搜索模型 ID…" : "Search model ID…", text: $query)
                    .textFieldStyle(.plain)
                    .font(.system(size: 12.5))
                    .autocorrectionDisabled()
                if !query.isEmpty {
                    Button { query = "" } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.system(size: 12))
                            .foregroundStyle(MoriStyle.quiet)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 10)
            .frame(height: 32)
            .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 8, style: .continuous))

            if let err = discovery.errorMessage {
                Text(err)
                    .font(.system(size: 11.5))
                    .foregroundStyle(MoriStyle.danger)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if filtered.isEmpty {
                VStack(spacing: 4) {
                    Text(query.isEmpty
                         ? (zh ? "未拉取到可用模型" : "No models found")
                         : (zh ? "没有匹配的模型" : "No matching models"))
                        .font(.system(size: 12.5))
                        .foregroundStyle(MoriStyle.quiet)
                }
                .frame(maxWidth: .infinity, minHeight: 96)
            } else {
                ScrollView(.vertical, showsIndicators: false) {
                    LazyVStack(alignment: .leading, spacing: 2) {
                        ForEach(filtered) { item in
                            let isSelected = item.id == selectedModel.trimmingCharacters(in: .whitespacesAndNewlines)
                            let isHovered = hoveredId == item.id
                            Button {
                                onSelect(item)
                            } label: {
                                HStack(spacing: 8) {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(item.id)
                                            .font(.system(size: 12.5, weight: isSelected ? .semibold : .regular, design: .monospaced))
                                            .foregroundStyle(isSelected ? accent.textColor : MoriStyle.ink)
                                            .lineLimit(1)
                                            .truncationMode(.middle)
                                        if let meta = modelMetaSubtitle(item) {
                                            Text(meta)
                                                .font(.system(size: 10.5))
                                                .foregroundStyle(MoriStyle.quiet)
                                                .lineLimit(1)
                                        }
                                    }
                                    Spacer(minLength: 4)
                                    if isSelected {
                                        Image(systemName: "checkmark")
                                            .font(.system(size: 11, weight: .semibold))
                                            .foregroundStyle(accent.textColor)
                                    }
                                }
                                .padding(.horizontal, 10)
                                .padding(.vertical, 7)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(
                                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                                        .fill(isSelected ? accent.soft : (isHovered ? MoriStyle.surface : Color.clear))
                                )
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .onHover { over in hoveredId = over ? item.id : (hoveredId == item.id ? nil : hoveredId) }
                        }
                    }
                }
                .frame(maxHeight: 250)
            }
        }
        .padding(14)
        .frame(width: 348)
        .background(MoriStyle.canvas)
        .foregroundStyle(MoriStyle.ink)
    }
}
#endif

// MARK: - iOS Searchable Model Picker Sheet

#if os(iOS)
public struct MoriIOSDiscoveredModelsSheet: View {
    @ObservedObject var discovery: MoriModelDiscoveryState
    let selectedModel: String
    let accent: ChromaticAccent
    let zh: Bool
    let onRefresh: () -> Void
    let onSelect: (DiscoveredModelDTO) -> Void

    @Environment(\.dismiss) private var dismiss
    @AppStorage("mori.appearance") private var appearance = "system"
    @State private var query = ""

    public init(
        discovery: MoriModelDiscoveryState,
        selectedModel: String,
        accent: ChromaticAccent,
        zh: Bool,
        onRefresh: @escaping () -> Void,
        onSelect: @escaping (DiscoveredModelDTO) -> Void
    ) {
        self.discovery = discovery
        self.selectedModel = selectedModel
        self.accent = accent
        self.zh = zh
        self.onRefresh = onRefresh
        self.onSelect = onSelect
    }

    private var preferredScheme: ColorScheme? {
        appearance == "dark" ? .dark : appearance == "light" ? .light : nil
    }

    private var filtered: [DiscoveredModelDTO] {
        filterDiscoveredModels(discovery.models, query: query)
    }

    public var body: some View {
        VStack(spacing: 0) {
            MoriSettingsSheetHeader(
                title: zh ? "选择可用模型" : "Select Model",
                doneLabel: zh ? "完成" : "Done",
                accentText: accent.textColor
            ) {
                dismiss()
            }

            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 8) {
                    if let endpoint = discovery.endpoint, !endpoint.isEmpty {
                        Text(endpoint)
                            .font(.system(size: 11.5, design: .monospaced))
                            .foregroundStyle(MoriStyle.quiet)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    } else {
                        Text(zh ? "已拉取 \(discovery.models.count) 个模型" : "\(discovery.models.count) models")
                            .font(.system(size: 12))
                            .foregroundStyle(MoriStyle.quiet)
                    }
                    Spacer()
                    Button {
                        ChromaticHaptics.soft()
                        onRefresh()
                    } label: {
                        HStack(spacing: 4) {
                            if discovery.isLoading {
                                ProgressView().controlSize(.mini)
                            } else {
                                Image(systemName: "arrow.clockwise")
                                    .font(.system(size: 11.5, weight: .medium))
                            }
                            Text(zh ? "刷新" : "Refresh")
                                .font(.system(size: 12.5, weight: .medium))
                        }
                        .foregroundStyle(accent.textColor)
                        .padding(.horizontal, 10)
                        .frame(height: 28)
                        .background(accent.soft, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .disabled(discovery.isLoading)
                }

                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass")
                        .font(.system(size: 14))
                        .foregroundStyle(MoriStyle.quiet)
                    TextField(zh ? "搜索模型 ID（共 \(discovery.models.count) 个）" : "Search \(discovery.models.count) models…", text: $query)
                        .textFieldStyle(.plain)
                        .font(.system(size: 15))
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    if !query.isEmpty {
                        Button { query = "" } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(.system(size: 15))
                                .foregroundStyle(MoriStyle.quiet)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 12)
                .frame(height: 42)
                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))

                if let err = discovery.errorMessage {
                    Text(err)
                        .font(.system(size: 12.5))
                        .foregroundStyle(MoriStyle.danger)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 12)

            MoriStyle.line.frame(height: 0.5)

            ScrollView(.vertical, showsIndicators: false) {
                if filtered.isEmpty {
                    VStack(spacing: 6) {
                        Text(query.isEmpty
                             ? (zh ? "未拉取到可用模型" : "No models returned")
                             : (zh ? "没有匹配的模型" : "No matching models"))
                            .font(.system(size: 14))
                            .foregroundStyle(MoriStyle.quiet)
                    }
                    .frame(maxWidth: .infinity, minHeight: 140)
                } else {
                    LazyVStack(spacing: 0) {
                        ForEach(filtered) { item in
                            let isSelected = item.id == selectedModel.trimmingCharacters(in: .whitespacesAndNewlines)
                            Button {
                                ChromaticHaptics.soft()
                                onSelect(item)
                                dismiss()
                            } label: {
                                HStack(spacing: 12) {
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(item.id)
                                            .font(.system(size: 14.5, weight: isSelected ? .semibold : .regular, design: .monospaced))
                                            .foregroundStyle(isSelected ? accent.textColor : MoriStyle.ink)
                                            .lineLimit(1)
                                            .truncationMode(.middle)
                                        if let meta = modelMetaSubtitle(item) {
                                            Text(meta)
                                                .font(.system(size: 12))
                                                .foregroundStyle(MoriStyle.quiet)
                                                .lineLimit(1)
                                        }
                                    }
                                    Spacer(minLength: 8)
                                    if isSelected {
                                        Image(systemName: "checkmark")
                                            .font(.system(size: 14, weight: .semibold))
                                            .foregroundStyle(accent.textColor)
                                    }
                                }
                                .padding(.horizontal, 24)
                                .padding(.vertical, 12)
                                .frame(maxWidth: .infinity, minHeight: 50, alignment: .leading)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(MoriSettingsPressStyle())

                            MoriStyle.line
                                .frame(height: 0.5)
                                .padding(.leading, 24)
                        }
                    }
                    .padding(.bottom, 24)
                }
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .background(MoriStyle.canvas)
        .foregroundStyle(MoriStyle.ink)
        .scrollIndicators(.hidden)
        .preferredColorScheme(preferredScheme)
    }
}
#endif

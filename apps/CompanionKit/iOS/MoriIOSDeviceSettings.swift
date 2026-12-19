#if os(iOS)
import SwiftUI

// MARK: - Category 6 · 设备与同步 (Real Connection, Watch/HealthKit Capture & T6 Backups)

struct MoriIOSDeviceSettingsView<CaptureSection: View>: View {
    @ObservedObject var store: CompanionStore
    let onBack: () -> Void
    @ViewBuilder let captureSection: () -> CaptureSection

    @Environment(\.moriSettingsInset) private var inset

    @State private var backupMessage: String?
    @State private var backupVerifications: [String: BackupVerificationDTO] = [:]
    @State private var verifyingFilenames: Set<String> = []
    @State private var restoreTarget: BackupInfoDTO?

    private var zh: Bool { store.language == .zh }
    private var localDeviceId: String { MoriIOSDeviceIdentityCache.deviceId }

    var body: some View {
        VStack(spacing: 0) {
            MoriSettingsHeader(backTitle: zh ? "设置" : "Settings", onBack: onBack)

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 0) {
                    MoriSettingsChapterTitle(text: MoriIOSSettingsCategory.devices.title(zh))

                    deviceAndConnectionGroup
                    captureBridgeGroup
                    backupsGroup
                }
                .padding(.horizontal, inset)
                .padding(.bottom, 36)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .background(MoriStyle.canvas)
        .scrollIndicators(.hidden)
        .task(id: store.serverURL) {
            guard store.connectionState.isConnected else { return }
            try? await Task.sleep(for: .milliseconds(280))
            guard !Task.isCancelled, store.connectionState.isConnected else { return }
            await store.refreshSyncStatus()
            guard !Task.isCancelled, store.connectionState.isConnected else { return }
            await store.refreshBackups()
        }
        .onChange(of: store.serverURL) { _, _ in
            backupMessage = nil
            backupVerifications = [:]
        }
        .alert(
            zh ? "从备份恢复数据？" : "Restore from backup?",
            isPresented: Binding(get: { restoreTarget != nil }, set: { if !$0 { restoreTarget = nil } }),
            presenting: restoreTarget
        ) { backup in
            Button(zh ? "取消" : "Cancel", role: .cancel) {}
            Button(zh ? "确认恢复" : "Restore", role: .destructive) {
                Task {
                    let ok = await store.restoreBackup(filename: backup.filename)
                    if ok {
                        backupMessage = zh ? "已从 \(backup.filename) 恢复，后台任务已暂停待核实" : "Restored from \(backup.filename); background work paused"
                    }
                }
            }
        } message: { _ in
            Text(zh ? "恢复前会自动创建当前状态安全快照，恢复后后台任务将默认暂停等待你核实。" : "A safety snapshot is created first, and background tasks stay paused until you verify.")
        }
    }

    // MARK: - Group 1: 我的设备与连接

    private var deviceAndConnectionGroup: some View {
        MoriSettingsGroup(title: zh ? "我的设备与连接" : "Devices & Connection") {
            // This iPhone
            HStack(spacing: 12) {
                Image(systemName: "iphone")
                    .font(.system(size: 19, weight: .light))
                    .foregroundStyle(store.connectionState.isConnected ? store.accent.textColor : MoriStyle.secondary)
                    .frame(width: 24)

                VStack(alignment: .leading, spacing: 3) {
                    Text(zh ? "这台 \(ClientDeviceIdentity.deviceName)" : "This \(ClientDeviceIdentity.deviceName)")
                        .font(.system(size: 16, weight: .medium))
                        .foregroundStyle(MoriStyle.ink)
                    Text(localDeviceId)
                        .font(.system(size: 11.5, design: .monospaced))
                        .foregroundStyle(MoriStyle.quiet)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }

                Spacer(minLength: 8)

                HStack(spacing: 6) {
                    Circle()
                        .fill(statusDotColor)
                        .frame(width: 6.5, height: 6.5)
                    Text(connectionBadgeText)
                        .font(.system(size: 13.5))
                        .foregroundStyle(MoriStyle.secondary)
                }
            }
            .padding(.vertical, 10)
            .frame(minHeight: 60)

            if store.connectionState.isConnected, let sync = store.syncStatus {
                Button {
                    ChromaticHaptics.soft()
                    NativeClipboard.copy(sync.device.deviceId)
                    store.showToast(zh ? "已复制服务端副本 ID" : "Copied server replica ID")
                } label: {
                    MoriSettingsInfoRow(
                        title: zh ? "服务端副本 ID" : "Server replica ID",
                        value: sync.device.deviceId,
                        subtitle: zh ? "点击复制 · 用于多设备同步溯源" : "Tap to copy · multi-device sync identity",
                        monospacedValue: true
                    )
                }
                .buttonStyle(MoriSettingsPressStyle())

                MoriSettingsInfoRow(
                    title: zh ? "事件游标与在线设备" : "Event cursor & clients",
                    value: zh ? "\(sync.connectedDevices.count) 台在线 · #\(sync.latestEventSeq)" : "\(sync.connectedDevices.count) online · #\(sync.latestEventSeq)",
                    subtitle: sync.latestSyncClock.map { (zh ? "同步时钟：" : "Sync clock: ") + $0 }
                )

                let peerDevices = sync.connectedDevices.filter { $0.device.deviceId != localDeviceId }
                if !peerDevices.isEmpty {
                    ForEach(peerDevices) { peer in
                        HStack(spacing: 12) {
                            Image(systemName: peer.device.platform == "macos" ? "desktopcomputer" : "iphone")
                                .font(.system(size: 18, weight: .light))
                                .foregroundStyle(MoriStyle.secondary)
                                .frame(width: 24)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(peer.device.label ?? peer.device.deviceId)
                                    .font(.system(size: 15.5))
                                    .foregroundStyle(MoriStyle.ink)
                                Text(peer.focused
                                     ? (zh ? "当前活跃" : "Active now")
                                     : LocalTimestampFormatter.dialogueHeader(from: peer.lastSeenAt, isZh: zh))
                                    .font(.system(size: 12))
                                    .foregroundStyle(MoriStyle.quiet)
                            }
                            Spacer()
                            Circle()
                                .fill(peer.focused ? store.accent.color : MoriStyle.dim)
                                .frame(width: 6, height: 6)
                        }
                        .padding(.vertical, 8)
                        .frame(minHeight: 52)
                    }
                }
            }

            // Server URL & Keychain Token Form (isolated so keystrokes don't re-render Capture/Backups)
            MoriIOSConnectionFormSection(
                store: store,
                connectionDetailSubtitle: connectionDetailSubtitle
            )
        }
    }

    // MARK: - Group 2: Apple Watch 与健康采集同步 (Embedded Frozen Bridge Card)

    private var captureBridgeGroup: some View {
        MoriSettingsGroup(
            title: zh ? "Apple Watch 与健康采集同步" : "Apple Watch & Health Capture",
            caption: zh ? "管理手表离线队列、HealthKit 采集导出与独立上传通道。" : "Manage Watch outbox, HealthKit export, and capture upload channel.",
            topSpacing: 34
        ) {
            captureSection()
                .padding(.top, 2)
        }
    }

    // MARK: - Group 3: 本地快照与备份 (T6)

    private var backupsGroup: some View {
        let lastBackup = store.status?.lastBackupAt.map {
            LocalTimestampFormatter.dialogueHeader(from: $0, isZh: zh)
        }

        return MoriSettingsGroup(
            title: zh ? "本地快照与备份 (T6)" : "Local Snapshots & Backups (T6)",
            caption: zh ? "清单快照会连同 SQLite 数据库、1C Markdown 记忆库与产物生成 SHA-256 校验清单（不含隐私清除墓碑）。" : "Manifest snapshots bundle SQLite, 1C Markdown vault, and artifacts with SHA-256 verification (tombstone-safe).",
            topSpacing: 34
        ) {
            MoriSettingsActionRow(
                title: zh ? "立即创建清单快照" : "Create manifest snapshot",
                symbol: "shippingbox",
                accent: store.accent.textColor,
                busy: store.isManagingBackups,
                disabled: !store.connectionState.isConnected
            ) {
                backupMessage = nil
                Task {
                    if let snap = await store.createManifestBackup(reason: "ios_manual") {
                        backupMessage = zh
                            ? "已生成清单快照（\(snap.fileCount) 个文件）"
                            : "Manifest snapshot created (\(snap.fileCount) files)"
                    }
                }
            }

            MoriSettingsActionRow(
                title: zh ? "立即创建数据库热备" : "Create hot SQLite backup",
                symbol: "externaldrive.badge.plus",
                accent: store.accent.textColor,
                busy: store.isManagingBackups,
                disabled: !store.connectionState.isConnected
            ) {
                backupMessage = nil
                Task {
                    if await store.createManualBackup() {
                        backupMessage = zh ? "已完成数据库热备并校验通过" : "Database backup created & verified"
                    }
                }
            }

            if let lastBackup {
                Text((zh ? "上次自动/手动备份：" : "Last backup: ") + lastBackup)
                    .font(.system(size: 12.5))
                    .foregroundStyle(MoriStyle.quiet)
                    .padding(.top, 4)
            }

            if let backupMessage {
                Text(backupMessage)
                    .font(.system(size: 13))
                    .foregroundStyle(store.accent.textColor)
                    .padding(.top, 6)
            }

            if store.backups.isEmpty {
                Text(store.connectionState.isConnected
                     ? (zh ? "暂无历史快照记录。" : "No backup snapshots yet.")
                     : (zh ? "连接服务端后可查看与恢复快照。" : "Connect to server to view and restore snapshots."))
                    .font(.system(size: 13))
                    .foregroundStyle(MoriStyle.quiet)
                    .padding(.top, 10)
            } else {
                VStack(spacing: 10) {
                    ForEach(store.backups.prefix(10)) { item in
                        backupItemRow(item)
                    }
                }
                .padding(.top, 12)
            }
        }
    }

    private func backupItemRow(_ item: BackupInfoDTO) -> some View {
        let verification = backupVerifications[item.filename]
        let isVerifying = verifyingFilenames.contains(item.filename)

        return HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                Text(LocalTimestampFormatter.dialogueHeader(from: item.createdAt, isZh: zh))
                    .font(.system(size: 14.5, weight: .medium))
                    .foregroundStyle(MoriStyle.ink)
                Text([item.reason ?? "backup", ByteFormatHelper.format(item.sizeBytes)].joined(separator: " · "))
                    .font(.system(size: 12))
                    .foregroundStyle(MoriStyle.quiet)
                    .lineLimit(1)
            }

            Spacer(minLength: 6)

            if isVerifying {
                ProgressView()
                    .controlSize(.small)
                    .frame(width: 44, height: 36)
            } else if let verification {
                Text(verification.ok ? (zh ? "完整" : "OK") : (zh ? "异常" : "Invalid"))
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(verification.ok ? store.accent.textColor : MoriStyle.danger)
                    .padding(.horizontal, 6)
            } else {
                Button {
                    ChromaticHaptics.soft()
                    Task {
                        verifyingFilenames.insert(item.filename)
                        if let res = await store.verifyBackup(filename: item.filename) {
                            backupVerifications[item.filename] = res
                        }
                        verifyingFilenames.remove(item.filename)
                    }
                } label: {
                    Text(zh ? "校验" : "Verify")
                        .font(.system(size: 13.5))
                        .foregroundStyle(MoriStyle.secondary)
                        .frame(minWidth: 44, minHeight: 38)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!store.connectionState.isConnected || store.isManagingBackups)
            }

            Button {
                ChromaticHaptics.soft()
                restoreTarget = item
            } label: {
                Text(zh ? "恢复" : "Restore")
                    .font(.system(size: 13.5, weight: .medium))
                    .foregroundStyle(MoriStyle.quiet)
                    .frame(minWidth: 44, minHeight: 38)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!store.connectionState.isConnected || store.isManagingBackups)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
    }

    // MARK: - Connection Helpers

    private var statusDotColor: Color {
        switch store.connectionState {
        case .connected: return store.accent.color
        case .connecting: return Color.orange
        case .offline: return MoriStyle.quiet
        }
    }

    private var connectionBadgeText: String {
        switch store.connectionState {
        case .connected:
            return store.isLocalBackend ? (zh ? "已连接 · 本地" : "Connected · Local") : (zh ? "已连接" : "Connected")
        case .connecting:
            return zh ? "连接中…" : "Connecting…"
        case .offline:
            return zh ? "已离线" : "Offline"
        }
    }

    private var connectionDetailSubtitle: String {
        switch store.connectionState {
        case .connected:
            return store.isLocalBackend ? (zh ? "已连接本地服务" : "Connected to local backend") : (zh ? "已连接远程服务" : "Connected to remote backend")
        case .connecting:
            return zh ? "正在连接服务…" : "Connecting to backend…"
        case .offline(let reason):
            let clean = reason.trimmingCharacters(in: .whitespacesAndNewlines)
            if clean.isEmpty { return zh ? "当前离线，未同步" : "Offline, not synced" }
            return zh ? "已离线 · \(clean)" : "Offline · \(clean)"
        }
    }
}

private enum MoriIOSDeviceIdentityCache {
    static let deviceId: String = ClientDeviceIdentity.deviceId
}

private struct MoriIOSConnectionFormSection: View {
    @ObservedObject var store: CompanionStore
    let connectionDetailSubtitle: String

    @State private var serverDraft = ""
    @State private var tokenDraft = ""
    @State private var confirmClearToken = false

    private var zh: Bool { store.language == .zh }
    private var canConnect: Bool {
        !serverDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && store.connectionState != .connecting
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            MoriSettingsField(
                label: zh ? "服务端地址 (Backend URL)" : "Backend URL",
                subtitle: connectionDetailSubtitle
            ) {
                TextField("http://127.0.0.1:3789", text: $serverDraft)
                    .textFieldStyle(.plain)
                    .font(.system(size: 14, design: .monospaced))
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.go)
                    .onSubmit { saveAndConnect() }
            }
            .padding(.top, 8)

            MoriSettingsField(
                label: zh ? "访问密钥 (API Token)" : "API Token",
                subtitle: store.apiToken.isEmpty
                    ? (zh ? "本机调试可留空；公网隧道必填（安全存入钥匙串）" : "Optional locally; required for tunnel (saved in Keychain)")
                    : (zh ? "已安全保存在本机钥匙串，留空保持不变" : "Saved in Keychain; leave blank to keep")
            ) {
                SecureField(
                    store.apiToken.isEmpty
                        ? (zh ? "与 ASSISTANT_API_TOKEN 一致" : "Bearer token")
                        : "••••••••",
                    text: $tokenDraft
                )
                .textFieldStyle(.plain)
                .font(.system(size: 14, design: .monospaced))
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.go)
                .onSubmit { saveAndConnect() }
            }

            HStack(spacing: 12) {
                Button {
                    saveAndConnect()
                } label: {
                    HStack(spacing: 6) {
                        if store.connectionState == .connecting {
                            ProgressView().controlSize(.small).tint(MoriStyle.canvas)
                        }
                        Text(store.connectionState == .connecting ? (zh ? "连接中…" : "Connecting…") : (zh ? "连接" : "Connect"))
                            .font(.system(size: 15, weight: .medium))
                    }
                    .foregroundStyle(canConnect ? MoriStyle.canvas : MoriStyle.quiet)
                    .frame(maxWidth: .infinity, minHeight: 46)
                    .background(canConnect ? MoriStyle.ink : MoriStyle.bubble, in: Capsule())
                }
                .buttonStyle(MoriSettingsPressStyle())
                .disabled(!canConnect)

                if !store.apiToken.isEmpty || !tokenDraft.isEmpty {
                    Button {
                        ChromaticHaptics.soft()
                        if store.apiToken.isEmpty {
                            tokenDraft = ""
                        } else {
                            confirmClearToken = true
                        }
                    } label: {
                        Text(zh ? "清除密钥" : "Clear key")
                            .font(.system(size: 15, weight: .medium))
                            .foregroundStyle(MoriStyle.danger)
                            .padding(.horizontal, 18)
                            .frame(minHeight: 46)
                            .background(MoriStyle.surface, in: Capsule())
                    }
                    .buttonStyle(MoriSettingsPressStyle())
                }
            }
            .padding(.top, 10)
        }
        .onAppear {
            serverDraft = store.serverURL
            tokenDraft = ""
        }
        .onChange(of: store.serverURL) { _, next in
            serverDraft = next
            tokenDraft = ""
        }
        .alert(zh ? "清除本机保存的访问密钥？" : "Clear the saved access token?", isPresented: $confirmClearToken) {
            Button(zh ? "取消" : "Cancel", role: .cancel) {}
            Button(zh ? "清除密钥" : "Clear token", role: .destructive) {
                tokenDraft = ""
                store.apiToken = ""
                Task { await store.bootstrapAndConnect() }
            }
        } message: {
            Text(zh ? "清除后将从钥匙串移除 API Token 并尝试重新连接。" : "Removes the API token from Keychain and reconnects.")
        }
    }

    private func saveAndConnect() {
        let cleanURL = serverDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanURL.isEmpty else { return }
        NativeKeyboard.dismiss()
        let newToken = tokenDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        if !newToken.isEmpty || store.serverURL != cleanURL {
            store.apiToken = newToken
        }
        tokenDraft = ""
        store.serverURL = cleanURL
        Task { await store.bootstrapAndConnect() }
    }
}
#endif

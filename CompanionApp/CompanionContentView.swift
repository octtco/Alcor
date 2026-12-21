import SwiftUI

struct CompanionContentView: View {
    @ObservedObject private var outbox = OutboxStore.shared
    @ObservedObject private var uploader = SyncUploader.shared
    @ObservedObject private var health = HealthKitManager.shared
    @ObservedObject private var connectivity = PhoneConnectivityManager.shared

    var body: some View {
        NavigationStack {
            Form {
                Section("采集与同步状态") {
                    LabeledContent("Apple Watch 配对", value: connectivity.isPaired ? "已配对" : "未配对")
                    LabeledContent("Watch App 状态", value: connectivity.isWatchAppInstalled ? "已安装" : "未安装")
                    LabeledContent("Outbox 待上传队列", value: "\(outbox.items.count) 项")
                    LabeledContent("同步状态", value: uploader.lastSyncMessage)
                    LabeledContent("健康导出", value: health.lastExportStatus)

                    HStack {
                        Button("立即同步到 Mac") {
                            uploader.flush()
                        }
                        .disabled(uploader.isSyncing)

                        Spacer()

                        Button("导出近 6h 健康数据") {
                            Task { await health.exportRecentWindow(hours: 6) }
                        }
                    }
                }

                Section("非局域网实时同步配置") {
                    Picker("同步通道", selection: $uploader.config.mode) {
                        ForEach(SyncTransportMode.allCases) { mode in
                            Text(mode.displayName).tag(mode)
                        }
                    }

                    TextField("Endpoint URL (Tailscale / Tunnel / R2)", text: $uploader.config.endpointURL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)

                    SecureField("Bearer Token", text: $uploader.config.bearerToken)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()

                    if uploader.config.mode == .r2Encrypted {
                        VStack(alignment: .leading, spacing: 6) {
                            TextField("AES-256-GCM 密钥 (Base64)", text: $uploader.config.encryptionKeyBase64)
                                .font(.caption.monospaced())
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()

                            Button("生成新 256-bit 加密密钥") {
                                uploader.config.encryptionKeyBase64 = CryptoEnvelope.generateBase64Key()
                            }
                            .font(.caption)
                        }
                    }
                }

                Section("最近事件") {
                    if uploader.recentEvents.isEmpty {
                        Text("等待手表音频切片、打点或健康数据...")
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(uploader.recentEvents, id: \.self) { line in
                            Text(line)
                                .font(.caption.monospaced())
                        }
                    }
                }
            }
            .navigationTitle("Personal Agent 采集端")
        }
    }
}

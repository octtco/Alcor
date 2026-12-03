import SwiftUI

struct WatchContentView: View {
    @StateObject private var recorder = WatchAudioRecorder()
    @ObservedObject private var connectivity = WatchConnectivityManager.shared
    @Environment(\.isLuminanceReduced) private var isLuminanceReduced
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        ScrollView {
            VStack(spacing: 10) {
                // Main all-day recording button
                Button {
                    recorder.toggleRecording()
                } label: {
                    VStack(spacing: 4) {
                        Image(systemName: recorder.isRecording ? "stop.circle.fill" : "record.circle")
                            .font(.system(size: 30))
                        Text(recorder.isRecording ? "停止全天录制" : "开始全天录制")
                            .font(.headline)
                        if recorder.isRecording, let startDate = recorder.sessionStart {
                            if isLuminanceReduced {
                                Text(recorder.isCapturingSpeech ? "有声录制中" : "静音省电待机")
                                    .font(.caption2)
                            } else {
                                // Compositor-driven timer: zero 1 Hz CPU wakeup in background.
                                Text(startDate, style: .timer)
                                    .font(.caption2.monospacedDigit())
                            }
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 8)
                }
                .tint(recorder.isRecording ? (recorder.isCapturingSpeech ? .red : .orange) : .green)

                Text(recorder.statusMessage)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)

                Toggle("静音省电休眠", isOn: $recorder.powerSavingEnabled)
                    .font(.caption2)
                    .padding(.horizontal, 2)

                Divider()

                // One-tap wrist moment markers
                Text("手腕一键打点")
                    .font(.caption)
                    .foregroundStyle(.secondary)

                LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 6) {
                    markerButton("身体不适", tag: "身体不适", tint: .orange)
                    markerButton("重要事件", tag: "重要事件", tint: .blue)
                    markerButton("灵感想法", tag: "灵感", tint: .purple)
                    markerButton("快速标记", tag: "打点", tint: .gray)
                }

                Divider()

                // Transfer status footer
                VStack(spacing: 4) {
                    Text("已存: \(recorder.chunkCount) ｜待传: \(connectivity.pendingFileCount)")
                        .font(.caption2)
                    Text(connectivity.lastTransferStatus)
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                    if connectivity.pendingFileCount > 0 {
                        Button("立即同步手机") {
                            connectivity.flushPendingChunks(force: true)
                        }
                        .font(.caption2)
                        .buttonStyle(.bordered)
                    }
                }
            }
            .padding(.horizontal, 4)
        }
        .onChange(of: scenePhase) { _, newPhase in
            if newPhase == .active {
                recorder.syncEngineHealth()
                connectivity.refreshPendingCount()
            }
        }
    }

    private func markerButton(_ title: String, tag: String, tint: Color) -> some View {
        Button {
            recorder.recordMarker(label: title, tags: [tag])
        } label: {
            Text(title)
                .font(.caption2)
                .frame(maxWidth: .infinity)
        }
        .tint(tint)
    }
}

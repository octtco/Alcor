import SwiftUI

// MARK: - Subtle Inline Execution & Trace Visibility Strip (macOS + iOS)

/// Displays live plain-language step progress while Alcor is executing tools/thinking,
/// and a quiet collapsible summary chip after completion with 1-click full-chain trace inspection.
public struct MessageExecutionStrip: View {
    public let store: CompanionStore
    public let message: MessageDTO
    public let accent: ChromaticAccent
    public let isZh: Bool
    public let onInspectTrace: (String) -> Void

    @State private var expanded = false

    public init(
        store: CompanionStore,
        message: MessageDTO,
        accent: ChromaticAccent,
        isZh: Bool,
        onInspectTrace: @escaping (String) -> Void
    ) {
        self.store = store
        self.message = message
        self.accent = accent
        self.isZh = isZh
        self.onInspectTrace = onInspectTrace
    }

    public var body: some View {
        let trace = store.effectiveTraceSteps(for: message)
        let reasoning = store.effectiveReasoningSummary(for: message)
        let detailSteps = trace.steps.filter { !$0.isSummary }
        let summaryStep = trace.steps.first(where: \.isSummary)
        let isStreaming = message.status == "streaming"
        let hasLiveWork = isStreaming && (!detailSteps.isEmpty || !reasoning.text.isEmpty)
        let hasCompletedWork = !isStreaming && (!detailSteps.isEmpty || !reasoning.text.isEmpty)

        if hasLiveWork || hasCompletedWork {
            VStack(alignment: .leading, spacing: 6) {
                Button {
                    ChromaticHaptics.soft()
                    withAnimation(.easeOut(duration: 0.16)) { expanded.toggle() }
                } label: {
                    HStack(spacing: 6) {
                        statusIndicator(summaryStep?.status ?? (isStreaming ? .running : .completed), isLive: trace.isLive || reasoning.isLive)
                        Text(headerLabel(summary: summaryStep, detailCount: detailSteps.count, hasReasoning: !reasoning.text.isEmpty, isLive: isStreaming))
                            .font(.system(size: 12, weight: isStreaming ? .medium : .regular))
                            .foregroundStyle(isStreaming ? MoriStyle.secondary : MoriStyle.quiet)
                            .lineLimit(1)
                        Image(systemName: "chevron.right")
                            .font(.system(size: 9.5, weight: .semibold))
                            .foregroundStyle(MoriStyle.quiet)
                            .rotationEffect(.degrees(expanded ? 90 : 0))
                    }
                    .padding(.horizontal, 9)
                    .padding(.vertical, 4.5)
                    .background(MoriStyle.surface, in: Capsule())
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)

                if expanded {
                    VStack(alignment: .leading, spacing: 8) {
                        if !reasoning.text.isEmpty {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(isZh ? "思考过程" : "Thinking")
                                    .font(.system(size: 11, weight: .medium))
                                    .foregroundStyle(MoriStyle.quiet)
                                Text(reasoning.text)
                                    .font(.system(size: 12))
                                    .foregroundStyle(MoriStyle.secondary)
                                    .lineSpacing(3.5)
                                    .textSelection(.enabled)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }

                        if !detailSteps.isEmpty {
                            VStack(alignment: .leading, spacing: 5) {
                                ForEach(detailSteps) { step in
                                    HStack(alignment: .firstTextBaseline, spacing: 7) {
                                        statusIndicator(step.status, isLive: step.status == .running)
                                        VStack(alignment: .leading, spacing: 1.5) {
                                            Text(step.title)
                                                .font(.system(size: 12, weight: .medium))
                                                .foregroundStyle(MoriStyle.ink)
                                                .fixedSize(horizontal: false, vertical: true)
                                            if !step.subtitle.isEmpty && step.subtitle != step.title {
                                                Text(step.subtitle)
                                                    .font(.system(size: 11))
                                                    .foregroundStyle(step.status == .failed ? MoriStyle.danger : MoriStyle.quiet)
                                                    .lineLimit(3)
                                            }
                                        }
                                        Spacer(minLength: 4)
                                        if !step.meta.isEmpty {
                                            Text(step.meta)
                                                .font(.system(size: 10.5))
                                                .foregroundStyle(step.status == .failed ? MoriStyle.danger : MoriStyle.quiet)
                                        }
                                    }
                                }
                            }
                        }

                        if !isStreaming {
                            HStack {
                                Spacer(minLength: 0)
                                Button {
                                    ChromaticHaptics.light()
                                    onInspectTrace(message.id)
                                } label: {
                                    HStack(spacing: 4) {
                                        Image(systemName: "waveform.path.ecg")
                                            .font(.system(size: 10.5, weight: .medium))
                                        Text(isZh ? "查看完整追踪时间线" : "Full trace timeline")
                                            .font(.system(size: 11.5, weight: .medium))
                                    }
                                    .foregroundStyle(accent.textColor)
                                }
                                .buttonStyle(.plain)
                            }
                            .padding(.top, 2)
                        }
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
                    .frame(maxWidth: 520, alignment: .leading)
                    .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .strokeBorder(MoriStyle.line, lineWidth: 0.5)
                    )
                }
            }
            .padding(.bottom, 2)
        }
    }

    @ViewBuilder
    private func statusIndicator(_ status: TraceStepStatus, isLive: Bool) -> some View {
        switch status {
        case .running:
            Circle()
                .fill(accent.color)
                .frame(width: 6, height: 6)
        case .failed:
            Image(systemName: "exclamationmark.circle.fill")
                .font(.system(size: 10.5))
                .foregroundStyle(MoriStyle.danger)
        case .awaitingApproval, .unknown, .paused:
            Circle()
                .fill(Color.orange)
                .frame(width: 6, height: 6)
        case .completed:
            Image(systemName: "checkmark")
                .font(.system(size: 9.5, weight: .semibold))
                .foregroundStyle(isLive ? accent.color : MoriStyle.quiet)
        }
    }

    private func headerLabel(summary: TraceStepItem?, detailCount: Int, hasReasoning: Bool, isLive: Bool) -> String {
        if let summary {
            return summary.title
        }
        if detailCount > 0 {
            if isLive {
                return isZh ? "正在执行第 \(detailCount) 步…" : "Running step \(detailCount)…"
            }
            return isZh ? "已执行 \(detailCount) 步" : "Completed \(detailCount) steps"
        }
        if hasReasoning {
            return isLive ? (isZh ? "正在思考…" : "Thinking…") : (isZh ? "已思考" : "Thought process")
        }
        return isZh ? "执行记录" : "Steps"
    }
}

// MARK: - Full-Chain Trace Timeline Drawer / Sheet

public struct MessageTraceDrawerSheet: View {
    @ObservedObject public var store: CompanionStore
    public let messageId: String
    @Environment(\.dismiss) private var dismiss

    @State private var loading = true
    @State private var timeline: TraceTimelineResponseDTO?
    @State private var copiedId = false

    private var isZh: Bool { store.language == .zh }

    public init(store: CompanionStore, messageId: String) {
        self.store = store
        self.messageId = messageId
    }

    public var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Image(systemName: "waveform.path.ecg")
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(store.accent.color)
                Text(isZh ? "执行时间线与排障详情" : "Execution Trace Timeline")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(MoriStyle.ink)
                Spacer()
                Button { dismiss() } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(MoriStyle.secondary)
                        .frame(width: 28, height: 28)
                        .background(Circle().fill(MoriStyle.surface))
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 12)
            .background(MoriStyle.canvas)
            .overlay(alignment: .bottom) { Rectangle().fill(MoriStyle.line).frame(height: 0.5) }

            Group {
                if loading {
                    VStack(spacing: 10) {
                        ProgressView()
                        Text(isZh ? "正在加载全链路记录…" : "Loading trace timeline…")
                            .font(.system(size: 12.5))
                            .foregroundStyle(MoriStyle.quiet)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if let timeline {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 14) {
                            summaryHeader(timeline)
                            VStack(alignment: .leading, spacing: 6) {
                                Text(isZh ? "关键步骤（\(timeline.spans.count)）" : "Spans (\(timeline.spans.count))")
                                    .font(.system(size: 12, weight: .medium))
                                    .foregroundStyle(MoriStyle.quiet)
                                ForEach(timeline.spans) { span in
                                    spanRow(span)
                                }
                            }
                        }
                        .padding(18)
                    }
                } else {
                    VStack(spacing: 8) {
                        Image(systemName: "doc.text.magnifyingglass")
                            .font(.system(size: 24, weight: .light))
                            .foregroundStyle(MoriStyle.quiet)
                        Text(isZh ? "暂未找到该条消息的追踪记录" : "No trace recorded for this message")
                            .font(.system(size: 13.5))
                            .foregroundStyle(MoriStyle.secondary)
                        Text(isZh ? "早期历史消息或尚未触发后端追踪的回复不会生成时间线。" : "Older messages or local-only notices do not have backend traces.")
                            .font(.system(size: 12))
                            .foregroundStyle(MoriStyle.quiet)
                    }
                    .padding(24)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .background(MoriStyle.canvas)
        }
        #if os(macOS)
        .frame(minWidth: 560, idealWidth: 640, minHeight: 420, idealHeight: 520)
        #else
        .presentationDetents([.medium, .large])
        #endif
        .task(id: messageId) {
            loading = true
            timeline = await store.fetchMessageTraceTimeline(messageId: messageId)
            loading = false
        }
    }

    private func summaryHeader(_ tl: TraceTimelineResponseDTO) -> some View {
        let errorSpans = tl.spans.filter { $0.status == "error" || $0.errorCode != nil }
        let totalMs = tl.spans.compactMap(\.durationMs).max() ?? 0
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Circle()
                    .fill(errorSpans.isEmpty ? store.accent.color : MoriStyle.danger)
                    .frame(width: 7, height: 7)
                Text(errorSpans.isEmpty
                     ? (isZh ? "本轮运行正常" : "Completed cleanly")
                     : (isZh ? "发现 \(errorSpans.count) 处异常步骤" : "\(errorSpans.count) step(s) failed"))
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(MoriStyle.ink)
                Spacer()
                if totalMs > 0 {
                    Text(formatDuration(totalMs))
                        .font(.system(size: 12, design: .monospaced))
                        .foregroundStyle(MoriStyle.secondary)
                }
            }
            HStack(spacing: 8) {
                Text("Trace: \(tl.run.traceId)")
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(MoriStyle.quiet)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Button {
                    NativeClipboard.copy(tl.run.traceId)
                    copiedId = true
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.4) { copiedId = false }
                } label: {
                    Text(copiedId ? (isZh ? "已复制" : "Copied") : (isZh ? "复制 ID" : "Copy ID"))
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(store.accent.textColor)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private func spanRow(_ span: TraceSpanRowDTO) -> some View {
        let isError = span.status == "error" || span.errorCode != nil
        let friendlyName = friendlySpanTitle(span)
        return VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Circle()
                    .fill(isError ? MoriStyle.danger : (span.status == "ok" || span.status == "completed" ? store.accent.color : Color.orange))
                    .frame(width: 6, height: 6)
                Text(friendlyName)
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(MoriStyle.ink)
                Spacer(minLength: 6)
                if let ms = span.durationMs {
                    Text(formatDuration(ms))
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(ms > 5000 ? Color.orange : MoriStyle.quiet)
                }
            }
            HStack(spacing: 6) {
                Text(span.kind)
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundStyle(MoriStyle.quiet)
                if let code = span.errorCode, !code.isEmpty {
                    Text(code)
                        .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                        .foregroundStyle(MoriStyle.danger)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 1)
                        .background(MoriStyle.danger.opacity(0.12), in: Capsule())
                }
            }
            if let errText = span.summary?["error"]?.stringValue ?? span.summary?["message"]?.stringValue, !errText.isEmpty {
                Text(errText)
                    .font(.system(size: 11.5))
                    .foregroundStyle(isError ? MoriStyle.danger : MoriStyle.secondary)
                    .textSelection(.enabled)
                    .lineLimit(4)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private func friendlySpanTitle(_ span: TraceSpanRowDTO) -> String {
        if span.kind == "tool_call" || span.name.hasPrefix("tool:") {
            let rawTool = span.name.replacingOccurrences(of: "tool:", with: "")
            return ToolDisplayHelper.friendlyTitle(for: rawTool)
        }
        if span.kind == "model_call" {
            let model = span.summary?["model"]?.stringValue
            return isZh ? "模型推理\(model.map { " · \($0)" } ?? "")" : "Model call\(model.map { " · \($0)" } ?? "")"
        }
        if span.kind == "turn" {
            return isZh ? "主对话回合" : "Chat turn"
        }
        return span.name
    }

    private func formatDuration(_ ms: Double) -> String {
        if ms >= 1000 { return String(format: "%.1fs", ms / 1000.0) }
        return "\(Int(ms.rounded()))ms"
    }
}

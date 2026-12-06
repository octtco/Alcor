import SwiftUI

// MARK: - Semantic System Error Classification

public struct SystemErrorDiagnostic: Equatable, Sendable {
    public let title: String
    public let badge: String
    public let hint: String?
    public let suggestSettings: Bool

    public static func classify(code: String?, detail: String, isZh: Bool) -> SystemErrorDiagnostic {
        let lowerDetail = detail.lowercased()
        let upperCode = (code ?? "").uppercased()
        let httpBadge = extractHTTPBadge(from: detail)

        if upperCode == "EGRESS_BLOCKED" || detail.contains("数据出站拦截") {
            return SystemErrorDiagnostic(
                title: isZh ? "隐私数据出站拦截" : "Restricted egress blocked",
                badge: "EGRESS_BLOCKED",
                hint: isZh ? "受限隐私内容默认不会发送到外部模型" : "Restricted data is blocked from external model egress by default.",
                suggestSettings: false
            )
        }

        if upperCode == "BUDGET_EXCEEDED" || detail.contains("预算") || lowerDetail.contains("budget") {
            return SystemErrorDiagnostic(
                title: isZh ? "已触及预算上限" : "Budget limit reached",
                badge: "BUDGET",
                hint: isZh ? "可在设置中查看当日用量或调整额度" : "Review daily usage or adjust limits in Settings.",
                suggestSettings: true
            )
        }

        if httpBadge == "HTTP 401" || lowerDetail.contains("invalid api key") || lowerDetail.contains("unauthorized") || lowerDetail.contains("authentication") {
            return SystemErrorDiagnostic(
                title: isZh ? "API 密钥无效或已过期" : "Invalid or expired API key",
                badge: httpBadge ?? "HTTP 401",
                hint: isZh ? "请检查后端模型 API Key 配置" : "Check your backend model API key.",
                suggestSettings: true
            )
        }

        if httpBadge == "HTTP 403" || lowerDetail.contains("forbidden") || lowerDetail.contains("permission") {
            return SystemErrorDiagnostic(
                title: isZh ? "模型接口访问被拒绝" : "Model access forbidden",
                badge: httpBadge ?? "HTTP 403",
                hint: isZh ? "当前密钥无权调用该接口" : "Configured key lacks endpoint permission.",
                suggestSettings: true
            )
        }

        if httpBadge == "HTTP 429" || lowerDetail.contains("rate limit") || lowerDetail.contains("too many requests") || lowerDetail.contains("insufficient_quota") {
            return SystemErrorDiagnostic(
                title: isZh ? "请求触发限流或额度不足" : "Rate limit or quota exceeded",
                badge: httpBadge ?? "HTTP 429",
                hint: isZh ? "请稍后再试或检查模型额度" : "Try again shortly or check model quota.",
                suggestSettings: true
            )
        }

        if httpBadge == "HTTP 404" || lowerDetail.contains("model_not_found") || lowerDetail.contains("not found") {
            return SystemErrorDiagnostic(
                title: isZh ? "未找到对应模型或接口" : "Model or endpoint not found",
                badge: httpBadge ?? "HTTP 404",
                hint: isZh ? "请核对模型名称与接口地址" : "Verify model name and base URL.",
                suggestSettings: true
            )
        }

        if let http = httpBadge, http.hasPrefix("HTTP 5") || lowerDetail.contains("overloaded") {
            return SystemErrorDiagnostic(
                title: isZh ? "上游模型服务暂时不可用" : "Upstream service unavailable",
                badge: http,
                hint: isZh ? "稍后重新发送即可" : "Temporary outage; retry shortly.",
                suggestSettings: false
            )
        }

        if lowerDetail.contains("timeout") || lowerDetail.contains("timed out") || lowerDetail.contains("econnrefused") || lowerDetail.contains("fetch failed") || lowerDetail.contains("network") || upperCode == "CLIENT_ERROR" {
            return SystemErrorDiagnostic(
                title: isZh ? "网络或服务连接异常" : "Connection failed",
                badge: httpBadge ?? (upperCode.isEmpty ? "NETWORK" : upperCode),
                hint: isZh ? "请确认本地服务在线且网络畅通" : "Check local backend and network.",
                suggestSettings: true
            )
        }

        return SystemErrorDiagnostic(
            title: isZh ? "系统请求未能完成" : "Request failed",
            badge: httpBadge ?? (upperCode.isEmpty ? "SYSTEM" : upperCode),
            hint: nil,
            suggestSettings: upperCode == "MODEL_ERROR"
        )
    }

    private static func extractHTTPBadge(from detail: String) -> String? {
        guard let regex = try? NSRegularExpression(pattern: "HTTP\\s+(\\d{3})", options: [.caseInsensitive]) else {
            return nil
        }
        let range = NSRange(detail.startIndex..., in: detail)
        guard let match = regex.firstMatch(in: detail, options: [], range: range),
              let codeRange = Range(match.range(at: 1), in: detail) else {
            return nil
        }
        return "HTTP \(detail[codeRange])"
    }
}

// MARK: - Whisper-Quiet Centered System Notice (Collapsed By Default, Click For Raw Detail)

public struct SystemErrorNoticeView: View {
    public let code: String?
    public let detail: String
    public let providerModel: String?
    public let timestamp: String?
    public let isZh: Bool
    public let compact: Bool
    public let telemetry: TelemetryTracker?
    public let traceId: String?
    public let onOpenSettings: (() -> Void)?

    @State private var expanded = false
    @State private var copied = false

    private let mutedDot = Color(hex: 0xB85C64).opacity(0.72)

    public init(
        code: String?,
        detail: String,
        providerModel: String? = nil,
        timestamp: String? = nil,
        isZh: Bool = true,
        compact: Bool = false,
        telemetry: TelemetryTracker? = nil,
        traceId: String? = nil,
        onOpenSettings: (() -> Void)? = nil
    ) {
        self.code = code
        self.detail = detail
        self.providerModel = providerModel
        self.timestamp = timestamp
        self.isZh = isZh
        self.compact = compact
        self.telemetry = telemetry
        self.traceId = traceId
        self.onOpenSettings = onOpenSettings
    }

    public var body: some View {
        let diag = SystemErrorDiagnostic.classify(code: code, detail: detail, isZh: isZh)
        let cleanedDetail = detail.trimmingCharacters(in: .whitespacesAndNewlines)

        VStack(alignment: .leading, spacing: 6) {
            // Default: understated single-line centered system pill
            Button {
                ChromaticHaptics.soft()
                withAnimation(.easeOut(duration: 0.16)) {
                    expanded.toggle()
                }
                telemetry?.track(
                    "system_error.toggle_detail",
                    category: "ui_click",
                    surface: compact ? "side_chat" : "dialogue",
                    target: diag.badge,
                    traceId: traceId,
                    properties: ["expanded": .bool(expanded)]
                )
            } label: {
                HStack(spacing: 6) {
                    Circle()
                        .fill(mutedDot)
                        .frame(width: 5, height: 5)

                    Text("\(isZh ? "系统报错" : "System error") · \(diag.title)")
                        .font(.system(size: compact ? 11 : 11.5, weight: .regular))
                        .foregroundStyle(ChromaticPalette.fgSecondary)
                        .lineLimit(1)

                    Text(diag.badge)
                        .font(.system(size: 10, weight: .medium, design: .monospaced))
                        .foregroundStyle(ChromaticPalette.fgMuted)

                    Image(systemName: expanded ? "chevron.up" : "chevron.down")
                        .font(.system(size: 8.5, weight: .medium))
                        .foregroundStyle(ChromaticPalette.fgMuted.opacity(0.85))
                }
                .padding(.horizontal, 11)
                .frame(height: 26)
                .background(
                    Capsule()
                        .fill(ChromaticPalette.bgWell.opacity(0.68))
                )
            }
            .buttonStyle(.plain)

            // Quiet expandable raw diagnostic strip (only shown when clicked)
            if expanded {
                VStack(alignment: .leading, spacing: 6) {
                    if !cleanedDetail.isEmpty {
                        Text(cleanedDetail)
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundStyle(ChromaticPalette.fgSecondary)
                            .lineSpacing(2.5)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }

                    HStack(spacing: 10) {
                        if let pm = providerModel {
                            Text(pm)
                                .font(.system(size: 10, design: .monospaced))
                                .foregroundStyle(ChromaticPalette.fgMuted)
                                .lineLimit(1)
                        } else if let hint = diag.hint {
                            Text(hint)
                                .font(.system(size: 10.5))
                                .foregroundStyle(ChromaticPalette.fgMuted)
                                .lineLimit(1)
                        }

                        Spacer(minLength: 6)

                        Button {
                            ChromaticHaptics.light()
                            NativeClipboard.copy(cleanedDetail)
                            copied = true
                            telemetry?.track(
                                "system_error.copy",
                                category: "ui_click",
                                surface: compact ? "side_chat" : "dialogue",
                                target: diag.badge,
                                traceId: traceId
                            )
                            DispatchQueue.main.asyncAfter(deadline: .now() + 1.4) {
                                copied = false
                            }
                        } label: {
                            Text(copied ? (isZh ? "已复制" : "Copied") : (isZh ? "复制" : "Copy"))
                                .font(.system(size: 10.5, weight: .medium))
                                .foregroundStyle(ChromaticPalette.fgSecondary)
                        }
                        .buttonStyle(.plain)

                        if diag.suggestSettings, let onOpenSettings {
                            Button {
                                ChromaticHaptics.light()
                                telemetry?.track(
                                    "system_error.open_settings",
                                    category: "ui_click",
                                    surface: compact ? "side_chat" : "dialogue",
                                    target: diag.badge,
                                    traceId: traceId
                                )
                                onOpenSettings()
                            } label: {
                                Text(isZh ? "设置" : "Settings")
                                    .font(.system(size: 10.5, weight: .medium))
                                    .foregroundStyle(ChromaticPalette.fgSecondary)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                .padding(.horizontal, 11)
                .padding(.vertical, 8)
                .frame(maxWidth: compact ? .infinity : 440, alignment: .leading)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(ChromaticPalette.bgCanvas)
                        .overlay(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .strokeBorder(ChromaticPalette.hairline, lineWidth: 1)
                        )
                )
                .transition(.opacity.combined(with: .scale(scale: 0.98, anchor: .top)))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 2)
    }
}

import SwiftUI

// MARK: - Semantic System Error Classification

public struct SystemErrorDiagnostic: Equatable, Sendable {
    public let title: String
    public let badge: String
    public let hint: String?
    public let suggestSettings: Bool

    public static func classify(code: String?, detail: String, isZh: Bool) -> SystemErrorDiagnostic {
        let lower = detail.lowercased()
        let upper = (code ?? "").uppercased()
        let http = extractHTTPBadge(from: detail)

        if upper == "EGRESS_BLOCKED" || detail.contains("数据出站拦截") {
            return .init(title: isZh ? "隐私数据出站拦截" : "Restricted egress blocked", badge: "EGRESS_BLOCKED",
                         hint: isZh ? "受限隐私内容默认不会发送到外部模型" : "Restricted data is blocked from external model egress by default.", suggestSettings: false)
        }
        if upper == "BUDGET_EXCEEDED" || detail.contains("预算") || lower.contains("budget") {
            return .init(title: isZh ? "已触及预算上限" : "Budget limit reached", badge: "BUDGET",
                         hint: isZh ? "可在设置中查看当日用量或调整额度" : "Review daily usage or adjust limits in Settings.", suggestSettings: true)
        }
        if http == "HTTP 401" || lower.contains("invalid api key") || lower.contains("unauthorized") || lower.contains("authentication") {
            return .init(title: isZh ? "API 密钥无效或已过期" : "Invalid or expired API key", badge: http ?? "HTTP 401",
                         hint: isZh ? "请检查后端模型 API Key 配置" : "Check your backend model API key.", suggestSettings: true)
        }
        if http == "HTTP 403" || lower.contains("forbidden") || lower.contains("permission") {
            return .init(title: isZh ? "模型接口访问被拒绝" : "Model access forbidden", badge: http ?? "HTTP 403",
                         hint: isZh ? "当前密钥无权调用该接口" : "Configured key lacks endpoint permission.", suggestSettings: true)
        }
        if http == "HTTP 429" || lower.contains("rate limit") || lower.contains("too many requests") || lower.contains("insufficient_quota") {
            return .init(title: isZh ? "请求触发限流或额度不足" : "Rate limit or quota exceeded", badge: http ?? "HTTP 429",
                         hint: isZh ? "请稍后再试或检查模型额度" : "Try again shortly or check model quota.", suggestSettings: true)
        }
        if http == "HTTP 404" || lower.contains("model_not_found") || lower.contains("not found") {
            return .init(title: isZh ? "未找到对应模型或接口" : "Model or endpoint not found", badge: http ?? "HTTP 404",
                         hint: isZh ? "请核对模型名称与接口地址" : "Verify model name and base URL.", suggestSettings: true)
        }
        if let http, http.hasPrefix("HTTP 5") || lower.contains("overloaded") {
            return .init(title: isZh ? "上游模型服务暂时不可用" : "Upstream service unavailable", badge: http,
                         hint: isZh ? "稍后重新发送即可" : "Temporary outage; retry shortly.", suggestSettings: false)
        }
        if lower.contains("timeout") || lower.contains("timed out") || lower.contains("econnrefused") || lower.contains("fetch failed") || lower.contains("network") || upper == "CLIENT_ERROR" {
            return .init(title: isZh ? "网络或服务连接异常" : "Connection failed", badge: http ?? (upper.isEmpty ? "NETWORK" : upper),
                         hint: isZh ? "请确认本地服务在线且网络畅通" : "Check local backend and network.", suggestSettings: true)
        }
        return .init(title: isZh ? "系统请求未能完成" : "Request failed", badge: http ?? (upper.isEmpty ? "SYSTEM" : upper),
                     hint: nil, suggestSettings: upper == "MODEL_ERROR")
    }

    private static func extractHTTPBadge(from detail: String) -> String? {
        guard let regex = try? NSRegularExpression(pattern: "HTTP\\s+(\\d{3})", options: [.caseInsensitive]),
              let match = regex.firstMatch(in: detail, options: [], range: NSRange(detail.startIndex..., in: detail)),
              let range = Range(match.range(at: 1), in: detail) else { return nil }
        return "HTTP \(detail[range])"
    }
}

// MARK: - Whisper-Quiet System Error Notice (Collapsed By Default, Click For Raw Detail)

public struct SystemErrorNoticeView: View {
    public let code: String?
    public let detail: String
    public let providerModel: String?
    public let timestamp: String?
    public let isZh: Bool
    public let compact: Bool
    public let onRetry: (() -> Void)?
    public let onRestoreToComposer: (() -> Void)?
    public let onOpenSettings: (() -> Void)?
    public let accent: ChromaticAccent?

    @State private var expanded = false
    @State private var copied = false

    private let mutedDot = MoriStyle.danger

    public init(
        code: String?, detail: String, providerModel: String? = nil, timestamp: String? = nil,
        isZh: Bool = true, compact: Bool = false, accent: ChromaticAccent? = nil,
        onOpenSettings: (() -> Void)? = nil, onRetry: (() -> Void)? = nil, onRestoreToComposer: (() -> Void)? = nil
    ) {
        self.code = code; self.detail = detail; self.providerModel = providerModel
        self.timestamp = timestamp; self.isZh = isZh; self.compact = compact; self.accent = accent
        self.onOpenSettings = onOpenSettings; self.onRetry = onRetry; self.onRestoreToComposer = onRestoreToComposer
    }

    public var body: some View {
        let diag = SystemErrorDiagnostic.classify(code: code, detail: detail, isZh: isZh)
        let cleanedDetail = detail.trimmingCharacters(in: .whitespacesAndNewlines)

        #if os(macOS)
        VStack(alignment: .leading, spacing: 6) {
            Text(diag.title)
                .font(.system(size: 13))
                .foregroundStyle(MoriStyle.quiet)
                .fixedSize(horizontal: false, vertical: true)

            HStack(spacing: 16) {
                if let onRetry {
                    Button(action: onRetry) {
                        HStack(spacing: 5) {
                            Image(systemName: "arrow.clockwise").font(.system(size: 11.5, weight: .medium))
                            Text(isZh ? "重试" : "Retry").font(.system(size: 13, weight: .medium))
                        }
                        .foregroundStyle(accent?.textColor ?? MoriStyle.ink)
                        .frame(minHeight: 28)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
                if let onRestoreToComposer {
                    Button(action: onRestoreToComposer) {
                        Text(isZh ? "放回输入框" : "Put back in input")
                            .font(.system(size: 13))
                            .foregroundStyle(MoriStyle.quiet)
                            .frame(minHeight: 28)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
                if !cleanedDetail.isEmpty {
                    Button {
                        withAnimation(.easeOut(duration: 0.16)) { expanded.toggle() }
                    } label: {
                        Text(expanded ? (isZh ? "收起详情" : "Hide") : (isZh ? "详情" : "Details"))
                            .font(.system(size: 12.5))
                            .foregroundStyle(MoriStyle.quiet)
                            .frame(minHeight: 28)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
                if diag.suggestSettings, let onOpenSettings {
                    Button(action: onOpenSettings) {
                        Text(isZh ? "打开设置" : "Settings")
                            .font(.system(size: 12.5))
                            .foregroundStyle(MoriStyle.quiet)
                            .frame(minHeight: 28)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }

            if expanded && !cleanedDetail.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text(cleanedDetail)
                        .font(.system(size: 11.5, design: .monospaced))
                        .foregroundStyle(MoriStyle.secondary)
                        .lineSpacing(3)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    HStack(spacing: 10) {
                        if let pm = providerModel {
                            Text(pm).font(.system(size: 11, design: .monospaced)).foregroundStyle(MoriStyle.quiet).lineLimit(1)
                        } else if let hint = diag.hint {
                            Text(hint).font(.system(size: 11.5)).foregroundStyle(MoriStyle.quiet).lineLimit(1)
                        }
                        Spacer(minLength: 6)
                        Button {
                            NativeClipboard.copy(cleanedDetail); copied = true
                            DispatchQueue.main.asyncAfter(deadline: .now() + 1.4) { copied = false }
                        } label: {
                            Text(copied ? (isZh ? "已复制" : "Copied") : (isZh ? "复制" : "Copy"))
                                .font(.system(size: 11.5))
                                .foregroundStyle(MoriStyle.secondary)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 12).padding(.vertical, 9)
                .frame(maxWidth: compact ? .infinity : 480, alignment: .leading)
                .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 2)
        #else
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Button {
                    ChromaticHaptics.soft()
                    withAnimation(.easeOut(duration: 0.16)) { expanded.toggle() }
                } label: {
                    HStack(spacing: 6) {
                        Circle().fill(mutedDot).frame(width: 5, height: 5)
                        Text("\(isZh ? "系统报错" : "System error") · \(diag.title)")
                            .font(.system(size: compact ? 11 : 11.5)).foregroundStyle(ChromaticPalette.fgSecondary).lineLimit(1)
                        Text(diag.badge).font(.system(size: 10, weight: .medium, design: .monospaced)).foregroundStyle(ChromaticPalette.fgMuted)
                        Image(systemName: expanded ? "chevron.up" : "chevron.down")
                            .font(.system(size: 8.5, weight: .medium)).foregroundStyle(ChromaticPalette.fgMuted.opacity(0.85))
                    }
                    .padding(.horizontal, 11).frame(height: 26)
                    .background(Capsule().fill(ChromaticPalette.bgWell.opacity(0.68)))
                }
                .buttonStyle(.plain)
                if let onRetry {
                    Button {
                        ChromaticHaptics.light()
                        onRetry()
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "arrow.clockwise").font(.system(size: 10, weight: .semibold))
                            Text(isZh ? "重试" : "Retry").font(.system(size: compact ? 10.5 : 11, weight: .medium))
                        }
                        .foregroundStyle(ChromaticPalette.fgSecondary)
                        .padding(.horizontal, 10).frame(height: 26)
                        .background(Capsule().fill(ChromaticPalette.bgWell.opacity(0.68)))
                    }
                    .buttonStyle(.plain)
                }
            }

            if expanded {
                VStack(alignment: .leading, spacing: 6) {
                    if !cleanedDetail.isEmpty {
                        Text(cleanedDetail).font(.system(size: 11, design: .monospaced)).foregroundStyle(ChromaticPalette.fgSecondary)
                            .lineSpacing(2.5).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                    }
                    HStack(spacing: 10) {
                        if let pm = providerModel {
                            Text(pm).font(.system(size: 10, design: .monospaced)).foregroundStyle(ChromaticPalette.fgMuted).lineLimit(1)
                        } else if let hint = diag.hint {
                            Text(hint).font(.system(size: 10.5)).foregroundStyle(ChromaticPalette.fgMuted).lineLimit(1)
                        }
                        Spacer(minLength: 6)
                        Button {
                            ChromaticHaptics.light(); NativeClipboard.copy(cleanedDetail); copied = true
                            DispatchQueue.main.asyncAfter(deadline: .now() + 1.4) { copied = false }
                        } label: {
                            Text(copied ? (isZh ? "已复制" : "Copied") : (isZh ? "复制" : "Copy"))
                                .font(.system(size: 10.5, weight: .medium)).foregroundStyle(ChromaticPalette.fgSecondary)
                        }
                        .buttonStyle(.plain)
                        if diag.suggestSettings, let onOpenSettings {
                            Button { ChromaticHaptics.light(); onOpenSettings() } label: {
                                Text(isZh ? "设置" : "Settings").font(.system(size: 10.5, weight: .medium)).foregroundStyle(ChromaticPalette.fgSecondary)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                .padding(.horizontal, 11).padding(.vertical, 8)
                .frame(maxWidth: compact ? .infinity : 440, alignment: .leading)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous).fill(ChromaticPalette.bgCanvas)
                        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(ChromaticPalette.hairline, lineWidth: 1))
                )
                .transition(.opacity.combined(with: .scale(scale: 0.98, anchor: .top)))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 2)
        #endif
    }
}

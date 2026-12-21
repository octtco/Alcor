import SwiftUI
import WebKit
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - Interaction Context & Action Outcome

public struct IntelligentCardActionOutcome: Sendable {
    public let ok: Bool
    public let message: String?
    public let conflictRecordJSON: String?

    public init(ok: Bool, message: String? = nil, conflictRecordJSON: String? = nil) {
        self.ok = ok
        self.message = message
        self.conflictRecordJSON = conflictRecordJSON
    }
}

public struct IntelligentCardInteractionContext: Equatable {
    public let sessionId: String
    public let messageId: String
    public let cardRecordsJSON: String?
    public let disabledReason: String?
    public let onValuesChange: (_ digest: String, _ values: [String: Any], _ version: Int?) -> Void
    public let onAction: (_ digest: String, _ req: [String: Any]) async -> IntelligentCardActionOutcome

    public init(
        sessionId: String,
        messageId: String,
        cardRecordsJSON: String?,
        disabledReason: String? = nil,
        onValuesChange: @escaping (_ digest: String, _ values: [String: Any], _ version: Int?) -> Void,
        onAction: @escaping (_ digest: String, _ req: [String: Any]) async -> IntelligentCardActionOutcome
    ) {
        self.sessionId = sessionId
        self.messageId = messageId
        self.cardRecordsJSON = cardRecordsJSON
        self.disabledReason = disabledReason
        self.onValuesChange = onValuesChange
        self.onAction = onAction
    }

    public static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.sessionId == rhs.sessionId
            && lhs.messageId == rhs.messageId
            && lhs.cardRecordsJSON == rhs.cardRecordsJSON
            && lhs.disabledReason == rhs.disabledReason
    }
}

@MainActor
public func inlineCardContext(for message: MessageDTO, store: CompanionStore) -> IntelligentCardInteractionContext? {
    let lower = message.content.lowercased()
    guard message.metadata?["cardRecords"] != nil || lower.contains("<card") || lower.contains("```mermaid") else {
        return nil
    }
    let sessionId = message.sessionId
    let messageId = message.id
    let disabledReason: String? = store.connectionState.isConnected
        ? nil
        : (store.language == .zh ? "服务未连接，暂时无法提交" : "Service offline")
    return IntelligentCardInteractionContext(
        sessionId: sessionId,
        messageId: messageId,
        cardRecordsJSON: message.cardRecordsJSONString,
        disabledReason: disabledReason,
        onValuesChange: { [weak store] digest, values, version in
            guard let store else { return }
            Task { @MainActor in
                await store.updateInlineCardValues(
                    sessionId: sessionId,
                    messageId: messageId,
                    digest: digest,
                    values: values,
                    version: version
                )
            }
        },
        onAction: { [weak store] digest, req in
            guard let store else {
                return IntelligentCardActionOutcome(ok: false, message: "Unavailable")
            }
            return await store.submitInlineCardAction(
                sessionId: sessionId,
                messageId: messageId,
                digest: digest,
                req: req
            )
        }
    )
}

// MARK: - Offline Custom URL Scheme Handler (mori-siu://local/...)

private final class MoriSiuSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "mori-siu"
    static let host = "local"
    static let entryURL = URL(string: "mori-siu://local/host.html")!

    private let bundleRoot: URL?

    override init() {
        self.bundleRoot = Bundle.main.resourceURL?.appendingPathComponent("SimpleIntelligentUI", isDirectory: true)
        super.init()
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: any WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url,
              url.scheme == Self.scheme,
              url.host == Self.host,
              let root = bundleRoot else {
            urlSchemeTask.didFailWithError(URLError(.fileDoesNotExist))
            return
        }

        let rawPath = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let relative = rawPath.isEmpty ? "host.html" : rawPath
        if relative.contains("..") || relative.contains("\\") {
            urlSchemeTask.didFailWithError(URLError(.noPermissionsToReadFile))
            return
        }

        let resolved = root.appendingPathComponent(relative).standardizedFileURL
        let rootStd = root.standardizedFileURL.path
        guard resolved.path.hasPrefix(rootStd),
              let data = try? Data(contentsOf: resolved) else {
            urlSchemeTask.didFailWithError(URLError(.fileDoesNotExist))
            return
        }

        let mime = Self.mimeType(for: resolved.pathExtension.lowercased())
        let headers: [String: String] = [
            "Content-Type": mime,
            "Content-Length": "\(data.count)",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "max-age=3600",
        ]
        if let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers) {
            urlSchemeTask.didReceive(response)
            urlSchemeTask.didReceive(data)
            urlSchemeTask.didFinish()
        } else {
            urlSchemeTask.didFailWithError(URLError(.cannotDecodeRawData))
        }
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: any WKURLSchemeTask) {
        // Synchronous local bundle reads finish immediately; nothing to cancel.
    }

    private static func mimeType(for ext: String) -> String {
        switch ext {
        case "html", "htm": return "text/html; charset=utf-8"
        case "js", "mjs": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "svg": return "image/svg+xml"
        case "json": return "application/json; charset=utf-8"
        case "png": return "image/png"
        case "webp": return "image/webp"
        case "woff2": return "font/woff2"
        default: return "application/octet-stream"
        }
    }
}

/// Breaks the strong retain cycle between WKUserContentController and Coordinator.
private final class WeakSiuMessageHandler: NSObject, WKScriptMessageHandler {
    weak var target: (any WKScriptMessageHandler)?
    init(_ target: any WKScriptMessageHandler) { self.target = target }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(userContentController, didReceive: message)
    }
}

private struct SiuImageLightboxPayload: Identifiable {
    let id = UUID()
    let urls: [String]
    let alts: [String]
    let initialIndex: Int
}

private struct SiuExpandedSheetPayload: Identifiable {
    let id = UUID()
    let text: String
}

private enum SiuCardHeightCache {
    private static let cache: NSCache<NSString, NSNumber> = {
        let c = NSCache<NSString, NSNumber>()
        c.countLimit = 256
        return c
    }()

    static func key(source: String, isMermaid: Bool, fontSize: CGFloat) -> NSString {
        "\(source.hashValue)_\(isMermaid ? 1 : 0)_\(Int(fontSize.rounded()))" as NSString
    }

    static func height(source: String, isMermaid: Bool, fontSize: CGFloat) -> CGFloat? {
        cache.object(forKey: key(source: source, isMermaid: isMermaid, fontSize: fontSize)).map { CGFloat($0.doubleValue) }
    }

    static func store(_ height: CGFloat, source: String, isMermaid: Bool, fontSize: CGFloat) {
        cache.setObject(NSNumber(value: Double(height)), forKey: key(source: source, isMermaid: isMermaid, fontSize: fontSize))
    }
}

// MARK: - Inline Semantic Card & Mermaid Block View

public struct IntelligentCardBlockView: View {
    public let source: String
    public let isMermaid: Bool
    public let isStreaming: Bool
    public let accent: ChromaticAccent
    public let isZh: Bool
    public let fontSize: CGFloat
    public let cardContext: IntelligentCardInteractionContext?

    @Environment(\.colorScheme) private var colorScheme
    @State private var measuredHeight: CGFloat
    @State private var didMeasureOnce: Bool
    @State private var hasOverlay = false
    @State private var expandedSheet: SiuExpandedSheetPayload?
    @State private var imageLightbox: SiuImageLightboxPayload?

    public init(
        source: String,
        isMermaid: Bool,
        isStreaming: Bool,
        accent: ChromaticAccent,
        isZh: Bool,
        fontSize: CGFloat,
        cardContext: IntelligentCardInteractionContext? = nil
    ) {
        self.source = source
        self.isMermaid = isMermaid
        self.isStreaming = isStreaming
        self.accent = accent
        self.isZh = isZh
        self.fontSize = fontSize
        self.cardContext = cardContext
        let cached = SiuCardHeightCache.height(source: source, isMermaid: isMermaid, fontSize: fontSize)
        _measuredHeight = State(initialValue: cached ?? (isMermaid ? 220 : 120))
        _didMeasureOnce = State(initialValue: cached != nil)
    }

    private var accentHexString: String {
        String(format: "#%06X", accent.hex)
    }

    private var hostPayloadJSON: String {
        var dict: [String: Any] = [
            "text": source,
            "streaming": isStreaming,
            "theme": colorScheme == .dark ? "dark" : "light",
            "accentHex": accentHexString,
            "locale": isZh ? "zh" : "en",
            "fontSize": Double(max(13, min(18, fontSize))),
            "mode": "inline",
        ]
        if let disabledReason = cardContext?.disabledReason, !disabledReason.isEmpty {
            dict["disabledReason"] = disabledReason
        }
        if let rawRecords = cardContext?.cardRecordsJSON,
           let data = rawRecords.data(using: .utf8),
           let parsed = try? JSONSerialization.jsonObject(with: data) {
            dict["records"] = parsed
        } else {
            dict["records"] = [String: Any]()
        }
        guard let data = try? JSONSerialization.data(withJSONObject: dict, options: [.sortedKeys]),
              let str = String(data: data, encoding: .utf8) else {
            return "{}"
        }
        return str
    }

    public var body: some View {
        MoriSiuWebView(
            payloadJSON: hostPayloadJSON,
            mode: "inline",
            onHeightChange: { height, overlay in
                let maxH: CGFloat = overlay ? 1400 : 1200
                let clamped = max(56, min(maxH, height))
                if !isStreaming && !overlay {
                    SiuCardHeightCache.store(clamped, source: source, isMermaid: isMermaid, fontSize: fontSize)
                }
                if abs(clamped - measuredHeight) > 2 || overlay != hasOverlay {
                    let shouldAnimate = didMeasureOnce && !isStreaming
                    didMeasureOnce = true
                    if shouldAnimate {
                        withAnimation(.easeOut(duration: 0.14)) {
                            measuredHeight = clamped
                            hasOverlay = overlay
                        }
                    } else {
                        measuredHeight = clamped
                        hasOverlay = overlay
                    }
                }
            },
            onValuesChange: { digest, values, version in
                cardContext?.onValuesChange(digest, values, version)
            },
            onAction: { digest, req in
                guard let handler = cardContext?.onAction else {
                    return IntelligentCardActionOutcome(
                        ok: false,
                        message: isZh ? "当前页面为只读预览，请在对话中操作卡片。" : "Read-only preview. Interact from the chat thread."
                    )
                }
                return await handler(digest, req)
            },
            onOpenUrl: { url in
                Self.openExternalURL(url)
            },
            onOpenImage: { urls, alts, idx in
                imageLightbox = SiuImageLightboxPayload(urls: urls, alts: alts, initialIndex: idx)
            },
            onExpand: { text in
                expandedSheet = SiuExpandedSheetPayload(text: text)
            }
        )
        .frame(height: measuredHeight)
        .frame(maxWidth: MoriStyle.readingWidth, alignment: .leading)
        .sheet(item: $expandedSheet) { payload in
            SiuExpandedViewerSheet(
                source: payload.text,
                colorScheme: colorScheme,
                accentHex: accentHexString,
                isZh: isZh,
                fontSize: fontSize,
                cardContext: cardContext,
                onOpenUrl: { Self.openExternalURL($0) },
                onOpenImage: { urls, alts, idx in
                    imageLightbox = SiuImageLightboxPayload(urls: urls, alts: alts, initialIndex: idx)
                }
            )
        }
        .sheet(item: $imageLightbox) { payload in
            SiuNativeImageLightboxSheet(payload: payload, isZh: isZh)
        }
    }

    private static func openExternalURL(_ raw: String) {
        guard let url = URL(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
              let scheme = url.scheme?.lowercased(),
              scheme == "https" || scheme == "http" else {
            return
        }
        #if os(macOS)
        NSWorkspace.shared.open(url)
        #else
        UIApplication.shared.open(url)
        #endif
    }
}

// MARK: - Fullscreen Expanded Sheet (Mermaid Viewer / Interactive Zoom)

private struct SiuExpandedViewerSheet: View {
    let source: String
    let colorScheme: ColorScheme
    let accentHex: String
    let isZh: Bool
    let fontSize: CGFloat
    let cardContext: IntelligentCardInteractionContext?
    let onOpenUrl: (String) -> Void
    let onOpenImage: ([String], [String], Int) -> Void

    @Environment(\.dismiss) private var dismiss

    private var expandedPayloadJSON: String {
        var dict: [String: Any] = [
            "text": source,
            "streaming": false,
            "theme": colorScheme == .dark ? "dark" : "light",
            "accentHex": accentHex,
            "locale": isZh ? "zh" : "en",
            "fontSize": Double(max(13, min(18, fontSize))),
            "mode": "expanded",
        ]
        if let rawRecords = cardContext?.cardRecordsJSON,
           let data = rawRecords.data(using: .utf8),
           let parsed = try? JSONSerialization.jsonObject(with: data) {
            dict["records"] = parsed
        } else {
            dict["records"] = [String: Any]()
        }
        guard let data = try? JSONSerialization.data(withJSONObject: dict, options: [.sortedKeys]),
              let str = String(data: data, encoding: .utf8) else {
            return "{}"
        }
        return str
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Image(systemName: "sparkles.rectangle.stack")
                    .font(.system(size: 13.5, weight: .medium))
                    .foregroundStyle(MoriStyle.secondary)
                Text(isZh ? "卡片与图示详情" : "Card & Diagram")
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

            MoriSiuWebView(
                payloadJSON: expandedPayloadJSON,
                mode: "expanded",
                onHeightChange: { _, _ in },
                onValuesChange: { digest, values, version in
                    cardContext?.onValuesChange(digest, values, version)
                },
                onAction: { digest, req in
                    guard let handler = cardContext?.onAction else {
                        return IntelligentCardActionOutcome(ok: false, message: isZh ? "只读预览" : "Read-only")
                    }
                    return await handler(digest, req)
                },
                onOpenUrl: onOpenUrl,
                onOpenImage: onOpenImage,
                onExpand: { _ in }
            )
            .background(MoriStyle.canvas)
        }
        .background(MoriStyle.canvas)
        #if os(macOS)
        .frame(minWidth: 820, minHeight: 600)
        #else
        .presentationDetents([.large])
        .presentationCornerRadius(24)
        #endif
    }
}

// MARK: - Native Image Lightbox Sheet

private struct SiuNativeImageLightboxSheet: View {
    let payload: SiuImageLightboxPayload
    let isZh: Bool
    @Environment(\.dismiss) private var dismiss
    @State private var index: Int

    init(payload: SiuImageLightboxPayload, isZh: Bool) {
        self.payload = payload
        self.isZh = isZh
        _index = State(initialValue: max(0, min(payload.urls.count - 1, payload.initialIndex)))
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(payload.alts.indices.contains(index) && !payload.alts[index].isEmpty
                     ? payload.alts[index]
                     : (isZh ? "图片预览" : "Image Preview"))
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(MoriStyle.ink)
                    .lineLimit(1)
                Spacer()
                if payload.urls.count > 1 {
                    Text("\(index + 1) / \(payload.urls.count)")
                        .font(.system(size: 12, design: .monospaced))
                        .foregroundStyle(MoriStyle.quiet)
                }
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
            .overlay(alignment: .bottom) { Rectangle().fill(MoriStyle.line).frame(height: 0.5) }

            ZStack {
                MoriStyle.canvas.ignoresSafeArea()
                if payload.urls.indices.contains(index), let url = URL(string: payload.urls[index]) {
                    AsyncImage(url: url) { phase in
                        switch phase {
                        case .success(let image):
                            image.resizable().scaledToFit().padding(16)
                        case .failure:
                            Text(isZh ? "图片加载失败" : "Failed to load image").foregroundStyle(MoriStyle.quiet)
                        default:
                            ProgressView()
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            if payload.urls.count > 1 {
                HStack(spacing: 20) {
                    Button { index = max(0, index - 1) } label: {
                        Image(systemName: "chevron.left").frame(width: 36, height: 36)
                    }
                    .disabled(index <= 0)
                    Button { index = min(payload.urls.count - 1, index + 1) } label: {
                        Image(systemName: "chevron.right").frame(width: 36, height: 36)
                    }
                    .disabled(index >= payload.urls.count - 1)
                }
                .buttonStyle(.plain)
                .foregroundStyle(MoriStyle.ink)
                .padding(.vertical, 10)
            }
        }
        .background(MoriStyle.canvas)
        #if os(macOS)
        .frame(minWidth: 640, minHeight: 480)
        #endif
    }
}

// MARK: - Cross-Platform Offline WKWebView Bridge

private let siuMessageHandlerNames = [
    "siuReady",
    "siuHeight",
    "siuValuesChange",
    "siuAction",
    "siuOpenUrl",
    "siuOpenImage",
    "siuExpand",
]

private final class MoriSiuWebViewCoordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
    weak var webView: WKWebView?
    var isReady = false
    var pendingPayloadJSON: String
    var lastPushedPayloadJSON: String = ""

    var onHeightChange: (CGFloat, Bool) -> Void
    var onValuesChange: (String, [String: Any], Int?) -> Void
    var onAction: (String, [String: Any]) async -> IntelligentCardActionOutcome
    var onOpenUrl: (String) -> Void
    var onOpenImage: ([String], [String], Int) -> Void
    var onExpand: (String) -> Void

    private var actionTasks: [String: Task<Void, Never>] = [:]

    init(
        initialPayloadJSON: String,
        onHeightChange: @escaping (CGFloat, Bool) -> Void,
        onValuesChange: @escaping (String, [String: Any], Int?) -> Void,
        onAction: @escaping (String, [String: Any]) async -> IntelligentCardActionOutcome,
        onOpenUrl: @escaping (String) -> Void,
        onOpenImage: @escaping ([String], [String], Int) -> Void,
        onExpand: @escaping (String) -> Void
    ) {
        self.pendingPayloadJSON = initialPayloadJSON
        self.onHeightChange = onHeightChange
        self.onValuesChange = onValuesChange
        self.onAction = onAction
        self.onOpenUrl = onOpenUrl
        self.onOpenImage = onOpenImage
        self.onExpand = onExpand
    }

    deinit {
        for task in actionTasks.values { task.cancel() }
        actionTasks.removeAll()
    }

    func pushPayloadIfNeeded(_ payloadJSON: String) {
        pendingPayloadJSON = payloadJSON
        guard isReady, payloadJSON != lastPushedPayloadJSON, let webView else { return }
        lastPushedPayloadJSON = payloadJSON
        let js = "window.__moriSiuHost && window.__moriSiuHost.setProps(\(payloadJSON));"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    private func resolveActionInWebView(requestId: String, outcome: IntelligentCardActionOutcome) {
        guard let webView else { return }
        var dict: [String: Any] = ["ok": outcome.ok]
        if let msg = outcome.message { dict["message"] = msg }
        if let conflictRaw = outcome.conflictRecordJSON,
           let data = conflictRaw.data(using: .utf8),
           let parsed = try? JSONSerialization.jsonObject(with: data) {
            dict["conflictRecord"] = parsed
        }
        guard let reqIdData = try? JSONSerialization.data(withJSONObject: [requestId], options: []),
              let reqIdArr = String(data: reqIdData, encoding: .utf8),
              let outData = try? JSONSerialization.data(withJSONObject: dict, options: []),
              let outJSON = String(data: outData, encoding: .utf8) else {
            return
        }
        let js = "window.__moriSiuHost && window.__moriSiuHost.resolveAction((\(reqIdArr))[0], \(outJSON));"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        let body = message.body as? [String: Any]
        switch message.name {
        case "siuReady":
            isReady = true
            lastPushedPayloadJSON = ""
            pushPayloadIfNeeded(pendingPayloadJSON)

        case "siuHeight":
            let h = (body?["height"] as? Double) ?? (body?["height"] as? Int).map(Double.init)
            let overlay = (body?["hasOverlay"] as? Bool) ?? false
            if let h, h > 0 {
                DispatchQueue.main.async { [weak self] in
                    self?.onHeightChange(CGFloat(h), overlay)
                }
            }

        case "siuValuesChange":
            guard let digest = body?["digest"] as? String,
                  let values = body?["values"] as? [String: Any] else { return }
            let version = body?["version"] as? Int
            DispatchQueue.main.async { [weak self] in
                self?.onValuesChange(digest, values, version)
            }

        case "siuAction":
            guard let requestId = body?["requestId"] as? String,
                  let digest = body?["digest"] as? String,
                  let req = body?["req"] as? [String: Any] else { return }
            let handler = onAction
            let task = Task { @MainActor [weak self] in
                let outcome = await handler(digest, req)
                guard !Task.isCancelled, let self else { return }
                self.actionTasks.removeValue(forKey: requestId)
                self.resolveActionInWebView(requestId: requestId, outcome: outcome)
            }
            actionTasks[requestId] = task

        case "siuOpenUrl":
            if let url = body?["url"] as? String {
                DispatchQueue.main.async { [weak self] in self?.onOpenUrl(url) }
            }

        case "siuOpenImage":
            if let urls = body?["urls"] as? [String], !urls.isEmpty {
                let alts = (body?["alts"] as? [String]) ?? []
                let idx = (body?["index"] as? Int) ?? 0
                DispatchQueue.main.async { [weak self] in self?.onOpenImage(urls, alts, idx) }
            }

        case "siuExpand":
            if let text = body?["text"] as? String {
                DispatchQueue.main.async { [weak self] in self?.onExpand(text) }
            }

        default:
            break
        }
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow)
            return
        }
        let abs = url.absoluteString
        if abs == "about:blank" || abs == "about:srcdoc" {
            decisionHandler(.allow)
            return
        }
        if url.scheme == MoriSiuSchemeHandler.scheme && url.host == MoriSiuSchemeHandler.host {
            decisionHandler(.allow)
            return
        }
        if navigationAction.navigationType == .linkActivated,
           let scheme = url.scheme?.lowercased(),
           scheme == "https" || scheme == "http" {
            DispatchQueue.main.async { [weak self] in self?.onOpenUrl(abs) }
        }
        decisionHandler(.cancel)
    }
}

private func makeConfiguredSiuWebView(coordinator: MoriSiuWebViewCoordinator, passthroughVerticalScroll: Bool = false) -> WKWebView {
    let config = WKWebViewConfiguration()
    config.setURLSchemeHandler(MoriSiuSchemeHandler(), forURLScheme: MoriSiuSchemeHandler.scheme)
    let proxy = WeakSiuMessageHandler(coordinator)
    for name in siuMessageHandlerNames {
        config.userContentController.add(proxy, name: name)
    }
    config.preferences.setValue(false, forKey: "allowFileAccessFromFileURLs")
    #if os(macOS)
    let webView = PassthroughScrollWKWebView(frame: .zero, configuration: config)
    webView.passthroughVerticalScroll = passthroughVerticalScroll
    #else
    let webView = WKWebView(frame: .zero, configuration: config)
    #endif
    webView.navigationDelegate = coordinator
    coordinator.webView = webView
    webView.load(URLRequest(url: MoriSiuSchemeHandler.entryURL))
    return webView
}

#if os(macOS)
private struct MoriSiuWebView: NSViewRepresentable {
    let payloadJSON: String
    let mode: String
    let onHeightChange: (CGFloat, Bool) -> Void
    let onValuesChange: (String, [String: Any], Int?) -> Void
    let onAction: (String, [String: Any]) async -> IntelligentCardActionOutcome
    let onOpenUrl: (String) -> Void
    let onOpenImage: ([String], [String], Int) -> Void
    let onExpand: (String) -> Void

    func makeCoordinator() -> MoriSiuWebViewCoordinator {
        MoriSiuWebViewCoordinator(
            initialPayloadJSON: payloadJSON,
            onHeightChange: onHeightChange,
            onValuesChange: onValuesChange,
            onAction: onAction,
            onOpenUrl: onOpenUrl,
            onOpenImage: onOpenImage,
            onExpand: onExpand
        )
    }

    func makeNSView(context: Context) -> WKWebView {
        let webView = makeConfiguredSiuWebView(coordinator: context.coordinator, passthroughVerticalScroll: mode == "inline")
        webView.setValue(false, forKey: "drawsBackground")
        return webView
    }

    func updateNSView(_ webView: WKWebView, context: Context) {
        context.coordinator.onHeightChange = onHeightChange
        context.coordinator.onValuesChange = onValuesChange
        context.coordinator.onAction = onAction
        context.coordinator.onOpenUrl = onOpenUrl
        context.coordinator.onOpenImage = onOpenImage
        context.coordinator.onExpand = onExpand
        if let passthrough = webView as? PassthroughScrollWKWebView {
            passthrough.passthroughVerticalScroll = (mode == "inline")
        }
        context.coordinator.pushPayloadIfNeeded(payloadJSON)
    }

    static func dismantleNSView(_ nsView: WKWebView, coordinator: MoriSiuWebViewCoordinator) {
        for name in siuMessageHandlerNames {
            nsView.configuration.userContentController.removeScriptMessageHandler(forName: name)
        }
        nsView.navigationDelegate = nil
    }
}
#else
private struct MoriSiuWebView: UIViewRepresentable {
    let payloadJSON: String
    let mode: String
    let onHeightChange: (CGFloat, Bool) -> Void
    let onValuesChange: (String, [String: Any], Int?) -> Void
    let onAction: (String, [String: Any]) async -> IntelligentCardActionOutcome
    let onOpenUrl: (String) -> Void
    let onOpenImage: ([String], [String], Int) -> Void
    let onExpand: (String) -> Void

    func makeCoordinator() -> MoriSiuWebViewCoordinator {
        MoriSiuWebViewCoordinator(
            initialPayloadJSON: payloadJSON,
            onHeightChange: onHeightChange,
            onValuesChange: onValuesChange,
            onAction: onAction,
            onOpenUrl: onOpenUrl,
            onOpenImage: onOpenImage,
            onExpand: onExpand
        )
    }

    func makeUIView(context: Context) -> WKWebView {
        let webView = makeConfiguredSiuWebView(coordinator: context.coordinator)
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.scrollView.isScrollEnabled = (mode == "expanded")
        webView.scrollView.bounces = (mode == "expanded")
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.onHeightChange = onHeightChange
        context.coordinator.onValuesChange = onValuesChange
        context.coordinator.onAction = onAction
        context.coordinator.onOpenUrl = onOpenUrl
        context.coordinator.onOpenImage = onOpenImage
        context.coordinator.onExpand = onExpand
        webView.scrollView.isScrollEnabled = (mode == "expanded")
        context.coordinator.pushPayloadIfNeeded(payloadJSON)
    }

    static func dismantleUIView(_ uiView: WKWebView, coordinator: MoriSiuWebViewCoordinator) {
        for name in siuMessageHandlerNames {
            uiView.configuration.userContentController.removeScriptMessageHandler(forName: name)
        }
        uiView.navigationDelegate = nil
    }
}
#endif

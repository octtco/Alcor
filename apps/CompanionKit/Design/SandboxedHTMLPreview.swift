import SwiftUI
import WebKit
#if os(macOS)
import AppKit
#else
import UIKit
#endif

public enum HTMLPreviewMode: String, CaseIterable {
    case preview
    case source
}

/// Clipboard helper across macOS & iOS.
public enum NativeClipboard {
    public static func copy(_ text: String) {
        #if os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        #else
        UIPasteboard.general.string = text
        #endif
    }
}

/// Sculpted Porcelain H5 / SVG Live Artifact Card:
/// - Defaults to interactive sandboxed `预览` (WKWebView) with auto-measured height
/// - Seamless in-place toggle to `源码`, 1-click Copy, and Fullscreen Expand sheet
public struct HTMLArtifactCard: View {
    public let rawHTML: String
    public let isSVG: Bool
    public let accent: ChromaticAccent
    public let isZh: Bool
    public let isStreaming: Bool
    public let telemetry: TelemetryTracker?
    public let traceId: String?

    @State private var mode: HTMLPreviewMode = .preview
    @State private var measuredHeight: CGFloat = 200
    @State private var copied = false
    @State private var showExpanded = false

    public init(
        rawHTML: String,
        isSVG: Bool = false,
        accent: ChromaticAccent,
        isZh: Bool = true,
        isStreaming: Bool = false,
        telemetry: TelemetryTracker? = nil,
        traceId: String? = nil
    ) {
        self.rawHTML = rawHTML
        self.isSVG = isSVG
        self.accent = accent
        self.isZh = isZh
        self.isStreaming = isStreaming
        self.telemetry = telemetry
        self.traceId = traceId
    }

    private var extractedTitle: String {
        if isSVG { return isZh ? "SVG 图形预览" : "SVG Preview" }
        if let start = rawHTML.range(of: "<title>", options: .caseInsensitive),
           let end = rawHTML.range(of: "</title>", options: .caseInsensitive, range: start.upperBound..<rawHTML.endIndex) {
            let title = rawHTML[start.upperBound..<end.lowerBound].trimmingCharacters(in: .whitespacesAndNewlines)
            if !title.isEmpty { return String(title.prefix(36)) }
        }
        return isZh ? "H5 交互预览" : "H5 Preview"
    }

    private var effectiveMode: HTMLPreviewMode {
        isStreaming ? .source : mode
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            // Header bar
            HStack(spacing: 8) {
                HStack(spacing: 6) {
                    Image(systemName: isSVG ? "scribble.variable" : "safari")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(accent.color)
                    Text(extractedTitle)
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(ChromaticPalette.fgPrimary)
                        .lineLimit(1)
                    if isStreaming {
                        Text(isZh ? "生成中…" : "Streaming…")
                            .font(.system(size: 10.5))
                            .foregroundStyle(ChromaticPalette.fgMuted)
                    }
                }

                Spacer(minLength: 6)

                if !isStreaming {
                    CosmosSegmentedTabs(
                        selection: Binding(
                            get: { mode },
                            set: { next in
                                mode = next
                                telemetry?.track(
                                    "rich_content.h5_mode_toggle",
                                    category: "ui_click",
                                    surface: "dialogue",
                                    target: next.rawValue,
                                    traceId: traceId,
                                    properties: ["isSvg": .bool(isSVG)]
                                )
                            }
                        ),
                        items: [
                            CosmosTabItem(value: .preview, title: isZh ? "预览" : "Preview"),
                            CosmosTabItem(value: .source, title: isZh ? "源码" : "Code"),
                        ],
                        accent: accent,
                        compact: true
                    )
                }

                Button {
                    ChromaticHaptics.light()
                    NativeClipboard.copy(rawHTML)
                    copied = true
                    telemetry?.track(
                        "rich_content.code_copy",
                        category: "ui_click",
                        surface: "dialogue",
                        target: isSVG ? "svg_copy" : "h5_copy",
                        traceId: traceId
                    )
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                        copied = false
                    }
                } label: {
                    Image(systemName: copied ? "checkmark" : "doc.on.doc")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(copied ? accent.color : ChromaticPalette.fgMuted)
                        .frame(width: 26, height: 26)
                        .background(Circle().fill(ChromaticPalette.bgWell.opacity(0.75)))
                }
                .buttonStyle(.plain)
                .help(isZh ? "复制源码" : "Copy Source")

                if !isStreaming {
                    Button {
                        ChromaticHaptics.light()
                        showExpanded = true
                        telemetry?.track(
                            "rich_content.h5_expand",
                            category: "ui_click",
                            surface: "dialogue",
                            target: "h5_fullscreen",
                            traceId: traceId
                        )
                    } label: {
                        Image(systemName: "arrow.up.left.and.arrow.down.right")
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(ChromaticPalette.fgMuted)
                            .frame(width: 26, height: 26)
                            .background(Circle().fill(ChromaticPalette.bgWell.opacity(0.75)))
                    }
                    .buttonStyle(.plain)
                    .help(isZh ? "放大预览" : "Expand Preview")
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(Color.white)
            .overlay(alignment: .bottom) {
                Rectangle().fill(ChromaticPalette.hairline).frame(height: 1)
            }

            // Content body
            if effectiveMode == .preview {
                SandboxedHTMLWebView(
                    html: Self.wrapHTMLForPreview(rawHTML, isSVG: isSVG),
                    allowVerticalScroll: measuredHeight >= 440,
                    onHeightChange: { nextHeight in
                        let clamped = min(440, max(96, nextHeight))
                        if abs(clamped - measuredHeight) > 4 {
                            withAnimation(.easeOut(duration: 0.16)) {
                                measuredHeight = clamped
                            }
                        }
                    }
                )
                .frame(height: measuredHeight)
                .background(Color.white)
            } else {
                ScrollView([.horizontal, .vertical]) {
                    Text(rawHTML)
                        .font(.system(size: 11.5, design: .monospaced))
                        .foregroundStyle(ChromaticPalette.fgPrimary)
                        .textSelection(.enabled)
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(maxHeight: 280)
                .background(ChromaticPalette.bgCanvas)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: ChromaticPalette.radiusCard, style: .continuous))
        .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: accent)
        .frame(maxWidth: 560, alignment: .leading)
        .sheet(isPresented: $showExpanded) {
            expandedSheet
        }
    }

    private var expandedSheet: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Image(systemName: isSVG ? "scribble.variable" : "safari")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(accent.color)
                Text(extractedTitle)
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(ChromaticPalette.fgPrimary)
                Spacer()
                Button {
                    NativeClipboard.copy(rawHTML)
                    copied = true
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { copied = false }
                } label: {
                    Text(copied ? (isZh ? "已复制" : "Copied") : (isZh ? "复制源码" : "Copy"))
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(ChromaticPalette.fgSecondary)
                        .padding(.horizontal, 12)
                        .frame(height: 28)
                        .background(Capsule().fill(ChromaticPalette.bgWell))
                }
                .buttonStyle(.plain)

                Button {
                    showExpanded = false
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(ChromaticPalette.fgMuted)
                        .frame(width: 28, height: 28)
                        .background(Circle().fill(ChromaticPalette.bgWell))
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 12)
            .background(Color.white)
            .overlay(alignment: .bottom) {
                Rectangle().fill(ChromaticPalette.hairline).frame(height: 1)
            }

            SandboxedHTMLWebView(
                html: Self.wrapHTMLForPreview(rawHTML, isSVG: isSVG),
                allowVerticalScroll: true,
                onHeightChange: { _ in }
            )
            .background(Color.white)
        }
        #if os(macOS)
        .frame(minWidth: 760, minHeight: 580)
        #endif
    }

    /// Safely wraps partial HTML/SVG fragments and injects a tiny height observer script.
    public static func wrapHTMLForPreview(_ raw: String, isSVG: Bool) -> String {
        let heightScript = """
        <script>
        (function(){
          function report(){
            var h = Math.max(
              document.documentElement ? document.documentElement.scrollHeight : 0,
              document.body ? document.body.scrollHeight : 0,
              document.body && document.body.firstElementChild ? Math.ceil(document.body.firstElementChild.getBoundingClientRect().height + 24) : 0
            );
            if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.paHeight) {
              window.webkit.messageHandlers.paHeight.postMessage(h);
            }
          }
          window.addEventListener('load', function(){ report(); setTimeout(report, 120); setTimeout(report, 420); });
          if (typeof ResizeObserver !== 'undefined') {
            var ro = new ResizeObserver(function(){ report(); });
            if (document.documentElement) ro.observe(document.documentElement);
          }
          setTimeout(report, 60);
        })();
        </script>
        """

        let lower = raw.lowercased()
        let isFullDoc = lower.contains("<!doctype") || lower.contains("<html")
        if isFullDoc {
            if let closeBody = raw.range(of: "</body>", options: .caseInsensitive) {
                var patched = raw
                patched.insert(contentsOf: heightScript, at: closeBody.lowerBound)
                return patched
            }
            return raw + heightScript
        }

        let bodyContent = isSVG
            ? "<div style=\"display:flex;justify-content:center;align-items:center;padding:14px;\">\(raw)</div>"
            : raw

        return """
        <!doctype html>
        <html>
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1.0" />
          <style>
            * { box-sizing: border-box; }
            html, body {
              margin: 0;
              padding: 0;
              background: #ffffff;
              color: #16181d;
              font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Inter", sans-serif;
              font-size: 13.5px;
              line-height: 1.6;
              -webkit-font-smoothing: antialiased;
            }
            body { padding: 14px 16px; }
            svg { max-width: 100%; height: auto; }
            table { border-collapse: collapse; width: 100%; }
            th, td { border-bottom: 1px solid rgba(22,24,29,0.08); padding: 7px 8px; text-align: left; }
          </style>
        </head>
        <body>\(bodyContent)\(heightScript)</body>
        </html>
        """
    }
}

// MARK: - Cross-Platform Sandboxed WKWebView

#if os(macOS)
private struct SandboxedHTMLWebView: NSViewRepresentable {
    let html: String
    let allowVerticalScroll: Bool
    let onHeightChange: (CGFloat) -> Void

    func makeCoordinator() -> HTMLWebViewCoordinator {
        HTMLWebViewCoordinator(onHeightChange: onHeightChange)
    }

    func makeNSView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.userContentController.add(context.coordinator, name: "paHeight")
        config.preferences.setValue(false, forKey: "allowFileAccessFromFileURLs")

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.setValue(false, forKey: "drawsBackground")
        context.coordinator.lastLoadedHTML = html
        webView.loadHTMLString(html, baseURL: nil)
        return webView
    }

    func updateNSView(_ webView: WKWebView, context: Context) {
        context.coordinator.onHeightChange = onHeightChange
        if context.coordinator.lastLoadedHTML != html {
            context.coordinator.lastLoadedHTML = html
            webView.loadHTMLString(html, baseURL: nil)
        }
    }

    static func dismantleNSView(_ nsView: WKWebView, coordinator: HTMLWebViewCoordinator) {
        nsView.configuration.userContentController.removeScriptMessageHandler(forName: "paHeight")
    }
}
#else
private struct SandboxedHTMLWebView: UIViewRepresentable {
    let html: String
    let allowVerticalScroll: Bool
    let onHeightChange: (CGFloat) -> Void

    func makeCoordinator() -> HTMLWebViewCoordinator {
        HTMLWebViewCoordinator(onHeightChange: onHeightChange)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.userContentController.add(context.coordinator, name: "paHeight")

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.isOpaque = false
        webView.backgroundColor = .white
        webView.scrollView.backgroundColor = .white
        webView.scrollView.isScrollEnabled = allowVerticalScroll
        context.coordinator.lastLoadedHTML = html
        webView.loadHTMLString(html, baseURL: nil)
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.onHeightChange = onHeightChange
        webView.scrollView.isScrollEnabled = allowVerticalScroll
        if context.coordinator.lastLoadedHTML != html {
            context.coordinator.lastLoadedHTML = html
            webView.loadHTMLString(html, baseURL: nil)
        }
    }

    static func dismantleUIView(_ uiView: WKWebView, coordinator: HTMLWebViewCoordinator) {
        uiView.configuration.userContentController.removeScriptMessageHandler(forName: "paHeight")
    }
}
#endif

private final class HTMLWebViewCoordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
    var onHeightChange: (CGFloat) -> Void
    var lastLoadedHTML: String = ""

    init(onHeightChange: @escaping (CGFloat) -> Void) {
        self.onHeightChange = onHeightChange
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "paHeight" else { return }
        if let num = message.body as? Double, num > 0 {
            DispatchQueue.main.async {
                self.onHeightChange(CGFloat(num))
            }
        } else if let num = message.body as? Int, num > 0 {
            DispatchQueue.main.async {
                self.onHeightChange(CGFloat(num))
            }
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
        if url.absoluteString == "about:blank" {
            decisionHandler(.allow)
            return
        }
        if navigationAction.navigationType == .linkActivated,
           let scheme = url.scheme?.lowercased(), (scheme == "http" || scheme == "https") {
            #if os(macOS)
            NSWorkspace.shared.open(url)
            #else
            UIApplication.shared.open(url)
            #endif
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.cancel)
    }
}

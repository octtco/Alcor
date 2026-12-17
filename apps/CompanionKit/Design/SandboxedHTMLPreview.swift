import SwiftUI
import WebKit
#if os(macOS)
import AppKit
#else
import UIKit
#endif

public enum HTMLPreviewMode: String, CaseIterable { case preview, source }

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

/// Sculpted Porcelain H5 / SVG Live Artifact Card with sandboxed WKWebView, auto height, source toggle, and fullscreen sheet.
public struct HTMLArtifactCard: View {
    public let rawHTML: String
    public let isSVG: Bool
    public let accent: ChromaticAccent
    public let isZh: Bool
    public let isStreaming: Bool

    @State private var mode: HTMLPreviewMode = .preview
    @State private var measuredHeight: CGFloat = 200
    @State private var copied = false
    @State private var showExpanded = false

    public init(rawHTML: String, isSVG: Bool = false, accent: ChromaticAccent, isZh: Bool = true, isStreaming: Bool = false) {
        self.rawHTML = rawHTML; self.isSVG = isSVG; self.accent = accent; self.isZh = isZh; self.isStreaming = isStreaming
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

    public var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                HStack(spacing: 6) {
                    Image(systemName: isSVG ? "scribble.variable" : "safari").font(.system(size: 11.5, weight: .semibold)).foregroundStyle(accent.color)
                    Text(extractedTitle).font(.system(size: 12, weight: .semibold)).foregroundStyle(ChromaticPalette.fgPrimary).lineLimit(1)
                    if isStreaming { Text(isZh ? "生成中…" : "Streaming…").font(.system(size: 10.5)).foregroundStyle(ChromaticPalette.fgMuted) }
                }
                Spacer(minLength: 6)
                if !isStreaming {
                    CosmosSegmentedTabs(
                        selection: $mode,
                        items: [CosmosTabItem(value: .preview, title: isZh ? "预览" : "Preview"), CosmosTabItem(value: .source, title: isZh ? "源码" : "Code")],
                        accent: accent, compact: true
                    )
                }
                Button {
                    ChromaticHaptics.light(); NativeClipboard.copy(rawHTML); copied = true
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { copied = false }
                } label: {
                    Image(systemName: copied ? "checkmark" : "doc.on.doc").font(.system(size: 11, weight: .medium))
                        .foregroundStyle(copied ? accent.color : ChromaticPalette.fgMuted)
                        .frame(width: 26, height: 26).background(Circle().fill(ChromaticPalette.bgWell.opacity(0.75)))
                }
                .buttonStyle(.plain).help(isZh ? "复制源码" : "Copy Source")

                if !isStreaming {
                    Button { ChromaticHaptics.light(); showExpanded = true } label: {
                        Image(systemName: "arrow.up.left.and.arrow.down.right").font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(ChromaticPalette.fgMuted).frame(width: 26, height: 26)
                            .background(Circle().fill(ChromaticPalette.bgWell.opacity(0.75)))
                    }
                    .buttonStyle(.plain).help(isZh ? "放大预览" : "Expand Preview")
                }
            }
            .padding(.horizontal, 12).padding(.vertical, 9).background(MoriStyle.surface)
            .overlay(alignment: .bottom) { Rectangle().fill(MoriStyle.line).frame(height: 0.5) }

            if (isStreaming ? .source : mode) == .preview {
                SandboxedHTMLWebView(
                    html: Self.wrapHTMLForPreview(rawHTML, isSVG: isSVG),
                    allowVerticalScroll: measuredHeight >= 440,
                    onHeightChange: { nextHeight in
                        let clamped = min(440, max(96, nextHeight))
                        if abs(clamped - measuredHeight) > 4 { withAnimation(.easeOut(duration: 0.16)) { measuredHeight = clamped } }
                    }
                )
                .frame(height: measuredHeight).background(MoriStyle.canvas)
            } else {
                ScrollView([.horizontal, .vertical], showsIndicators: false) {
                    Text(rawHTML).font(.system(size: 12, design: .monospaced)).foregroundStyle(MoriStyle.ink)
                        .textSelection(.enabled).padding(12).frame(maxWidth: .infinity, alignment: .leading)
                }
                .scrollIndicators(.hidden)
                .frame(maxHeight: 280).background(MoriStyle.surface)
            }
        }
        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .frame(maxWidth: MoriStyle.readingWidth, alignment: .leading)
        .sheet(isPresented: $showExpanded) { expandedSheet }
    }

    private var expandedSheet: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Image(systemName: isSVG ? "scribble.variable" : "safari").font(.system(size: 13, weight: .semibold)).foregroundStyle(accent.color)
                Text(extractedTitle).font(.system(size: 14, weight: .semibold)).foregroundStyle(ChromaticPalette.fgPrimary)
                Spacer()
                Button {
                    NativeClipboard.copy(rawHTML); copied = true
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { copied = false }
                } label: {
                    Text(copied ? (isZh ? "已复制" : "Copied") : (isZh ? "复制源码" : "Copy"))
                        .font(.system(size: 12, weight: .medium)).foregroundStyle(ChromaticPalette.fgSecondary)
                        .padding(.horizontal, 12).frame(height: 28).background(Capsule().fill(ChromaticPalette.bgWell))
                }
                .buttonStyle(.plain)
                Button { showExpanded = false } label: {
                    Image(systemName: "xmark").font(.system(size: 12, weight: .semibold)).foregroundStyle(ChromaticPalette.fgMuted)
                        .frame(width: 28, height: 28).background(Circle().fill(ChromaticPalette.bgWell))
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 18).padding(.vertical, 12).background(MoriStyle.canvas)
            .overlay(alignment: .bottom) { Rectangle().fill(MoriStyle.line).frame(height: 0.5) }

            SandboxedHTMLWebView(html: Self.wrapHTMLForPreview(rawHTML, isSVG: isSVG), allowVerticalScroll: true, onHeightChange: { _ in })
                .background(MoriStyle.canvas)
        }
        #if os(macOS)
        .frame(minWidth: 760, minHeight: 580)
        #endif
    }

    /// Safely wraps partial HTML/SVG fragments and injects a tiny height observer script.
    public static func wrapHTMLForPreview(_ raw: String, isSVG: Bool) -> String {
        let heightScript = """
        <script>(function(){function report(){var h=Math.max(document.documentElement?document.documentElement.scrollHeight:0,document.body?document.body.scrollHeight:0,document.body&&document.body.firstElementChild?Math.ceil(document.body.firstElementChild.getBoundingClientRect().height+24):0);if(window.webkit&&window.webkit.messageHandlers&&window.webkit.messageHandlers.paHeight){window.webkit.messageHandlers.paHeight.postMessage(h);}}window.addEventListener('load',function(){report();setTimeout(report,120);setTimeout(report,420);});if(typeof ResizeObserver!=='undefined'){var ro=new ResizeObserver(function(){report();});if(document.documentElement)ro.observe(document.documentElement);}setTimeout(report,60);})();</script>
        """
        let lower = raw.lowercased()
        if lower.contains("<!doctype") || lower.contains("<html") {
            if let closeBody = raw.range(of: "</body>", options: .caseInsensitive) {
                var patched = raw; patched.insert(contentsOf: heightScript, at: closeBody.lowerBound); return patched
            }
            return raw + heightScript
        }
        let bodyContent = isSVG ? "<div style=\"display:flex;justify-content:center;align-items:center;padding:14px;\">\(raw)</div>" : raw
        return """
        <!doctype html><html><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /><style>*{box-sizing:border-box;}:root{color-scheme:light dark;}html,body{margin:0;padding:0;background:transparent;color:light-dark(#1d1d24,#f7f7fa);font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Inter",sans-serif;font-size:13.5px;line-height:1.6;-webkit-font-smoothing:antialiased;}body{padding:14px 16px;}svg{max-width:100%;height:auto;}table{border-collapse:collapse;width:100%;}th,td{border-bottom:1px solid light-dark(rgba(29,29,36,0.08),rgba(245,245,249,0.1));padding:7px 8px;text-align:left;}</style></head><body>\(bodyContent)\(heightScript)</body></html>
        """
    }
}

// MARK: - Cross-Platform Sandboxed WKWebView

#if os(macOS)
private struct SandboxedHTMLWebView: NSViewRepresentable {
    let html: String
    let allowVerticalScroll: Bool
    let onHeightChange: (CGFloat) -> Void

    func makeCoordinator() -> HTMLWebViewCoordinator { HTMLWebViewCoordinator(onHeightChange: onHeightChange) }
    func makeNSView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.userContentController.add(context.coordinator, name: "paHeight")
        // Block file:// cross-access inside arbitrary LLM-generated HTML previews.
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
        if context.coordinator.lastLoadedHTML != html { context.coordinator.lastLoadedHTML = html; webView.loadHTMLString(html, baseURL: nil) }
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

    func makeCoordinator() -> HTMLWebViewCoordinator { HTMLWebViewCoordinator(onHeightChange: onHeightChange) }
    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.userContentController.add(context.coordinator, name: "paHeight")
        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.isOpaque = false; webView.backgroundColor = .clear; webView.scrollView.backgroundColor = .clear
        webView.scrollView.isScrollEnabled = allowVerticalScroll
        context.coordinator.lastLoadedHTML = html
        webView.loadHTMLString(html, baseURL: nil)
        return webView
    }
    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.onHeightChange = onHeightChange
        webView.scrollView.isScrollEnabled = allowVerticalScroll
        if context.coordinator.lastLoadedHTML != html { context.coordinator.lastLoadedHTML = html; webView.loadHTMLString(html, baseURL: nil) }
    }
    static func dismantleUIView(_ uiView: WKWebView, coordinator: HTMLWebViewCoordinator) {
        uiView.configuration.userContentController.removeScriptMessageHandler(forName: "paHeight")
    }
}
#endif

private final class HTMLWebViewCoordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
    var onHeightChange: (CGFloat) -> Void
    var lastLoadedHTML: String = ""

    init(onHeightChange: @escaping (CGFloat) -> Void) { self.onHeightChange = onHeightChange }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "paHeight" else { return }
        let val = (message.body as? Double) ?? (message.body as? Int).map(Double.init)
        if let val, val > 0 { DispatchQueue.main.async { self.onHeightChange(CGFloat(val)) } }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.allow); return }
        if url.absoluteString == "about:blank" { decisionHandler(.allow); return }
        if navigationAction.navigationType == .linkActivated, let scheme = url.scheme?.lowercased(), (scheme == "http" || scheme == "https") {
            #if os(macOS)
            NSWorkspace.shared.open(url)
            #else
            UIApplication.shared.open(url)
            #endif
        }
        decisionHandler(.cancel)
    }
}

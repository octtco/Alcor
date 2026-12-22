import SwiftUI

// MARK: - Block-Level Markdown + Table + Code + H5/SVG AST

public enum MarkdownTableAlign: Equatable, Sendable {
    case leading, center, trailing
}

public enum RichMarkdownBlock: Identifiable, Equatable, Sendable {
    case heading(id: Int, level: Int, text: String)
    case paragraph(id: Int, text: String)
    case bulletList(id: Int, items: [ListEntry])
    case orderedList(id: Int, items: [ListEntry])
    case blockquote(id: Int, text: String)
    case table(id: Int, headers: [String], alignments: [MarkdownTableAlign], rows: [[String]])
    case codeBlock(id: Int, language: String, code: String, isClosed: Bool)
    case htmlBlock(id: Int, html: String, isSVG: Bool, isClosed: Bool)
    case intelligentCard(id: Int, source: String, isMermaid: Bool, isClosed: Bool)
    case divider(id: Int)

    public struct ListEntry: Identifiable, Equatable, Sendable {
        public let id: Int
        public let text: String
        public let orderNumber: Int?
        public let checked: Bool?
        public let indentLevel: Int
    }

    public var id: Int {
        switch self {
        case .heading(let id, _, _),
             .paragraph(let id, _),
             .bulletList(let id, _),
             .orderedList(let id, _),
             .blockquote(let id, _),
             .table(let id, _, _, _),
             .codeBlock(let id, _, _, _),
             .htmlBlock(let id, _, _, _),
             .intelligentCard(let id, _, _, _),
             .divider(let id):
            return id
        }
    }
}

private final class MarkdownCacheBox<T>: NSObject {
    let value: T
    init(_ value: T) { self.value = value }
}

public enum RichMarkdownParser {
    private static let blockCache: NSCache<NSString, MarkdownCacheBox<[RichMarkdownBlock]>> = {
        let c = NSCache<NSString, MarkdownCacheBox<[RichMarkdownBlock]>>()
        c.countLimit = 160
        return c
    }()

    public static func parseCached(_ raw: String, cacheable: Bool) -> [RichMarkdownBlock] {
        if !cacheable {
            if raw.utf8.count > 240 {
                let normalized = raw.contains("\r") ? raw.replacingOccurrences(of: "\r\n", with: "\n") : raw
                if let splitIdx = findLastSafeStreamingSplit(in: normalized),
                   splitIdx > normalized.startIndex,
                   splitIdx < normalized.endIndex {
                    let prefix = String(normalized[..<splitIdx])
                    let tail = String(normalized[splitIdx...])
                    let prefixBlocks = parseCached(prefix, cacheable: true)
                    let tailBlocks = parseInternal(tail, startId: prefixBlocks.count)
                    return prefixBlocks + tailBlocks
                }
            }
            return parseInternal(raw, startId: 0)
        }
        let key = raw as NSString
        if let hit = blockCache.object(forKey: key) { return hit.value }
        let parsed = parseInternal(raw, startId: 0)
        blockCache.setObject(MarkdownCacheBox(parsed), forKey: key)
        return parsed
    }

    private static func isCardOpenLine(_ lowerTrimmed: String) -> Bool {
        guard lowerTrimmed.hasPrefix("<card") else { return false }
        if lowerTrimmed.count == 5 { return true }
        let next = lowerTrimmed[lowerTrimmed.index(lowerTrimmed.startIndex, offsetBy: 5)]
        return next == ">" || next == " " || next == "\t" || next == "/"
    }

    private static func findLastSafeStreamingSplit(in text: String) -> String.Index? {
        var inFence = false
        var inCard = false
        var inCardFence = false
        var openHTMLClosingTag: String? = nil
        var prevLineNonEmpty = false
        var lastSafeSplit: String.Index? = nil

        var idx = text.startIndex
        while idx < text.endIndex {
            let lineEnd = text[idx...].firstIndex(of: "\n") ?? text.endIndex
            let nextIdx = lineEnd < text.endIndex ? text.index(after: lineEnd) : text.endIndex
            let line = text[idx..<lineEnd]
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            let lowerTrim = trimmed.lowercased()

            if inCard {
                if trimmed.hasPrefix("```") {
                    inCardFence.toggle()
                } else if !inCardFence && lowerTrim.contains("</card>") {
                    inCard = false
                }
            } else if inFence {
                if trimmed.hasPrefix("```") {
                    inFence = false
                }
            } else if let closing = openHTMLClosingTag {
                if line.lowercased().contains(closing) {
                    openHTMLClosingTag = nil
                }
            } else {
                if trimmed.isEmpty {
                    if prevLineNonEmpty && nextIdx < text.endIndex {
                        lastSafeSplit = nextIdx
                    }
                } else if trimmed.hasPrefix("```") {
                    inFence = true
                } else if isCardOpenLine(lowerTrim) {
                    if !lowerTrim.contains("</card>") {
                        inCard = true
                        inCardFence = false
                    }
                } else {
                    if lowerTrim.hasPrefix("<!doctype html") || lowerTrim.hasPrefix("<html") {
                        if !lowerTrim.contains("</html>") { openHTMLClosingTag = "</html>" }
                    } else if lowerTrim.hasPrefix("<svg") {
                        if !lowerTrim.contains("</svg>") { openHTMLClosingTag = "</svg>" }
                    } else if let tag = detectBlockHTMLTag(lowerTrim) {
                        let closing = "</\(tag)>"
                        if !lowerTrim.contains(closing) { openHTMLClosingTag = closing }
                    }
                }
            }

            prevLineNonEmpty = !trimmed.isEmpty
            idx = nextIdx
        }
        return lastSafeSplit
    }

    public static func parse(_ raw: String) -> [RichMarkdownBlock] {
        parseInternal(raw, startId: 0)
    }

    private static func parseInternal(_ raw: String, startId: Int) -> [RichMarkdownBlock] {
        let normalized = raw.contains("\r") ? raw.replacingOccurrences(of: "\r\n", with: "\n") : raw
        let lines = normalized.components(separatedBy: "\n")
        var blocks: [RichMarkdownBlock] = []
        var idx = 0
        var nextId = startId

        func allocId() -> Int {
            defer { nextId += 1 }
            return nextId
        }

        while idx < lines.count {
            let line = lines[idx]
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            if trimmed.isEmpty {
                idx += 1
                continue
            }

            // 1. Fenced code / Mermaid / H5 / SVG block (```lang ... ```)
            if trimmed.hasPrefix("```") {
                let isIndentedFence = line.first == " " || line.first == "\t"
                let lang = String(trimmed.dropFirst(3)).trimmingCharacters(in: .whitespaces).lowercased()
                let openLine = line
                idx += 1
                var codeLines: [String] = []
                var closed = false
                while idx < lines.count {
                    if lines[idx].trimmingCharacters(in: .whitespaces).hasPrefix("```") {
                        closed = true
                        idx += 1
                        break
                    }
                    codeLines.append(lines[idx])
                    idx += 1
                }
                let code = codeLines.joined(separator: "\n")
                let bodyTrim = code.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                if lang == "mermaid" && !isIndentedFence {
                    let fenceText = closed ? "\(openLine)\n\(code)\n```" : "\(openLine)\n\(code)"
                    blocks.append(.intelligentCard(id: allocId(), source: fenceText, isMermaid: true, isClosed: closed))
                } else if lang == "html" || lang == "htm" || lang == "h5" {
                    blocks.append(.htmlBlock(id: allocId(), html: code, isSVG: false, isClosed: closed))
                } else if lang == "svg" || (lang == "xml" && bodyTrim.hasPrefix("<svg")) {
                    blocks.append(.htmlBlock(id: allocId(), html: code, isSVG: true, isClosed: closed))
                } else {
                    blocks.append(.codeBlock(id: allocId(), language: lang, code: code, isClosed: closed))
                }
                continue
            }

            // 1b. Inline Semantic Card (<card ...>...</card>) rendered via offline simple-intelligent-ui
            let lowerTrim = trimmed.lowercased()
            if isCardOpenLine(lowerTrim) {
                var cardLines: [String] = []
                var closed = false
                var inInnerFence = false
                while idx < lines.count {
                    let cur = lines[idx]
                    let curTrim = cur.trimmingCharacters(in: .whitespaces)
                    cardLines.append(cur)
                    if curTrim.hasPrefix("```") {
                        inInnerFence.toggle()
                    } else if !inInnerFence && cur.lowercased().contains("</card>") {
                        closed = true
                        idx += 1
                        break
                    }
                    idx += 1
                }
                blocks.append(.intelligentCard(id: allocId(), source: cardLines.joined(separator: "\n"), isMermaid: false, isClosed: closed))
                continue
            }

            // 2. Standalone raw HTML document (<!doctype html>...</html> or <html...>...</html>)
            if lowerTrim.hasPrefix("<!doctype html") || lowerTrim.hasPrefix("<html") {
                var htmlLines: [String] = []
                var closed = false
                while idx < lines.count {
                    htmlLines.append(lines[idx])
                    if lines[idx].lowercased().contains("</html>") {
                        closed = true
                        idx += 1
                        break
                    }
                    idx += 1
                }
                blocks.append(.htmlBlock(id: allocId(), html: htmlLines.joined(separator: "\n"), isSVG: false, isClosed: closed))
                continue
            }

            // 3. Standalone raw <svg ...>...</svg> block
            if lowerTrim.hasPrefix("<svg") {
                var svgLines: [String] = []
                var closed = false
                while idx < lines.count {
                    svgLines.append(lines[idx])
                    if lines[idx].lowercased().contains("</svg>") {
                        closed = true
                        idx += 1
                        break
                    }
                    idx += 1
                }
                blocks.append(.htmlBlock(id: allocId(), html: svgLines.joined(separator: "\n"), isSVG: true, isClosed: closed))
                continue
            }

            // 4. Standalone rich HTML fragment (<style> or <div class=...>) spanning until blank line/end
            if let rootTag = detectBlockHTMLTag(lowerTrim) {
                var fragLines: [String] = []
                var closed = false
                let closingTag = "</\(rootTag)>"
                var scan = idx
                while scan < lines.count {
                    fragLines.append(lines[scan])
                    if lines[scan].lowercased().contains(closingTag) {
                        closed = true
                        scan += 1
                        break
                    }
                    if scan - idx > 200 { break }
                    scan += 1
                }
                let joined = fragLines.joined(separator: "\n")
                if closed && (joined.contains("style=") || joined.contains("<style") || joined.contains("class=") || rootTag == "table") {
                    blocks.append(.htmlBlock(id: allocId(), html: joined, isSVG: false, isClosed: true))
                    idx = scan
                    continue
                }
            }

            // 5. Horizontal Rule (---, ***, ___)
            if isHorizontalRule(trimmed) {
                blocks.append(.divider(id: allocId()))
                idx += 1
                continue
            }

            // 6. ATX Headings (# .. ######)
            if let (level, text) = parseHeading(trimmed) {
                blocks.append(.heading(id: allocId(), level: level, text: text))
                idx += 1
                continue
            }

            // 7. Markdown Table (Header + |---| separator + rows)
            if idx + 1 < lines.count,
               let alignments = parseTableSeparator(lines[idx + 1]),
               let headers = parseTableRow(line),
               headers.count >= 2 {
                idx += 2
                var rows: [[String]] = []
                while idx < lines.count {
                    let rowLine = lines[idx]
                    let rTrim = rowLine.trimmingCharacters(in: .whitespaces)
                    if rTrim.isEmpty || !rTrim.contains("|") { break }
                    if let cells = parseTableRow(rowLine) {
                        rows.append(cells)
                    } else {
                        break
                    }
                    idx += 1
                }
                blocks.append(.table(id: allocId(), headers: headers, alignments: alignments, rows: rows))
                continue
            }

            // 8. Blockquote (> ...)
            if trimmed.hasPrefix(">") {
                var quoteLines: [String] = []
                while idx < lines.count {
                    let qTrim = lines[idx].trimmingCharacters(in: .whitespaces)
                    if !qTrim.hasPrefix(">") { break }
                    let stripped = String(qTrim.dropFirst()).trimmingCharacters(in: CharacterSet(charactersIn: " "))
                    quoteLines.append(stripped)
                    idx += 1
                }
                blocks.append(.blockquote(id: allocId(), text: quoteLines.joined(separator: "\n")))
                continue
            }

            // 9. Unordered / Task List (- , * , • )
            if parseBulletItem(line) != nil {
                var entries: [RichMarkdownBlock.ListEntry] = []
                while idx < lines.count, let parsed = parseBulletItem(lines[idx]) {
                    entries.append(RichMarkdownBlock.ListEntry(
                        id: entries.count,
                        text: parsed.text,
                        orderNumber: nil,
                        checked: parsed.checked,
                        indentLevel: parsed.indent
                    ))
                    idx += 1
                }
                blocks.append(.bulletList(id: allocId(), items: entries))
                continue
            }

            // 10. Ordered List (1. , 2. )
            if parseOrderedItem(line) != nil {
                var entries: [RichMarkdownBlock.ListEntry] = []
                while idx < lines.count, let parsed = parseOrderedItem(lines[idx]) {
                    entries.append(RichMarkdownBlock.ListEntry(
                        id: entries.count,
                        text: parsed.text,
                        orderNumber: parsed.number,
                        checked: nil,
                        indentLevel: parsed.indent
                    ))
                    idx += 1
                }
                blocks.append(.orderedList(id: allocId(), items: entries))
                continue
            }

            // 11. Paragraph (coalesce consecutive plain lines)
            var paraLines: [String] = [line]
            idx += 1
            while idx < lines.count {
                let nextLine = lines[idx]
                let nTrim = nextLine.trimmingCharacters(in: .whitespaces)
                if nTrim.isEmpty ||
                    nTrim.hasPrefix("```") ||
                    nTrim.hasPrefix(">") ||
                    nTrim.lowercased().hasPrefix("<!doctype html") ||
                    nTrim.lowercased().hasPrefix("<html") ||
                    nTrim.lowercased().hasPrefix("<svg") ||
                    isHorizontalRule(nTrim) ||
                    parseHeading(nTrim) != nil ||
                    parseBulletItem(nextLine) != nil ||
                    parseOrderedItem(nextLine) != nil ||
                    (idx + 1 < lines.count && parseTableSeparator(lines[idx + 1]) != nil && parseTableRow(nextLine) != nil) {
                    break
                }
                paraLines.append(nextLine)
                idx += 1
            }
            blocks.append(.paragraph(id: allocId(), text: paraLines.joined(separator: "\n")))
        }

        return blocks
    }

    private static func detectBlockHTMLTag(_ lowerTrim: String) -> String? {
        for tag in ["style", "div", "section", "article", "table", "main"] {
            if lowerTrim.hasPrefix("<\(tag)>") || lowerTrim.hasPrefix("<\(tag) ") {
                return tag
            }
        }
        return nil
    }

    private static func isHorizontalRule(_ trimmed: String) -> Bool {
        let stripped = trimmed.replacingOccurrences(of: " ", with: "")
        guard stripped.count >= 3 else { return false }
        return stripped.allSatisfy { $0 == "-" } || stripped.allSatisfy { $0 == "*" } || stripped.allSatisfy { $0 == "_" }
    }

    private static func parseHeading(_ trimmed: String) -> (Int, String)? {
        var count = 0
        for ch in trimmed {
            if ch == "#" { count += 1 } else { break }
        }
        guard (1...6).contains(count) else { return nil }
        let rest = trimmed.dropFirst(count)
        guard rest.first == " " else { return nil }
        return (count, rest.trimmingCharacters(in: .whitespaces))
    }

    private static func parseBulletItem(_ line: String) -> (indent: Int, checked: Bool?, text: String)? {
        let leadingSpaces = line.prefix(while: { $0 == " " || $0 == "\t" }).count
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        for prefix in ["- ", "* ", "• "] {
            if trimmed.hasPrefix(prefix) {
                var body = String(trimmed.dropFirst(prefix.count))
                var checked: Bool? = nil
                if body.hasPrefix("[ ] ") {
                    checked = false
                    body = String(body.dropFirst(4))
                } else if body.hasPrefix("[x] ") || body.hasPrefix("[X] ") {
                    checked = true
                    body = String(body.dropFirst(4))
                }
                return (min(2, leadingSpaces / 2), checked, body)
            }
        }
        return nil
    }

    private static func parseOrderedItem(_ line: String) -> (indent: Int, number: Int, text: String)? {
        let leadingSpaces = line.prefix(while: { $0 == " " || $0 == "\t" }).count
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard let dotIdx = trimmed.firstIndex(of: ".") else { return nil }
        let numStr = trimmed[..<dotIdx]
        guard !numStr.isEmpty, let num = Int(numStr) else { return nil }
        let afterDot = trimmed[trimmed.index(after: dotIdx)...]
        guard afterDot.first == " " else { return nil }
        return (min(2, leadingSpaces / 2), num, afterDot.trimmingCharacters(in: .whitespaces))
    }

    private static func parseTableRow(_ line: String) -> [String]? {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard trimmed.contains("|") else { return nil }
        var inner = trimmed
        if inner.hasPrefix("|") { inner = String(inner.dropFirst()) }
        if inner.hasSuffix("|") { inner = String(inner.dropLast()) }
        let cells = inner.components(separatedBy: "|").map { $0.trimmingCharacters(in: .whitespaces) }
        return cells.count >= 2 ? cells : nil
    }

    private static func parseTableSeparator(_ line: String) -> [MarkdownTableAlign]? {
        guard let cells = parseTableRow(line) else { return nil }
        var aligns: [MarkdownTableAlign] = []
        for cell in cells {
            let s = cell.replacingOccurrences(of: " ", with: "")
            guard s.count >= 3 else { return nil }
            let left = s.hasPrefix(":")
            let right = s.hasSuffix(":")
            let core = s.trimmingCharacters(in: CharacterSet(charactersIn: ":"))
            guard core.count >= 2, core.allSatisfy({ $0 == "-" }) else { return nil }
            if left && right { aligns.append(.center) }
            else if right { aligns.append(.trailing) }
            else { aligns.append(.leading) }
        }
        return aligns.isEmpty ? nil : aligns
    }
}

// MARK: - Native SwiftUI Rich Markdown + Table + Code + H5 Renderer

public struct RichMarkdownContentView: View, Equatable {
    public let content: String
    public let accent: ChromaticAccent
    public let isZh: Bool
    public let isStreaming: Bool
    public let compact: Bool
    public let fontSize: CGFloat
    public let fontFamily: String
    public let cardContext: IntelligentCardInteractionContext?

    public init(
        content: String,
        accent: ChromaticAccent,
        isZh: Bool = true,
        isStreaming: Bool = false,
        compact: Bool = false,
        fontSize: CGFloat? = nil,
        fontFamily: String = "system",
        cardContext: IntelligentCardInteractionContext? = nil
    ) {
        self.content = content
        self.accent = accent
        self.isZh = isZh
        self.isStreaming = isStreaming
        self.compact = compact
        self.fontSize = fontSize ?? CGFloat(MoriStyle.replySize)
        self.fontFamily = fontFamily
        self.cardContext = cardContext
    }

    public var body: some View {
        let blocks = RichMarkdownParser.parseCached(content, cacheable: !isStreaming)
        let resolvedSize = max(13, min(18, fontSize))
        VStack(alignment: .leading, spacing: compact ? 8 : 11) {
            let lastBlockId = blocks.last?.id
            ForEach(blocks) { block in
                let isStreamingTail = isStreaming && block.id == lastBlockId
                let streamingBlock: Bool = {
                    if case .htmlBlock(_, _, _, let isClosed) = block { return isStreaming && !isClosed }
                    if case .intelligentCard = block { return isStreaming }
                    return false
                }()
                MarkdownBlockView(
                    block: block,
                    accent: accent,
                    isZh: isZh,
                    isStreamingHTML: streamingBlock,
                    cacheInline: !isStreamingTail,
                    compact: compact,
                    bodySize: resolvedSize,
                    fontFamily: fontFamily,
                    cardContext: cardContext
                )
                .equatable()
            }
        }
    }
}

public struct RichMarkdownView: View, Equatable {
    public let content: String
    public let accent: ChromaticAccent
    public let isZh: Bool
    public let isStreaming: Bool
    public let compact: Bool
    @AppStorage("mori.fontSize") private var prefFontSize: Double = Double(MoriStyle.replySize)
    @AppStorage("mori.fontFamily") private var prefFontFamily: String = "system"

    public init(content: String, accent: ChromaticAccent, isZh: Bool = true, isStreaming: Bool = false, compact: Bool = false) {
        self.content = content; self.accent = accent; self.isZh = isZh; self.isStreaming = isStreaming; self.compact = compact
    }

    public static func == (lhs: RichMarkdownView, rhs: RichMarkdownView) -> Bool {
        lhs.content == rhs.content && lhs.accent == rhs.accent && lhs.isZh == rhs.isZh && lhs.isStreaming == rhs.isStreaming && lhs.compact == rhs.compact && lhs.prefFontSize == rhs.prefFontSize && lhs.prefFontFamily == rhs.prefFontFamily
    }

    public var body: some View {
        RichMarkdownContentView(
            content: content,
            accent: accent,
            isZh: isZh,
            isStreaming: isStreaming,
            compact: compact,
            fontSize: CGFloat(prefFontSize),
            fontFamily: prefFontFamily
        )
        .equatable()
    }
}

private struct MarkdownBlockView: View, Equatable {
    let block: RichMarkdownBlock
    let accent: ChromaticAccent
    let isZh: Bool
    let isStreamingHTML: Bool
    let cacheInline: Bool
    let compact: Bool
    let bodySize: CGFloat
    let fontFamily: String
    let cardContext: IntelligentCardInteractionContext?

    var body: some View {
        switch block {
        case .heading(_, let level, let text):
            inlineMarkdownText(text, size: headingSize(level), weight: .semibold, color: ChromaticPalette.fgPrimary, colorTag: "fgP")
                .padding(.top, level <= 2 ? 6 : 3)

        case .paragraph(_, let text):
            inlineMarkdownText(text, size: compact ? 13 : bodySize, weight: .regular, color: ChromaticPalette.fgPrimary, colorTag: "fgP")
                .lineSpacing(compact ? 3.5 : max(5, bodySize * 0.42))

        case .bulletList(_, let items):
            VStack(alignment: .leading, spacing: 6) {
                ForEach(items) { item in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        if let checked = item.checked {
                            ZStack {
                                Circle()
                                    .fill(checked ? accent.color : Color.clear)
                                    .overlay(Circle().strokeBorder(checked ? accent.color : ChromaticPalette.hairlineStrong, lineWidth: 1.3))
                                    .frame(width: 13, height: 13)
                                if checked {
                                    Image(systemName: "checkmark")
                                        .font(.system(size: 7.5, weight: .bold))
                                        .foregroundStyle(MoriStyle.canvas)
                                }
                            }
                            .offset(y: 1)
                        } else {
                            Circle()
                                .fill(MoriStyle.quiet)
                                .frame(width: 4, height: 4)
                                .offset(y: -2)
                        }
                        inlineMarkdownText(
                            item.text,
                            size: compact ? 13 : bodySize,
                            weight: .regular,
                            color: item.checked == true ? ChromaticPalette.fgMuted : ChromaticPalette.fgPrimary,
                            colorTag: item.checked == true ? "fgM" : "fgP"
                        )
                        .strikethrough(item.checked == true)
                        .lineSpacing(compact ? 3.5 : max(4.5, bodySize * 0.36))
                    }
                    .padding(.leading, CGFloat(item.indentLevel) * 14)
                }
            }

        case .orderedList(_, let items):
            VStack(alignment: .leading, spacing: 6) {
                ForEach(items) { item in
                    HStack(alignment: .firstTextBaseline, spacing: 7) {
                        Text("\(item.orderNumber ?? (item.id + 1)).")
                            .font(.system(size: compact ? 12 : bodySize - 1.5, weight: .medium).monospacedDigit())
                            .foregroundStyle(MoriStyle.quiet)
                            .frame(minWidth: 18, alignment: .trailing)
                        inlineMarkdownText(item.text, size: compact ? 13 : bodySize, weight: .regular, color: ChromaticPalette.fgPrimary, colorTag: "fgP")
                            .lineSpacing(compact ? 3.5 : max(4.5, bodySize * 0.36))
                    }
                    .padding(.leading, CGFloat(item.indentLevel) * 14)
                }
            }

        case .blockquote(_, let text):
            HStack(alignment: .top, spacing: 10) {
                RoundedRectangle(cornerRadius: 1.5)
                    .fill(MoriStyle.line)
                    .frame(width: 2)
                inlineMarkdownText(text, size: compact ? 12.5 : bodySize - 1, weight: .regular, color: ChromaticPalette.fgSecondary, colorTag: "fgS")
                    .lineSpacing(4)
            }
            .padding(.vertical, 2)
            .padding(.leading, 2)

        case .table(_, let headers, let alignments, let rows):
            MarkdownLedgerTableView(
                headers: headers,
                alignments: alignments,
                rows: rows,
                accent: accent,
                compact: compact
            )
            .equatable()

        case .codeBlock(_, let language, let code, _):
            MarkdownCodeBlockView(language: language, code: code, accent: accent, isZh: isZh)
                .equatable()

        case .htmlBlock(_, let html, let isSVG, _):
            HTMLArtifactCard(rawHTML: html, isSVG: isSVG, accent: accent, isZh: isZh, isStreaming: isStreamingHTML)

        case .intelligentCard(_, let source, let isMermaid, _):
            IntelligentCardBlockView(
                source: source,
                isMermaid: isMermaid,
                isStreaming: isStreamingHTML,
                accent: accent,
                isZh: isZh,
                fontSize: bodySize,
                cardContext: cardContext
            )

        case .divider:
            Rectangle()
                .fill(ChromaticPalette.hairline)
                .frame(height: 1)
                .padding(.vertical, 4)
        }
    }

    private func headingSize(_ level: Int) -> CGFloat {
        let base = compact ? 13 : bodySize
        switch level {
        case 1: return base + 4.5
        case 2: return base + 2.5
        case 3: return base + 1.25
        default: return base + 0.5
        }
    }

    private func inlineMarkdownText(_ raw: String, size: CGFloat, weight: Font.Weight, color: Color, colorTag: String) -> Text {
        Text(RichInlineMarkdown.render(
            raw,
            size: size,
            weight: weight,
            color: color,
            accent: accent.textColor,
            fontFamily: fontFamily,
            colorTag: colorTag,
            accentTag: accent.rawValue,
            cacheable: cacheInline
        ))
    }
}

// MARK: - CJK-Safe Inline Markdown Renderer (Immune to CommonMark Punctuation Boundary Bugs)

public enum RichInlineMarkdown {
    private static let inlineCache: NSCache<NSString, MarkdownCacheBox<AttributedString>> = {
        let c = NSCache<NSString, MarkdownCacheBox<AttributedString>>()
        c.countLimit = 600
        return c
    }()

    private struct InlineStyle {
        var size: CGFloat
        var baseWeight: Font.Weight
        var baseColor: Color
        var accentColor: Color
        var fontFamily: String = "system"
        var isBold: Bool = false
        var isItalic: Bool = false
        var isStrikethrough: Bool = false
        var linkURL: URL? = nil
    }

    private static func hasInlineMarkdownTrigger(_ raw: String) -> Bool {
        for byte in raw.utf8 {
            switch byte {
            case 0x2A, 0x5F, 0x60, 0x5B, 0x7E, 0x3C, 0x5C:
                return true
            default:
                continue
            }
        }
        return false
    }

    private static func weightTag(_ weight: Font.Weight) -> String {
        switch weight {
        case .regular: return "r"
        case .medium: return "m"
        case .semibold: return "s"
        case .bold: return "b"
        case .light: return "l"
        default: return "\(weight)"
        }
    }

    public static func render(
        _ raw: String,
        size: CGFloat,
        weight: Font.Weight,
        color: Color,
        accent: Color,
        fontFamily: String = "system",
        colorTag: String? = nil,
        accentTag: String? = nil,
        cacheable: Bool = true
    ) -> AttributedString {
        let cTag = colorTag ?? color.description
        let aTag = accentTag ?? accent.description
        let cacheKey: NSString? = cacheable ? ("\(size)|\(weightTag(weight))|\(fontFamily)|\(cTag)|\(aTag)|\(raw)" as NSString) : nil
        if let cacheKey, let cached = inlineCache.object(forKey: cacheKey) {
            return cached.value
        }
        let baseStyle = InlineStyle(
            size: size,
            baseWeight: weight,
            baseColor: color,
            accentColor: accent,
            fontFamily: fontFamily
        )
        var result = AttributedString()
        if !hasInlineMarkdownTrigger(raw) {
            appendStyled(raw, style: baseStyle, into: &result)
        } else {
            let chars = Array(raw)
            parseSegment(chars, from: 0, to: chars.count, style: baseStyle, into: &result)
        }
        if let cacheKey {
            inlineCache.setObject(MarkdownCacheBox(result), forKey: cacheKey)
        }
        return result
    }

    private static func parseSegment(
        _ chars: [Character],
        from start: Int,
        to end: Int,
        style: InlineStyle,
        into out: inout AttributedString
    ) {
        var plain = ""
        var i = start

        func flushPlain() {
            if !plain.isEmpty {
                appendStyled(plain, style: style, into: &out)
                plain.removeAll(keepingCapacity: true)
            }
        }

        while i < end {
            let ch = chars[i]

            // 1. Backslash escapes (\*, \`, \[, \], etc.)
            if ch == "\\", i + 1 < end, isEscapable(chars[i + 1]) {
                plain.append(chars[i + 1])
                i += 2
                continue
            }

            // 2. Inline HTML line break (<br>, <br/>, <br />) or autolink (<https://...>)
            if ch == "<" {
                if let brEnd = matchBRTag(chars, from: i, to: end) {
                    plain.append("\n")
                    i = brEnd
                    continue
                }
                if let (url, closeEnd) = matchAutolink(chars, from: i, to: end) {
                    flushPlain()
                    var linkStyle = style
                    linkStyle.linkURL = url
                    appendStyled(url.absoluteString, style: linkStyle, into: &out)
                    i = closeEnd
                    continue
                }
            }

            // 3. Inline code span (`...`, ``...``, etc.)
            if ch == "`" {
                var tickCount = 0
                while i + tickCount < end && chars[i + tickCount] == "`" {
                    tickCount += 1
                }
                if let closeIdx = findClosingBackticks(chars, count: tickCount, from: i + tickCount, to: end) {
                    flushPlain()
                    var codeStr = String(chars[(i + tickCount)..<closeIdx])
                    if codeStr.count >= 2 && codeStr.first == " " && codeStr.last == " " && !codeStr.allSatisfy({ $0 == " " }) {
                        codeStr.removeFirst()
                        codeStr.removeLast()
                    }
                    appendCode(codeStr, style: style, into: &out)
                    i = closeIdx + tickCount
                    continue
                } else {
                    plain.append(String(repeating: "`", count: tickCount))
                    i += tickCount
                    continue
                }
            }

            // 4. Markdown links [label](url)
            if ch == "[", let link = matchLink(chars, from: i, to: end) {
                flushPlain()
                var linkStyle = style
                linkStyle.linkURL = link.url
                parseSegment(chars, from: link.labelStart, to: link.labelEnd, style: linkStyle, into: &out)
                i = link.nextIndex
                continue
            }

            // 5. Bold + Italic (***...***) or nested * + **...** (*...*)
            if ch == "*", i + 2 < end, chars[i + 1] == "*", chars[i + 2] == "*" {
                if i + 3 < end, !chars[i + 3].isWhitespace,
                   let close = findClosingStars(chars, count: 3, from: i + 3, to: end, allowParitySpace: true) {
                    flushPlain()
                    var nextStyle = style
                    nextStyle.isBold = true
                    nextStyle.isItalic = true
                    parseSegment(chars, from: i + 3, to: close.contentEnd, style: nextStyle, into: &out)
                    i = close.nextIndex
                    continue
                } else if i + 3 < end, !chars[i + 3].isWhitespace,
                          let closeSingle = findClosingSingleStar(chars, from: i + 1, to: end) {
                    // Handles `***bold** and italic*` cleanly
                    flushPlain()
                    var nextStyle = style
                    nextStyle.isItalic = true
                    parseSegment(chars, from: i + 1, to: closeSingle, style: nextStyle, into: &out)
                    i = closeSingle + 1
                    continue
                } else {
                    plain.append("***")
                    i += 3
                    continue
                }
            }

            // 6. Bold (**...**) — works cleanly across CJK punctuation & stray trailing spaces
            if ch == "*", i + 1 < end, chars[i + 1] == "*" {
                if i + 2 < end, !chars[i + 2].isWhitespace,
                   let close = findClosingStars(chars, count: 2, from: i + 2, to: end, allowParitySpace: true) {
                    flushPlain()
                    var nextStyle = style
                    nextStyle.isBold = true
                    parseSegment(chars, from: i + 2, to: close.contentEnd, style: nextStyle, into: &out)
                    i = close.nextIndex
                    continue
                } else {
                    // Unmatched ** (e.g., streaming partial or math 2 ** 3): emit literally so it never triggers italic
                    plain.append("**")
                    i += 2
                    continue
                }
            }

            // 7. Double-underscore bold (__...__), guarding intraword identifiers (foo__bar)
            if ch == "_", i + 1 < end, chars[i + 1] == "_" {
                let prevIsWord = i > start && isASCIIAlphaNum(chars[i - 1])
                if !prevIsWord, i + 2 < end, !chars[i + 2].isWhitespace, chars[i + 2] != "_",
                   let closeIdx = findClosingDoubleUnderscore(chars, from: i + 2, to: end) {
                    flushPlain()
                    var nextStyle = style
                    nextStyle.isBold = true
                    parseSegment(chars, from: i + 2, to: closeIdx, style: nextStyle, into: &out)
                    i = closeIdx + 2
                    continue
                } else {
                    plain.append("__")
                    i += 2
                    continue
                }
            }

            // 8. Strikethrough (~~...~~)
            if ch == "~", i + 1 < end, chars[i + 1] == "~" {
                if i + 2 < end, !chars[i + 2].isWhitespace, chars[i + 2] != "~",
                   let closeIdx = findClosingPair(chars, delimiter: "~", from: i + 2, to: end) {
                    flushPlain()
                    var nextStyle = style
                    nextStyle.isStrikethrough = true
                    parseSegment(chars, from: i + 2, to: closeIdx, style: nextStyle, into: &out)
                    i = closeIdx + 2
                    continue
                } else {
                    plain.append("~~")
                    i += 2
                    continue
                }
            }

            // 9. Italic (*...*) — supports CJK punctuation boundaries while ignoring `3 * 4`
            if ch == "*" {
                if i + 1 < end, !chars[i + 1].isWhitespace, chars[i + 1] != "*",
                   let closeIdx = findClosingSingleStar(chars, from: i + 1, to: end) {
                    flushPlain()
                    var nextStyle = style
                    nextStyle.isItalic = true
                    parseSegment(chars, from: i + 1, to: closeIdx, style: nextStyle, into: &out)
                    i = closeIdx + 1
                    continue
                }
            }

            // 10. Single-underscore italic (_..._), guarding snake_case identifiers
            if ch == "_" {
                let prevIsWord = i > start && isASCIIAlphaNum(chars[i - 1])
                if !prevIsWord, i + 1 < end, !chars[i + 1].isWhitespace, chars[i + 1] != "_",
                   let closeIdx = findClosingSingleUnderscore(chars, from: i + 1, to: end) {
                    flushPlain()
                    var nextStyle = style
                    nextStyle.isItalic = true
                    parseSegment(chars, from: i + 1, to: closeIdx, style: nextStyle, into: &out)
                    i = closeIdx + 1
                    continue
                }
            }

            plain.append(ch)
            i += 1
        }

        flushPlain()
    }

    // MARK: - Styling Helpers

    private static func appendStyled(_ str: String, style: InlineStyle, into out: inout AttributedString) {
        guard !str.isEmpty else { return }
        var run = AttributedString(str)
        let resolvedWeight: Font.Weight
        if style.isBold {
            resolvedWeight = .bold
        } else {
            resolvedWeight = style.baseWeight
        }
        var font = MoriStyle.readingFont(size: style.size, weight: resolvedWeight, family: style.fontFamily)
        if style.isItalic {
            font = font.italic()
        }
        run.font = font
        run.foregroundColor = style.linkURL != nil ? style.accentColor : style.baseColor
        if style.isStrikethrough {
            run.strikethroughStyle = Text.LineStyle.single
        }
        if let url = style.linkURL {
            run.link = url
            run.underlineStyle = Text.LineStyle.single
        }
        out.append(run)
    }

    private static func appendCode(_ code: String, style: InlineStyle, into out: inout AttributedString) {
        var run = AttributedString(code)
        run.font = Font.system(
            size: max(11, style.size - 1.2),
            weight: style.isBold ? .semibold : .regular,
            design: .monospaced
        )
        run.backgroundColor = MoriStyle.surface
        run.foregroundColor = MoriStyle.ink
        if style.isStrikethrough {
            run.strikethroughStyle = Text.LineStyle.single
        }
        if let url = style.linkURL {
            run.link = url
            run.underlineStyle = Text.LineStyle.single
        }
        out.append(run)
    }

    // MARK: - Delimiter Scanners

    private static func isEscapable(_ ch: Character) -> Bool {
        switch ch {
        case "\\", "*", "_", "`", "[", "]", "(", ")", "~", "<", ">", "#", "+", "-", ".", "!", "|":
            return true
        default:
            return false
        }
    }

    private static func isASCIIAlphaNum(_ ch: Character) -> Bool {
        guard let scalar = ch.unicodeScalars.first, ch.unicodeScalars.count == 1 else { return false }
        let v = scalar.value
        return (v >= 48 && v <= 57) || (v >= 65 && v <= 90) || (v >= 97 && v <= 122)
    }

    private static func matchBRTag(_ chars: [Character], from i: Int, to end: Int) -> Int? {
        // Matches <br>, <br/>, <br /> (case-insensitive)
        guard i + 3 < end, chars[i] == "<" else { return nil }
        let limit = min(end, i + 7)
        let slice = String(chars[i..<limit]).lowercased()
        if slice.hasPrefix("<br>") { return i + 4 }
        if slice.hasPrefix("<br/>") { return i + 5 }
        if slice.hasPrefix("<br />") { return i + 6 }
        return nil
    }

    private static func matchAutolink(_ chars: [Character], from i: Int, to end: Int) -> (URL, Int)? {
        guard chars[i] == "<" else { return nil }
        var j = i + 1
        while j < end && chars[j] != ">" && !chars[j].isWhitespace && chars[j] != "<" {
            j += 1
        }
        guard j < end, chars[j] == ">", j > i + 8 else { return nil }
        let raw = String(chars[(i + 1)..<j])
        let lower = raw.lowercased()
        guard lower.hasPrefix("https://") || lower.hasPrefix("http://"),
              let url = URL(string: raw) else { return nil }
        return (url, j + 1)
    }

    private static func findClosingBackticks(_ chars: [Character], count: Int, from start: Int, to end: Int) -> Int? {
        var j = start
        while j < end {
            if chars[j] == "`" {
                var run = 0
                while j + run < end && chars[j + run] == "`" {
                    run += 1
                }
                if run == count {
                    return j
                }
                j += run
                continue
            }
            j += 1
        }
        return nil
    }

    private static func skipCodeSpanIfPresent(_ chars: [Character], at j: Int, to end: Int) -> Int? {
        guard j < end, chars[j] == "`" else { return nil }
        var ticks = 0
        while j + ticks < end && chars[j + ticks] == "`" {
            ticks += 1
        }
        if let close = findClosingBackticks(chars, count: ticks, from: j + ticks, to: end) {
            return close + ticks
        }
        return j + ticks
    }

    private static func matchLink(_ chars: [Character], from start: Int, to end: Int) -> (labelStart: Int, labelEnd: Int, url: URL, nextIndex: Int)? {
        var j = start + 1
        var bracketDepth = 1
        while j < end && bracketDepth > 0 {
            if chars[j] == "\\", j + 1 < end { j += 2; continue }
            if let afterCode = skipCodeSpanIfPresent(chars, at: j, to: end) { j = afterCode; continue }
            if chars[j] == "[" { bracketDepth += 1 }
            else if chars[j] == "]" { bracketDepth -= 1; if bracketDepth == 0 { break } }
            j += 1
        }
        guard bracketDepth == 0, j < end, j + 1 < end, chars[j + 1] == "(" else { return nil }
        let labelEnd = j

        var k = j + 2
        var parenDepth = 1
        while k < end && parenDepth > 0 {
            if chars[k] == "\\", k + 1 < end { k += 2; continue }
            if chars[k] == "\n" { return nil }
            if chars[k] == "(" { parenDepth += 1 }
            else if chars[k] == ")" { parenDepth -= 1; if parenDepth == 0 { break } }
            k += 1
        }
        guard parenDepth == 0, k < end else { return nil }

        var rawDest = String(chars[(j + 2)..<k]).trimmingCharacters(in: .whitespaces)
        // Strip optional title suffix: (https://example.com "Title")
        if let spaceIdx = rawDest.firstIndex(where: { $0.isWhitespace }) {
            rawDest = String(rawDest[..<spaceIdx])
        }
        if rawDest.hasPrefix("<") && rawDest.hasSuffix(">") && rawDest.count >= 2 {
            rawDest.removeFirst()
            rawDest.removeLast()
        }
        guard !rawDest.isEmpty,
              let url = URL(string: rawDest),
              let scheme = url.scheme?.lowercased(),
              ["http", "https", "mailto", "tel", "file"].contains(scheme) else {
            return nil
        }
        return (start + 1, labelEnd, url, k + 1)
    }

    private static func findClosingStars(
        _ chars: [Character],
        count: Int,
        from start: Int,
        to end: Int,
        allowParitySpace: Bool
    ) -> (contentEnd: Int, nextIndex: Int)? {
        var j = start
        var innerSingleStars = 0
        while j + count <= end {
            if chars[j] == "\\", j + 1 < end { j += 2; continue }
            if let afterCode = skipCodeSpanIfPresent(chars, at: j, to: end) { j = afterCode; continue }

            if chars[j] == "*" {
                var run = 0
                while j + run < end && chars[j + run] == "*" {
                    run += 1
                }
                if run == 1 {
                    innerSingleStars += 1
                    j += 1
                    continue
                }
                if run >= count && j > start {
                    // Handle nested `**bold *italic***`: if inner has an odd single `*` and run == count + 1,
                    // leave the first `*` inside to close italic and consume the trailing `**` as our closer.
                    let offset = (count == 2 && run == 3 && innerSingleStars % 2 == 1) ? 1 : 0
                    let candidate = j + offset
                    let prevChar = chars[j - 1]
                    if !prevChar.isWhitespace {
                        return (candidate, candidate + count)
                    }
                    // Handle accidental LLM space before closing `**` (e.g., `**决定。 **你`)
                    // ONLY if there is non-whitespace before that space AND remaining same-count runs have even parity.
                    if allowParitySpace,
                       offset == 0,
                       prevChar == " ",
                       j - 2 >= start,
                       !chars[j - 2].isWhitespace,
                       countRemainingStarRuns(chars, count: count, from: j + count, to: end) % 2 == 0 {
                        return (j - 1, j + count)
                    }
                }
                j += run
                continue
            }
            j += 1
        }
        return nil
    }

    private static func countRemainingStarRuns(_ chars: [Character], count: Int, from start: Int, to end: Int) -> Int {
        var j = start
        var total = 0
        while j < end {
            if chars[j] == "\\", j + 1 < end { j += 2; continue }
            if let afterCode = skipCodeSpanIfPresent(chars, at: j, to: end) { j = afterCode; continue }
            if chars[j] == "*" {
                var run = 0
                while j + run < end && chars[j + run] == "*" {
                    run += 1
                }
                if run == count { total += 1 }
                j += run
                continue
            }
            j += 1
        }
        return total
    }

    private static func findClosingSingleStar(_ chars: [Character], from start: Int, to end: Int) -> Int? {
        var j = start
        var inDouble = false
        while j < end {
            if chars[j] == "\\", j + 1 < end { j += 2; continue }
            if let afterCode = skipCodeSpanIfPresent(chars, at: j, to: end) { j = afterCode; continue }
            if chars[j] == "*" {
                var run = 0
                while j + run < end && chars[j + run] == "*" {
                    run += 1
                }
                if run == 1 {
                    if !inDouble && j > start && !chars[j - 1].isWhitespace {
                        return j
                    }
                } else if run == 2 {
                    inDouble.toggle()
                } else if run == 3 && inDouble && j > start && !chars[j - 1].isWhitespace {
                    // Closes inner `**` plus outer `*`, e.g., `*italic **bold***`
                    return j + 2
                }
                j += run
                continue
            }
            j += 1
        }
        return nil
    }

    private static func findClosingDoubleUnderscore(_ chars: [Character], from start: Int, to end: Int) -> Int? {
        var j = start
        while j + 1 < end {
            if chars[j] == "\\", j + 1 < end { j += 2; continue }
            if let afterCode = skipCodeSpanIfPresent(chars, at: j, to: end) { j = afterCode; continue }
            if chars[j] == "_", chars[j + 1] == "_" {
                let nextIsWord = (j + 2 < end) && isASCIIAlphaNum(chars[j + 2])
                if j > start && !chars[j - 1].isWhitespace && !nextIsWord {
                    return j
                }
                j += 2
                continue
            }
            j += 1
        }
        return nil
    }

    private static func findClosingSingleUnderscore(_ chars: [Character], from start: Int, to end: Int) -> Int? {
        var j = start
        while j < end {
            if chars[j] == "\\", j + 1 < end { j += 2; continue }
            if let afterCode = skipCodeSpanIfPresent(chars, at: j, to: end) { j = afterCode; continue }
            if chars[j] == "_" {
                if j + 1 < end && chars[j + 1] == "_" {
                    j += 2
                    continue
                }
                let nextIsWord = (j + 1 < end) && isASCIIAlphaNum(chars[j + 1])
                if j > start && !chars[j - 1].isWhitespace && !nextIsWord {
                    return j
                }
            }
            j += 1
        }
        return nil
    }

    private static func findClosingPair(_ chars: [Character], delimiter: Character, from start: Int, to end: Int) -> Int? {
        var j = start
        while j + 1 < end {
            if chars[j] == "\\", j + 1 < end { j += 2; continue }
            if let afterCode = skipCodeSpanIfPresent(chars, at: j, to: end) { j = afterCode; continue }
            if chars[j] == delimiter, chars[j + 1] == delimiter {
                if j > start && !chars[j - 1].isWhitespace {
                    return j
                }
                j += 2
                continue
            }
            j += 1
        }
        return nil
    }
}

// MARK: - Containerless Gallery Hairline Ledger Table (Demo 3 Signature!)

private struct MarkdownLedgerTableView: View, Equatable {
    let headers: [String]
    let alignments: [MarkdownTableAlign]
    let rows: [[String]]
    let accent: ChromaticAccent
    let compact: Bool

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 0) {
                GridRow {
                    ForEach(Array(headers.enumerated()), id: \.offset) { col, h in
                        Text(RichInlineMarkdown.render(
                            h,
                            size: 11,
                            weight: .semibold,
                            color: ChromaticPalette.fgMuted,
                            accent: accent.color,
                            colorTag: "fgM",
                            accentTag: "\(accent.rawValue).c"
                        ))
                        .gridColumnAlignment(gridAlignment(for: col))
                        .padding(.vertical, 8)
                    }
                }
                Rectangle().fill(ChromaticPalette.hairlineStrong).frame(height: 1)

                ForEach(Array(rows.enumerated()), id: \.offset) { rIdx, row in
                    GridRow {
                        ForEach(0..<headers.count, id: \.self) { col in
                            let val = col < row.count ? row[col] : ""
                            let isNumeric = isNumericLike(val)
                            Group {
                                if isNumeric {
                                    Text(val)
                                        .font(.system(size: compact ? 11.5 : 12.5, weight: .medium).monospacedDigit())
                                        .foregroundStyle(ChromaticPalette.fgPrimary)
                                } else {
                                    Text(RichInlineMarkdown.render(
                                        val,
                                        size: compact ? 12.5 : 13,
                                        weight: col == 0 ? .medium : .regular,
                                        color: col == 0 ? ChromaticPalette.fgPrimary : ChromaticPalette.fgSecondary,
                                        accent: accent.textColor,
                                        colorTag: col == 0 ? "fgP" : "fgS",
                                        accentTag: accent.rawValue
                                    ))
                                }
                            }
                            .gridColumnAlignment(gridAlignment(for: col))
                            .padding(.vertical, 9)
                        }
                    }
                    if rIdx < rows.count - 1 {
                        Rectangle().fill(ChromaticPalette.hairline).frame(height: 1)
                    }
                }
            }
            .frame(minWidth: compact ? 260 : 440, alignment: .leading)
        }
        .scrollIndicators(.hidden)
        .overlay(alignment: .top) { Rectangle().fill(ChromaticPalette.hairline).frame(height: 1) }
        .overlay(alignment: .bottom) { Rectangle().fill(ChromaticPalette.hairline).frame(height: 1) }
        .padding(.vertical, 2)
    }

    private func gridAlignment(for col: Int) -> HorizontalAlignment {
        guard col < alignments.count else { return .leading }
        switch alignments[col] {
        case .leading: return .leading
        case .center: return .center
        case .trailing: return .trailing
        }
    }

    private func isNumericLike(_ val: String) -> Bool {
        let stripped = val.trimmingCharacters(in: .whitespaces)
        guard !stripped.isEmpty else { return false }
        let hasDigit = stripped.contains(where: { $0.isNumber })
        return hasDigit && (stripped.hasPrefix("¥") || stripped.hasPrefix("$") || stripped.hasSuffix("%") || stripped.hasSuffix("ms") || stripped.hasSuffix("s"))
    }
}

// MARK: - Sculpted Porcelain Code Block with 1-Click Copy

private struct MarkdownCodeBlockView: View, Equatable {
    let language: String
    let code: String
    let accent: ChromaticAccent
    let isZh: Bool

    @State private var copied = false

    static func == (lhs: MarkdownCodeBlockView, rhs: MarkdownCodeBlockView) -> Bool {
        lhs.language == rhs.language && lhs.code == rhs.code && lhs.accent == rhs.accent && lhs.isZh == rhs.isZh
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(language.isEmpty ? "code" : language.lowercased())
                    .font(.system(size: 11.5, weight: .regular))
                    .foregroundStyle(MoriStyle.quiet)
                Spacer()
                Button {
                    ChromaticHaptics.light()
                    NativeClipboard.copy(code)
                    copied = true
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.4) { copied = false }
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: copied ? "checkmark" : "doc.on.doc")
                            .font(.system(size: 10.5, weight: .medium))
                        Text(copied ? (isZh ? "已复制" : "Copied") : (isZh ? "复制" : "Copy"))
                            .font(.system(size: 11.5))
                    }
                    .foregroundStyle(copied ? accent.textColor : MoriStyle.quiet)
                    .padding(.horizontal, 6)
                    .frame(height: 24)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 14)
            .frame(height: 34)

            ScrollView(.horizontal, showsIndicators: false) {
                Text(code)
                    .font(.system(size: 12.5, design: .monospaced))
                    .lineSpacing(4)
                    .foregroundStyle(MoriStyle.ink)
                    .textSelection(.enabled)
                    .padding(.horizontal, 14)
                    .padding(.bottom, 13)
                    .padding(.top, 1)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .scrollIndicators(.hidden)
        }
        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
        .frame(maxWidth: MoriStyle.readingWidth, alignment: .leading)
    }
}

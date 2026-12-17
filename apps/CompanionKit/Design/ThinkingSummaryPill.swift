import SwiftUI

/// Restrained Chromatic Monolith collapsible thinking summary strip:
/// - Streams live reasoning deltas with a quiet pulsing dot and single-line preview
/// - Collapses cleanly by default once the reply completes; tap to inspect full reasoning
public struct ThinkingSummaryPill: View {
    public let text: String
    public let isStreaming: Bool
    public let accent: ChromaticAccent
    public let isZh: Bool
    public let compact: Bool

    @State private var isExpanded: Bool = false
    @State private var livePulse: Bool = false

    public init(
        text: String,
        isStreaming: Bool,
        accent: ChromaticAccent,
        isZh: Bool,
        compact: Bool = false
    ) {
        self.text = text
        self.isStreaming = isStreaming
        self.accent = accent
        self.isZh = isZh
        self.compact = compact
    }

    private var previewSnippet: String {
        let lines = text
            .components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        if isStreaming {
            return lines.last ?? ""
        }
        return lines.first ?? ""
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                ChromaticHaptics.soft()
                withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) {
                    isExpanded.toggle()
                }
            } label: {
                HStack(spacing: 8) {
                    if isStreaming {
                        Circle()
                            .fill(accent.color)
                            .frame(width: 5.5, height: 5.5)
                            .scaleEffect(livePulse ? 1.28 : 0.78)
                            .opacity(livePulse ? 1.0 : 0.45)
                    } else {
                        Circle()
                            .strokeBorder(accent.color.opacity(0.55), lineWidth: 1.35)
                            .frame(width: 6, height: 6)
                    }

                    Text(
                        isStreaming
                            ? (isZh ? "思考中" : "Thinking")
                            : (isZh ? "思考过程" : "Reasoning")
                    )
                    .font(.system(size: compact ? 11 : 11.5, weight: .semibold))
                    .foregroundStyle(isStreaming ? ChromaticPalette.fgPrimary : ChromaticPalette.fgSecondary)

                    if !isExpanded && !previewSnippet.isEmpty {
                        Text(previewSnippet)
                            .font(.system(size: compact ? 10.5 : 11))
                            .foregroundStyle(ChromaticPalette.fgMuted)
                            .lineLimit(1)
                            .truncationMode(isStreaming ? .head : .tail)
                    }

                    Spacer(minLength: 6)

                    Image(systemName: isExpanded ? "chevron.up" : "chevron.down")
                        .font(.system(size: 9.5, weight: .semibold))
                        .foregroundStyle(ChromaticPalette.fgMuted)
                }
                .padding(.horizontal, compact ? 10 : 12)
                .padding(.vertical, compact ? 7 : 8)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if isExpanded {
                ScrollView(.vertical, showsIndicators: false) {
                    Text(text)
                        .font(.system(size: compact ? 11 : 11.5))
                        .lineSpacing(3.5)
                        .foregroundStyle(ChromaticPalette.fgSecondary)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .scrollIndicators(.hidden)
                .frame(maxHeight: compact ? 160 : 220)
                .padding(.horizontal, compact ? 10 : 12)
                .padding(.top, 2)
                .padding(.bottom, compact ? 9 : 11)
                .overlay(alignment: .top) {
                    Rectangle().fill(ChromaticPalette.hairline).frame(height: 1)
                        .padding(.horizontal, compact ? 10 : 12)
                }
                .transition(.opacity)
            }
        }
        .frame(maxWidth: compact ? .infinity : ChromaticPalette.desktopColumnMax, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous)
                .fill(ChromaticPalette.bgCanvas)
                .overlay(
                    RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous)
                        .strokeBorder(ChromaticPalette.hairline, lineWidth: 1)
                )
        )
        .onAppear {
            if isStreaming {
                withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) {
                    livePulse = true
                }
            }
        }
        .onChange(of: isStreaming) { _, nowStreaming in
            if nowStreaming {
                withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) {
                    livePulse = true
                }
            } else {
                withAnimation(.easeOut(duration: 0.2)) {
                    livePulse = false
                }
            }
        }
    }
}

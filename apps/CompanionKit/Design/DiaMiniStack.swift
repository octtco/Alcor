import SwiftUI

public struct DiaMiniStack: View {
    public let systemIcon: String
    public let accent: ChromaticAccent
    public let isHovered: Bool

    public init(systemIcon: String = "waveform", accent: ChromaticAccent, isHovered: Bool = false) {
        self.systemIcon = systemIcon
        self.accent = accent
        self.isHovered = isHovered
    }

    public var body: some View {
        ZStack(alignment: .topLeading) {
            miniPage(accentLine: false)
                .rotationEffect(.degrees(isHovered ? -9 : -4.5), anchor: .bottom)
                .offset(x: isHovered ? 0.5 : 3, y: isHovered ? 2 : 3)

            miniPage(accentLine: true)
                .rotationEffect(.degrees(isHovered ? -1 : -0.8), anchor: .bottom)
                .offset(x: 8.5, y: isHovered ? 1.5 : 3)

            miniPage(accentLine: true)
                .rotationEffect(.degrees(isHovered ? 6 : 2.5), anchor: .bottom)
                .offset(x: isHovered ? 16.5 : 14, y: isHovered ? 2 : 3)

            ZStack {
                RoundedRectangle(cornerRadius: 5, style: .continuous)
                    .fill(Color.white)
                    .shadow(color: Color(hex: 0x141822).opacity(0.09), radius: 2, x: 0, y: 1)
                Image(systemName: systemIcon)
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(accent.color)
            }
            .frame(width: 17, height: 17)
            .scaleEffect(isHovered ? 1.07 : 1.0)
        }
        .frame(width: 40, height: 34, alignment: .topLeading)
        .animation(.spring(response: 0.28, dampingFraction: 0.72), value: isHovered)
    }

    private func miniPage(accentLine: Bool) -> some View {
        VStack(alignment: .leading, spacing: 2.2) {
            Capsule()
                .fill(ChromaticPalette.hairlineStrong)
                .frame(width: 11, height: 1.8)
            Capsule()
                .fill(ChromaticPalette.bgWellHover)
                .frame(width: 16, height: 1.4)
            Capsule()
                .fill(accentLine ? accent.color.opacity(0.55) : ChromaticPalette.bgWellHover)
                .frame(width: 13, height: 1.4)
            Capsule()
                .fill(ChromaticPalette.bgWellHover)
                .frame(width: 14, height: 1.4)
        }
        .padding(.horizontal, 3)
        .padding(.vertical, 3.5)
        .frame(width: 23, height: 30, alignment: .topLeading)
        .background(
            RoundedRectangle(cornerRadius: 3.5, style: .continuous)
                .fill(Color.white)
                .overlay(
                    RoundedRectangle(cornerRadius: 3.5, style: .continuous)
                        .strokeBorder(Color(hex: 0x141822).opacity(0.06), lineWidth: 0.5)
                )
                .shadow(color: Color(hex: 0x141822).opacity(0.08), radius: 1.5, x: 0, y: 1)
                .shadow(color: accent.color.opacity(0.055), radius: 4, x: 0, y: 2)
        )
    }
}

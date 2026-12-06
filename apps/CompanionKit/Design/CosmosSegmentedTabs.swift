import SwiftUI

public struct CosmosTabItem<Value: Hashable>: Identifiable {
    public let value: Value
    public let title: String
    public let badgeCount: Int
    public let showDot: Bool

    public var id: Value { value }

    public init(value: Value, title: String, badgeCount: Int = 0, showDot: Bool = false) {
        self.value = value
        self.title = title
        self.badgeCount = badgeCount
        self.showDot = showDot
    }
}

public struct CosmosSegmentedTabs<Value: Hashable>: View {
    @Binding public var selection: Value
    public let items: [CosmosTabItem<Value>]
    public let accent: ChromaticAccent
    public let compact: Bool

    @Namespace private var thumbNamespace

    public init(
        selection: Binding<Value>,
        items: [CosmosTabItem<Value>],
        accent: ChromaticAccent,
        compact: Bool = false
    ) {
        self._selection = selection
        self.items = items
        self.accent = accent
        self.compact = compact
    }

    public var body: some View {
        HStack(spacing: 2) {
            ForEach(items) { item in
                let active = selection == item.value
                Button {
                    guard selection != item.value else { return }
                    ChromaticHaptics.soft()
                    withAnimation(.spring(response: 0.28, dampingFraction: 0.82)) {
                        selection = item.value
                    }
                } label: {
                    HStack(spacing: 5) {
                        Text(item.title)
                            .font(.system(size: compact ? 11.5 : 12.5, weight: active ? .semibold : .medium))
                            .foregroundStyle(active ? ChromaticPalette.fgPrimary : ChromaticPalette.fgSecondary)
                            .lineLimit(1)

                        if item.showDot {
                            Circle()
                                .fill(accent.color)
                                .frame(width: 5, height: 5)
                        }

                        if item.badgeCount > 0 {
                            Text("\(item.badgeCount)")
                                .font(.system(size: 10, weight: .semibold, design: .rounded))
                                .foregroundStyle(accent.color)
                                .padding(.horizontal, 5)
                                .frame(minWidth: 16, minHeight: 16)
                                .background(Capsule().fill(accent.soft))
                        }
                    }
                    .padding(.horizontal, compact ? 10 : 12)
                    .frame(height: compact ? 24 : 28)
                    .background {
                        if active {
                            Capsule()
                                .fill(Color.white)
                                .shadow(color: Color(hex: 0x141822).opacity(0.08), radius: 2.5, x: 0, y: 1)
                                .matchedGeometryEffect(id: "cosmos-thumb", in: thumbNamespace)
                        }
                    }
                }
                .buttonStyle(.plain)
            }
        }
        .padding(3)
        .background(
            Capsule()
                .fill(accent.color.opacity(0.055))
                .overlay(Capsule().fill(Color(hex: 0xF4F5F7).opacity(0.65)).allowsHitTesting(false))
        )
    }
}

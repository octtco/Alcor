import SwiftUI

struct MoriMenuItem {
    let title: String
    var icon: String? = nil
    var enabled = true
    var checked = false
    var startsGroup = false
    let action: () -> Void
}

private struct MoriMenuAnchor {
    let bounds: Anchor<CGRect>
    let width: CGFloat
    let trailing: Bool
    let items: [MoriMenuItem]
    let close: () -> Void
}

private enum MoriMenuKey: PreferenceKey {
    static let defaultValue: MoriMenuAnchor? = nil
    static func reduce(value: inout MoriMenuAnchor?, nextValue: () -> MoriMenuAnchor?) {
        value = nextValue() ?? value
    }
}

private enum MoriMenuSelection: EnvironmentKey {
    static let defaultValue = Binding<UUID?>.constant(nil)
}

private extension EnvironmentValues {
    var moriMenuSelection: Binding<UUID?> {
        get { self[MoriMenuSelection.self] }
        set { self[MoriMenuSelection.self] = newValue }
    }
}

struct MoriMenuButton<Label: View>: View {
    let items: [MoriMenuItem]
    var width: CGFloat = 158
    var trailing = false
    @ViewBuilder let label: (Bool) -> Label
    @State private var id = UUID()
    @FocusState private var triggerFocused: Bool
    @Environment(\.moriMenuSelection) private var selection
    private var expanded: Bool { selection.wrappedValue == id }
    private func close() { if expanded { selection.wrappedValue = nil } }
    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @AppStorage("mori.reduceMotion") private var appReduce = false
    @Environment(\.controlActiveState) private var activity
    private var still: Bool { sysReduce || appReduce }

    var body: some View {
        Button { selection.wrappedValue = expanded ? nil : id } label: { label(expanded) }
            .buttonStyle(.plain)
            .focusable().focusEffectDisabled(!NSApp.isFullKeyboardAccessEnabled).focused($triggerFocused)
            .onChange(of: expanded) { wasOpen, open in
                if wasOpen && !open && activity != .inactive { triggerFocused = true }
            }
            .animation(still ? nil : .easeOut(duration: 0.18), value: expanded)
            .anchorPreference(key: MoriMenuKey.self, value: .bounds) { anchor in
                guard expanded else { return nil }
                return MoriMenuAnchor(bounds: anchor, width: width, trailing: trailing, items: items, close: close)
            }
            .onChange(of: activity) { if activity == .inactive { close() } }
            .onDisappear(perform: close)
    }
}

extension View {
    // Resolve anchors at window level so neither chat column clips its menu.
    func moriMenus(store: CompanionStore, selection: Binding<UUID?>) -> some View {
        environment(\.moriMenuSelection, selection)
        .overlayPreferenceValue(MoriMenuKey.self) { menu in
            if let menu {
                GeometryReader { proxy in
                    let rect = proxy[menu.bounds]
                    let origin = menu.trailing ? rect.maxX + 6 - menu.width : rect.midX - 25
                    let x = max(12, min(origin, proxy.size.width - menu.width - 12))
                    Color.clear.contentShape(Rectangle()).onTapGesture(perform: menu.close)
                    let below = rect.midY < proxy.size.height / 2
                    let edge = below ? rect.maxY + 7 : rect.minY - 7
                    MoriMenuPanel(menu: menu, accent: store.accent.color, below: below)
                        .frame(height: max(0, below ? proxy.size.height - edge : edge), alignment: below ? .top : .bottom)
                        .offset(x: x, y: below ? edge : 0)
                }
                .onChange(of: store.isSearchOpen) { menu.close() }
                .onChange(of: store.showReminderPrompt) { menu.close() }
                .onChange(of: store.isSideChatOpen) { menu.close() }
                .onChange(of: store.activeSideChatId) { menu.close() }
                .onChange(of: store.isHubOpen) { menu.close() }
            }
        }
    }
}

private struct MoriMenuPanel: View {
    let menu: MoriMenuAnchor
    let accent: Color
    let below: Bool
    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @AppStorage("mori.reduceMotion") private var appReduce = false
    @Environment(\.colorScheme) private var scheme
    @State private var cursor: Int?
    @State private var appeared = false
    @FocusState private var focused: Bool
    private var still: Bool { sysReduce || appReduce }

    var body: some View {
        VStack(spacing: 0) {
            ForEach(menu.items.indices, id: \.self) { index in
                let item = menu.items[index]
                let active = cursor == index && item.enabled
                Button { choose(index) } label: {
                    HStack(spacing: 10) {
                        if let icon = item.icon {
                            menuIcon(icon)
                                .font(.system(size: 14, weight: .light)).frame(width: 17)
                                .foregroundStyle(active ? accent : MoriStyle.secondary)
                        }
                        Text(item.title).lineLimit(1).truncationMode(.middle)
                        Spacer(minLength: 0)
                        if item.checked {
                            Image(systemName: "checkmark").font(.system(size: 11, weight: .medium)).foregroundStyle(accent)
                        }
                    }
                    .font(.system(size: 13.5)).foregroundStyle(MoriStyle.ink)
                    .padding(.horizontal, 11).frame(height: 34).contentShape(Rectangle())
                    .background(active ? MoriStyle.bubble : .clear, in: RoundedRectangle(cornerRadius: 9))
                }
                .buttonStyle(.plain).disabled(!item.enabled)
                .accessibilityAddTraits(item.checked ? .isSelected : [])
                .onHover { over in
                    if over && item.enabled { cursor = index }
                    else if cursor == index { cursor = nil }
                }
                .padding(.top, item.startsGroup ? 7 : 0)
            }
        }
        .padding(6).frame(width: menu.width).fixedSize(horizontal: false, vertical: true)
        .background {
            RoundedRectangle(cornerRadius: 15, style: .continuous)
                .fill(MoriStyle.elevated)
                .overlay(RoundedRectangle(cornerRadius: 15, style: .continuous).strokeBorder(MoriStyle.line, lineWidth: scheme == .dark ? 0.75 : 0))
                .shadow(color: .black.opacity(0.055), radius: 4, y: 1)
                .shadow(color: .black.opacity(0.09), radius: 18, y: 6)
        }
        .focusable().focusEffectDisabled().focused($focused)
        .onKeyPress(.upArrow) { move(-1); return .handled }
        .onKeyPress(.downArrow) { move(1); return .handled }
        .onKeyPress(keys: [.return, .space]) { _ in
            if let cursor { choose(cursor) } else { move(1) }
            return .handled
        }
        .onKeyPress(keys: [.tab, .escape]) { _ in menu.close(); return .handled }
        .scaleEffect(appeared || still ? 1 : 0.95, anchor: UnitPoint(x: menu.trailing ? 1 : 0, y: below ? 0 : 1))
        .opacity(appeared ? 1 : 0)
        .onAppear {
            focused = true
            withAnimation(still ? nil : .easeOut(duration: 0.16)) { appeared = true }
        }
    }

    @ViewBuilder private func menuIcon(_ name: String) -> some View {
        if name == "photo" || name == "arrow.triangle.branch" {
            Path { path in
                if name == "photo" {
                    path.addRoundedRect(in: CGRect(x: 1, y: 2, width: 15, height: 13), cornerSize: CGSize(width: 2.5, height: 2.5))
                    path.addEllipse(in: CGRect(x: 4, y: 5, width: 2.5, height: 2.5))
                    path.addLines([CGPoint(x: 4, y: 15), CGPoint(x: 11, y: 8), CGPoint(x: 16, y: 13)])
                } else {
                    for point in [CGPoint(x: 4, y: 3), CGPoint(x: 4, y: 14), CGPoint(x: 13, y: 3)] {
                        path.addEllipse(in: CGRect(x: point.x - 1.8, y: point.y - 1.8, width: 3.6, height: 3.6))
                    }
                    path.move(to: CGPoint(x: 4, y: 5)); path.addLine(to: CGPoint(x: 4, y: 12))
                    path.move(to: CGPoint(x: 4, y: 11))
                    path.addCurve(to: CGPoint(x: 13, y: 5), control1: CGPoint(x: 5, y: 7), control2: CGPoint(x: 13, y: 10))
                }
            }.stroke(style: StrokeStyle(lineWidth: 1.1, lineCap: .round, lineJoin: .round)).frame(width: 17, height: 17)
        } else {
            Image(systemName: name).symbolRenderingMode(.monochrome)
        }
    }

    private func move(_ step: Int) {
        let enabled = menu.items.indices.filter { menu.items[$0].enabled }
        guard !enabled.isEmpty else { return }
        let current = cursor.flatMap { enabled.firstIndex(of: $0) } ?? (step > 0 ? -1 : 0)
        cursor = enabled[(current + step + enabled.count) % enabled.count]
    }

    private func choose(_ index: Int) {
        guard menu.items.indices.contains(index), menu.items[index].enabled else { return }
        menu.close()
        menu.items[index].action()
    }
}

struct MoriAddMenu: View {
    @ObservedObject var store: CompanionStore
    var side = false
    let attach: () -> Void
    private var zh: Bool { store.language == .zh }
    private var pending: Bool {
        side ? !store.pendingSideAttachments.isEmpty || !store.pendingSideImages.isEmpty
             : !store.pendingMainAttachments.isEmpty || !store.pendingMainImages.isEmpty
    }

    var body: some View {
        MoriMenuButton(items: items) { open in
            Image(systemName: "plus").font(.system(size: side ? 13.5 : 15))
                .rotationEffect(.degrees(open ? 45 : 0))
                .foregroundStyle(pending ? store.accent.color : open ? MoriStyle.ink : MoriStyle.secondary)
                .frame(width: side ? 26 : 30, height: side ? 30 : 32).contentShape(Rectangle())
        }.accessibilityLabel(zh ? "添加" : "Add")
    }

    private var items: [MoriMenuItem] {
        var result = [
            MoriMenuItem(title: zh ? "添加文件" : "Add file", icon: "paperclip") {
                ChromaticHaptics.light(); attach()
            },
            MoriMenuItem(title: zh ? "粘贴图片" : "Paste image", icon: "photo") {
                ChromaticHaptics.light(); Task { _ = await store.pasteClipboardImage(forSideChat: side) }
            }
        ]
        if !side {
            result.append(MoriMenuItem(title: zh ? "新建提醒" : "New reminder", icon: "bell",
                                       enabled: store.status?.chatControls == true && store.connectionState.isConnected) {
                store.showReminderPrompt = true
            })
            result.append(MoriMenuItem(title: zh ? "开启旁聊" : "New side chat", icon: "arrow.triangle.branch",
                                       enabled: !store.isCreatingSideChat, startsGroup: true) {
                ChromaticHaptics.light(); store.presentNewSideChat(anchorMessageId: nil, anchorQuote: nil)
            })
        }
        return result
    }
}

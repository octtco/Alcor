import SwiftUI
import UniformTypeIdentifiers

public struct CompanionHubView<CaptureSection: View>: View {
    @ObservedObject public var store: CompanionStore
    public let onClose: () -> Void
    @ViewBuilder public let captureSection: () -> CaptureSection

    @State private var editorContent: String = ""
    @State private var serverDraft: String = ""
    @State private var knowledgeDirDraft: String = ""
    @State private var isFolderPickerPresented: Bool = false
    @State private var deliveryLayers: [String: ApprovalLayer] = [:]
    @State private var isAdvancedExpanded: Bool = false
    @State private var expandedMemoryIds: Set<String> = []
    @State private var isModelConfigPresented: Bool = false

    public init(
        store: CompanionStore,
        onClose: @escaping () -> Void,
        @ViewBuilder captureSection: @escaping () -> CaptureSection
    ) {
        self.store = store
        self.onClose = onClose
        self.captureSection = captureSection
    }

    private var isZh: Bool { store.language == .zh }

    public var body: some View {
        VStack(spacing: 0) {
            // Top Bot Switcher Strip
            HStack(spacing: 12) {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(store.bots) { bot in
                            let active = bot.id == store.activeBotId
                            let badgeCount = active ? store.pendingApprovalsCount : (bot.pendingApprovalsCount ?? 0)
                            Button {
                                ChromaticHaptics.soft()
                                Task { await store.switchBot(to: bot.id) }
                            } label: {
                                HStack(spacing: 7) {
                                    OrbitalSealAvatar(size: 24, accent: store.accent, colorKey: bot.colorKey, elevated: false)
                                    Text(bot.name)
                                        .font(.system(size: 12.5, weight: active ? .semibold : .medium))
                                        .foregroundStyle(active ? ChromaticPalette.fgPrimary : ChromaticPalette.fgSecondary)
                                    if badgeCount > 0 {
                                        Text("\(badgeCount)")
                                            .font(.system(size: 10, weight: .semibold, design: .rounded))
                                            .foregroundStyle(store.accent.color)
                                            .padding(.horizontal, 5)
                                            .frame(minWidth: 16, minHeight: 16)
                                            .background(Capsule().fill(store.accent.soft))
                                    }
                                }
                                .padding(.leading, 5)
                                .padding(.trailing, 11)
                                .frame(height: 32)
                                .background(
                                    Capsule()
                                        .fill(active ? Color.white : ChromaticPalette.bgCanvas)
                                        .shadow(color: active ? Color(hex: 0x141822).opacity(0.06) : .clear, radius: 4, x: 0, y: 1)
                                )
                            }
                            .buttonStyle(.plain)
                            .contextMenu {
                                if !bot.isDefault && bot.id != "primary" {
                                    Button(role: .destructive) {
                                        Task { await store.archiveBot(bot) }
                                    } label: {
                                        Label(isZh ? "归档此独立 Bot" : "Archive Bot", systemImage: "archivebox")
                                    }
                                }
                            }
                        }

                        Button {
                            ChromaticHaptics.light()
                            store.activeModal = .newBot
                        } label: {
                            Text(isZh ? "+ 新建 Bot" : "+ New Bot")
                                .font(.system(size: 12, weight: .medium))
                                .foregroundStyle(ChromaticPalette.fgSecondary)
                                .padding(.horizontal, 11)
                                .frame(height: 32)
                                .overlay(
                                    Capsule()
                                        .strokeBorder(style: StrokeStyle(lineWidth: 1, dash: [3, 3]))
                                        .foregroundStyle(ChromaticPalette.hairlineStrong)
                                )
                        }
                        .buttonStyle(.plain)
                    }
                    .padding(.vertical, 2)
                }

                HStack(spacing: 6) {
                    Button {
                        ChromaticHaptics.light()
                        onClose()
                    } label: {
                        Text(isZh ? "回到对话" : "Chat")
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(ChromaticPalette.fgSecondary)
                            .padding(.horizontal, 11)
                            .frame(height: 28)
                            .background(Capsule().fill(ChromaticPalette.bgWell))
                    }
                    .buttonStyle(.plain)

                    Button {
                        ChromaticHaptics.light()
                        onClose()
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(ChromaticPalette.fgMuted)
                            .frame(width: 28, height: 28)
                            .background(Circle().fill(ChromaticPalette.bgWell.opacity(0.7)))
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 18)
            .padding(.top, 14)
            .padding(.bottom, 10)
            .background(Color.white)

            // Hero Identity & 4 Cosmos Tabs
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 14) {
                    hubHeroIdentity
                    Spacer(minLength: 10)
                    hubTabsBar
                }
                VStack(alignment: .leading, spacing: 10) {
                    hubHeroIdentity
                    ScrollView(.horizontal, showsIndicators: false) {
                        hubTabsBar
                    }
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 6)
            .padding(.bottom, 13)
            .background(Color.white)
            .overlay(alignment: .bottom) {
                Rectangle().fill(ChromaticPalette.hairline).frame(height: 1)
            }

            // Tab Body
            ScrollView(.vertical) {
                Group {
                    switch store.hubSection {
                    case .spaces:
                        spacesAndMomentsTab
                            .frame(maxWidth: 880, alignment: .leading)
                    case .evolution:
                        evolutionAndApprovalsTab
                            .frame(maxWidth: 820, alignment: .leading)
                    case .profile:
                        profileAndSkillsTab
                            .frame(maxWidth: 880, alignment: .leading)
                    case .settings:
                        settingsTab
                            .frame(maxWidth: 680, alignment: .leading)
                    }
                }
                .padding(.horizontal, 24)
                .padding(.vertical, 22)
                .frame(maxWidth: .infinity, alignment: .center)
            }
            .background(ChromaticPalette.bgCanvas)
        }
        .onAppear {
            syncEditorContent()
            serverDraft = store.serverURL
        }
        .onChange(of: store.selectedIdentityDocKey) { _, _ in
            syncEditorContent()
        }
        .onChange(of: store.identityDocs) { _, _ in
            syncEditorContent()
        }
        .onChange(of: store.hubSection) { _, next in
            store.telemetry.track("hub.tab_switch", category: "navigation", surface: "hub", target: next.rawValue)
            if next == .evolution {
                Task { await store.refreshTelemetry() }
            }
        }
        .onChange(of: store.spacesSubTab) { _, next in
            store.telemetry.track("hub.subtab_switch", category: "navigation", surface: "hub_spaces", target: next.rawValue)
        }
        .onChange(of: store.evolutionSubTab) { _, next in
            store.telemetry.track("hub.subtab_switch", category: "navigation", surface: "hub_evolution", target: next.rawValue)
            if next == .lab {
                Task { await store.refreshTelemetry() }
            }
        }
    }

    private var hubHeroIdentity: some View {
        HStack(spacing: 10) {
            OrbitalSealAvatar(size: 38, accent: store.accent, colorKey: store.activeBot.colorKey)
            VStack(alignment: .leading, spacing: 2) {
                Text(store.activeBot.name)
                    .font(.system(size: 14.5, weight: .semibold))
                    .foregroundStyle(ChromaticPalette.fgPrimary)
                Text("\(store.activeBot.bio) · \(isZh ? "隔离记忆 \(store.memories.count) 条" : "\(store.memories.count) memories")")
                    .font(.system(size: 11.5))
                    .foregroundStyle(ChromaticPalette.fgMuted)
                    .lineLimit(1)
            }
        }
    }

    private var hubTabsBar: some View {
        CosmosSegmentedTabs(
            selection: $store.hubSection,
            items: [
                CosmosTabItem(
                    value: .spaces,
                    title: isZh ? "空间与动态" : "Spaces",
                    showDot: store.moments.contains(where: { $0.reaction == "none" })
                ),
                CosmosTabItem(
                    value: .evolution,
                    title: isZh ? "演化与审批" : "Approvals",
                    badgeCount: store.pendingApprovalsCount
                ),
                CosmosTabItem(value: .profile, title: isZh ? "档案与技能" : "Profile"),
                CosmosTabItem(value: .settings, title: isZh ? "设置" : "Settings"),
            ],
            accent: store.accent
        )
    }

    // MARK: - Tab 1: Spaces & Moments

    private var spacesAndMomentsTab: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 10) {
                Text(store.spacesSubTab == .spaces
                     ? (isZh ? "当前 Bot 隔离管理的长期项目空间与清单。" : "Long-horizon project spaces for this bot.")
                     : (isZh ? "仅在有真实阅读、观察或进展时记录；允许安静留白。" : "Logged only when genuine insights arise—quiet by default."))
                    .font(.system(size: 12.5))
                    .foregroundStyle(ChromaticPalette.fgMuted)
                Spacer(minLength: 8)
                HStack(spacing: 8) {
                    if store.spacesSubTab == .spaces {
                        Button {
                            ChromaticHaptics.light()
                            store.activeModal = .newSpace
                        } label: {
                            Text(isZh ? "+ 新建空间" : "+ New Space")
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(ChromaticPalette.fgOnAccent)
                                .padding(.horizontal, 12)
                                .frame(height: 27)
                                .background(Capsule().fill(store.accent.color))
                        }
                        .buttonStyle(.plain)
                    }

                    CosmosSegmentedTabs(
                        selection: $store.spacesSubTab,
                        items: [
                            CosmosTabItem(value: .spaces, title: isZh ? "空间" : "Spaces"),
                            CosmosTabItem(value: .moments, title: isZh ? "动态" : "Moments"),
                        ],
                        accent: store.accent,
                        compact: true
                    )
                }
            }

            if store.spacesSubTab == .spaces {
                if store.spaces.isEmpty {
                    calmEmpty(
                        title: isZh ? "暂无项目空间" : "No spaces yet",
                        desc: isZh ? "点击右上角「新建空间」，或把某条动态转入空间长期跟进。" : "Tap New Space above or promote a moment."
                    )
                } else {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 320), spacing: 14, alignment: .top)], alignment: .leading, spacing: 14) {
                        ForEach(store.spaces) { sp in
                            spaceCard(sp)
                        }
                    }
                }
            } else {
                VStack(alignment: .leading, spacing: 12) {
                    HStack {
                        Text(isZh ? "后台自主探索已开启，无实质发现时默认保持安静。" : "Autonomous exploration stays quiet unless warranted.")
                            .font(.system(size: 12))
                            .foregroundStyle(ChromaticPalette.fgMuted)
                        Spacer()
                        Button {
                            Task { await store.triggerQuietWake() }
                        } label: {
                            Text(isZh ? "触发自主探索" : "Run Quiet Check")
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(ChromaticPalette.fgSecondary)
                                .padding(.horizontal, 11)
                                .frame(height: 27)
                                .background(Capsule().fill(ChromaticPalette.bgWell))
                        }
                        .buttonStyle(.plain)
                    }

                    if store.moments.isEmpty {
                        calmEmpty(
                            title: isZh ? "此刻保持安静留白" : "Quiet by design",
                            desc: isZh ? "暂无新的后台观察记录，有真实进展时会在这里留痕。" : "No background observations yet."
                        )
                    } else {
                        ForEach(store.moments) { m in
                            momentCard(m)
                        }
                    }
                }
            }
        }
    }

    private func spaceCard(_ sp: SpaceDTO) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                DiaMiniStack(systemIcon: "book.pages", accent: store.accent)
                VStack(alignment: .leading, spacing: 2) {
                    Text(sp.title)
                        .font(.system(size: 14.5, weight: .semibold))
                        .foregroundStyle(ChromaticPalette.fgPrimary)
                    HStack(spacing: 6) {
                        Text(sp.subtitle?.isEmpty == false ? sp.subtitle! : sp.status)
                            .font(.system(size: 11))
                            .foregroundStyle(ChromaticPalette.fgMuted)
                        if sp.boundRepoPath != nil {
                            Text(sp.sandboxModeLabelZh)
                                .font(.system(size: 10, weight: .medium))
                                .foregroundStyle(store.accent.color)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 1.5)
                                .background(Capsule().fill(store.accent.soft))
                        }
                    }
                }
            }

            if !sp.briefMarkdown.isEmpty {
                RichMarkdownView(
                    content: sp.briefMarkdown,
                    accent: store.accent,
                    isZh: isZh,
                    compact: true,
                    telemetry: store.telemetry
                )
            }

            if !sp.checklist.isEmpty {
                VStack(alignment: .leading, spacing: 7) {
                    ForEach(sp.checklist) { item in
                        HStack(spacing: 8) {
                            CircularCheckbox(isChecked: item.done, accent: store.accent) {
                                Task { await store.toggleSpaceChecklist(spaceId: sp.id, itemId: item.id) }
                            }
                            Text(item.label)
                                .font(.system(size: 12.5))
                                .foregroundStyle(item.done ? ChromaticPalette.fgMuted : ChromaticPalette.fgPrimary)
                                .strikethrough(item.done)
                                .onTapGesture {
                                    Task { await store.toggleSpaceChecklist(spaceId: sp.id, itemId: item.id) }
                                }
                        }
                    }
                }
            }

            Spacer(minLength: 4)

            HStack {
                Button {
                    Task { await store.createSideChat(topic: sp.title, anchorMessageId: nil, spaceId: sp.id) }
                } label: {
                    Text(isZh ? "拉起旁聊" : "Side chat")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(ChromaticPalette.fgSecondary)
                        .padding(.horizontal, 11)
                        .frame(height: 27)
                        .background(Capsule().fill(ChromaticPalette.bgWell))
                }
                .buttonStyle(.plain)
                Spacer()
            }
            .padding(.top, 10)
            .overlay(alignment: .top) {
                Rectangle().fill(ChromaticPalette.hairline).frame(height: 1)
            }
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)
    }

    private func momentCard(_ m: MomentDTO) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack {
                Text(m.categoryLabel)
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(store.accent.color)
                Spacer()
                Text(m.displayTime)
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(ChromaticPalette.fgMuted)
            }
            Text(m.title)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(ChromaticPalette.fgPrimary)
            RichMarkdownView(
                content: m.content,
                accent: store.accent,
                isZh: isZh,
                compact: true,
                telemetry: store.telemetry
            )

            HStack(spacing: 8) {
                reactionChip(moment: m, key: "resonated", label: isZh ? "共鸣" : "Resonated")
                reactionChip(moment: m, key: "indifferent", label: isZh ? "淡然" : "Noted")
                Spacer()
                Button {
                    Task { await store.openMomentInSideChat(m) }
                } label: {
                    Text(isZh ? "拉起旁聊" : "Side chat")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(ChromaticPalette.fgSecondary)
                        .padding(.horizontal, 10)
                        .frame(height: 26)
                        .background(Capsule().fill(ChromaticPalette.bgWell))
                }
                .buttonStyle(.plain)

                Button {
                    Task { await store.promoteMomentToSpace(m) }
                } label: {
                    Text(isZh ? "转入空间" : "To Space")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(ChromaticPalette.fgSecondary)
                        .padding(.horizontal, 10)
                        .frame(height: 26)
                        .background(Capsule().fill(ChromaticPalette.bgWell))
                }
                .buttonStyle(.plain)
            }
            .padding(.top, 10)
            .overlay(alignment: .top) {
                Rectangle().fill(ChromaticPalette.hairline).frame(height: 1)
            }
        }
        .padding(18)
        .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)
    }

    private func reactionChip(moment: MomentDTO, key: String, label: String) -> some View {
        let active = moment.reaction == key
        return Button {
            ChromaticHaptics.soft()
            Task { await store.reactToMoment(moment, reaction: key) }
        } label: {
            Text(active ? "✓ \(label)" : label)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(active ? ChromaticPalette.fgOnAccent : ChromaticPalette.fgSecondary)
                .padding(.horizontal, 10)
                .frame(height: 26)
                .background(Capsule().fill(active ? store.accent.color : ChromaticPalette.bgCanvas))
        }
        .buttonStyle(.plain)
    }

    // MARK: - Tab 2: Evolution & Approvals

    private var evolutionAndApprovalsTab: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Text(store.evolutionSubTab == .approvals
                     ? (isZh ? "需要你拍板的人设修订、沙箱改动与关键动作。" : "Revisions and gated actions awaiting your approval.")
                     : (isZh ? "面向当前 Bot 的检索与能力自进化实验观测。" : "Self-evolution trial metrics and benchmarks."))
                    .font(.system(size: 12.5))
                    .foregroundStyle(ChromaticPalette.fgMuted)
                Spacer()
                CosmosSegmentedTabs(
                    selection: $store.evolutionSubTab,
                    items: [
                        CosmosTabItem(value: .approvals, title: isZh ? "待拍板" : "Approvals", badgeCount: store.pendingApprovalsCount),
                        CosmosTabItem(value: .lab, title: isZh ? "自进化观测" : "Lab"),
                    ],
                    accent: store.accent,
                    compact: true
                )
            }

            if store.evolutionSubTab == .approvals {
                let pendingDeliveries = store.sandboxDeliveries.filter { $0.status == "pending" }
                if store.approvals.isEmpty && pendingDeliveries.isEmpty {
                    calmEmpty(
                        title: isZh ? "此刻无需拍板" : "Nothing waiting on you",
                        desc: isZh ? "这个 Bot 暂无待你审批的改动、沙箱 Diff 或外部动作。" : "No pending proposals, sandbox diffs, or gated actions right now."
                    )
                } else {
                    VStack(alignment: .leading, spacing: 14) {
                        ForEach(pendingDeliveries) { delivery in
                            sandboxDeliveryCard(delivery)
                        }

                        ForEach(store.approvals) { app in
                            InlineApprovalCard(
                                approval: app,
                                layer: store.approvalLayer(for: app.id),
                                accent: store.accent,
                                isZh: isZh,
                                isBusy: store.busyApprovalIds.contains(app.id),
                                onSelectLayer: { store.setApprovalLayer($0, for: app.id, surface: "hub_approvals") },
                                onApprove: { Task { await store.resolveApproval(app, approve: true, continueInChat: false, surface: "hub_approvals") } },
                                onApproveAndContinue: app.supportsContinueInChat ? {
                                    Task { await store.resolveApproval(app, approve: true, continueInChat: true, surface: "hub_approvals") }
                                } : nil,
                                onReject: { Task { await store.resolveApproval(app, approve: false, continueInChat: false, surface: "hub_approvals") } }
                            )
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                }
            } else {
                telemetryObservabilityView
            }
        }
    }

    private func sandboxDeliveryCard(_ delivery: SandboxDeliveryDTO) -> some View {
        let layer = deliveryLayers[delivery.id] ?? .summary
        return VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center, spacing: 10) {
                DiaMiniStack(systemIcon: "shippingbox", accent: store.accent)
                VStack(alignment: .leading, spacing: 2) {
                    Text(isZh ? "沙箱出境 Diff 待审" : "Sandbox Egress Diff")
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(ChromaticPalette.fgPrimary)
                    Text("\(delivery.changedFiles.count) 个文件 · \((delivery.targetRepoPath as NSString).lastPathComponent)")
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(ChromaticPalette.fgMuted)
                        .lineLimit(1)
                }
                Spacer(minLength: 8)
                CosmosSegmentedTabs(
                    selection: Binding(
                        get: { layer },
                        set: { deliveryLayers[delivery.id] = $0 }
                    ),
                    items: [
                        CosmosTabItem(value: .summary, title: isZh ? "摘要" : "Summary"),
                        CosmosTabItem(value: .diff, title: isZh ? "改动明细" : "Diff"),
                    ],
                    accent: store.accent,
                    compact: true
                )
            }

            if layer == .summary {
                VStack(alignment: .leading, spacing: 6) {
                    Text(delivery.summary.isEmpty ? (isZh ? "沙箱副本已产生代码改动，确认后合并回主目录。" : "Sandboxed edits ready to merge.") : delivery.summary)
                        .font(.system(size: 13))
                        .foregroundStyle(ChromaticPalette.fgSecondary)
                    if !delivery.changedFiles.isEmpty {
                        Text(delivery.changedFiles.prefix(6).joined(separator: " · "))
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundStyle(ChromaticPalette.fgMuted)
                            .lineLimit(2)
                    }
                }
            } else {
                let lines = delivery.diffText.components(separatedBy: .newlines)
                ScrollView([.vertical, .horizontal], showsIndicators: true) {
                    LazyVStack(alignment: .leading, spacing: 2) {
                        ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                            let isDel = line.hasPrefix("-") && !line.hasPrefix("---")
                            let isAdd = line.hasPrefix("+") && !line.hasPrefix("+++")
                            Text(line.isEmpty ? " " : line)
                                .font(.system(size: 11, design: .monospaced))
                                .foregroundStyle(isDel ? ChromaticPalette.diffDelFg : (isAdd ? ChromaticPalette.diffAddFg : ChromaticPalette.fgSecondary))
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 1.5)
                                .background(isDel ? ChromaticPalette.diffDelBg : (isAdd ? ChromaticPalette.diffAddBg : Color.clear))
                        }
                    }
                    .padding(.vertical, 5)
                    .textSelection(.enabled)
                }
                .frame(maxHeight: 300)
                .background(
                    RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous)
                        .fill(ChromaticPalette.bgDiff)
                        .overlay(
                            RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous)
                                .strokeBorder(ChromaticPalette.hairline, lineWidth: 1)
                        )
                )
            }

            HStack {
                Text(isZh ? "合并前自动备份主目录" : "Auto-backup before merge")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(store.accent.color)
                Spacer()
                HStack(spacing: 6) {
                    Button {
                        ChromaticHaptics.light()
                        Task { await store.discardSandboxDelivery(delivery) }
                    } label: {
                        Text(isZh ? "丢弃" : "Discard")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(ChromaticPalette.fgSecondary)
                            .padding(.horizontal, 12)
                            .frame(height: 28)
                            .background(Capsule().fill(ChromaticPalette.bgWell))
                    }
                    .buttonStyle(.plain)

                    Button {
                        ChromaticHaptics.light()
                        Task { await store.applySandboxDelivery(delivery) }
                    } label: {
                        Text(isZh ? "合并到主目录" : "Apply Diff")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(ChromaticPalette.fgOnAccent)
                            .padding(.horizontal, 13)
                            .frame(height: 28)
                            .background(Capsule().fill(store.accent.color))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .padding(.horizontal, 15)
        .padding(.vertical, 14)
        .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)
    }

    private var telemetryObservabilityView: some View {
        VStack(alignment: .leading, spacing: 14) {
            // Fast Path 3-Layer Router Status Strip
            if let fp = store.fastPathStats {
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(isZh ? "Fast Path 三层事件快轨" : "Fast Path Event Router")
                                .font(.system(size: 13.5, weight: .semibold))
                                .foregroundStyle(ChromaticPalette.fgPrimary)
                            Text(isZh ? "噪声零 LLM 拦截 · 订阅线程直达 Worker · 仅异常进慢轨" : "Zero-LLM noise filter & direct Worker routing")
                                .font(.system(size: 11))
                                .foregroundStyle(ChromaticPalette.fgMuted)
                        }
                        Spacer()
                        Text("\(fp.enabledRules) \(isZh ? "规则" : "rules") · \(fp.activeSubscriptions) \(isZh ? "订阅" : "threads")")
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundStyle(store.accent.color)
                    }
                    HStack(spacing: 12) {
                        telemetryKpi(value: "\(fp.filteredNoise)", label: isZh ? "零耗拦截" : "Filtered", highlighted: false)
                        telemetryKpi(value: "\(fp.fastPathWorker)", label: isZh ? "直达 Worker" : "Fast Worker", highlighted: true)
                        telemetryKpi(value: "\(fp.slowPathRouter)", label: isZh ? "进慢轨" : "Slow Path", highlighted: false)
                        telemetryKpi(value: "\(fp.totalEvents)", label: isZh ? "累计事件" : "Total", highlighted: false)
                    }
                }
                .padding(16)
                .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)
            }
            // Card 1: Per-Task Token & Cost Breakdown (Last 7 Days)
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(isZh ? "任务能耗与埋点观测（近 7 天）" : "Task Tokens & Telemetry (7d)")
                            .font(.system(size: 14.5, weight: .semibold))
                            .foregroundStyle(ChromaticPalette.fgPrimary)
                        Text(isZh ? "100% 本地 SQLite 落盘 · 零云端上报，用于后续提示词与交互升级" : "100% local SQLite observability")
                            .font(.system(size: 11.5))
                            .foregroundStyle(ChromaticPalette.fgMuted)
                    }
                    Spacer()
                    Button {
                        ChromaticHaptics.light()
                        store.telemetry.track("telemetry.refresh_click", category: "ui_click", surface: "hub_lab", target: "refresh_btn")
                        Task { await store.refreshTelemetry() }
                    } label: {
                        Text(isZh ? "刷新" : "Refresh")
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(ChromaticPalette.fgSecondary)
                            .padding(.horizontal, 11)
                            .frame(height: 27)
                            .background(Capsule().fill(ChromaticPalette.bgWell))
                    }
                    .buttonStyle(.plain)
                }

                if let summary = store.telemetrySummary {
                    // KPI Strip
                    HStack(spacing: 14) {
                        telemetryKpi(
                            value: formatCompactNumber(summary.totals.totalTokens),
                            label: isZh ? "累计 Tokens" : "Total Tokens",
                            highlighted: true
                        )
                        telemetryKpi(
                            value: "\(Int((summary.totals.cacheHitRate * 100).rounded()))%",
                            label: isZh ? "缓存命中率" : "Cache Hit",
                            highlighted: false
                        )
                        telemetryKpi(
                            value: String(format: "$%.4f", summary.totals.costUsd),
                            label: isZh ? "估算成本" : "Est. Cost",
                            highlighted: false
                        )
                        telemetryKpi(
                            value: "\(summary.totals.uiEvents)",
                            label: isZh ? "交互埋点" : "UI Events",
                            highlighted: false
                        )
                    }
                    .padding(.bottom, 10)
                    .overlay(alignment: .bottom) {
                        Rectangle().fill(ChromaticPalette.hairline).frame(height: 1)
                    }

                    // Per-Task Breakdown
                    if !summary.byTaskKind.isEmpty {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(isZh ? "按任务类型拆解（Token / 缓存 / TTFT）" : "Breakdown by Task Type")
                                .font(.system(size: 11.5, weight: .semibold))
                                .foregroundStyle(ChromaticPalette.fgMuted)

                            ForEach(summary.byTaskKind) { row in
                                HStack(spacing: 10) {
                                    Circle().fill(store.accent.color).frame(width: 5, height: 5)
                                    Text(isZh ? row.displayNameZh : row.taskKind)
                                        .font(.system(size: 12.5, weight: .medium))
                                        .foregroundStyle(ChromaticPalette.fgPrimary)
                                    Text("\(row.traceCount) 次")
                                        .font(.system(size: 11))
                                        .foregroundStyle(ChromaticPalette.fgMuted)
                                    Spacer()
                                    if let ttft = row.avgTtftMs {
                                        Text("TTFT \(ttft)ms")
                                            .font(.system(size: 11, design: .monospaced))
                                            .foregroundStyle(ChromaticPalette.fgMuted)
                                    }
                                    Text("\(formatCompactNumber(row.totalTokens)) tok")
                                        .font(.system(size: 12, weight: .medium, design: .monospaced))
                                        .foregroundStyle(store.accent.color)
                                    Text(String(format: "$%.4f", row.costUsd))
                                        .font(.system(size: 11, design: .monospaced))
                                        .foregroundStyle(ChromaticPalette.fgSecondary)
                                }
                                .padding(.vertical, 6)
                                .overlay(alignment: .bottom) {
                                    Rectangle().fill(ChromaticPalette.hairline).frame(height: 0.75)
                                }
                            }
                        }
                    }

                    // Top UI Button Clicks
                    if !summary.topInteractions.isEmpty {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(isZh ? "高频交互与按钮点击（Top 8）" : "Top UI Interactions")
                                .font(.system(size: 11.5, weight: .semibold))
                                .foregroundStyle(ChromaticPalette.fgMuted)
                                .padding(.top, 4)

                            ForEach(summary.topInteractions.prefix(8)) { item in
                                HStack(spacing: 8) {
                                    Text(item.eventName)
                                        .font(.system(size: 11.5, design: .monospaced))
                                        .foregroundStyle(ChromaticPalette.fgPrimary)
                                    if let tgt = item.target {
                                        Text("· \(tgt)")
                                            .font(.system(size: 11))
                                            .foregroundStyle(ChromaticPalette.fgMuted)
                                            .lineLimit(1)
                                    }
                                    Spacer()
                                    Text(item.platforms.joined(separator: "/"))
                                        .font(.system(size: 10.5, design: .monospaced))
                                        .foregroundStyle(ChromaticPalette.fgMuted)
                                    Text("\(item.count)")
                                        .font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                                        .foregroundStyle(store.accent.color)
                                        .frame(minWidth: 26, alignment: .trailing)
                                }
                                .padding(.vertical, 4)
                            }
                        }
                    }
                } else {
                    Text(isZh ? "暂未采集到埋点数据，发起一次对话或点击交互后刷新即可查看。" : "No telemetry captured yet.")
                        .font(.system(size: 12.5))
                        .foregroundStyle(ChromaticPalette.fgMuted)
                        .padding(.vertical, 8)
                }
            }
            .padding(18)
            .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)

            // Card 2: Recent Ordered Execution Waterfalls (seq 1 -> 2 -> 3)
            if !store.telemetryTraces.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    Text(isZh ? "最近任务执行顺序链路（Ordered Spans）" : "Recent Execution Waterfalls")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(ChromaticPalette.fgMuted)

                    ForEach(store.telemetryTraces.prefix(5)) { tr in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Text(isZh ? tr.taskLabelZh : tr.taskKind)
                                    .font(.system(size: 12.5, weight: .semibold))
                                    .foregroundStyle(ChromaticPalette.fgPrimary)
                                Text(tr.status)
                                    .font(.system(size: 10.5, design: .monospaced))
                                    .foregroundStyle(store.accent.color)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 1.5)
                                    .background(Capsule().fill(store.accent.soft))
                                Spacer()
                                Text("\(formatCompactNumber(tr.totalInputTokens + tr.totalOutputTokens)) tok · \(tr.totalDurationMs)ms")
                                    .font(.system(size: 11, design: .monospaced))
                                    .foregroundStyle(ChromaticPalette.fgMuted)
                            }

                            VStack(alignment: .leading, spacing: 3) {
                                ForEach(tr.spans.filter { $0.spanKind != "turn" }) { sp in
                                    HStack(spacing: 8) {
                                        Text("\(sp.seq)")
                                            .font(.system(size: 10, weight: .semibold, design: .monospaced))
                                            .foregroundStyle(ChromaticPalette.fgMuted)
                                            .frame(width: 14, alignment: .trailing)
                                        Text(sp.name)
                                            .font(.system(size: 11.5, design: .monospaced))
                                            .foregroundStyle(ChromaticPalette.fgSecondary)
                                        Spacer()
                                        if sp.inputTokens + sp.outputTokens > 0 {
                                            Text("\(sp.inputTokens)→\(sp.outputTokens)")
                                                .font(.system(size: 10.5, design: .monospaced))
                                                .foregroundStyle(store.accent.color)
                                        }
                                        Text("\(sp.durationMs)ms")
                                            .font(.system(size: 10.5, design: .monospaced))
                                            .foregroundStyle(ChromaticPalette.fgMuted)
                                            .frame(minWidth: 44, alignment: .trailing)
                                    }
                                }
                            }
                            .padding(9)
                            .background(
                                RoundedRectangle(cornerRadius: 11, style: .continuous)
                                    .fill(ChromaticPalette.bgCanvas)
                            )
                        }
                        .padding(.bottom, 4)
                    }
                }
                .padding(18)
                .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)
            }
        }
    }

    private func telemetryKpi(value: String, label: String, highlighted: Bool) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(value)
                .font(.system(size: 19, weight: .semibold, design: .rounded))
                .foregroundStyle(highlighted ? store.accent.color : ChromaticPalette.fgPrimary)
            Text(label)
                .font(.system(size: 11))
                .foregroundStyle(ChromaticPalette.fgMuted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func formatCompactNumber(_ n: Int) -> String {
        if n >= 1_000_000 { return String(format: "%.1fM", Double(n) / 1_000_000) }
        if n >= 1_000 { return String(format: "%.1fk", Double(n) / 1_000) }
        return "\(n)"
    }

    // MARK: - Tab 3: Profile & Skills (Balanced Top-Aligned Gallery Editorial)

    private var savedIdentityContent: String {
        store.identityDocs.first(where: { $0.docKey == store.selectedIdentityDocKey })?.content ?? ""
    }

    private var isIdentityDirty: Bool {
        editorContent != savedIdentityContent
    }

    private var profileAndSkillsTab: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .top, spacing: 18) {
                identityEditorCard
                    .frame(minWidth: 440, maxWidth: .infinity, alignment: .topLeading)

                VStack(alignment: .leading, spacing: 16) {
                    memoriesCard
                    skillsCard
                }
                .frame(width: 316, alignment: .topLeading)
            }

            VStack(alignment: .leading, spacing: 16) {
                identityEditorCard
                memoriesCard
                skillsCard
            }
        }
    }

    private var identityEditorCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 10) {
                Text(isZh ? "认知档案" : "Identity")
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(ChromaticPalette.fgPrimary)

                Spacer(minLength: 8)

                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 2) {
                        ForEach(["SOUL.md", "STYLE.md", "USER.md", "AGENTS.md"], id: \.self) { key in
                            let active = store.selectedIdentityDocKey == key
                            Button {
                                ChromaticHaptics.soft()
                                store.selectedIdentityDocKey = key
                                store.telemetry.track("identity.doc_switch", category: "ui_click", surface: "hub_profile", target: key)
                            } label: {
                                Text(key.replacingOccurrences(of: ".md", with: ""))
                                    .font(.system(size: 11, weight: active ? .semibold : .medium, design: .monospaced))
                                    .foregroundStyle(active ? ChromaticPalette.fgPrimary : ChromaticPalette.fgSecondary)
                                    .padding(.horizontal, 9)
                                    .frame(height: 24)
                                    .background(
                                        Capsule()
                                            .fill(active ? Color.white : Color.clear)
                                            .shadow(color: active ? Color(hex: 0x141822).opacity(0.07) : .clear, radius: 2, x: 0, y: 1)
                                    )
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(2.5)
                    .background(Capsule().fill(ChromaticPalette.bgWell))
                }
            }

            TextEditor(text: $editorContent)
                .font(.system(size: 12.5, design: .monospaced))
                .lineSpacing(4)
                .foregroundStyle(ChromaticPalette.fgPrimary)
                .scrollContentBackground(.hidden)
                .padding(12)
                .frame(minHeight: 280)
                .background(
                    RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous)
                        .fill(ChromaticPalette.bgCanvas)
                        .overlay(
                            RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous)
                                .strokeBorder(ChromaticPalette.hairline, lineWidth: 1)
                        )
                )

            HStack(spacing: 10) {
                Text(isZh ? "\(store.selectedIdentityDocKey) · 归属「\(store.activeBot.name)」独立档案" : "\(store.selectedIdentityDocKey) · Scoped to \(store.activeBot.name)")
                    .font(.system(size: 11))
                    .foregroundStyle(ChromaticPalette.fgMuted)
                    .lineLimit(1)
                Spacer()
                Button {
                    ChromaticHaptics.light()
                    Task { await store.saveIdentityDoc(docKey: store.selectedIdentityDocKey, content: editorContent) }
                } label: {
                    Text(isZh ? "保存改动" : "Save")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(isIdentityDirty ? ChromaticPalette.fgOnAccent : ChromaticPalette.fgSecondary)
                        .padding(.horizontal, 14)
                        .frame(height: 28)
                        .background(Capsule().fill(isIdentityDirty ? store.accent.color : ChromaticPalette.bgWell))
                }
                .buttonStyle(.plain)
                .disabled(!isIdentityDirty)
            }
        }
        .padding(18)
        .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)
    }

    private var memoriesCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(isZh ? "隔离记忆" : "Isolated Memories")
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(ChromaticPalette.fgPrimary)
                Spacer()
                Text("\(store.memories.count)")
                    .font(.system(size: 11, weight: .medium, design: .monospaced))
                    .foregroundStyle(ChromaticPalette.fgMuted)
                    .padding(.horizontal, 7)
                    .frame(height: 20)
                    .background(Capsule().fill(ChromaticPalette.bgWell))
            }

            if store.memories.isEmpty {
                Text(isZh ? "尚未沉淀记忆事实。" : "No isolated memories yet.")
                    .font(.system(size: 12))
                    .foregroundStyle(ChromaticPalette.fgMuted)
                    .padding(.vertical, 6)
            } else {
                VStack(alignment: .leading, spacing: 0) {
                    let visible = Array(store.memories.prefix(8))
                    ForEach(Array(visible.enumerated()), id: \.element.id) { idx, mem in
                        let isExpanded = expandedMemoryIds.contains(mem.id)
                        Button {
                            withAnimation(.spring(response: 0.24, dampingFraction: 0.86)) {
                                if isExpanded {
                                    expandedMemoryIds.remove(mem.id)
                                } else {
                                    expandedMemoryIds.insert(mem.id)
                                }
                            }
                        } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(mem.content)
                                    .font(.system(size: 12))
                                    .lineSpacing(3)
                                    .foregroundStyle(ChromaticPalette.fgSecondary)
                                    .lineLimit(isExpanded ? nil : 3)
                                    .multilineTextAlignment(.leading)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                            .padding(.vertical, 10)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)

                        if idx < visible.count - 1 {
                            Rectangle().fill(ChromaticPalette.hairline).frame(height: 1)
                        }
                    }
                }
            }
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)
    }

    private var skillsCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(isZh ? "自造技能" : "Custom Skills")
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(ChromaticPalette.fgPrimary)
                Spacer()
                if !store.skills.isEmpty {
                    Text("\(store.skills.count)")
                        .font(.system(size: 11, weight: .medium, design: .monospaced))
                        .foregroundStyle(ChromaticPalette.fgMuted)
                        .padding(.horizontal, 7)
                        .frame(height: 20)
                        .background(Capsule().fill(ChromaticPalette.bgWell))
                }
            }

            if store.skills.isEmpty {
                Text(isZh ? "暂未启用自造技能，可在日常对话中逐步沉淀。" : "No custom skills enabled yet.")
                    .font(.system(size: 12))
                    .foregroundStyle(ChromaticPalette.fgMuted)
                    .padding(.vertical, 4)
            } else {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(store.skills.enumerated()), id: \.element.id) { idx, sk in
                        HStack(spacing: 10) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(sk.title)
                                    .font(.system(size: 12.5, weight: .semibold))
                                    .foregroundStyle(ChromaticPalette.fgPrimary)
                                Text(sk.description)
                                    .font(.system(size: 11.5))
                                    .foregroundStyle(ChromaticPalette.fgMuted)
                                    .lineLimit(2)
                            }
                            Spacer(minLength: 8)
                            monochromeSwitch(isOn: sk.isEnabled) {
                                Task { await store.toggleSkill(sk) }
                            }
                        }
                        .padding(.vertical, 10)

                        if idx < store.skills.count - 1 {
                            Rectangle().fill(ChromaticPalette.hairline).frame(height: 1)
                        }
                    }
                }
            }
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)
    }

    // MARK: - Tab 4: Settings (Calm Single-Column Apple Inset Grouped Sheet)

    private var settingsTab: some View {
        VStack(alignment: .leading, spacing: 20) {
            // Section 1: General, Model & Appearance
            settingsSection(title: isZh ? "常规与外观" : "General & Appearance") {
                settingsRow(
                    title: isZh ? "协作节奏" : "Autonomy",
                    subtitle: autonomySubtitle(for: store.autonomyPreset)
                ) {
                    inlineSegmentedControl(
                        selection: store.autonomyPreset,
                        options: [
                            ("guarded", isZh ? "审慎" : "Guarded"),
                            ("balanced", isZh ? "均衡" : "Balanced"),
                            ("research", isZh ? "探索" : "Explore"),
                        ]
                    ) { next in
                        Task { await setAutonomyPresetDirect(next) }
                    }
                }

                settingsHairline

                settingsRow(
                    title: isZh ? "模型与 API" : "Model & API",
                    subtitle: companionEndpointSummary
                ) {
                    HStack(spacing: 8) {
                        HStack(spacing: 6) {
                            Circle()
                                .fill(store.connectionState.isConnected ? store.accent.color : ChromaticPalette.fgMuted.opacity(0.45))
                                .frame(width: 6, height: 6)
                            Text(store.primaryModelName)
                                .font(.system(size: 12, design: .monospaced))
                                .foregroundStyle(ChromaticPalette.fgPrimary)
                                .lineLimit(1)
                        }

                        Button {
                            ChromaticHaptics.light()
                            isModelConfigPresented = true
                        } label: {
                            Text(isZh ? "配置" : "Configure")
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(ChromaticPalette.fgPrimary)
                                .padding(.horizontal, 11)
                                .frame(height: 26)
                                .background(Capsule().fill(ChromaticPalette.bgWell))
                        }
                        .buttonStyle(.plain)
                    }
                }

                settingsHairline

                settingsRow(
                    title: isZh ? "思考深度" : "Reasoning Effort",
                    subtitle: isZh ? "流式展示可折叠思考过程，不支持时自动降级" : "Streams collapsible thinking when supported"
                ) {
                    inlineSegmentedControl(
                        selection: store.companionReasoningEffort,
                        options: [
                            ("off", isZh ? "关闭" : "Off"),
                            ("low", isZh ? "低" : "Low"),
                            ("medium", isZh ? "中" : "Med"),
                            ("high", isZh ? "高" : "High"),
                        ]
                    ) { effort in
                        Task { await store.setReasoningEffort(effort, forSlot: "companion") }
                    }
                }

                settingsHairline

                settingsRow(
                    title: isZh ? "细线点缀色" : "Signature Accent",
                    subtitle: nil
                ) {
                    HStack(spacing: 7) {
                        ForEach(ChromaticAccent.allCases) { item in
                            let active = store.accent == item
                            Button {
                                ChromaticHaptics.soft()
                                withAnimation(.spring(response: 0.24, dampingFraction: 0.8)) {
                                    store.accent = item
                                }
                                store.telemetry.track(
                                    "settings.accent_change",
                                    category: "ui_click",
                                    surface: "hub_settings",
                                    target: item.rawValue
                                )
                            } label: {
                                Circle()
                                    .fill(item.color)
                                    .frame(width: 19, height: 19)
                                    .padding(2)
                                    .overlay(
                                        Circle().strokeBorder(active ? ChromaticPalette.fgPrimary : .clear, lineWidth: 1.5)
                                    )
                            }
                            .buttonStyle(.plain)
                            .help(item.displayNameZh)
                        }
                    }
                }

                settingsHairline

                settingsRow(
                    title: isZh ? "界面语言" : "Language",
                    subtitle: nil
                ) {
                    inlineSegmentedControl(
                        selection: store.language.rawValue,
                        options: [
                            ("zh", "中文"),
                            ("en", "EN"),
                        ]
                    ) { raw in
                        if let lang = AppLanguage(rawValue: raw) {
                            store.language = lang
                            store.telemetry.track("settings.language_change", category: "ui_click", surface: "hub_settings", target: raw)
                        }
                    }
                }
            }

            // Section 2: Local Service & Authorized Knowledge Directories
            settingsSection(title: isZh ? "连接与只读知识库" : "Server & Knowledge") {
                VStack(alignment: .leading, spacing: 8) {
                    Text(isZh ? "本地服务地址" : "Server Address")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(ChromaticPalette.fgPrimary)

                    HStack(spacing: 8) {
                        TextField("http://127.0.0.1:3789", text: $serverDraft)
                            .textFieldStyle(.plain)
                            .font(.system(size: 12, design: .monospaced))
                            .foregroundStyle(ChromaticPalette.fgPrimary)
                            .padding(.horizontal, 10)
                            .frame(height: 32)
                            .background(
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .fill(ChromaticPalette.bgCanvas)
                                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(ChromaticPalette.hairline, lineWidth: 1))
                            )
                            #if os(iOS)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)
                            #endif

                        Button {
                            ChromaticHaptics.light()
                            store.serverURL = serverDraft
                            Task { await store.bootstrapAndConnect() }
                        } label: {
                            Text(isZh ? "连接" : "Connect")
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(ChromaticPalette.fgPrimary)
                                .padding(.horizontal, 13)
                                .frame(height: 32)
                                .background(Capsule().fill(ChromaticPalette.bgWell))
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.vertical, 12)

                settingsHairline

                VStack(alignment: .leading, spacing: 9) {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(isZh ? "授权只读目录" : "Authorized Read-Only Folders")
                                .font(.system(size: 13, weight: .medium))
                                .foregroundStyle(ChromaticPalette.fgPrimary)
                            Text(isZh ? "仅读取你显式添加的目录，其余路径仍需单次提权" : "Only folders listed here can be read directly")
                                .font(.system(size: 11))
                                .foregroundStyle(ChromaticPalette.fgMuted)
                        }
                        Spacer()
                        #if os(macOS)
                        Button {
                            isFolderPickerPresented = true
                        } label: {
                            Text(isZh ? "+ 选择目录" : "+ Folder")
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(ChromaticPalette.fgSecondary)
                                .padding(.horizontal, 10)
                                .frame(height: 26)
                                .background(Capsule().fill(ChromaticPalette.bgWell))
                        }
                        .buttonStyle(.plain)
                        #endif
                    }

                    HStack(spacing: 8) {
                        TextField(isZh ? "/Users/.../PersonalKnowledge" : "/Users/.../Knowledge", text: $knowledgeDirDraft)
                            .textFieldStyle(.plain)
                            .font(.system(size: 12, design: .monospaced))
                            .foregroundStyle(ChromaticPalette.fgPrimary)
                            .padding(.horizontal, 10)
                            .frame(height: 30)
                            .background(
                                RoundedRectangle(cornerRadius: 9, style: .continuous)
                                    .fill(ChromaticPalette.bgCanvas)
                                    .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(ChromaticPalette.hairline, lineWidth: 1))
                            )
                            #if os(iOS)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            #endif

                        Button {
                            let path = knowledgeDirDraft
                            Task {
                                if await store.addKnowledgeDir(path) {
                                    knowledgeDirDraft = ""
                                }
                            }
                        } label: {
                            Text(isZh ? "添加" : "Add")
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(ChromaticPalette.fgPrimary)
                                .padding(.horizontal, 11)
                                .frame(height: 30)
                                .background(Capsule().fill(ChromaticPalette.bgWell))
                        }
                        .buttonStyle(.plain)
                        .disabled(knowledgeDirDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }

                    if !store.readOnlyKnowledgeDirs.isEmpty {
                        VStack(alignment: .leading, spacing: 6) {
                            ForEach(store.readOnlyKnowledgeDirs, id: \.self) { dir in
                                HStack(spacing: 8) {
                                    Image(systemName: "folder")
                                        .font(.system(size: 11))
                                        .foregroundStyle(ChromaticPalette.fgMuted)
                                    Text(dir)
                                        .font(.system(size: 11.5, design: .monospaced))
                                        .foregroundStyle(ChromaticPalette.fgSecondary)
                                        .lineLimit(1)
                                        .truncationMode(.middle)
                                    Spacer()
                                    Button {
                                        Task { await store.removeKnowledgeDir(dir) }
                                    } label: {
                                        Image(systemName: "xmark")
                                            .font(.system(size: 9.5, weight: .semibold))
                                            .foregroundStyle(ChromaticPalette.fgMuted)
                                            .frame(width: 20, height: 20)
                                    }
                                    .buttonStyle(.plain)
                                }
                                .padding(.horizontal, 10)
                                .padding(.vertical, 6)
                                .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(ChromaticPalette.bgCanvas))
                            }
                        }
                    }
                }
                .padding(.vertical, 12)

                settingsHairline

                settingsRow(
                    title: isZh ? "允许查阅项目空间绑定仓库" : "Read Bound Space Repos",
                    subtitle: isZh ? "主对话可只读检索空间内的文档与源码" : "Read-only lookup inside bound spaces"
                ) {
                    monochromeSwitch(isOn: store.allowReadBoundSpaces) {
                        Task { await store.toggleAllowReadBoundSpaces() }
                    }
                }
            }
            .fileImporter(
                isPresented: $isFolderPickerPresented,
                allowedContentTypes: [.folder],
                allowsMultipleSelection: false
            ) { result in
                if case .success(let urls) = result, let url = urls.first {
                    Task { _ = await store.addKnowledgeDir(url.path) }
                }
            }

            // iOS Capture / Watch Extension Section (EmptyView on macOS)
            captureSection()

            // Section 3: Collapsible Advanced Engine & Sandbox Controls (Collapsed by Default!)
            VStack(alignment: .leading, spacing: 0) {
                Button {
                    ChromaticHaptics.soft()
                    withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) {
                        isAdvancedExpanded.toggle()
                    }
                } label: {
                    HStack(spacing: 10) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(isZh ? "高级引擎与沙箱选项" : "Advanced Engine & Sandbox")
                                .font(.system(size: 13, weight: .medium))
                                .foregroundStyle(ChromaticPalette.fgPrimary)
                            Text(isZh ? "后台唤醒、Worker 模式与深度、工具瘦身、本地埋点" : "Background wake, worker harness, tool slimming & telemetry")
                                .font(.system(size: 11))
                                .foregroundStyle(ChromaticPalette.fgMuted)
                        }
                        Spacer()
                        Image(systemName: isAdvancedExpanded ? "chevron.up" : "chevron.down")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(ChromaticPalette.fgMuted)
                    }
                    .padding(.vertical, 13)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                if isAdvancedExpanded {
                    settingsHairline

                    settingsRow(
                        title: isZh ? "后台定时唤醒与探索" : "Background Exploration",
                        subtitle: isZh ? "关闭后暂停例行巡检与静默探索" : "Pause scheduled background wake"
                    ) {
                        monochromeSwitch(isOn: !store.backgroundPaused) {
                            Task { await store.toggleBackgroundPause() }
                        }
                    }

                    settingsHairline

                    settingsRow(
                        title: isZh ? "Worker 执行模式" : "Worker Harness",
                        subtitle: nil
                    ) {
                        inlineSegmentedControl(
                            selection: store.workerHarnessMode,
                            options: [
                                ("balanced_sandbox", isZh ? "均衡沙箱" : "Balanced"),
                                ("pure_freehand", "FreeHand"),
                                ("legacy_tools", isZh ? "传统" : "Legacy"),
                            ]
                        ) { mode in
                            Task { await store.setWorkerHarnessMode(mode) }
                        }
                    }

                    settingsHairline

                    settingsRow(
                        title: isZh ? "Worker 思考深度" : "Worker Reasoning",
                        subtitle: nil
                    ) {
                        inlineSegmentedControl(
                            selection: store.workerReasoningEffort,
                            options: [
                                ("off", isZh ? "关闭" : "Off"),
                                ("low", isZh ? "低" : "Low"),
                                ("medium", isZh ? "中" : "Med"),
                                ("high", isZh ? "高" : "High"),
                            ]
                        ) { effort in
                            Task { await store.setReasoningEffort(effort, forSlot: "worker") }
                        }
                    }

                    settingsHairline

                    settingsRow(
                        title: isZh ? "主对话工具按需加载" : "Deferred Tool Search",
                        subtitle: isZh ? "保持主对话轻盈，重型工具按需检索解锁" : "Keep companion light via tool_search"
                    ) {
                        monochromeSwitch(isOn: store.companionToolSlimming) {
                            Task { await store.toggleCompanionToolSlimming() }
                        }
                    }

                    settingsHairline

                    settingsRow(
                        title: isZh ? "实时任务地图" : "Live Work Map",
                        subtitle: isZh ? "向主对话同步活跃后台 Worker 进度" : "Inject compact active worker overview"
                    ) {
                        monochromeSwitch(isOn: store.liveWorkMapEnabled) {
                            Task { await store.toggleLiveWorkMap() }
                        }
                    }

                    settingsHairline

                    settingsRow(
                        title: isZh ? "沙箱进度计量条" : "Sandbox Turn Meter",
                        subtitle: isZh ? "让后台 Worker 感知步数与耗时预算" : "Provide per-turn budget meter"
                    ) {
                        monochromeSwitch(isOn: store.sandboxMeterEnabled) {
                            Task { await store.toggleSandboxMeter() }
                        }
                    }

                    settingsHairline

                    settingsRow(
                        title: isZh ? "本地能耗与交互埋点" : "Local Telemetry",
                        subtitle: isZh ? "仅存本机 SQLite，零云端上报" : "Local SQLite analytics only"
                    ) {
                        monochromeSwitch(isOn: store.telemetry.isEnabled) {
                            store.toggleTelemetryEnabled()
                        }
                    }
                }
            }
            .padding(.horizontal, 18)
            .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)
        }
        .sheet(isPresented: $isModelConfigPresented) {
            ModelConfigSheetView(store: store)
        }
    }

    private var companionEndpointSummary: String? {
        guard let comp = store.modelSlots["companion"] else { return nil }
        var parts: [String] = []
        if let raw = comp.baseUrl, let host = URL(string: raw)?.host, !host.isEmpty {
            parts.append(host)
        } else if let proto = comp.protocolName {
            parts.append(proto)
        }
        if comp.secretPresent == true {
            parts.append(isZh ? "Keychain 已存凭证" : "Key stored")
        } else if comp.isMock == true {
            parts.append("Mock")
        }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    // MARK: - Calm Gallery Settings Primitives

    private func settingsSection<Content: View>(title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title)
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundStyle(ChromaticPalette.fgMuted)
                .padding(.leading, 6)

            VStack(alignment: .leading, spacing: 0) {
                content()
            }
            .padding(.horizontal, 18)
            .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)
        }
    }

    private func settingsRow<Control: View>(
        title: String,
        subtitle: String?,
        @ViewBuilder control: () -> Control
    ) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(ChromaticPalette.fgPrimary)
                if let subtitle, !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.system(size: 11))
                        .foregroundStyle(ChromaticPalette.fgMuted)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 10)
            control()
        }
        .padding(.vertical, 12)
    }

    private var settingsHairline: some View {
        Rectangle()
            .fill(ChromaticPalette.hairline)
            .frame(height: 1)
    }

    private func inlineSegmentedControl(
        selection: String,
        options: [(id: String, label: String)],
        onSelect: @escaping (String) -> Void
    ) -> some View {
        HStack(spacing: 2) {
            ForEach(options, id: \.id) { opt in
                let active = selection == opt.id
                Button {
                    guard !active else { return }
                    ChromaticHaptics.soft()
                    onSelect(opt.id)
                } label: {
                    Text(opt.label)
                        .font(.system(size: 11.5, weight: active ? .semibold : .medium))
                        .foregroundStyle(active ? ChromaticPalette.fgPrimary : ChromaticPalette.fgSecondary)
                        .padding(.horizontal, 9)
                        .frame(height: 24)
                        .background(
                            Capsule()
                                .fill(active ? Color.white : Color.clear)
                                .shadow(color: active ? Color(hex: 0x141822).opacity(0.08) : .clear, radius: 2, x: 0, y: 1)
                        )
                }
                .buttonStyle(.plain)
            }
        }
        .padding(2.5)
        .background(Capsule().fill(ChromaticPalette.bgWell))
    }

    private func monochromeSwitch(isOn: Bool, action: @escaping () -> Void) -> some View {
        Button {
            ChromaticHaptics.soft()
            action()
        } label: {
            ZStack(alignment: isOn ? .trailing : .leading) {
                Capsule()
                    .fill(isOn ? store.accent.color : Color(hex: 0xD6DAE2))
                    .frame(width: 36, height: 21)
                Circle()
                    .fill(Color.white)
                    .frame(width: 17, height: 17)
                    .shadow(color: Color(hex: 0x141822).opacity(0.14), radius: 2, x: 0, y: 1)
                    .padding(2)
            }
            .animation(.spring(response: 0.22, dampingFraction: 0.78), value: isOn)
        }
        .buttonStyle(.plain)
    }

    private func autonomySubtitle(for preset: String) -> String {
        switch preset {
        case "guarded": return isZh ? "敏感修改与外部动作均先暂停询问" : "Pause before external actions"
        case "research": return isZh ? "允许自主沙箱验证，合并出境前确认" : "Autonomous sandboxed trials"
        default: return isZh ? "低风险查证自动做，重要变更仍需拍板" : "Quiet checks auto; edits ask first"
        }
    }

    private func setAutonomyPresetDirect(_ preset: String) async {
        await store.setAutonomyPreset(preset)
    }

    private func calmEmpty(title: String, desc: String) -> some View {
        VStack(spacing: 6) {
            Text(title)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(ChromaticPalette.fgPrimary)
            Text(desc)
                .font(.system(size: 12.5))
                .foregroundStyle(ChromaticPalette.fgMuted)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 44)
    }

    private func syncEditorContent() {
        if let doc = store.identityDocs.first(where: { $0.docKey == store.selectedIdentityDocKey }) {
            editorContent = doc.content
        }
    }
}

// MARK: - Model Slot, Base URL & Keychain API Key Sheet

private struct ModelConfigSheetView: View {
    @ObservedObject var store: CompanionStore
    @Environment(\.dismiss) private var dismiss

    @State private var selectedSlot: String = "companion"
    @State private var inheritCompanion: Bool = false
    @State private var protocolName: String = "openai_responses"
    @State private var vendor: String = "openai"
    @State private var modelName: String = ""
    @State private var baseUrl: String = ""
    @State private var secretName: String = "OPENAI_API_KEY"
    @State private var apiKeyDraft: String = ""
    @State private var revealKey: Bool = false
    @State private var isSaving: Bool = false

    private var isZh: Bool { store.language == .zh }

    private var currentSlotInfo: ModelSlotInfoDTO? {
        store.modelSlots[selectedSlot]
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            // Header
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(isZh ? "模型与 API 凭证" : "Model & API Credentials")
                        .font(.system(size: 15.5, weight: .semibold))
                        .foregroundStyle(ChromaticPalette.fgPrimary)
                    Text(isZh ? "API Key 加密写入本机钥匙串（Keychain），永不落盘明文" : "API keys are stored securely in macOS Keychain")
                        .font(.system(size: 11.5))
                        .foregroundStyle(ChromaticPalette.fgMuted)
                }
                Spacer()
                Button {
                    dismiss()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(ChromaticPalette.fgMuted)
                        .frame(width: 28, height: 28)
                        .background(Circle().fill(ChromaticPalette.bgWell))
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 22)
            .padding(.top, 20)
            .padding(.bottom, 14)

            // Slot switcher
            HStack(spacing: 2) {
                ForEach([
                    ("companion", isZh ? "主对话" : "Companion"),
                    ("worker", isZh ? "后台 Worker" : "Worker"),
                    ("utility", isZh ? "辅助 Utility" : "Utility"),
                ], id: \.0) { id, label in
                    let active = selectedSlot == id
                    Button {
                        ChromaticHaptics.soft()
                        selectedSlot = id
                        loadSlot(id)
                    } label: {
                        Text(label)
                            .font(.system(size: 12, weight: active ? .semibold : .medium))
                            .foregroundStyle(active ? ChromaticPalette.fgPrimary : ChromaticPalette.fgSecondary)
                            .frame(maxWidth: .infinity)
                            .frame(height: 28)
                            .background(
                                Capsule()
                                    .fill(active ? Color.white : Color.clear)
                                    .shadow(color: active ? Color(hex: 0x141822).opacity(0.08) : .clear, radius: 2, x: 0, y: 1)
                            )
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(3)
            .background(Capsule().fill(ChromaticPalette.bgWell))
            .padding(.horizontal, 22)
            .padding(.bottom, 14)

            Rectangle().fill(ChromaticPalette.hairline).frame(height: 1)

            ScrollView(.vertical) {
                VStack(alignment: .leading, spacing: 14) {
                    if selectedSlot != "companion" {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(isZh ? "跟随主对话模型配置" : "Inherit Companion Model")
                                    .font(.system(size: 13, weight: .medium))
                                    .foregroundStyle(ChromaticPalette.fgPrimary)
                                Text(isZh ? "关闭后可为此槽位单独配置中转站、模型与 Key" : "Disable to set an independent endpoint for this slot")
                                    .font(.system(size: 11))
                                    .foregroundStyle(ChromaticPalette.fgMuted)
                            }
                            Spacer()
                            Button {
                                ChromaticHaptics.soft()
                                inheritCompanion.toggle()
                            } label: {
                                ZStack(alignment: inheritCompanion ? .trailing : .leading) {
                                    Capsule()
                                        .fill(inheritCompanion ? store.accent.color : Color(hex: 0xD6DAE2))
                                        .frame(width: 36, height: 21)
                                    Circle()
                                        .fill(Color.white)
                                        .frame(width: 17, height: 17)
                                        .shadow(color: Color(hex: 0x141822).opacity(0.14), radius: 2, x: 0, y: 1)
                                        .padding(2)
                                }
                                .animation(.spring(response: 0.22, dampingFraction: 0.78), value: inheritCompanion)
                            }
                            .buttonStyle(.plain)
                        }
                        .padding(.vertical, 2)
                    }

                    if !inheritCompanion || selectedSlot == "companion" {
                        // Protocol selector
                        VStack(alignment: .leading, spacing: 6) {
                            fieldLabel(isZh ? "接口协议" : "Protocol")
                            HStack(spacing: 2) {
                                ForEach([
                                    ("openai_responses", "Responses"),
                                    ("chat_completions", "Chat Completions"),
                                    ("anthropic", "Anthropic"),
                                ], id: \.0) { id, label in
                                    let active = protocolName == id
                                    Button {
                                        ChromaticHaptics.soft()
                                        protocolName = id
                                        if id == "anthropic" && secretName == "OPENAI_API_KEY" {
                                            secretName = "ANTHROPIC_API_KEY"
                                        }
                                    } label: {
                                        Text(label)
                                            .font(.system(size: 11.5, weight: active ? .semibold : .medium))
                                            .foregroundStyle(active ? ChromaticPalette.fgPrimary : ChromaticPalette.fgSecondary)
                                            .frame(maxWidth: .infinity)
                                            .frame(height: 26)
                                            .background(
                                                Capsule()
                                                    .fill(active ? Color.white : Color.clear)
                                                    .shadow(color: active ? Color(hex: 0x141822).opacity(0.08) : .clear, radius: 2, x: 0, y: 1)
                                            )
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                            .padding(2.5)
                            .background(Capsule().fill(ChromaticPalette.bgWell))
                        }

                        if protocolName == "chat_completions" {
                            VStack(alignment: .leading, spacing: 6) {
                                fieldLabel(isZh ? "供应商适配" : "Vendor Profile")
                                HStack(spacing: 2) {
                                    ForEach([
                                        ("openai", "OpenAI"),
                                        ("deepseek", "DeepSeek"),
                                        ("gemini", "Gemini"),
                                        ("openrouter", "OpenRouter"),
                                        ("custom_relay", isZh ? "中转" : "Relay"),
                                    ], id: \.0) { id, label in
                                        let active = vendor == id
                                        Button {
                                            ChromaticHaptics.soft()
                                            vendor = id
                                        } label: {
                                            Text(label)
                                                .font(.system(size: 11, weight: active ? .semibold : .medium))
                                                .foregroundStyle(active ? ChromaticPalette.fgPrimary : ChromaticPalette.fgSecondary)
                                                .frame(maxWidth: .infinity)
                                                .frame(height: 25)
                                                .background(
                                                    Capsule()
                                                        .fill(active ? Color.white : Color.clear)
                                                        .shadow(color: active ? Color(hex: 0x141822).opacity(0.08) : .clear, radius: 2, x: 0, y: 1)
                                                )
                                        }
                                        .buttonStyle(.plain)
                                    }
                                }
                                .padding(2.5)
                                .background(Capsule().fill(ChromaticPalette.bgWell))
                            }
                        }

                        // Base URL
                        VStack(alignment: .leading, spacing: 6) {
                            fieldLabel("Base URL")
                            TextField("https://api.openai.com/v1", text: $baseUrl)
                                .textFieldStyle(.plain)
                                .font(.system(size: 12.5, design: .monospaced))
                                .foregroundStyle(ChromaticPalette.fgPrimary)
                                .padding(.horizontal, 11)
                                .frame(height: 36)
                                .background(inputWell)
                                #if os(iOS)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .keyboardType(.URL)
                                #endif
                        }

                        // Model Name
                        VStack(alignment: .leading, spacing: 6) {
                            fieldLabel(isZh ? "模型名称 (Model)" : "Model Name")
                            TextField("gpt-5 / claude-sonnet-4-6 / deepseek-reasoner", text: $modelName)
                                .textFieldStyle(.plain)
                                .font(.system(size: 12.5, design: .monospaced))
                                .foregroundStyle(ChromaticPalette.fgPrimary)
                                .padding(.horizontal, 11)
                                .frame(height: 36)
                                .background(inputWell)
                                #if os(iOS)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                #endif
                        }

                        // Secret Slot & API Key
                        VStack(alignment: .leading, spacing: 8) {
                            HStack {
                                fieldLabel(isZh ? "钥匙串凭证槽位" : "Keychain Secret Slot")
                                Spacer()
                                if currentSlotInfo?.secretName == secretName && currentSlotInfo?.secretPresent == true {
                                    HStack(spacing: 6) {
                                        Circle().fill(store.accent.color).frame(width: 5.5, height: 5.5)
                                        Text(isZh ? "已存凭证" : "Saved")
                                            .font(.system(size: 11, weight: .medium))
                                            .foregroundStyle(ChromaticPalette.fgSecondary)
                                        Button {
                                            Task { await store.clearModelSecret(key: secretName) }
                                        } label: {
                                            Text(isZh ? "清除" : "Clear")
                                                .font(.system(size: 11))
                                                .foregroundStyle(ChromaticPalette.fgMuted)
                                        }
                                        .buttonStyle(.plain)
                                    }
                                }
                            }

                            HStack(spacing: 2) {
                                ForEach([
                                    ("OPENAI_API_KEY", "OpenAI"),
                                    ("ANTHROPIC_API_KEY", "Anthropic"),
                                    ("GEMINI_API_KEY", "Gemini"),
                                    ("CUSTOM_RELAY_API_KEY", isZh ? "中转站" : "Relay"),
                                ], id: \.0) { id, label in
                                    let active = secretName == id
                                    Button {
                                        ChromaticHaptics.soft()
                                        secretName = id
                                    } label: {
                                        Text(label)
                                            .font(.system(size: 11, weight: active ? .semibold : .medium))
                                            .foregroundStyle(active ? ChromaticPalette.fgPrimary : ChromaticPalette.fgSecondary)
                                            .frame(maxWidth: .infinity)
                                            .frame(height: 25)
                                            .background(
                                                Capsule()
                                                    .fill(active ? Color.white : Color.clear)
                                                    .shadow(color: active ? Color(hex: 0x141822).opacity(0.08) : .clear, radius: 2, x: 0, y: 1)
                                            )
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                            .padding(2.5)
                            .background(Capsule().fill(ChromaticPalette.bgWell))

                            HStack(spacing: 6) {
                                Group {
                                    if revealKey {
                                        TextField(
                                            isZh ? "输入新的 API Key（留空则沿用现有凭证）" : "Enter new API key (leave empty to keep existing)",
                                            text: $apiKeyDraft
                                        )
                                    } else {
                                        SecureField(
                                            isZh ? "输入新的 API Key（留空则沿用现有凭证）" : "Enter new API key (leave empty to keep existing)",
                                            text: $apiKeyDraft
                                        )
                                    }
                                }
                                .textFieldStyle(.plain)
                                .font(.system(size: 12.5, design: .monospaced))
                                .foregroundStyle(ChromaticPalette.fgPrimary)
                                #if os(iOS)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                #endif

                                Button {
                                    revealKey.toggle()
                                } label: {
                                    Image(systemName: revealKey ? "eye.slash" : "eye")
                                        .font(.system(size: 12))
                                        .foregroundStyle(ChromaticPalette.fgMuted)
                                        .frame(width: 26, height: 26)
                                }
                                .buttonStyle(.plain)
                            }
                            .padding(.horizontal, 11)
                            .frame(height: 36)
                            .background(inputWell)
                        }
                    }
                }
                .padding(.horizontal, 22)
                .padding(.vertical, 18)
            }

            Rectangle().fill(ChromaticPalette.hairline).frame(height: 1)

            // Footer buttons
            HStack {
                Spacer()
                Button {
                    dismiss()
                } label: {
                    Text(isZh ? "取消" : "Cancel")
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(ChromaticPalette.fgSecondary)
                        .padding(.horizontal, 14)
                        .frame(height: 32)
                        .background(Capsule().fill(ChromaticPalette.bgWell))
                }
                .buttonStyle(.plain)

                Button {
                    Task {
                        isSaving = true
                        let ok = await store.saveModelSlotConfig(
                            slot: selectedSlot,
                            protocolName: protocolName,
                            vendor: protocolName == "chat_completions" ? vendor : (vendor.isEmpty ? nil : vendor),
                            model: modelName,
                            baseUrl: baseUrl,
                            secretName: secretName,
                            apiKey: apiKeyDraft,
                            inheritCompanion: inheritCompanion
                        )
                        isSaving = false
                        if ok {
                            apiKeyDraft = ""
                            dismiss()
                        }
                    }
                } label: {
                    HStack(spacing: 6) {
                        if isSaving {
                            ProgressView().controlSize(.mini).tint(ChromaticPalette.fgOnAccent)
                        }
                        Text(isZh ? "保存并生效" : "Save & Apply")
                            .font(.system(size: 12.5, weight: .medium))
                            .foregroundStyle(ChromaticPalette.fgOnAccent)
                    }
                    .padding(.horizontal, 16)
                    .frame(height: 32)
                    .background(Capsule().fill(store.accent.color.opacity(canSave ? 1.0 : 0.45)))
                }
                .buttonStyle(.plain)
                .disabled(!canSave || isSaving)
            }
            .padding(.horizontal, 22)
            .padding(.vertical, 14)
        }
        .background(Color.white)
        #if os(macOS)
        .frame(width: 490, height: 540)
        #endif
        .onAppear {
            loadSlot(selectedSlot)
        }
    }

    private var canSave: Bool {
        if selectedSlot != "companion" && inheritCompanion { return true }
        return !modelName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private func fieldLabel(_ text: String) -> some View {
        Text(text)
            .font(.system(size: 11.5, weight: .semibold))
            .foregroundStyle(ChromaticPalette.fgSecondary)
    }

    private var inputWell: some View {
        RoundedRectangle(cornerRadius: 10, style: .continuous)
            .fill(ChromaticPalette.bgCanvas)
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(ChromaticPalette.hairline, lineWidth: 1)
            )
    }

    private func loadSlot(_ slot: String) {
        apiKeyDraft = ""
        revealKey = false
        let info = store.modelSlots[slot]
        inheritCompanion = (slot != "companion") && (info?.inherited ?? true)
        protocolName = info?.protocolName ?? (store.modelSlots["companion"]?.protocolName ?? "openai_responses")
        if protocolName == "mock" { protocolName = "openai_responses" }
        vendor = info?.vendor ?? "openai"
        modelName = info?.model ?? ""
        baseUrl = info?.baseUrl ?? ""
        secretName = info?.secretName ?? (
            protocolName == "anthropic" ? "ANTHROPIC_API_KEY" :
            vendor == "gemini" ? "GEMINI_API_KEY" :
            vendor == "openai" ? "OPENAI_API_KEY" : "CUSTOM_RELAY_API_KEY"
        )
    }
}

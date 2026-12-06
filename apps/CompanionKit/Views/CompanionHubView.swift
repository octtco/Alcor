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
                    case .evolution:
                        evolutionAndApprovalsTab
                    case .profile:
                        profileAndSkillsTab
                    case .settings:
                        settingsTab
                    }
                }
                .padding(.horizontal, 22)
                .padding(.vertical, 20)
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
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 320), spacing: 14)], spacing: 14) {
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
                    Task { await store.createSideChat(topic: sp.title, anchorMessageId: nil) }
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
                VStack(alignment: .leading, spacing: 2) {
                    let lines = delivery.diffText.components(separatedBy: .newlines)
                    ForEach(Array(lines.prefix(28).enumerated()), id: \.offset) { _, line in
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

    // MARK: - Tab 3: Profile & Skills

    private var profileAndSkillsTab: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 340), spacing: 16)], alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text(isZh ? "认知档案 (.md)" : "Identity Archive")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(ChromaticPalette.fgMuted)
                    Spacer()
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 4) {
                            ForEach(["SOUL.md", "STYLE.md", "USER.md", "AGENTS.md"], id: \.self) { key in
                                let active = store.selectedIdentityDocKey == key
                                Button {
                                    store.selectedIdentityDocKey = key
                                    store.telemetry.track("identity.doc_switch", category: "ui_click", surface: "hub_profile", target: key)
                                } label: {
                                    Text(key)
                                        .font(.system(size: 10.5, weight: active ? .semibold : .medium, design: .monospaced))
                                        .foregroundStyle(active ? store.accent.color : ChromaticPalette.fgSecondary)
                                        .padding(.horizontal, 8)
                                        .frame(height: 22)
                                        .background(Capsule().fill(active ? store.accent.soft : ChromaticPalette.bgCanvas))
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }

                TextEditor(text: $editorContent)
                    .font(.system(size: 12, design: .monospaced))
                    .foregroundStyle(ChromaticPalette.fgPrimary)
                    .scrollContentBackground(.hidden)
                    .padding(10)
                    .frame(minHeight: 140)
                    .background(
                        RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous)
                            .fill(ChromaticPalette.bgCanvas)
                            .overlay(
                                RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous)
                                    .strokeBorder(ChromaticPalette.hairline, lineWidth: 1)
                            )
                    )

                HStack {
                    Spacer()
                    Button {
                        Task { await store.saveIdentityDoc(docKey: store.selectedIdentityDocKey, content: editorContent) }
                    } label: {
                        Text(isZh ? "保存至档案" : "Save Document")
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(ChromaticPalette.fgOnAccent)
                            .padding(.horizontal, 13)
                            .frame(height: 28)
                            .background(Capsule().fill(store.accent.color))
                    }
                    .buttonStyle(.plain)
                }

                Text("\(isZh ? "已沉淀的隔离记忆事实" : "Isolated Memories") (\(store.memories.count))")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(ChromaticPalette.fgMuted)
                    .padding(.top, 4)

                if store.memories.isEmpty {
                    Text(isZh ? "尚未沉淀记忆事实。" : "No isolated memories yet.")
                        .font(.system(size: 12))
                        .foregroundStyle(ChromaticPalette.fgMuted)
                } else {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(store.memories.prefix(8)) { mem in
                            Text(mem.content)
                                .font(.system(size: 12))
                                .foregroundStyle(ChromaticPalette.fgPrimary)
                                .padding(.horizontal, 11)
                                .padding(.vertical, 8)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(
                                    RoundedRectangle(cornerRadius: 11, style: .continuous)
                                        .fill(ChromaticPalette.bgCanvas)
                                )
                        }
                    }
                }
            }
            .padding(18)
            .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)

            VStack(alignment: .leading, spacing: 12) {
                Text(isZh ? "自造技能" : "Custom Skills")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(ChromaticPalette.fgMuted)

                if store.skills.isEmpty {
                    Text(isZh ? "暂未启用自造技能，可在日常对话中逐步沉淀。" : "No custom skills enabled yet.")
                        .font(.system(size: 12.5))
                        .foregroundStyle(ChromaticPalette.fgMuted)
                        .padding(.vertical, 10)
                } else {
                    ForEach(store.skills) { sk in
                        HStack(spacing: 10) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(sk.title)
                                    .font(.system(size: 13, weight: .semibold))
                                    .foregroundStyle(ChromaticPalette.fgPrimary)
                                Text(sk.description)
                                    .font(.system(size: 11.5))
                                    .foregroundStyle(ChromaticPalette.fgMuted)
                                    .lineLimit(2)
                            }
                            Spacer()
                            Button {
                                Task { await store.toggleSkill(sk) }
                            } label: {
                                Text(sk.isEnabled ? (isZh ? "运行中" : "Active") : (isZh ? "已暂停" : "Paused"))
                                    .font(.system(size: 11.5, weight: .medium))
                                    .foregroundStyle(sk.isEnabled ? ChromaticPalette.fgOnAccent : ChromaticPalette.fgSecondary)
                                    .padding(.horizontal, 11)
                                    .frame(height: 27)
                                    .background(Capsule().fill(sk.isEnabled ? store.accent.color : ChromaticPalette.bgWell))
                            }
                            .buttonStyle(.plain)
                        }
                        .padding(12)
                        .background(
                            RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous)
                                .fill(ChromaticPalette.bgCanvas)
                        )
                    }
                }
            }
            .padding(18)
            .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)
        }
    }

    // MARK: - Tab 4: Settings (Autonomy, Model, Server Connection, Appearance, iOS Capture)

    private var settingsTab: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 340), spacing: 16)], alignment: .leading, spacing: 16) {
            // Left Box: Autonomy, Model & Backend Server
            VStack(alignment: .leading, spacing: 12) {
                Text(isZh ? "协作节奏与自治边界" : "Collaboration Pace & Autonomy")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(ChromaticPalette.fgMuted)

                autonomyFamilyPill

                Text(isZh ? "对话模型槽位" : "Primary Model Slot")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(ChromaticPalette.fgMuted)
                    .padding(.top, 4)

                HStack {
                    Text(store.primaryModelName)
                        .font(.system(size: 12.5, design: .monospaced))
                        .foregroundStyle(ChromaticPalette.fgPrimary)
                    Spacer()
                    Text(store.connectionState.isConnected ? (isZh ? "已连接" : "Online") : (isZh ? "离线" : "Offline"))
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(store.connectionState.isConnected ? store.accent.color : ChromaticPalette.fgMuted)
                        .padding(.horizontal, 9)
                        .frame(height: 24)
                        .background(Capsule().fill(store.connectionState.isConnected ? store.accent.soft : ChromaticPalette.bgWell))
                }
                .padding(12)
                .background(RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous).fill(ChromaticPalette.bgCanvas))

                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(isZh ? "主对话思考深度" : "Companion Reasoning")
                                .font(.system(size: 12.5, weight: .semibold))
                                .foregroundStyle(ChromaticPalette.fgPrimary)
                            Text(isZh ? "开启后流式展示可折叠思考过程（不支持时自动降级）" : "Streams collapsible reasoning summary when supported")
                                .font(.system(size: 11))
                                .foregroundStyle(ChromaticPalette.fgMuted)
                        }
                    }
                    HStack(spacing: 6) {
                        reasoningEffortChip("off", label: isZh ? "关闭" : "Off", slot: "companion", current: store.companionReasoningEffort)
                        reasoningEffortChip("low", label: isZh ? "低" : "Low", slot: "companion", current: store.companionReasoningEffort)
                        reasoningEffortChip("medium", label: isZh ? "中" : "Med", slot: "companion", current: store.companionReasoningEffort)
                        reasoningEffortChip("high", label: isZh ? "高" : "High", slot: "companion", current: store.companionReasoningEffort)
                    }
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous).fill(ChromaticPalette.bgCanvas))

                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(isZh ? "后台定时唤醒与探索" : "Background Wake")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(ChromaticPalette.fgPrimary)
                        Text(isZh ? "暂停后将停止例行探索与延时提醒" : "Pause scheduled exploration")
                            .font(.system(size: 11.5))
                            .foregroundStyle(ChromaticPalette.fgMuted)
                    }
                    Spacer()
                    Button {
                        Task { await store.toggleBackgroundPause() }
                    } label: {
                        Text(store.backgroundPaused ? (isZh ? "已暂停" : "Paused") : (isZh ? "运行中" : "Active"))
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(store.backgroundPaused ? ChromaticPalette.fgSecondary : ChromaticPalette.fgOnAccent)
                            .padding(.horizontal, 11)
                            .frame(height: 27)
                            .background(Capsule().fill(store.backgroundPaused ? ChromaticPalette.bgWell : store.accent.color))
                    }
                    .buttonStyle(.plain)
                }
                .padding(12)
                .background(RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous).fill(ChromaticPalette.bgCanvas))

                Text(isZh ? "本地服务地址（Mac / Tailscale）" : "Backend Server URL")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(ChromaticPalette.fgMuted)
                    .padding(.top, 4)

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
                        store.serverURL = serverDraft
                        Task { await store.bootstrapAndConnect() }
                    } label: {
                        Text(isZh ? "连接" : "Connect")
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(ChromaticPalette.fgOnAccent)
                            .padding(.horizontal, 12)
                            .frame(height: 32)
                            .background(Capsule().fill(store.accent.color))
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(18)
            .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)

            // Right Box: Appearance, Language & iOS Capture Extension
            VStack(alignment: .leading, spacing: 12) {
                Text(isZh ? "外观与语言" : "Appearance & Language")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(ChromaticPalette.fgMuted)

                HStack {
                    Text(isZh ? "细线点缀色" : "Signature Accent")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(ChromaticPalette.fgPrimary)
                    Spacer()
                    HStack(spacing: 8) {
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
                                    .frame(width: 21, height: 21)
                                    .padding(2)
                                    .overlay(
                                        Circle().strokeBorder(active ? ChromaticPalette.fgPrimary : .clear, lineWidth: 1.7)
                                    )
                            }
                            .buttonStyle(.plain)
                            .help(item.displayNameZh)
                        }
                    }
                }
                .padding(12)
                .background(RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous).fill(ChromaticPalette.bgCanvas))

                HStack {
                    Text(isZh ? "界面语言" : "Language")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(ChromaticPalette.fgPrimary)
                    Spacer()
                    HStack(spacing: 6) {
                        langButton(.zh, label: "中文")
                        langButton(.en, label: "English")
                    }
                }
                .padding(12)
                .background(RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous).fill(ChromaticPalette.bgCanvas))

                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(isZh ? "本地交互与能耗埋点" : "Local Telemetry")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(ChromaticPalette.fgPrimary)
                        Text(isZh ? "仅存本机 SQLite，用于分析任务 Token 与交互升级" : "Local-only SQLite analytics")
                            .font(.system(size: 11.5))
                            .foregroundStyle(ChromaticPalette.fgMuted)
                    }
                    Spacer()
                    Button {
                        store.toggleTelemetryEnabled()
                    } label: {
                        Text(store.telemetry.isEnabled ? (isZh ? "记录中" : "On") : (isZh ? "已关闭" : "Off"))
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(store.telemetry.isEnabled ? ChromaticPalette.fgOnAccent : ChromaticPalette.fgSecondary)
                            .padding(.horizontal, 11)
                            .frame(height: 27)
                            .background(Capsule().fill(store.telemetry.isEnabled ? store.accent.color : ChromaticPalette.bgWell))
                    }
                    .buttonStyle(.plain)
                }
                .padding(12)
                .background(RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous).fill(ChromaticPalette.bgCanvas))

                captureSection()
            }
            .padding(18)
            .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)

            // Full-Width Box 3: Explicitly Authorized Read-Only Knowledge Directories
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(isZh ? "显式授权的只读知识库目录" : "Authorized Read-Only Knowledge Directories")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(ChromaticPalette.fgPrimary)
                        Text(isZh ? "仅允许读取你手动加入的目录（如 Obsidian 剪藏库），其余宿主机路径仍需单次提权卡片批准。" : "Agent may only read directories you explicitly add here.")
                            .font(.system(size: 11.5))
                            .foregroundStyle(ChromaticPalette.fgMuted)
                    }
                    Spacer()
                    #if os(macOS)
                    Button {
                        isFolderPickerPresented = true
                    } label: {
                        Text(isZh ? "选择文件夹" : "Choose Folder")
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(ChromaticPalette.fgSecondary)
                            .padding(.horizontal, 11)
                            .frame(height: 27)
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
                        .frame(height: 32)
                        .background(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .fill(ChromaticPalette.bgCanvas)
                                .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(ChromaticPalette.hairline, lineWidth: 1))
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
                            .foregroundStyle(ChromaticPalette.fgOnAccent)
                            .padding(.horizontal, 12)
                            .frame(height: 32)
                            .background(Capsule().fill(store.accent.color))
                    }
                    .buttonStyle(.plain)
                    .disabled(knowledgeDirDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }

                if store.readOnlyKnowledgeDirs.isEmpty {
                    Text(isZh ? "暂未授权常驻只读目录；对话中粘贴本地文件路径时仍可一键「读取并附带」或单次提权。" : "No persistent read-only folders authorized yet.")
                        .font(.system(size: 11.5))
                        .foregroundStyle(ChromaticPalette.fgMuted)
                } else {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(store.readOnlyKnowledgeDirs, id: \.self) { dir in
                            HStack(spacing: 8) {
                                Image(systemName: "folder")
                                    .font(.system(size: 11.5))
                                    .foregroundStyle(store.accent.color)
                                Text(dir)
                                    .font(.system(size: 11.5, design: .monospaced))
                                    .foregroundStyle(ChromaticPalette.fgPrimary)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                                Spacer()
                                Button {
                                    Task { await store.removeKnowledgeDir(dir) }
                                } label: {
                                    Image(systemName: "xmark")
                                        .font(.system(size: 10, weight: .semibold))
                                        .foregroundStyle(ChromaticPalette.fgMuted)
                                        .frame(width: 22, height: 22)
                                        .background(Circle().fill(ChromaticPalette.bgWell))
                                }
                                .buttonStyle(.plain)
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 7)
                            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(ChromaticPalette.bgCanvas))
                        }
                    }
                }

                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(isZh ? "允许只读项目空间绑定仓库" : "Read Bound Space Repos")
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(ChromaticPalette.fgPrimary)
                        Text(isZh ? "主对话可通过 knowledge_read 查阅已绑定空间的源码与文档" : "Allow read-only lookup inside bound Space repos")
                            .font(.system(size: 11))
                            .foregroundStyle(ChromaticPalette.fgMuted)
                    }
                    Spacer()
                    settingsTogglePill(isOn: store.allowReadBoundSpaces) {
                        Task { await store.toggleAllowReadBoundSpaces() }
                    }
                }
                .padding(11)
                .background(RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous).fill(ChromaticPalette.bgCanvas))
            }
            .padding(18)
            .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)
            .fileImporter(
                isPresented: $isFolderPickerPresented,
                allowedContentTypes: [.folder],
                allowsMultipleSelection: false
            ) { result in
                if case .success(let urls) = result, let url = urls.first {
                    Task { _ = await store.addKnowledgeDir(url.path) }
                }
            }

            // Box 4: Execution Engine & Companion Slimming Controls
            VStack(alignment: .leading, spacing: 12) {
                Text(isZh ? "沙箱执行与主对话轻量化" : "Sandbox & Companion Engine")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(ChromaticPalette.fgMuted)

                VStack(alignment: .leading, spacing: 7) {
                    Text(isZh ? "Worker 执行模式" : "Worker Harness Mode")
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(ChromaticPalette.fgPrimary)
                    HStack(spacing: 6) {
                        harnessModeChip("balanced_sandbox", label: isZh ? "均衡沙箱" : "Balanced")
                        harnessModeChip("pure_freehand", label: isZh ? "纯 FreeHand" : "FreeHand")
                        harnessModeChip("legacy_tools", label: isZh ? "传统工具" : "Legacy")
                    }
                }
                .padding(11)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous).fill(ChromaticPalette.bgCanvas))

                VStack(alignment: .leading, spacing: 7) {
                    Text(isZh ? "后台 Worker 思考深度" : "Worker Reasoning Effort")
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(ChromaticPalette.fgPrimary)
                    HStack(spacing: 6) {
                        reasoningEffortChip("off", label: isZh ? "关闭" : "Off", slot: "worker", current: store.workerReasoningEffort)
                        reasoningEffortChip("low", label: isZh ? "低" : "Low", slot: "worker", current: store.workerReasoningEffort)
                        reasoningEffortChip("medium", label: isZh ? "中" : "Med", slot: "worker", current: store.workerReasoningEffort)
                        reasoningEffortChip("high", label: isZh ? "高" : "High", slot: "worker", current: store.workerReasoningEffort)
                    }
                }
                .padding(11)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous).fill(ChromaticPalette.bgCanvas))

                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(isZh ? "主对话工具按需加载 (tool_search)" : "Companion Tool Slimming")
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(ChromaticPalette.fgPrimary)
                        Text(isZh ? "保持主对话轻盈，重型工具按需检索解锁" : "Keep companion light with deferred tool search")
                            .font(.system(size: 11))
                            .foregroundStyle(ChromaticPalette.fgMuted)
                    }
                    Spacer()
                    settingsTogglePill(isOn: store.companionToolSlimming) {
                        Task { await store.toggleCompanionToolSlimming() }
                    }
                }
                .padding(11)
                .background(RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous).fill(ChromaticPalette.bgCanvas))

                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(isZh ? "实时任务地图 (LIVE WORK MAP)" : "Live Work Map")
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(ChromaticPalette.fgPrimary)
                        Text(isZh ? "向主对话同步最多 5 行活跃后台 Worker 进度" : "Inject compact 5-line worker overview")
                            .font(.system(size: 11))
                            .foregroundStyle(ChromaticPalette.fgMuted)
                    }
                    Spacer()
                    settingsTogglePill(isOn: store.liveWorkMapEnabled) {
                        Task { await store.toggleLiveWorkMap() }
                    }
                }
                .padding(11)
                .background(RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous).fill(ChromaticPalette.bgCanvas))

                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(isZh ? "沙箱进度计量条 ([meter])" : "Sandbox Turn Meter")
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(ChromaticPalette.fgPrimary)
                        Text(isZh ? "让后台 Worker 感知步数与命令耗时预算" : "Provide per-turn budget meter to workers")
                            .font(.system(size: 11))
                            .foregroundStyle(ChromaticPalette.fgMuted)
                    }
                    Spacer()
                    settingsTogglePill(isOn: store.sandboxMeterEnabled) {
                        Task { await store.toggleSandboxMeter() }
                    }
                }
                .padding(11)
                .background(RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous).fill(ChromaticPalette.bgCanvas))
            }
            .padding(18)
            .porcelainSurface(.card, radius: ChromaticPalette.radiusCard, accent: store.accent)
        }
    }

    private func settingsTogglePill(isOn: Bool, action: @escaping () -> Void) -> some View {
        Button {
            ChromaticHaptics.soft()
            action()
        } label: {
            Text(isOn ? (isZh ? "已开启" : "On") : (isZh ? "已关闭" : "Off"))
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(isOn ? ChromaticPalette.fgOnAccent : ChromaticPalette.fgSecondary)
                .padding(.horizontal, 11)
                .frame(height: 27)
                .background(Capsule().fill(isOn ? store.accent.color : ChromaticPalette.bgWell))
        }
        .buttonStyle(.plain)
    }

    private func harnessModeChip(_ mode: String, label: String) -> some View {
        let active = store.workerHarnessMode == mode
        return Button {
            ChromaticHaptics.soft()
            Task { await store.setWorkerHarnessMode(mode) }
        } label: {
            Text(label)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(active ? ChromaticPalette.fgOnAccent : ChromaticPalette.fgSecondary)
                .padding(.horizontal, 10)
                .frame(height: 26)
                .background(Capsule().fill(active ? store.accent.color : ChromaticPalette.bgWell))
        }
        .buttonStyle(.plain)
    }

    private func reasoningEffortChip(_ effort: String, label: String, slot: String, current: String) -> some View {
        let active = current == effort
        return Button {
            ChromaticHaptics.soft()
            Task { await store.setReasoningEffort(effort, forSlot: slot) }
        } label: {
            Text(label)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(active ? ChromaticPalette.fgOnAccent : ChromaticPalette.fgSecondary)
                .padding(.horizontal, 10)
                .frame(height: 26)
                .background(Capsule().fill(active ? store.accent.color : ChromaticPalette.bgWell))
        }
        .buttonStyle(.plain)
    }

    private var autonomyFamilyPill: some View {
        let tiers: [(id: String, title: String, desc: String, icon: String)] = [
            ("guarded", isZh ? "审慎" : "Cautious", isZh ? "敏感修改与外部动作均先暂停询问" : "Pause before external actions", "shield"),
            ("balanced", isZh ? "均衡" : "Balanced", isZh ? "低风险后台查证自动做，变更仍需拍板" : "Quiet checks auto; edits ask first", "clock"),
            ("research", isZh ? "探索" : "Explore", isZh ? "允许自主安排实验与沙箱验证，出境前确认" : "Autonomous sandboxed trials", "sparkles"),
        ]
        let cur = tiers.first(where: { $0.id == store.autonomyPreset }) ?? tiers[1]

        return Button {
            ChromaticHaptics.light()
            Task { await store.cycleAutonomyPreset() }
        } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(cur.title)
                        .id("auto-title-\(cur.id)")
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(ChromaticPalette.fgPrimary)
                    Text(cur.desc)
                        .id("auto-desc-\(cur.id)")
                        .font(.system(size: 11))
                        .foregroundStyle(ChromaticPalette.fgMuted)
                        .lineLimit(1)
                }
                Spacer(minLength: 8)
                HStack(spacing: 4) {
                    ForEach(tiers, id: \.id) { tier in
                        let active = tier.id == store.autonomyPreset
                        ZStack {
                            Circle()
                                .fill(active ? Color.white : Color.clear)
                                .overlay(
                                    Circle().strokeBorder(active ? store.accent.color : ChromaticPalette.fgMuted.opacity(0.45), lineWidth: 1.4)
                                )
                                .shadow(color: active ? Color(hex: 0x141822).opacity(0.08) : .clear, radius: 2, x: 0, y: 1)
                            if active {
                                Image(systemName: tier.icon)
                                    .font(.system(size: 9.5, weight: .semibold))
                                    .foregroundStyle(store.accent.color)
                            }
                        }
                        .frame(width: active ? 22 : 6.5, height: active ? 22 : 6.5)
                        .animation(.spring(response: 0.28, dampingFraction: 0.72), value: store.autonomyPreset)
                    }
                }
                .padding(.horizontal, 5)
                .padding(.vertical, 3.5)
                .background(Capsule().fill(ChromaticPalette.bgWell))
            }
            .padding(.horizontal, 13)
            .padding(.vertical, 10)
            .background(
                RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous)
                    .fill(ChromaticPalette.bgCanvas)
                    .overlay(
                        RoundedRectangle(cornerRadius: ChromaticPalette.radiusInner, style: .continuous)
                            .strokeBorder(ChromaticPalette.hairline, lineWidth: 1)
                    )
            )
        }
        .buttonStyle(.plain)
    }

    private func langButton(_ lang: AppLanguage, label: String) -> some View {
        let active = store.language == lang
        return Button {
            store.language = lang
            store.telemetry.track("settings.language_change", category: "ui_click", surface: "hub_settings", target: lang.rawValue)
        } label: {
            Text(label)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(active ? ChromaticPalette.fgOnAccent : ChromaticPalette.fgSecondary)
                .padding(.horizontal, 11)
                .frame(height: 27)
                .background(Capsule().fill(active ? store.accent.color : ChromaticPalette.bgWell))
        }
        .buttonStyle(.plain)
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

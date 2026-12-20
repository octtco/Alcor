#if os(iOS)
import SwiftUI

// MARK: - iPhone 05 Workspace Page (工作区)

struct MoriIOSWorkspaceView: View {
    @ObservedObject var store: CompanionStore
    @ObservedObject var router: MoriIOSRouter

    @Environment(\.recordMoriVisit) private var recordVisit
    private var zh: Bool { store.language == .zh }

    private var activeFilter: MoriWorkFilter {
        MoriWorkFilter(rawValue: router.workspaceTab) ?? .all
    }

    private var workList: MoriWorkList {
        var board = MoriWorkBoard()
        board.filter = activeFilter
        return MoriWorkList(approvals: store.approvals, tasks: store.workSessions, board: board, zh: zh)
    }

    private var tabTitles: [String] {
        MoriWorkFilter.allCases.map { $0.title(zh) }
    }

    var body: some View {
        GeometryReader { geo in
            let gutter = MoriIOSMetrics.gutter(for: geo.size.width)
            let narrow = MoriIOSMetrics.isNarrow(geo.size.width)
            let veryNarrow = MoriIOSMetrics.isVeryNarrow(geo.size.width)
            let list = workList
            let artifactsBySessionId: [String: WorkArtifactDTO] = Dictionary(
                store.workArtifacts.map { ($0.sessionId, $0) },
                uniquingKeysWith: { first, _ in first }
            )
            let pendingApprovalSessionIds: Set<String> = Set(
                store.approvals.compactMap { $0.status == "pending" ? $0.sessionId : nil }
            )
            let isConnected = store.connectionState.isConnected
            let busyWorkIds = store.busyWorkSessionIds
            let restorePaused = store.restorePaused
            let backgroundPaused = store.backgroundPaused
            let accent = store.accent
            let isZh = zh

            VStack(spacing: 0) {
                MoriIOSJumpTabs(
                    titles: tabTitles,
                    selection: $router.workspaceTab,
                    accent: store.accent.color,
                    compactSpacing: false,
                    gutter: gutter,
                    narrow: narrow,
                    veryNarrow: veryNarrow
                ) {
                    HStack(spacing: 0) {
                        MoriIconButton(
                            symbol: "calendar.badge.clock",
                            label: zh ? "定时任务" : "Routines"
                        ) {
                            router.presentSheet(.routines)
                        }
                        MoriIconButton(
                            symbol: "plus",
                            label: zh ? "新建提醒" : "New reminder"
                        ) {
                            router.presentSheet(.newReminder)
                        }
                    }
                    .padding(.trailing, -10)
                }

                ScrollViewReader { proxy in
                    ScrollView(.vertical, showsIndicators: false) {
                        LazyVStack(alignment: .leading, spacing: 0) {
                            Color.clear.frame(height: 0).id("ios-work-top")

                            SelfEvolutionInterventionBanner(store: store)
                                .padding(.bottom, store.evolutionInterventionProposals.isEmpty ? 0 : 12)

                            if store.restorePaused {
                                restorePausedBanner
                                    .padding(.bottom, 12)
                            } else if store.backgroundPaused && (activeFilter == .all || activeFilter == .running) {
                                backgroundPausedBanner
                                    .padding(.bottom, 12)
                            }

                            if list.visible.isEmpty {
                                MoriIOSEmptyState(
                                    message: emptyMessage,
                                    accent: store.accent.color,
                                    actionTitle: emptyActionTitle,
                                    action: emptyAction
                                )
                            } else {
                                ForEach(Array(list.sections.enumerated()), id: \.element.id) { idx, section in
                                    sectionHeaderView(section, isFirst: idx == 0)
                                    ForEach(section.rows) { item in
                                        let taskSpec: WorkTaskSpecDTO? = {
                                            guard case .task(let task) = item,
                                                  task.dataClass != "restricted" else { return nil }
                                            return MoriJSONCache.decodeTaskSpec(task.taskSpecJson)
                                        }()
                                        let artifact: WorkArtifactDTO? = {
                                            if case .task(let task) = item { return artifactsBySessionId[task.id] }
                                            return nil
                                        }()
                                        let hasPendingApproval: Bool = {
                                            if case .task(let task) = item { return pendingApprovalSessionIds.contains(task.id) }
                                            return false
                                        }()
                                        let reminderDue: Date? = {
                                            guard case .approval(let a) = item, let draft = a.reminderDraft else { return nil }
                                            return store.reminderDates[a.id] ?? LocalTimestampFormatter.parse(draft["dueIso"]?.stringValue)
                                        }()
                                        let isBusy: Bool = {
                                            if case .task(let task) = item { return busyWorkIds.contains(task.id) }
                                            return false
                                        }()
                                        MoriIOSWorkRowView(
                                            item: item,
                                            taskSpec: taskSpec,
                                            artifactTitle: artifact?.title,
                                            hasArtifact: artifact != nil,
                                            hasPendingApproval: hasPendingApproval,
                                            reminderDue: reminderDue,
                                            isBusy: isBusy,
                                            isConnected: isConnected,
                                            restorePaused: restorePaused,
                                            backgroundPaused: backgroundPaused,
                                            accent: accent,
                                            zh: isZh,
                                            narrow: narrow,
                                            veryNarrow: veryNarrow,
                                            onOpen: { openWorkItem(item) },
                                            onPause: {
                                                if case .task(let task) = item {
                                                    Task { await store.controlWorkSession(task.id, action: "pause") }
                                                }
                                            },
                                            onResume: {
                                                if case .task(let task) = item {
                                                    Task { await store.controlWorkSession(task.id, action: "resume") }
                                                }
                                            }
                                        )
                                        .equatable()
                                    }
                                }
                            }
                        }
                        .padding(.horizontal, gutter)
                        .padding(.top, 10)
                        .padding(.bottom, 28)
                        .moriIOSFolioShift(tab: router.workspaceTab)
                    }
                    .scrollIndicators(.hidden)
                    .refreshable {
                        await store.refreshInbox()
                        await store.refreshWork()
                        await store.refreshRoutines()
                    }
                    .onChange(of: router.workspaceTab) { _, _ in
                        proxy.scrollTo("ios-work-top", anchor: .top)
                    }
                }
            }
            .background(MoriStyle.canvas)
        }
        .task {
            store.unseenWorkNoticeIds.removeAll()
            let hasCache = !store.routines.isEmpty || !store.workSessions.isEmpty
            if hasCache {
                try? await Task.sleep(for: .milliseconds(280))
                guard !Task.isCancelled else { return }
            }
            await store.refreshRoutines()
            if store.connectionState.isConnected {
                await store.refreshWork()
            }
        }
    }

    @ViewBuilder
    private func sectionHeaderView(_ section: MoriWorkList.Section, isFirst: Bool) -> some View {
        let firstPhase = section.rows.first?.phase
        if firstPhase == .running {
            let pausedCount = section.rows.filter(\.paused).count
            let runningCount = section.rows.count - pausedCount
            MoriIOSSectionHeader(
                title: zh ? "进行中" : "Ongoing",
                count: runningCount,
                detail: pausedCount > 0 ? (zh ? "已暂停 \(pausedCount)" : "Paused \(pausedCount)") : nil,
                isFirst: isFirst
            )
        } else if firstPhase == .history {
            MoriIOSSectionHeader(title: section.id, isFirst: isFirst) {
                if activeFilter == .all {
                    MoriIOSMoreButton(title: zh ? "查看全部" : "View all") {
                        router.workspaceTab = MoriWorkFilter.history.rawValue
                    }
                }
            }
        } else {
            MoriIOSSectionHeader(title: section.id, count: section.rows.count, isFirst: isFirst)
        }
    }

    private func openWorkItem(_ item: MoriWorkItem) {
        switch item {
        case .approval(let approval):
            if approval.reminderDraft != nil {
                router.presentSheet(.reminderDetail(approvalId: approval.id))
            } else {
                router.presentSheet(.approval(id: approval.id))
            }
        case .task(let task):
            recordVisit(.work(task.id))
            router.presentSheet(.workTask(id: task.id))
        }
    }

    private var restorePausedBanner: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(zh ? "数据库恢复后，后台任务已暂停" : "Background work paused after restore")
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(MoriStyle.ink)
            if let reason = store.restorePausedReason, !reason.isEmpty {
                Text(reason)
                    .font(.system(size: 12.5))
                    .foregroundStyle(MoriStyle.secondary)
            }
            Button {
                ChromaticHaptics.light()
                Task { await store.clearRestorePause() }
            } label: {
                Text(zh ? "解除暂停" : "Resume background tasks")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(store.accent.textColor)
                    .frame(minHeight: 36)
            }
            .buttonStyle(.plain)
            .disabled(store.isUpdatingSystemState)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private var backgroundPausedBanner: some View {
        HStack(spacing: 10) {
            Image(systemName: "pause.circle")
                .font(.system(size: 15, weight: .light))
                .foregroundStyle(MoriStyle.secondary)
            Text(zh ? "后台任务已全局暂停" : "Background tasks are paused")
                .font(.system(size: 13))
                .foregroundStyle(MoriStyle.secondary)
            Spacer()
            Button {
                ChromaticHaptics.light()
                Task { await store.toggleBackgroundPause() }
            } label: {
                Text(zh ? "恢复" : "Resume")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(store.accent.textColor)
            }
            .buttonStyle(.plain)
            .disabled(store.isUpdatingSystemState)
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private var emptyMessage: String {
        if !store.connectionState.isConnected {
            return zh ? "暂时无法连接工作区" : "Workspace offline"
        }
        switch activeFilter {
        case .all: return zh ? "暂时没有任务" : "No tasks yet"
        case .waiting: return zh ? "没有待确认的事项" : "Nothing to review"
        case .running: return zh ? "没有进行中的任务" : "No ongoing tasks"
        case .history: return zh ? "还没有历史记录" : "No history yet"
        }
    }

    private var emptyActionTitle: String? {
        if activeFilter != .all { return zh ? "返回全部" : "Show all" }
        if !store.connectionState.isConnected { return zh ? "重新连接" : "Reconnect" }
        return nil
    }

    private var emptyAction: (() -> Void)? {
        if activeFilter != .all {
            return { router.workspaceTab = MoriWorkFilter.all.rawValue }
        }
        if !store.connectionState.isConnected {
            return { Task { await store.bootstrapAndConnect() } }
        }
        return nil
    }
}

// MARK: - Cached Reminder Date Formatter

private enum MoriIOSReminderDateFormatter {
    private static let lock = NSLock()
    private static let zhMonthDay: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_CN")
        f.dateFormat = "M月d日"
        return f
    }()
    private static let enMonthDay: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US")
        f.dateFormat = "MMM d"
        return f
    }()

    static func formatDue(_ date: Date, zh: Bool) -> String {
        let cal = Calendar.current
        let timeStr = LocalTimestampFormatter.clockHHMM(from: date)
        if cal.isDateInToday(date) { return zh ? "今天 \(timeStr)" : "Today \(timeStr)" }
        if cal.isDateInTomorrow(date) { return zh ? "明天 \(timeStr)" : "Tomorrow \(timeStr)" }
        let tz = TimeZone.current
        lock.lock()
        let f = zh ? zhMonthDay : enMonthDay
        if f.timeZone != tz { f.timeZone = tz }
        let dayStr = f.string(from: date)
        lock.unlock()
        return "\(dayStr) \(timeStr)"
    }
}

// MARK: - Workspace Row

private struct MoriIOSWorkRowView: View, Equatable {
    let item: MoriWorkItem
    let taskSpec: WorkTaskSpecDTO?
    let artifactTitle: String?
    let hasArtifact: Bool
    let hasPendingApproval: Bool
    let reminderDue: Date?
    let isBusy: Bool
    let isConnected: Bool
    let restorePaused: Bool
    let backgroundPaused: Bool
    let accent: ChromaticAccent
    let zh: Bool
    let narrow: Bool
    let veryNarrow: Bool
    let onOpen: () -> Void
    let onPause: () -> Void
    let onResume: () -> Void

    static func == (lhs: MoriIOSWorkRowView, rhs: MoriIOSWorkRowView) -> Bool {
        itemsEqual(lhs.item, rhs.item)
            && lhs.taskSpec == rhs.taskSpec
            && lhs.artifactTitle == rhs.artifactTitle
            && lhs.hasArtifact == rhs.hasArtifact
            && lhs.hasPendingApproval == rhs.hasPendingApproval
            && lhs.reminderDue == rhs.reminderDue
            && lhs.isBusy == rhs.isBusy
            && lhs.isConnected == rhs.isConnected
            && lhs.restorePaused == rhs.restorePaused
            && lhs.backgroundPaused == rhs.backgroundPaused
            && lhs.accent == rhs.accent
            && lhs.zh == rhs.zh
            && lhs.narrow == rhs.narrow
            && lhs.veryNarrow == rhs.veryNarrow
    }

    private static func itemsEqual(_ lhs: MoriWorkItem, _ rhs: MoriWorkItem) -> Bool {
        switch (lhs, rhs) {
        case (.approval(let a), .approval(let b)): return a == b
        case (.task(let a), .task(let b)): return a == b
        default: return false
        }
    }

    private var isActiveTask: Bool {
        if case .task(let task) = item { return task.status == "active" || task.status == "running" }
        return false
    }

    private var isPausedTask: Bool {
        if case .task(let task) = item { return task.status == "paused" }
        return false
    }

    private var subtitle: String {
        switch item {
        case .approval(let a):
            if a.reminderDraft != nil {
                let dueLabel = reminderDue.map { MoriIOSReminderDateFormatter.formatDue($0, zh: zh) }
                if item.phase == .waiting {
                    if let dueLabel { return zh ? "\(dueLabel) · 待确认" : "\(dueLabel) · Review" }
                    return zh ? "确认提醒时间" : "Review reminder"
                }
                return [item.status(zh), dueLabel].compactMap { $0 }.joined(separator: " · ")
            }
            if item.phase == .history {
                return [item.status(zh), a.summary].filter { !$0.isEmpty }.joined(separator: " · ")
            }
            return a.summary
        case .task(let task):
            let summary = taskSummary(task)
            if item.phase == .running && !item.paused {
                return summary ?? item.status(zh)
            }
            if task.status == "completed", let summary { return summary }
            return [item.status(zh), summary].compactMap { $0 }.joined(separator: " · ")
        }
    }

    private func taskSummary(_ task: SessionDTO) -> String? {
        if let spec = taskSpec {
            if item.paused, let waitReason = spec.waitingForDeviceReason, !waitReason.isEmpty {
                return waitReason
            }
            if item.paused, let reason = spec.pendingClarification?.question ?? spec.pauseReason, !reason.isEmpty {
                return reason
            }
            if let goal = spec.goal, goal != task.title, !goal.isEmpty {
                return goal
            }
        }
        if let artifactTitle {
            return artifactTitle.hasPrefix(task.title) ? (zh ? "查看产出报告" : "View report") : artifactTitle
        }
        guard item.phase != .history else { return nil }
        return LocalTimestampFormatter.dialogueHeader(from: item.timestamp, isZh: zh)
    }

    private var hasInlineControl: Bool {
        isActiveTask || isPausedTask
    }

    var body: some View {
        HStack(spacing: 4) {
            MoriIOSAiryRow(
                title: item.title,
                subtitle: subtitle,
                minHeight: 61,
                titleSize: veryNarrow ? 14 : 15.5,
                titleWeight: item.phase == .history ? .regular : .medium,
                subtitleSize: veryNarrow ? 12 : 12.5,
                spacing: veryNarrow ? 10 : 14,
                showChevron: !hasInlineControl && item.phase != .history,
                leading: { leadingIcon },
                trailing: { trailingBadge },
                action: onOpen
            )

            if case .task = item, hasInlineControl {
                let needsDetailToResume = isPausedTask && (
                    item.isWaitingForDevice
                    || taskSpec?.pendingClarification != nil
                    || hasPendingApproval
                    || restorePaused
                    || backgroundPaused
                )
                Button {
                    ChromaticHaptics.light()
                    if isActiveTask {
                        onPause()
                    } else if needsDetailToResume {
                        onOpen()
                    } else {
                        onResume()
                    }
                } label: {
                    Group {
                        if isBusy {
                            ProgressView().controlSize(.mini)
                        } else {
                            Image(systemName: isPausedTask ? "play.fill" : "pause")
                                .font(.system(size: 14, weight: .medium))
                                .foregroundStyle(MoriStyle.secondary)
                        }
                    }
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(MoriIOSRowButtonStyle(cornerRadius: 10))
                .disabled(!isConnected || isBusy)
                .padding(.trailing, -12)
                .accessibilityLabel(isPausedTask ? (zh ? "继续任务" : "Resume task") : (zh ? "暂停任务" : "Pause task"))
            }
        }
    }

    @ViewBuilder
    private var leadingIcon: some View {
        switch item {
        case .approval(let approval):
            Image(systemName: item.symbol)
                .font(.system(size: 18, weight: .light))
                .foregroundStyle(approval.status == "pending" ? accent.color : MoriStyle.secondary)
                .frame(width: 24, height: 24)
        case .task(let task):
            if item.isWaitingForDevice {
                Image(systemName: "wifi.slash")
                    .font(.system(size: 17, weight: .light))
                    .foregroundStyle(Color.orange)
                    .frame(width: 24, height: 24)
            } else if item.phase == .running {
                MoriIOSProgressRing(
                    size: 19,
                    progress: nil,
                    paused: item.paused,
                    completed: false,
                    accent: accent.color
                )
                .frame(width: 24, height: 24)
            } else {
                Image(systemName: hasArtifact && task.status == "completed" ? "doc.text" : item.symbol)
                    .font(.system(size: 18, weight: .light))
                    .foregroundStyle(MoriStyle.secondary)
                    .frame(width: 24, height: 24)
            }
        }
    }

    @ViewBuilder
    private var trailingBadge: some View {
        if isActiveTask {
            HStack(spacing: 8) {
                MoriIOSWorkPulse(accent: MoriStyle.quiet, narrow: narrow)
                Text(zh ? "进行中" : "Running")
                    .font(.system(size: narrow ? 12 : 12.5))
                    .foregroundStyle(MoriStyle.quiet)
                    .lineLimit(1)
            }
        } else if isPausedTask {
            let isWaitDevice = item.isWaitingForDevice
            Text(isWaitDevice ? (zh ? "等待设备" : "Waiting") : (zh ? "已暂停" : "Paused"))
                .font(.system(size: narrow ? 12 : 12.5, weight: isWaitDevice ? .medium : .regular))
                .foregroundStyle(isWaitDevice ? Color.orange : MoriStyle.quiet)
                .lineLimit(1)
        } else if item.phase == .history {
            Text(LocalTimestampFormatter.timeOnly(from: item.timestamp))
                .font(.system(size: 12))
                .monospacedDigit()
                .foregroundStyle(MoriStyle.quiet)
                .lineLimit(1)
        }
    }
}

// MARK: - Sheet: Reminder Detail (iPhone 05 `work.png` Layout)

struct MoriIOSReminderDetailSheet: View {
    @ObservedObject var store: CompanionStore
    let router: MoriIOSRouter
    let approvalId: String

    @Environment(\.recordMoriVisit) private var recordVisit
    private var zh: Bool { store.language == .zh }

    private var approval: ApprovalDTO? {
        if let found = store.approvals.first(where: { $0.id == approvalId }) { return found }
        for msg in store.mainMessages {
            if let found = msg.inlineApprovals.first(where: { $0.id == approvalId }) { return found }
        }
        return nil
    }

    private var relatedFilePath: String? {
        guard let approval else { return nil }
        if let p = approval.details?["workspacePath"]?.stringValue ?? approval.details?["filePath"]?.stringValue,
           !p.isEmpty {
            return p
        }
        if let msgId = approval.details?["messageId"]?.stringValue,
           let msg = store.mainMessages.first(where: { $0.id == msgId }),
           let path = msg.resultPaths.first {
            return path
        }
        return nil
    }

    var body: some View {
        MoriIOSSheetScaffold(title: zh ? "提醒详情" : "Reminder", onClose: { router.dismissSheet() }) { gutter in
            VStack(alignment: .leading, spacing: 20) {
                if let approval {
                    MoriReminderCard(store: store, approval: approval, inInspector: false)
                        .disabled(!store.connectionState.isConnected)
                        .id(approval.id)

                    relatedSection(for: approval)
                } else {
                    MoriIOSEmptyState(
                        message: zh ? "这条提醒已不存在" : "Reminder unavailable",
                        accent: store.accent.color
                    )
                }
            }
            .padding(.horizontal, gutter)
            .padding(.top, 8)
            .padding(.bottom, 20)
        }
    }

    @ViewBuilder
    private func relatedSection(for approval: ApprovalDTO) -> some View {
        if let path = relatedFilePath {
            VStack(alignment: .leading, spacing: 0) {
                MoriIOSSectionHeader(title: zh ? "提醒时附上" : "Attached file", isFirst: true)
                let filename = (path as NSString).lastPathComponent
                let display = (filename as NSString).deletingPathExtension
                MoriIOSAiryRow(
                    title: display.isEmpty ? filename : display,
                    subtitle: path != filename ? path : nil,
                    minHeight: 54,
                    leading: {
                        Image(systemName: "doc.text")
                            .font(.system(size: 18, weight: .light))
                            .foregroundStyle(MoriStyle.secondary)
                            .frame(width: 24)
                    }
                ) {
                    recordVisit(.file(path))
                    router.dismissSheet()
                    router.push(.file(path: path))
                }
            }
        } else if let sessionId = approval.sessionId {
            VStack(alignment: .leading, spacing: 0) {
                MoriIOSSectionHeader(title: zh ? "来源" : "Source", isFirst: true)
                if sessionId == store.mainSession?.id {
                    MoriIOSAiryRow(
                        title: zh ? "主对话" : "Main chat",
                        subtitle: zh ? "回到对话查看上下文" : "Jump back to conversation",
                        minHeight: 54,
                        leading: {
                            Image(systemName: "bubble.left")
                                .font(.system(size: 18, weight: .light))
                                .foregroundStyle(MoriStyle.secondary)
                                .frame(width: 24)
                        }
                    ) {
                        router.dismissSheet()
                        router.switchPage(.chat)
                        if let messageId = approval.details?["messageId"]?.stringValue {
                            Task { await store.jumpToMainMessage(id: messageId) }
                        }
                    }
                } else if let side = store.sideChats.first(where: { $0.sessionId == sessionId }) {
                    MoriIOSAiryRow(
                        title: side.topic,
                        subtitle: zh ? "旁聊" : "Side chat",
                        minHeight: 54,
                        leading: {
                            Image(systemName: "arrow.triangle.branch")
                                .font(.system(size: 18, weight: .light))
                                .foregroundStyle(MoriStyle.secondary)
                                .frame(width: 24)
                        }
                    ) {
                        router.dismissSheet()
                        router.openSideChat(id: side.sessionId, in: store)
                    }
                } else if let task = store.workSessions.first(where: { $0.id == sessionId }) {
                    MoriIOSAiryRow(
                        title: task.title,
                        subtitle: zh ? "后台任务" : "Work task",
                        minHeight: 54,
                        leading: {
                            Image(systemName: "square.grid.2x2")
                                .font(.system(size: 18, weight: .light))
                                .foregroundStyle(MoriStyle.secondary)
                                .frame(width: 24)
                        }
                    ) {
                        router.presentSheet(.workTask(id: task.id))
                    }
                }
            }
        }
    }
}

// MARK: - Sheet: New Reminder (Responsive iPhone 05 Sheet)

struct MoriIOSNewReminderSheet: View {
    @ObservedObject var store: CompanionStore
    let router: MoriIOSRouter

    @State private var title = ""
    @State private var date = MoriTime.suggested
    @State private var busy = false
    @State private var error: String?
    @FocusState private var focused: Bool

    private var zh: Bool { store.language == .zh }
    private var clean: String { title.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var futureEnough: Bool { date >= MoriTime.date(MoriTime.earliest) }
    private var valid: Bool { !clean.isEmpty && clean.count <= 160 && futureEnough && store.connectionState.isConnected }

    var body: some View {
        MoriIOSSheetScaffold(
            title: zh ? "新建提醒" : "New reminder",
            onClose: { if !busy { router.dismissSheet() } }
        ) { gutter in
            VStack(alignment: .leading, spacing: 18) {
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: "bell")
                        .font(.system(size: 16, weight: .medium))
                        .foregroundStyle(store.accent.color)
                        .padding(.top, 3)
                    TextField(
                        zh ? "提醒我做什么…" : "Remind me to…",
                        text: $title,
                        prompt: Text(zh ? "提醒我做什么…" : "Remind me to…").foregroundStyle(MoriStyle.quiet),
                        axis: .vertical
                    )
                    .textFieldStyle(.plain)
                    .font(.system(size: 17, weight: .medium))
                    .foregroundStyle(MoriStyle.ink)
                    .focused($focused)
                    .lineLimit(1...3)
                }
                .padding(.top, 4)

                MoriReminderClock(date: $date, accent: store.accent.color, zh: zh, large: true)

                if let error {
                    Text(error)
                        .font(.system(size: 12.5))
                        .foregroundStyle(MoriStyle.danger)
                } else if clean.count > 160 {
                    Text(zh ? "最多 160 字" : "160 characters max")
                        .font(.system(size: 12.5))
                        .foregroundStyle(MoriStyle.danger)
                } else if !futureEnough {
                    Text(zh ? "请重新选择将来的时间" : "Choose a future time")
                        .font(.system(size: 12.5))
                        .foregroundStyle(MoriStyle.secondary)
                }

                HStack(spacing: 14) {
                    if busy { ProgressView().controlSize(.small) }
                    Spacer(minLength: 0)
                    Button(zh ? "取消" : "Cancel") {
                        ChromaticHaptics.soft()
                        router.dismissSheet()
                    }
                    .buttonStyle(.plain)
                    .font(.system(size: 14))
                    .foregroundStyle(MoriStyle.secondary)
                    .frame(minHeight: 40)
                    .padding(.horizontal, 8)

                    Button(action: submit) {
                        HStack(spacing: 5) {
                            Image(systemName: "checkmark")
                                .font(.system(size: 12, weight: .semibold))
                            Text(zh ? "确认提醒" : "Confirm")
                        }
                        .font(.system(size: 14, weight: .medium))
                        .padding(.horizontal, 18)
                        .frame(height: 40)
                        .foregroundStyle(valid ? MoriStyle.canvas : MoriStyle.quiet)
                        .background(
                            valid ? MoriStyle.ink : MoriStyle.bubble,
                            in: RoundedRectangle(cornerRadius: 13, style: .continuous)
                        )
                    }
                    .buttonStyle(.plain)
                    .disabled(!valid)
                }
                .padding(.top, 4)
            }
            .padding(.horizontal, gutter)
            .padding(.top, 6)
            .padding(.bottom, 20)
        }
        .disabled(busy)
        .onAppear {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { focused = true }
        }
    }

    private func submit() {
        guard !busy, valid else { return }
        ChromaticHaptics.light()
        let base = store.serverURL, due = date, text = clean
        busy = true; error = nil
        Task {
            defer { busy = false }
            do {
                let message = try await store.api.proposeReminder(baseURL: base, title: text, date: due)
                guard store.serverURL == base else { return }
                store.upsertMessage(sessionId: message.sessionId, message: message)
                if let item = message.inlineApprovals.first(where: { $0.reminderDraft != nil && $0.status == "pending" }) {
                    store.reminderDates[item.id] = due
                    let ok = await store.resolveApproval(item, approve: true)
                    guard store.serverURL == base else { return }
                    guard ok else {
                        self.error = zh ? "提醒未能确认，请重试或在工作区查看。" : "Could not confirm the reminder. Please retry."
                        return
                    }
                } else {
                    await store.refreshInbox()
                    guard store.serverURL == base else { return }
                }
                router.dismissSheet()
            } catch {
                if store.serverURL == base { self.error = error.localizedDescription }
            }
        }
    }
}

// MARK: - Sheet: Approval Detail (Borderless Mori Approval + ACP + Unknown Side Effect)

struct MoriIOSApprovalSheet: View {
    @ObservedObject var store: CompanionStore
    let router: MoriIOSRouter
    let approvalId: String

    @Environment(\.recordMoriVisit) private var recordVisit
    private var zh: Bool { store.language == .zh }

    private var approval: ApprovalDTO? {
        if let found = store.approvals.first(where: { $0.id == approvalId }) { return found }
        for msg in store.mainMessages {
            if let found = msg.inlineApprovals.first(where: { $0.id == approvalId }) { return found }
        }
        return nil
    }

    private var nextPending: ApprovalDTO? {
        store.approvals.first { $0.status == "pending" && $0.id != approvalId }
    }

    private var headerTitle: String {
        guard let approval else { return zh ? "待确认" : "Review" }
        if approval.isSelfEvolutionMerge { return zh ? "自进化合入审批" : "Self-evolution merge" }
        if approval.isUnknownSideEffect { return zh ? "核实外部结果" : "Verify outcome" }
        if approval.isIdentityProposal { return zh ? "档案修订确认" : "Profile revision" }
        return zh ? "待确认操作" : "Approval"
    }

    var body: some View {
        MoriIOSSheetScaffold(title: headerTitle, onClose: { router.dismissSheet() }) { gutter in
            VStack(alignment: .leading, spacing: 18) {
                if let approval {
                    let item = MoriWorkItem.approval(approval)
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 6) {
                            Circle()
                                .fill(item.phase == .history ? MoriStyle.quiet : store.accent.color)
                                .frame(width: 6, height: 6)
                            Text(item.status(zh))
                                .font(.system(size: 12.5))
                                .foregroundStyle(MoriStyle.secondary)
                            if let tool = approval.details?["toolName"]?.stringValue, !tool.isEmpty {
                                Text("·")
                                    .foregroundStyle(MoriStyle.quiet)
                                Text(zh ? ToolDisplayHelper.friendlyTitle(for: tool) : tool)
                                    .font(.system(size: 12.5))
                                    .foregroundStyle(MoriStyle.quiet)
                            }
                        }
                        Text(item.title)
                            .font(.system(size: 20, weight: .semibold))
                            .foregroundStyle(MoriStyle.ink)
                            .lineSpacing(3)
                            .textSelection(.enabled)
                    }

                    if approval.reminderDraft != nil {
                        MoriReminderCard(store: store, approval: approval, inInspector: true)
                            .disabled(!store.connectionState.isConnected)
                    } else {
                        InlineApprovalCard(
                            store: store,
                            approval: approval,
                            layer: store.approvalLayer(for: approval.id),
                            accent: store.accent,
                            isZh: zh,
                            isBusy: store.busyApprovalIds.contains(approval.id) || !store.connectionState.isConnected,
                            onSelectLayer: { store.setApprovalLayer($0, for: approval.id, surface: "hub") },
                            onApprove: { resolve(approval, approve: true) },
                            onApproveAndContinue: approval.supportsContinueInChat ? { resolve(approval, approve: true, resume: true) } : nil,
                            onReject: { resolve(approval, approve: false) },
                            onResolveUnknown: approval.isUnknownSideEffect ? { outcome in
                                Task { await store.resolveUnknownApproval(approval, outcome: outcome) }
                            } : nil,
                            inInspector: true
                        )
                    }

                    sourceLink(for: approval)

                    if approval.status != "pending", let next = nextPending {
                        Button {
                            ChromaticHaptics.soft()
                            if next.reminderDraft != nil {
                                router.presentSheet(.reminderDetail(approvalId: next.id))
                            } else {
                                router.presentSheet(.approval(id: next.id))
                            }
                        } label: {
                            HStack(spacing: 6) {
                                Text(zh ? "处理下一项" : "Next pending review")
                                Image(systemName: "arrow.right")
                                    .font(.system(size: 12, weight: .medium))
                            }
                            .font(.system(size: 14, weight: .medium))
                            .foregroundStyle(store.accent.textColor)
                            .frame(minHeight: 44)
                        }
                        .buttonStyle(.plain)
                    }
                } else {
                    MoriIOSEmptyState(
                        message: zh ? "该项审批已归档或不存在" : "Approval unavailable",
                        accent: store.accent.color
                    )
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, gutter)
            .padding(.top, 10)
            .padding(.bottom, 22)
        }
    }

    @ViewBuilder
    private func sourceLink(for approval: ApprovalDTO) -> some View {
        if let sid = approval.sessionId {
            if let task = store.workSessions.first(where: { $0.id == sid }) {
                MoriIOSSectionHeader(title: zh ? "关联任务" : "Related task", isFirst: false)
                MoriIOSAiryRow(
                    title: task.title,
                    subtitle: workStatus(task.status, zh),
                    minHeight: 54,
                    leading: {
                        Image(systemName: "square.grid.2x2")
                            .font(.system(size: 17, weight: .light))
                            .foregroundStyle(MoriStyle.secondary)
                            .frame(width: 24)
                    }
                ) {
                    recordVisit(.work(task.id))
                    router.presentSheet(.workTask(id: task.id))
                }
            } else if sid == store.mainSession?.id {
                MoriIOSSectionHeader(title: zh ? "来源" : "Source", isFirst: false)
                MoriIOSAiryRow(
                    title: zh ? "来自主对话" : "From main chat",
                    minHeight: 52,
                    leading: {
                        Image(systemName: "bubble.left")
                            .font(.system(size: 17, weight: .light))
                            .foregroundStyle(MoriStyle.secondary)
                            .frame(width: 24)
                    }
                ) {
                    router.dismissSheet()
                    router.switchPage(.chat)
                    if let messageId = approval.details?["messageId"]?.stringValue {
                        Task { await store.jumpToMainMessage(id: messageId) }
                    }
                }
            } else if let side = store.sideChats.first(where: { $0.sessionId == sid }) {
                MoriIOSSectionHeader(title: zh ? "来源" : "Source", isFirst: false)
                MoriIOSAiryRow(
                    title: side.topic,
                    subtitle: zh ? "旁聊" : "Side chat",
                    minHeight: 54,
                    leading: {
                        Image(systemName: "arrow.triangle.branch")
                            .font(.system(size: 17, weight: .light))
                            .foregroundStyle(MoriStyle.secondary)
                            .frame(width: 24)
                    }
                ) {
                    router.dismissSheet()
                    router.openSideChat(id: side.sessionId, in: store)
                }
            }
        }
    }

    private func resolve(_ item: ApprovalDTO, approve: Bool, resume: Bool = false) {
        Task {
            await store.resolveApproval(item, approve: approve, continueInChat: resume, surface: "hub")
        }
    }
}

// MARK: - Sheet: Work Task Detail (Focus Header + Clarification + Artifacts + Activity + Controls)

struct MoriIOSWorkTaskSheet: View {
    @ObservedObject var store: CompanionStore
    let router: MoriIOSRouter
    let taskId: String

    @State private var loading = true
    @State private var draft = ""
    @State private var effects: [WorkDisclosedSideEffectDTO] = []
    @State private var confirmCancel = false
    @State private var logOpen = true
    @State private var showAllExecutions = false
    @State private var expandedExecutionIds: Set<String> = []
    @State private var selectedArtifact: WorkArtifactDTO?
    @FocusState private var composing: Bool
    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @AppStorage("mori.reduceMotion") private var appReduce = false

    private static let secondTimestampFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "HH:mm:ss"
        return f
    }()

    private var still: Bool { sysReduce || appReduce }
    private var zh: Bool { store.language == .zh }

    private var work: SessionDTO? {
        store.workSessions.first { $0.id == taskId } ?? (store.activeWorkDetail?.session.id == taskId ? store.activeWorkDetail?.session : nil)
    }

    private var detail: WorkSessionDetailDTO? {
        guard store.openWorkSessionId == taskId, store.activeWorkDetail?.session.id == taskId else { return nil }
        return store.activeWorkDetail
    }

    private var pendingApprovals: [ApprovalDTO] {
        store.approvals.filter { $0.sessionId == taskId && $0.status == "pending" }
    }

    private var isBusy: Bool { store.busyWorkSessionIds.contains(taskId) }

    /// Real quantitative progress ONLY when `factCard` exposes finite step counts; never fabricated.
    private var quantitativeProgress: (ratio: Double, label: String)? {
        guard let card = detail?.factCard else { return nil }
        let succeeded = card.succeededCount ?? 0
        let failed = card.failedCount ?? 0
        let pending = card.pendingCount ?? 0
        let unknown = card.unknownCount ?? 0
        let total = succeeded + failed + pending + unknown
        guard total > 0 else { return nil }
        let done = succeeded + failed
        return (Double(done) / Double(total), "\(done) / \(total)")
    }

    private var workRefreshFingerprint: String {
        guard let w = work else { return "none" }
        let pendingIds = pendingApprovals.map(\.id).joined(separator: ",")
        return "\(w.status)|\(w.updatedAt ?? "")|\(pendingIds)"
    }

    var body: some View {
        MoriIOSSheetScaffold(title: zh ? "任务详情" : "Task details", onClose: { router.dismissSheet() }) { gutter in
            Group {
                if let work {
                    let isPaused = work.status == "paused"
                    let isActive = work.status == "active" || work.status == "running"
                    let isCompleted = work.status == "completed"
                    let pending = pendingApprovals

                    VStack(alignment: .leading, spacing: 20) {
                        taskFocusHeader(work: work, isPaused: isPaused, isCompleted: isCompleted)

                        if let detail {
                            if isCompleted {
                                artifactsSection(detail, work: work)
                            }
                            attentionSection(detail, isPaused: isPaused, pending: pending)
                            if !isCompleted {
                                artifactsSection(detail, work: work)
                            }
                            notesSection(detail)
                            if let entries = detail.executions, !entries.isEmpty {
                                if !logOpen && (isActive || isPaused),
                                   let latest = entries.max(by: { ($0.createdAt ?? "") < ($1.createdAt ?? "") }) {
                                    latestActivityRow(latest)
                                }
                                activityLogSection(entries)
                            }
                            if isActive || isPaused {
                                controlsSection(detail, work: work, isPaused: isPaused, pending: pending)
                            }
                        } else if loading {
                            ProgressView()
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 28)
                        } else {
                            Button {
                                Task { await load(silent: false) }
                            } label: {
                                Text(zh ? "重新加载详情" : "Reload details")
                                    .font(.system(size: 14, weight: .medium))
                                    .foregroundStyle(store.accent.textColor)
                                    .frame(maxWidth: .infinity, minHeight: 44)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.horizontal, gutter)
                    .padding(.top, 8)
                    .padding(.bottom, 24)
                } else if loading {
                    ProgressView()
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 56)
                } else {
                    MoriIOSEmptyState(
                        message: zh ? "暂时找不到这项任务" : "Task unavailable",
                        accent: store.accent.color
                    )
                    .padding(.horizontal, gutter)
                }
            }
        }
        .onAppear {
            store.openWorkSessionId = taskId
        }
        .task(id: taskId) {
            let hasVisibleCache = detail != nil || work != nil
            await load(silent: detail != nil, deferForTransition: hasVisibleCache)
        }
        .onChange(of: workRefreshFingerprint) { _, _ in
            guard store.connectionState.isConnected,
                  let status = work?.status,
                  ["active", "running", "paused", "pending", "planned", "awaiting_approval", "completed", "failed"].contains(status) else {
                return
            }
            Task { await load(silent: true) }
        }
        .onDisappear {
            if store.openWorkSessionId == taskId {
                store.openWorkSessionId = nil
                store.activeWorkDetail = nil
            }
        }
        .sheet(item: $selectedArtifact) { artifact in
            WorkArtifactSheet(artifact: artifact, accent: store.accent, isZh: zh)
        }
    }

    private func taskFocusHeader(work: SessionDTO, isPaused: Bool, isCompleted: Bool) -> some View {
        let waitingLabel = isPaused ? (detail?.spec?.waitingDeviceLabel(zh: zh) ?? work.waitingDeviceStatusLabel(zh)) : nil
        let statusText: String = {
            if let waitingLabel { return waitingLabel }
            if isPaused && detail?.spec?.pendingClarification != nil {
                return zh ? "等你回复" : "Needs your reply"
            }
            return workStatus(work.status, zh)
        }()
        let goal = detail?.spec?.goal?.trimmingCharacters(in: .whitespacesAndNewlines)
        let summaryParts: [String] = [
            statusText,
            quantitativeProgress?.label,
            (goal != nil && goal != work.title && !(goal?.isEmpty ?? true)) ? goal : nil
        ].compactMap { $0 }

        return VStack(spacing: 10) {
            MoriIOSProgressRing(
                size: 46,
                progress: quantitativeProgress?.ratio,
                paused: isPaused,
                completed: isCompleted,
                accent: store.accent.color
            )
            .padding(.bottom, 4)

            Text(work.title)
                .font(.system(size: 21, weight: .semibold))
                .foregroundStyle(MoriStyle.ink)
                .multilineTextAlignment(.center)
                .textSelection(.enabled)

            if !summaryParts.isEmpty {
                Text(summaryParts.joined(separator: " · "))
                    .font(.system(size: 14))
                    .foregroundStyle(MoriStyle.quiet)
                    .multilineTextAlignment(.center)
                    .lineSpacing(3)
            }

            let meta = headerMeta(for: work)
            if !meta.isEmpty {
                Text(meta)
                    .font(.system(size: 12))
                    .foregroundStyle(MoriStyle.dim)
                    .multilineTextAlignment(.center)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 10)
        .padding(.bottom, 8)
    }

    private func headerMeta(for work: SessionDTO) -> String {
        var parts: [String] = []
        if let routine = store.routines.first(where: { $0.lastWorkSessionId == work.id }) {
            parts.append(routine.title)
        } else if let parentId = detail?.spec?.parentSessionId {
            if parentId == store.mainSession?.id {
                parts.append(zh ? "来自主对话" : "From chat")
            } else if let side = store.sideChats.first(where: { $0.sessionId == parentId }) {
                parts.append(side.topic)
            }
        }
        if let agent = detail?.spec?.acpAgentId, !agent.isEmpty {
            parts.append("ACP · \(agent)")
        }
        if let node = detail?.spec?.nodeId, !node.isEmpty, node != "local" {
            parts.append(zh ? "节点 \(node)" : "Node \(node)")
        }
        let date = LocalTimestampFormatter.dialogueHeader(from: work.updatedAt ?? work.createdAt, isZh: zh)
        if !date.isEmpty {
            parts.append(zh ? "\(date) 更新" : "Updated \(date)")
        }
        return parts.joined(separator: " · ")
    }

    @ViewBuilder
    private func attentionSection(_ detail: WorkSessionDetailDTO, isPaused: Bool, pending: [ApprovalDTO]) -> some View {
        if isPaused, let waitNode = detail.spec?.waitingForNodeId?.trimmingCharacters(in: .whitespacesAndNewlines), !waitNode.isEmpty {
            let isTargetOnline = waitNode != "any_online"
                && store.nodesSnapshot?.nodes.first(where: { $0.nodeId == waitNode })?.online == true
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    Image(systemName: "wifi.slash")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundStyle(Color.orange)
                    Text(detail.spec?.waitingDeviceLabel(zh: zh) ?? (zh ? "等待设备上线" : "Waiting for device"))
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(MoriStyle.ink)
                    Spacer(minLength: 4)
                    if isTargetOnline {
                        Button {
                            ChromaticHaptics.light()
                            Task { _ = await store.drainNode(nodeId: waitNode) }
                        } label: {
                            Text(zh ? "立即续跑" : "Drain now")
                                .font(.system(size: 13, weight: .medium))
                                .foregroundStyle(store.accent.textColor)
                        }
                        .buttonStyle(.plain)
                        .disabled(store.isMutatingNodes || !store.connectionState.isConnected)
                    }
                }
                if let reason = detail.spec?.waitingForDeviceReason, !reason.isEmpty {
                    Text(reason)
                        .font(.system(size: 13.5))
                        .lineSpacing(4)
                        .foregroundStyle(MoriStyle.secondary)
                        .textSelection(.enabled)
                }
                let sinceText = LocalTimestampFormatter.dialogueHeader(from: detail.spec?.waitingForDeviceSince, isZh: zh)
                let policy = detail.spec?.nodePolicy
                let foot = [
                    sinceText.isEmpty ? nil : (zh ? "排队于 \(sinceText)" : "Queued \(sinceText)"),
                    policy.map { zh ? "路由策略：\($0)" : "Policy: \($0)" }
                ].compactMap { $0 }.joined(separator: " · ")
                if !foot.isEmpty {
                    Text(foot)
                        .font(.system(size: 12))
                        .foregroundStyle(MoriStyle.quiet)
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.orange.opacity(0.08), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Color.orange.opacity(0.28), lineWidth: 0.7))
        }

        if let branch = detail.spec?.worktreeBranch, !branch.isEmpty {
            let changedCount = detail.spec?.changedFiles?.count ?? 0
            HStack(spacing: 8) {
                Image(systemName: "arrow.triangle.branch")
                    .font(.system(size: 12.5))
                    .foregroundStyle(MoriStyle.quiet)
                Text(branch)
                    .font(.system(size: 12.5, design: .monospaced))
                    .foregroundStyle(MoriStyle.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer(minLength: 4)
                if changedCount > 0 {
                    Text(zh ? "\(changedCount) 个文件改动" : "\(changedCount) files")
                        .font(.system(size: 12))
                        .foregroundStyle(MoriStyle.quiet)
                }
            }
            .padding(.horizontal, 12).padding(.vertical, 9)
            .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
        }

        if let handoff = detail.spec?.handoffContext {
            VStack(alignment: .leading, spacing: 5) {
                Label(
                    zh ? "交接自「\(handoff.sourceTitle)」" : "Handed off from “\(handoff.sourceTitle)”",
                    systemImage: "arrow.triangle.swap"
                )
                .font(.system(size: 12.5, weight: .medium))
                .foregroundStyle(MoriStyle.secondary)
                if let summary = handoff.diffSummary ?? handoff.deliverySummary, !summary.isEmpty {
                    Text(summary)
                        .font(.system(size: 12.5))
                        .foregroundStyle(MoriStyle.quiet)
                        .lineLimit(3)
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        }

        if isPaused, let question = detail.spec?.pendingClarification?.question, !question.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Label(zh ? "Alcor 想先确认" : "Alcor asks", systemImage: "questionmark.bubble")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(store.accent.textColor)
                Text(question)
                    .font(.system(size: 14.5))
                    .lineSpacing(4)
                    .foregroundStyle(MoriStyle.ink)
                    .textSelection(.enabled)
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        }

        if isPaused, detail.spec?.isWaitingForDevice != true, let reason = detail.spec?.pauseReason, !reason.isEmpty {
            Text(reason)
                .font(.system(size: 13.5))
                .lineSpacing(4)
                .foregroundStyle(MoriStyle.secondary)
                .textSelection(.enabled)
        } else if isPaused && detail.spec?.isWaitingForDevice != true && detail.messages?.last?.metadata?["stepLimitReached"]?.boolValue == true {
            Text(zh ? "已达到本轮步数上限，可以继续下一轮。" : "Step limit reached for this run.")
                .font(.system(size: 13.5))
                .foregroundStyle(MoriStyle.secondary)
        }

        if !pending.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                MoriIOSSectionHeader(title: zh ? "待确认操作" : "Pending review", count: pending.count, isFirst: true)
                ForEach(pending) { item in
                    MoriIOSAiryRow(
                        title: item.title,
                        subtitle: item.summary,
                        minHeight: 54,
                        leading: {
                            Image(systemName: item.reminderDraft != nil ? "bell" : "hand.raised")
                                .font(.system(size: 17, weight: .light))
                                .foregroundStyle(store.accent.color)
                                .frame(width: 24)
                        }
                    ) {
                        if item.reminderDraft != nil {
                            router.presentSheet(.reminderDetail(approvalId: item.id))
                        } else {
                            router.presentSheet(.approval(id: item.id))
                        }
                    }
                }
            }
        }

        if !effects.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Text(zh ? "以下操作不会随任务撤销" : "These actions are not undone")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(MoriStyle.ink)
                ForEach(Array(effects.enumerated()), id: \.offset) { _, effect in
                    Text("\(toolName(effect.toolName)) · \(workStatus(effect.status ?? "unknown", zh))")
                        .font(.system(size: 12.5))
                        .foregroundStyle(MoriStyle.secondary)
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
    }

    @ViewBuilder
    private func artifactsSection(_ detail: WorkSessionDetailDTO, work: SessionDTO) -> some View {
        let files = detail.artifacts ?? store.workArtifacts.filter { $0.sessionId == work.id }
        if !files.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                MoriIOSSectionHeader(title: zh ? "任务成果" : "Artifacts", count: files.count, isFirst: true)
                ForEach(files) { file in
                    MoriIOSAiryRow(
                        title: file.title,
                        subtitle: file.updatedAt.map { "v\(file.version) · " + LocalTimestampFormatter.dialogueHeader(from: $0, isZh: zh) } ?? "v\(file.version)",
                        minHeight: 54,
                        leading: {
                            Image(systemName: "doc.text")
                                .font(.system(size: 17, weight: .light))
                                .foregroundStyle(store.accent.color)
                                .frame(width: 24)
                        }
                    ) {
                        selectedArtifact = file
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func notesSection(_ detail: WorkSessionDetailDTO) -> some View {
        let waiting = detail.spec?.pendingUpdates?.compactMap(\.text) ?? []
        let recorded = detail.spec?.confirmedNotes ?? []
        if !waiting.isEmpty || !recorded.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                MoriIOSSectionHeader(title: zh ? "你的补充" : "Your notes", isFirst: true)
                ForEach(Array(waiting.enumerated()), id: \.offset) { _, note in
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Text(note)
                            .font(.system(size: 14))
                            .foregroundStyle(MoriStyle.ink)
                            .lineSpacing(4)
                        Spacer(minLength: 0)
                        Text(zh ? "等待处理" : "Queued")
                            .font(.system(size: 12))
                            .foregroundStyle(MoriStyle.quiet)
                    }
                }
                ForEach(Array(recorded.enumerated()), id: \.offset) { _, text in
                    Label(text, systemImage: "checkmark")
                        .font(.system(size: 13.5))
                        .foregroundStyle(MoriStyle.secondary)
                }
            }
        }
    }

    private func latestActivityRow(_ entry: WorkExecutionDTO) -> some View {
        let status = (entry.status ?? "unknown").lowercased()
        let done = status == "completed" || status == "succeeded" || status == "done"
        let label = done && zh ? "已" + actionName(entry) : actionName(entry) + " · " + workStatus(status, zh)
        return HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: done ? "checkmark" : "circle.dotted")
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(store.accent.color)
            Text(label)
                .font(.system(size: 13))
                .foregroundStyle(MoriStyle.secondary)
        }
    }

    private func activityLogSection(_ entries: [WorkExecutionDTO]) -> some View {
        let ordered = entries.enumerated().sorted { lhs, rhs in
            let a = lhs.element.createdAt ?? ""
            let b = rhs.element.createdAt ?? ""
            if a != b { return a < b }
            return lhs.offset < rhs.offset
        }.map(\.element)
        let collapsedCount = ordered.count > 15 && !showAllExecutions ? (ordered.count - 12) : 0
        let visibleEntries = collapsedCount > 0 ? Array(ordered.suffix(12)) : ordered

        return VStack(alignment: .leading, spacing: 10) {
            Button {
                ChromaticHaptics.soft()
                if still { logOpen.toggle() }
                else { withAnimation(.easeOut(duration: 0.18)) { logOpen.toggle() } }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 11, weight: .medium))
                        .rotationEffect(.degrees(logOpen ? 90 : 0))
                    Text(zh ? "执行过程" : "Execution timeline")
                    Text("\(ordered.count)").monospacedDigit()
                    Spacer()
                }
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(MoriStyle.quiet)
                .frame(minHeight: 36)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if logOpen {
                VStack(alignment: .leading, spacing: 8) {
                    if collapsedCount > 0 {
                        Button {
                            ChromaticHaptics.soft()
                            if still { showAllExecutions = true }
                            else { withAnimation(.easeOut(duration: 0.18)) { showAllExecutions = true } }
                        } label: {
                            HStack(spacing: 6) {
                                Image(systemName: "ellipsis.circle")
                                    .font(.system(size: 12.5))
                                Text(zh ? "展开全部 \(ordered.count) 步（隐藏前 \(collapsedCount) 步）" : "Show all \(ordered.count) steps (\(collapsedCount) hidden)")
                            }
                            .font(.system(size: 12.5, weight: .medium))
                            .foregroundStyle(store.accent.textColor)
                            .frame(maxWidth: .infinity, minHeight: 36)
                            .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        }
                        .buttonStyle(.plain)
                    }

                    ForEach(visibleEntries) { entry in
                        executionStepCard(entry)
                    }
                }
            }
        }
    }

    private func executionStepCard(_ entry: WorkExecutionDTO) -> some View {
        let status = (entry.status ?? "unknown").lowercased()
        let targetText = executionTargetText(entry)
        let outputText = executionResultText(entry)
        let isExpanded = expandedExecutionIds.contains(entry.id)
        let canToggleExpand = (outputText?.count ?? 0) > 72
            || (outputText?.contains("\n") == true)
            || (targetText?.count ?? 0) > 72
        let stamp = formatStepTimestamp(entry.updatedAt ?? entry.createdAt)

        return VStack(alignment: .leading, spacing: 7) {
            HStack(alignment: .center, spacing: 8) {
                executionStatusIcon(status)
                    .frame(width: 16, height: 16)

                Text(actionName(entry))
                    .font(.system(size: 13.5, weight: .medium))
                    .foregroundStyle(MoriStyle.ink)
                    .lineLimit(1)

                if entry.sideEffect == true {
                    Text(zh ? "外部" : "External")
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(MoriStyle.quiet)
                        .padding(.horizontal, 6).padding(.vertical, 1.5)
                        .background(MoriStyle.bubble, in: Capsule())
                }

                Spacer(minLength: 4)

                if !stamp.isEmpty {
                    Text(stamp)
                        .font(.system(size: 11.5, design: .monospaced))
                        .monospacedDigit()
                        .foregroundStyle(MoriStyle.quiet)
                }
            }

            if let targetText, !targetText.isEmpty {
                Text(verbatim: targetText)
                    .font(.system(size: 12.5, design: .monospaced))
                    .foregroundStyle(MoriStyle.ink)
                    .lineLimit(isExpanded ? nil : 2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 9).padding(.vertical, 6)
                    .background(MoriStyle.canvas, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .textSelection(.enabled)
            }

            if let error = entry.errorText?.trimmingCharacters(in: .whitespacesAndNewlines), !error.isEmpty {
                Text(error)
                    .font(.system(size: 12))
                    .foregroundStyle(MoriStyle.danger)
                    .lineSpacing(3)
                    .lineLimit(isExpanded ? nil : 3)
                    .textSelection(.enabled)
            } else if let outputText, !outputText.isEmpty {
                Text(verbatim: outputText)
                    .font(.system(size: 12, design: .monospaced))
                    .foregroundStyle(MoriStyle.secondary)
                    .lineSpacing(3)
                    .lineLimit(isExpanded ? nil : 2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .textSelection(.enabled)
            }

            if canToggleExpand {
                HStack(spacing: 4) {
                    Spacer()
                    Text(isExpanded ? (zh ? "收起" : "Less") : (zh ? "展开详情" : "More"))
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(store.accent.textColor)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 10).padding(.horizontal, 12)
        .background(MoriStyle.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .contentShape(Rectangle())
        .onTapGesture {
            guard canToggleExpand else { return }
            ChromaticHaptics.soft()
            let toggle = {
                if expandedExecutionIds.contains(entry.id) {
                    expandedExecutionIds.remove(entry.id)
                } else {
                    expandedExecutionIds.insert(entry.id)
                }
            }
            if still { toggle() }
            else { withAnimation(.easeOut(duration: 0.16)) { toggle() } }
        }
    }

    @ViewBuilder
    private func executionStatusIcon(_ status: String) -> some View {
        switch status {
        case "completed", "succeeded", "done":
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 13.5))
                .foregroundStyle(store.accent.color)
        case "running", "pending", "in_progress":
            if still {
                Image(systemName: "circle.dotted")
                    .font(.system(size: 13.5))
                    .foregroundStyle(store.accent.color)
            } else {
                ProgressView()
                    .controlSize(.mini)
                    .tint(store.accent.color)
            }
        case "failed", "rejected", "error", "cancelled":
            Image(systemName: "xmark.circle.fill")
                .font(.system(size: 13.5))
                .foregroundStyle(MoriStyle.danger)
        case "awaiting_approval", "unknown":
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 13))
                .foregroundStyle(store.accent.color)
        case "paused":
            Image(systemName: "pause.circle.fill")
                .font(.system(size: 13.5))
                .foregroundStyle(MoriStyle.quiet)
        default:
            Image(systemName: "circle")
                .font(.system(size: 12))
                .foregroundStyle(MoriStyle.quiet)
        }
    }

    private func formatStepTimestamp(_ raw: String?) -> String {
        guard let date = LocalTimestampFormatter.parse(raw) else { return "" }
        let tz = TimeZone.current
        if Self.secondTimestampFormatter.timeZone != tz {
            Self.secondTimestampFormatter.timeZone = tz
        }
        return Self.secondTimestampFormatter.string(from: date)
    }

    private func executionTargetText(_ entry: WorkExecutionDTO) -> String? {
        guard let args = entry.args, !args.isEmpty else { return nil }
        for key in ["command", "CommandLine", "commandLine", "cmd", "script"] {
            if let value = nonEmptyString(args[key]) {
                if let extraArgs = args["args"]?.arrayValue?.compactMap(\.stringValue), !extraArgs.isEmpty {
                    return ([value] + extraArgs).joined(separator: " ")
                }
                return value
            }
        }
        for key in ["path", "filePath", "file", "target", "AbsolutePath", "TargetFile", "workspacePath"] {
            if let value = nonEmptyString(args[key]) { return value }
        }
        for key in ["paths", "locations"] {
            if let list = args[key]?.arrayValue, !list.isEmpty {
                let items = list.compactMap { item -> String? in
                    if let s = nonEmptyString(item) { return s }
                    if let p = nonEmptyString(item.objectValue?["path"]) { return p }
                    return nil
                }
                if !items.isEmpty {
                    let head = items.prefix(3).joined(separator: ", ")
                    return items.count > 3 ? "\(head) (+\(items.count - 3))" : head
                }
            }
        }
        for key in ["url", "Url", "query", "Query", "pattern", "search", "selector"] {
            if let value = nonEmptyString(args[key]) { return value }
        }
        if let title = nonEmptyString(args["title"]),
           title != entry.toolName,
           title != actionName(entry) {
            return title
        }
        return nil
    }

    private func executionResultText(_ entry: WorkExecutionDTO) -> String? {
        guard let result = entry.result else { return nil }
        switch result {
        case .string(let s):
            let clean = s.trimmingCharacters(in: .whitespacesAndNewlines)
            return clean.isEmpty ? nil : clean
        case .object(let dict):
            for key in ["preview", "output", "stdout", "text", "summary", "content", "message", "result", "stderr"] {
                if let s = nonEmptyString(dict[key]) { return s }
            }
            if let nested = dict["output"]?.objectValue {
                for key in ["preview", "stdout", "text", "summary", "content", "message"] {
                    if let s = nonEmptyString(nested[key]) { return s }
                }
            }
            let pairs = dict.keys.sorted().compactMap { key -> String? in
                guard let val = dict[key], let formatted = compactJSONSummary(val), !formatted.isEmpty else { return nil }
                return "\(key): \(formatted)"
            }
            let joined = pairs.prefix(4).joined(separator: " · ")
            return joined.isEmpty ? nil : joined
        case .array(let arr):
            let strings = arr.compactMap { nonEmptyString($0) }
            if !strings.isEmpty { return strings.prefix(4).joined(separator: "\n") }
            return arr.isEmpty ? nil : (zh ? "\(arr.count) 项结果" : "\(arr.count) items")
        case .number(let n):
            return String(n)
        case .bool, .null:
            return nil
        }
    }

    private func nonEmptyString(_ value: JSONValue?) -> String? {
        guard let raw = value?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
            return nil
        }
        return raw
    }

    private func compactJSONSummary(_ value: JSONValue) -> String? {
        switch value {
        case .string(let s):
            let clean = s.trimmingCharacters(in: .whitespacesAndNewlines)
            return clean.isEmpty ? nil : String(clean.prefix(120))
        case .number(let n):
            return n.rounded() == n ? String(Int(n)) : String(n)
        case .bool(let b):
            return b ? "true" : "false"
        case .array(let a):
            return a.isEmpty ? nil : "[\(a.count)]"
        case .object(let o):
            return o.isEmpty ? nil : "{\(o.count)}"
        case .null:
            return nil
        }
    }

    private func controlsSection(_ detail: WorkSessionDetailDTO, work: SessionDTO, isPaused: Bool, pending: [ApprovalDTO]) -> some View {
        let waitingDevice = detail.spec?.isWaitingForDevice == true
        let needsReply = detail.spec?.pendingClarification != nil
        let note = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let blocked = !pending.isEmpty
            || detail.factCard?.status == "unknown"
            || detail.executions?.contains(where: { $0.status == "awaiting_approval" }) == true
        let suspended = store.restorePaused || store.backgroundPaused
        let prompt = needsReply ? (zh ? "回复 Alcor…" : "Reply to Alcor…") : (zh ? "补充要求…" : "Add instructions…")
        let canResume = !(waitingDevice || blocked || suspended || (note.isEmpty && needsReply))

        return VStack(alignment: .leading, spacing: 12) {
            if isPaused && waitingDevice {
                Text(zh ? "目标设备重新上线后将自动续跑；若设备已在线请点击上方「立即续跑」。" : "Resumes automatically when the target device comes online, or tap Drain now above.")
                    .font(.system(size: 12.5))
                    .foregroundStyle(MoriStyle.secondary)
            } else if isPaused && (blocked || suspended) {
                Text(blocked
                     ? (zh ? "请先核实或确认待处理的操作。" : "Review pending actions first.")
                     : (zh ? "后台任务已全局暂停。" : "Background work is paused."))
                    .font(.system(size: 12.5))
                    .foregroundStyle(MoriStyle.secondary)
            }

            if !(isPaused && waitingDevice) {
                HStack(alignment: .bottom, spacing: 8) {
                    TextField(
                        prompt,
                        text: $draft,
                        prompt: Text(prompt).foregroundStyle(MoriStyle.quiet),
                        axis: .vertical
                    )
                    .textFieldStyle(.plain)
                    .font(.system(size: 15))
                    .foregroundStyle(MoriStyle.ink)
                    .focused($composing)
                    .lineLimit(1...5)
                    .padding(.vertical, 6)

                    if !note.isEmpty && !isPaused {
                        Button {
                            ChromaticHaptics.light()
                            control("update", note: draft)
                        } label: {
                            Image(systemName: "arrow.up")
                                .font(.system(size: 14, weight: .semibold))
                                .foregroundStyle(MoriStyle.canvas)
                                .frame(width: 30, height: 30)
                                .background(store.accent.color, in: Circle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(zh ? "提交补充" : "Send instructions")
                    }
                }
                .padding(.leading, 14).padding(.trailing, 8).padding(.vertical, 6)
                .background(
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .fill(composing ? MoriStyle.canvas : MoriStyle.composer)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .strokeBorder(composing ? MoriStyle.line : .clear, lineWidth: 0.7)
                )

                Button {
                    ChromaticHaptics.light()
                    if isPaused {
                        control("resume", note: note.isEmpty ? nil : draft)
                    } else {
                        control("pause")
                    }
                } label: {
                    HStack(spacing: 7) {
                        if isBusy {
                            ProgressView().controlSize(.small).tint(MoriStyle.canvas)
                        } else {
                            Image(systemName: isPaused ? "play.fill" : "pause.fill")
                                .font(.system(size: 13))
                        }
                        Text(isPaused
                             ? (note.isEmpty ? (zh ? "继续任务" : "Resume task") : (zh ? "提交并继续" : "Send & resume"))
                             : (zh ? "暂停任务" : "Pause task"))
                            .font(.system(size: 15, weight: .medium))
                    }
                    .frame(maxWidth: .infinity)
                    .frame(height: 45)
                    .foregroundStyle((isPaused ? canResume : true) ? MoriStyle.canvas : MoriStyle.quiet)
                    .background(
                        (isPaused ? canResume : true) ? MoriStyle.ink : MoriStyle.bubble,
                        in: RoundedRectangle(cornerRadius: 14, style: .continuous)
                    )
                }
                .buttonStyle(.plain)
                .disabled(isPaused ? !canResume : false)
            }

            Button {
                ChromaticHaptics.light()
                confirmCancel = true
            } label: {
                Text(zh ? "取消任务" : "Cancel task")
                    .font(.system(size: 14))
                    .foregroundStyle(MoriStyle.quiet)
                    .frame(maxWidth: .infinity)
                    .frame(height: 40)
            }
            .buttonStyle(.plain)
            .confirmationDialog(
                zh ? "确定取消任务？已执行的操作不会撤销。" : "Cancel this task? Completed actions won’t be undone.",
                isPresented: $confirmCancel,
                titleVisibility: .visible
            ) {
                Button(zh ? "取消任务" : "Cancel task", role: .destructive) {
                    control("cancel")
                }
            }
        }
        .padding(.top, 8)
        .disabled(isBusy || !store.connectionState.isConnected || detail.session.status != work.status)
    }

    private func load(silent: Bool, deferForTransition: Bool = false) async {
        if detail != nil && !store.connectionState.isConnected {
            loading = false
            return
        }
        if !silent { loading = true }
        if deferForTransition {
            try? await Task.sleep(for: .milliseconds(280))
            guard !Task.isCancelled else { return }
        }
        await store.loadWorkSessionDetail(taskId)
        loading = false
    }

    private func control(_ action: String, note: String? = nil) {
        Task {
            guard let result = await store.controlWorkSession(taskId, action: action, note: note) else { return }
            effects = result.disclosedSideEffects ?? []
            if let note, draft == note { draft = "" }
        }
    }

    private func toolName(_ raw: String?) -> String {
        guard let raw else { return zh ? "任务操作" : "Task action" }
        return zh ? ToolDisplayHelper.friendlyTitle(for: raw) : raw.replacingOccurrences(of: "_", with: " ")
    }

    private func actionName(_ entry: WorkExecutionDTO) -> String {
        let raw = (entry.toolName ?? "").lowercased()
        let kind = (entry.args?["kind"]?.stringValue ?? "").lowercased()

        if raw == "workspace_list"
            || (raw == "workspace_read" && entry.args?["action"]?.stringValue == "list")
            || raw == "list_dir" {
            return zh ? "查看目录" : "List files"
        }
        if kind == "execute" || kind == "shell" || kind == "terminal"
            || ["execute", "shell", "terminal", "command", "bash", "run_command", "acp:execute", "acp:shell", "acp:terminal"].contains(raw)
            || raw.hasSuffix("_command")
            || entry.args?["command"]?.stringValue != nil
            || entry.args?["CommandLine"]?.stringValue != nil
            || entry.args?["cmd"]?.stringValue != nil {
            return zh ? "执行命令" : "Run command"
        }
        if kind == "read" || ["read", "read_file", "view_file", "workspace_read", "acp:read"].contains(raw) {
            return zh ? "读取文件" : "Read file"
        }
        if kind == "edit" || kind == "write"
            || ["edit", "write", "write_file", "workspace_write", "patch", "replace", "acp:edit", "acp:write"].contains(raw) {
            return zh ? "修改文件" : "Edit file"
        }
        if kind == "delete" || ["delete", "workspace_delete", "acp:delete"].contains(raw) {
            return zh ? "删除文件" : "Delete file"
        }
        if kind == "search" || ["search", "grep", "grep_search", "ripgrep", "find_by_name", "acp:search"].contains(raw) {
            return zh ? "搜索代码" : "Search code"
        }
        if raw == "web_search" { return zh ? "联网检索" : "Web search" }
        if raw == "web_fetch" || kind == "fetch" { return zh ? "抓取网页" : "Fetch page" }
        if raw == "browser_read" { return zh ? "浏览网页" : "Read page" }
        if raw == "browser_act" { return zh ? "网页操作" : "Browser action" }
        if raw == "memory_search" { return zh ? "检索记忆" : "Search memory" }
        if raw == "memory_write" || raw == "memory_record" { return zh ? "记录记忆" : "Save memory" }

        let cleaned = raw.hasPrefix("acp:") ? String(raw.dropFirst(4))
            : (raw.hasPrefix("acp_") ? String(raw.dropFirst(4)) : (entry.toolName ?? ""))
        if !cleaned.isEmpty {
            return toolName(cleaned)
        }
        return zh ? "执行步骤" : "Step"
    }
}

// MARK: - Sheet: Routines (定时任务)

struct MoriIOSRoutinesSheet: View {
    @ObservedObject var store: CompanionStore
    let router: MoriIOSRouter

    @State private var editor: RoutineEditorTarget?
    @State private var pendingDelete: RoutineDTO?

    private var zh: Bool { store.language == .zh }

    var body: some View {
        MoriIOSSheetScaffold(
            title: zh ? "定时任务" : "Routines",
            onClose: { router.dismissSheet() },
            trailing: {
                MoriIconButton(symbol: "plus", label: zh ? "新建定时任务" : "New routine") {
                    editor = RoutineEditorTarget(routine: nil)
                }
            }
        ) { gutter in
            VStack(alignment: .leading, spacing: 6) {
                if store.routines.isEmpty {
                    MoriIOSEmptyState(
                        message: zh ? "还没有定时任务" : "No routines yet",
                        accent: store.accent.color,
                        actionTitle: zh ? "新建定时任务" : "Create routine"
                    ) {
                        editor = RoutineEditorTarget(routine: nil)
                    }
                } else {
                    let activeWorkSessionIds: Set<String> = Set(
                        store.workSessions.lazy.filter { $0.status == "active" }.map(\.id)
                    )
                    ForEach(store.routines) { routine in
                        routineRow(routine, isActive: routine.lastWorkSessionId.map { activeWorkSessionIds.contains($0) } ?? false)
                    }
                }
            }
            .padding(.horizontal, gutter)
            .padding(.top, 8)
            .padding(.bottom, 22)
        }
        .task {
            if !store.routines.isEmpty {
                try? await Task.sleep(for: .milliseconds(280))
                guard !Task.isCancelled else { return }
            }
            await store.refreshRoutines()
        }
        .sheet(item: $editor) { target in
            RoutineEditorSheet(store: store, routine: target.routine)
        }
        .confirmationDialog(
            zh ? "删除这个定时任务？" : "Delete this routine?",
            isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }),
            titleVisibility: .visible
        ) {
            if let target = pendingDelete {
                Button(zh ? "删除" : "Delete", role: .destructive) {
                    Task { _ = await store.deleteRoutine(target) }
                    pendingDelete = nil
                }
            }
        }
    }

    private func routineRow(_ routine: RoutineDTO, isActive active: Bool) -> some View {
        let busy = store.busyRoutineIds.contains(routine.id)

        return VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 12) {
                Button {
                    ChromaticHaptics.soft()
                    editor = RoutineEditorTarget(routine: routine)
                } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(routine.title)
                            .font(.system(size: 15.5, weight: .medium))
                            .foregroundStyle(MoriStyle.ink)
                            .lineLimit(2)
                        Text(routine.schedule.summary(zh))
                            .font(.system(size: 12.5))
                            .foregroundStyle(MoriStyle.secondary)
                        Text(routine.runSummary(zh))
                            .font(.system(size: 12))
                            .foregroundStyle(MoriStyle.quiet)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                Toggle(routine.title, isOn: Binding(
                    get: { routine.enabled },
                    set: { _ in Task { await store.toggleRoutine(routine) } }
                ))
                .labelsHidden()
                .tint(store.accent.color)
            }

            HStack(spacing: 14) {
                Button {
                    ChromaticHaptics.light()
                    Task { await store.runRoutineNow(routine) }
                } label: {
                    HStack(spacing: 5) {
                        if busy { ProgressView().controlSize(.mini) }
                        else { Image(systemName: "play.fill").font(.system(size: 10)) }
                        Text(zh ? "立即运行" : "Run now")
                    }
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(active || store.restorePaused || store.backgroundPaused ? MoriStyle.quiet : store.accent.textColor)
                    .frame(minHeight: 32)
                }
                .buttonStyle(.plain)
                .disabled(active || store.restorePaused || store.backgroundPaused)

                Button {
                    ChromaticHaptics.soft()
                    editor = RoutineEditorTarget(routine: routine)
                } label: {
                    Text(zh ? "编辑" : "Edit")
                        .font(.system(size: 12.5))
                        .foregroundStyle(MoriStyle.secondary)
                        .frame(minHeight: 32)
                }
                .buttonStyle(.plain)

                Spacer(minLength: 0)

                Button {
                    ChromaticHaptics.soft()
                    pendingDelete = routine
                } label: {
                    Text(zh ? "删除" : "Delete")
                        .font(.system(size: 12.5))
                        .foregroundStyle(MoriStyle.quiet)
                        .frame(minHeight: 32)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.vertical, 12)
        .disabled(busy || !store.connectionState.isConnected)
    }
}
#endif

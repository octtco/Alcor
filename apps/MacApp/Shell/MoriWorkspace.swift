import SwiftUI

enum MoriWorkFilter: Int, CaseIterable {
    case all, waiting, running, history

    func title(_ zh: Bool) -> String {
        (zh ? ["全部", "待确认", "进行中", "历史"] : ["All", "Review", "Ongoing", "History"])[rawValue]
    }
}

struct MoriWorkBoard {
    enum Key: Hashable { case approval(String), task(String) }
    var filter = MoriWorkFilter.all
    var selection: Key?
    var drafts: [String: String] = [:]
}

enum MoriWorkItem: Identifiable {
    case approval(ApprovalDTO), task(SessionDTO)

    var id: MoriWorkBoard.Key {
        switch self {
        case .approval(let item): return .approval(item.id)
        case .task(let task): return .task(task.id)
        }
    }
    var timestamp: String? {
        switch self {
        case .approval(let item): return item.createdAt
        case .task(let task): return task.updatedAt ?? task.createdAt
        }
    }
    var phase: MoriWorkFilter {
        switch self {
        case .approval(let item): return item.status == "pending" ? .waiting : .history
        case .task(let task):
            switch task.status {
            case "active", "running", "paused", "planned", "pending": return .running
            case "awaiting_approval", "unknown": return .waiting
            default: return .history
            }
        }
    }
    var paused: Bool {
        if case .task(let task) = self { return task.status == "paused" }
        return false
    }
    var title: String {
        switch self {
        case .approval(let item): return item.reminderDraft == nil ? item.title : item.summary
        case .task(let task): return task.title
        }
    }
    var symbol: String {
        switch self {
        case .approval(let item):
            if item.reminderDraft != nil { return "bell" }
            if item.isIdentityProposal { return "doc.text" }
            return item.isUnknownSideEffect ? "questionmark.circle" : "hand.raised"
        case .task(let task):
            switch task.status {
            case "active", "running": return "circle.dotted"
            case "paused": return "pause.circle"
            case "completed": return "checkmark.circle"
            case "cancelled": return "minus.circle"
            default: return "exclamationmark.circle"
            }
        }
    }
    func status(_ zh: Bool) -> String {
        switch self {
        case .task(let task): return workStatus(task.status, zh)
        case .approval(let item):
            if item.details?["cancelled"]?.boolValue == true { return zh ? "已取消" : "Cancelled" }
            if item.status == "pending" { return item.isUnknownSideEffect ? (zh ? "待核实" : "Verify") : (zh ? "待确认" : "Review") }
            if item.reminderDraft != nil, let status = item.details?["executionStatus"]?.stringValue {
                if status == "completed" { return zh ? "已确认" : "Confirmed" }
                return workStatus(status, zh)
            }
            switch item.status {
            case "rejected": return item.reminderDraft == nil ? (zh ? "已拒绝" : "Rejected") : (zh ? "已跳过" : "Skipped")
            case "approved_failed": return zh ? "执行失败" : "Failed"
            case "approved_unknown": return zh ? "待核实" : "Verify"
            case "resolved": return zh ? "已核实" : "Verified"
            case "expired": return zh ? "已过期" : "Expired"
            default: return workStatus(item.status, zh)
            }
        }
    }
}

struct MoriWorkList {
    struct Section: Identifiable {
        let id: String
        let rows: [MoriWorkItem]
    }
    let sections: [Section]
    let visible: [MoriWorkItem]
    let current: MoriWorkItem?

    init(approvals: [ApprovalDTO], tasks: [SessionDTO], board: MoriWorkBoard, zh: Bool) {
        let items = (approvals.map(MoriWorkItem.approval) + tasks.map(MoriWorkItem.task))
            .sorted { ($0.timestamp ?? "") > ($1.timestamp ?? "") }
        let history = items.filter { $0.phase == .history }
        if board.filter == .history {
            let days = Dictionary(grouping: history) { item -> Date in
                guard let date = LocalTimestampFormatter.parse(item.timestamp) else { return .distantPast }
                return Calendar.current.startOfDay(for: date)
            }
            sections = days.keys.sorted(by: >).map { day in
                let label: String
                if Calendar.current.isDateInToday(day) { label = zh ? "今天" : "Today" }
                else if Calendar.current.isDateInYesterday(day) { label = zh ? "昨天" : "Yesterday" }
                else if day == .distantPast { label = zh ? "更早" : "Earlier" }
                else { label = day.formatted(.dateTime.year().month().day()) }
                return Section(id: label, rows: days[day] ?? [])
            }
        } else {
            var groups: [Section] = []
            for filter in [MoriWorkFilter.waiting, .running] where board.filter == .all || board.filter == filter {
                var rows = items.filter { $0.phase == filter }
                if filter == .running { rows = rows.filter { !$0.paused } + rows.filter(\.paused) }
                if !rows.isEmpty { groups.append(Section(id: filter.title(zh), rows: rows)) }
            }
            if board.filter == .all && !history.isEmpty {
                let recent = Array(history.prefix(3))
                let finished = recent.allSatisfy { item in
                    switch item {
                    case .task(let task): return task.status == "completed"
                    case .approval(let a): return a.status == "resolved" || (a.status == "approved" && a.reminderDraft == nil)
                        || (a.details?["executionStatus"]?.stringValue == "completed" && a.details?["cancelled"]?.boolValue != true)
                    }
                }
                groups.append(Section(id: zh ? (finished ? "最近完成" : "最近处理") : "Recent history", rows: recent))
            }
            sections = groups
        }
        visible = sections.flatMap(\.rows)
        // Keep an open result visible even after it moves out of the current filter.
        current = items.first { $0.id == board.selection } ?? visible.first
    }
}

struct MoriWorkspace: View {
    @ObservedObject var store: CompanionStore
    @Binding var board: MoriWorkBoard
    let list: MoriWorkList
    let inset: CGFloat
    let inspecting: Bool
    let reveal: () -> Void
    @Environment(\.recordMoriVisit) private var visit
    @State private var schedules = false
    private var zh: Bool { store.language == .zh }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                filters
                Spacer(minLength: 6)
                ViewThatFits(in: .horizontal) {
                    Text(Date.now, format: .dateTime.month().day().weekday(.wide)).fixedSize()
                        .font(.system(size: 11.5)).foregroundStyle(MoriStyle.quiet).padding(.trailing, 10)
                    Color.clear.frame(width: 0)
                }
                MoriIconButton(symbol: "calendar.badge.clock", label: zh ? "定时任务" : "Routines") { schedules = true }
            }.frame(height: 52).padding(.horizontal, inset)
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 23) {
                        if store.restorePaused { recovery }
                        if list.visible.isEmpty { empty }
                        ForEach(list.sections) { section in
                            VStack(alignment: .leading, spacing: 0) {
                                caption(section).frame(height: 29)
                                ForEach(section.rows) { item in
                                    MoriWorkRow(store: store, item: item, selected: inspecting && list.current?.id == item.id) {
                                        board.selection = item.id
                                        if case .task(let id) = item.id { visit(.work(id)) }
                                        reveal()
                                    }.id(item.id)
                                }
                            }
                        }
                    }.padding(.horizontal, inset).padding(.top, 8).padding(.bottom, 28)
                }
                .id(board.filter)
                .onChange(of: board.selection, initial: true) { _, id in
                    if let id, list.visible.contains(where: { $0.id == id }) { proxy.scrollTo(id) }
                }
            }
        }
        .task { store.unseenWorkNoticeIds.removeAll(); await store.refreshRoutines() }
        .sheet(isPresented: $schedules) { MoriRoutines(store: store) }
    }

    private var filters: some View {
        MoriTabs(titles: MoriWorkFilter.allCases.map { $0.title(zh) }, index: board.filter.rawValue, accent: store.accent.color) { i in
            select(MoriWorkFilter.allCases[i])
        }.fixedSize().padding(.leading, -4)
    }

    private func select(_ filter: MoriWorkFilter) {
        guard filter != board.filter else { return }
        board.filter = filter
        board.selection = nil
    }

    private func caption(_ section: MoriWorkList.Section) -> some View {
        let past = section.rows.first?.phase == .history
        let paused = section.rows.filter(\.paused).count
        return HStack(spacing: 7) {
            if paused < section.rows.count {
                Text(section.id)
                if !past { Text("\(section.rows.count - paused)").monospacedDigit() }
            }
            if paused > 0 {
                if paused < section.rows.count { Text("·") }
                Text(zh ? "已暂停" : "Paused")
                Text("\(paused)").monospacedDigit()
            }
            Spacer()
            if past && board.filter == .all {
                Button { select(.history) } label: {
                    HStack(spacing: 5) {
                        Text(zh ? "查看全部" : "View all")
                        Image(systemName: "chevron.right").font(.system(size: 9))
                    }
                }.buttonStyle(.plain)
            }
        }.font(.system(size: 12.5)).foregroundStyle(MoriStyle.quiet)
    }
    private var empty: some View {
        VStack(spacing: 14) {
            Text(emptyText).font(.system(size: 14)).foregroundStyle(MoriStyle.secondary)
            if board.filter != .all {
                Button(zh ? "返回全部" : "Show all") { select(.all) }.buttonStyle(.plain).foregroundStyle(MoriStyle.quiet)
            } else if !store.connectionState.isConnected {
                Button(zh ? "重新连接" : "Reconnect") { Task { await store.bootstrapAndConnect() } }.buttonStyle(.plain)
            }
        }.frame(maxWidth: .infinity).padding(.top, 106)
    }
    private var emptyText: String {
        if !store.connectionState.isConnected { return zh ? "暂时无法连接工作区" : "Workspace offline" }
        switch board.filter {
        case .all: return zh ? "暂时没有任务" : "No tasks yet"
        case .waiting: return zh ? "没有待确认的事项" : "Nothing to review"
        case .running: return zh ? "没有进行中的任务" : "No ongoing tasks"
        case .history: return zh ? "还没有历史记录" : "No history yet"
        }
    }
    private var recovery: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(zh ? "数据库恢复后，后台任务已暂停" : "Background work paused after restore")
            if let reason = store.restorePausedReason { Text(reason).foregroundStyle(MoriStyle.secondary) }
            Button(zh ? "解除暂停" : "Resume") { Task { await store.clearRestorePause() } }
                .buttonStyle(.plain).foregroundStyle(store.accent.color).disabled(store.isUpdatingSystemState)
        }
    }
}

private struct MoriWorkRow: View {
    @ObservedObject var store: CompanionStore
    let item: MoriWorkItem
    let selected: Bool
    let open: () -> Void
    @State private var hover = false
    @Environment(\.accessibilityReduceMotion) private var still
    private var zh: Bool { store.language == .zh }
    private var subtitle: String {
        switch item {
        case .approval(let a):
            if a.reminderDraft != nil { return item.phase == .waiting ? (zh ? "确认提醒时间" : "Review reminder") : item.status(zh) }
            if item.phase == .history { return item.status(zh) + " · " + a.summary }
            return a.summary
        case .task(let task):
            let summary = taskSummary(task)
            if task.status == "completed", let summary { return summary }
            return [item.status(zh), summary].compactMap { $0 }.joined(separator: " · ")
        }
    }
    private func taskSummary(_ task: SessionDTO) -> String? {
        if task.dataClass != "restricted", let json = task.taskSpecJson,
           let spec = try? JSONDecoder().decode(WorkTaskSpecDTO.self, from: Data(json.utf8)) {
            if item.paused, let reason = spec.pendingClarification?.question ?? spec.pauseReason { return reason }
            if let goal = spec.goal, goal != task.title, !goal.isEmpty { return goal }
        }
        if let file = store.workArtifacts.first(where: { $0.sessionId == task.id }) {
            return file.title.hasPrefix(task.title) ? (zh ? "查看产出报告" : "View report") : file.title
        }
        guard item.phase != .history else { return nil }
        return LocalTimestampFormatter.dialogueHeader(from: item.timestamp, isZh: zh)
    }
    private var active: Bool {
        if case .task(let task) = item { return task.status == "active" }
        return false
    }
    var body: some View {
        HStack(spacing: 0) {
            Button(action: open) {
                HStack(spacing: 11) {
                    Image(systemName: item.symbol).font(.system(size: 17, weight: .light)).frame(width: 28)
                        .foregroundStyle(selected || hover ? store.accent.color : MoriStyle.secondary)
                        .rotationEffect(.degrees(hover && !still ? -5 : 0))
                    VStack(alignment: .leading, spacing: 4) {
                        Text(item.title).font(.system(size: 14, weight: item.phase == .history ? .regular : .medium))
                        Text(subtitle).font(.system(size: 12)).foregroundStyle(MoriStyle.secondary)
                    }.lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                    trailing.font(.system(size: 11.75)).monospacedDigit().foregroundStyle(MoriStyle.quiet)
                }.frame(height: 59).contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : []).help(item.title)
            if case .task(let task) = item, task.status == "active" {
                MoriIconButton(symbol: "pause", label: zh ? "暂停任务" : "Pause task") {
                    Task { await store.controlWorkSession(task.id, action: "pause") }
                }.disabled(!store.connectionState.isConnected || store.busyWorkSessionIds.contains(task.id))
            }
        }.padding(.horizontal, 9)
        .background(selected ? MoriStyle.bubble : hover ? MoriStyle.surface : .clear, in: RoundedRectangle(cornerRadius: 12))
        .padding(.vertical, 1).padding(.horizontal, -9)
        .onHover { hover = $0 }.animation(still ? nil : .easeOut(duration: 0.17), value: hover)
    }
    @ViewBuilder private var trailing: some View {
        if case .approval(let a) = item, let draft = a.reminderDraft, a.status == "pending" {
            if let date = store.reminderDates[a.id] ?? LocalTimestampFormatter.parse(draft["dueIso"]?.stringValue) {
                Text(date, format: .dateTime.month().day().hour().minute()).fixedSize()
            }
        } else if item.phase == .history {
            Text(LocalTimestampFormatter.timeOnly(from: item.timestamp))
        } else if active {
            MoriPulse(accent: selected || hover ? store.accent.color : MoriStyle.quiet)
        }
        if !active {
            Image(systemName: "chevron.right").font(.system(size: 10, weight: .light))
                .opacity(item.phase != .history || hover || selected ? 1 : 0)
        }
    }
}

private struct MoriPulse: View {
    let accent: Color
    @Environment(\.accessibilityReduceMotion) private var still
    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 16, paused: still)) { timeline in
            Canvas { context, _ in
                let t = still ? 0 : timeline.date.timeIntervalSinceReferenceDate * 4
                for i in 0..<10 {
                    let n = [1, 1, 2, 3, 4, 3, 2, 1, 2, 1][i]
                    let opacity = 0.54 + 0.34 * sin(t - Double(i) * 0.65)
                    for j in 0..<n {
                        let y = 9 + Double(j) * 4 - Double(n - 1) * 2
                        context.fill(Path(ellipseIn: CGRect(x: Double(i * 4), y: y, width: 2, height: 2)), with: .color(accent.opacity(opacity)))
                    }
                }
            }
        }.frame(width: 38, height: 20).accessibilityHidden(true)
    }
}

private struct MoriRoutines: View {
    @ObservedObject var store: CompanionStore
    @Environment(\.dismiss) private var dismiss
    @State private var editor: RoutineEditorTarget?
    private var zh: Bool { store.language == .zh }

    var body: some View {
        VStack(spacing: 16) {
            HStack {
                Text(zh ? "定时任务" : "Routines").font(.system(size: 16, weight: .medium))
                Spacer()
                MoriIconButton(symbol: "plus", label: zh ? "新建定时任务" : "New routine") { editor = RoutineEditorTarget(routine: nil) }
                MoriIconButton(symbol: "xmark", label: zh ? "关闭" : "Close") { dismiss() }
            }
            ScrollView {
                LazyVStack(spacing: 16) {
                    if store.routines.isEmpty {
                        Button(zh ? "新建定时任务" : "Create a routine") { editor = RoutineEditorTarget(routine: nil) }
                            .buttonStyle(.plain).foregroundStyle(MoriStyle.secondary).padding(.top, 90)
                    }
                    ForEach(store.routines) { routine in
                        let active = store.workSessions.contains { $0.id == routine.lastWorkSessionId && $0.status == "active" }
                        HStack(spacing: 15) {
                            Button { editor = RoutineEditorTarget(routine: routine) } label: {
                                VStack(alignment: .leading, spacing: 5) {
                                    Text(routine.title).font(.system(size: 14, weight: .medium))
                                    Text(routine.schedule.summary(zh)).foregroundStyle(MoriStyle.secondary)
                                    Text(routine.runSummary(zh)).foregroundStyle(MoriStyle.quiet)
                                }.font(.system(size: 12)).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                            }.buttonStyle(.plain)
                            Toggle(routine.title, isOn: Binding(get: { routine.enabled }, set: { _ in Task { await store.toggleRoutine(routine) } }))
                                .labelsHidden().toggleStyle(.switch).controlSize(.small)
                            Button(zh ? "立即运行" : "Run now") { Task { await store.runRoutineNow(routine) } }
                                .buttonStyle(.plain).disabled(active || store.restorePaused || store.backgroundPaused)
                        }.disabled(store.busyRoutineIds.contains(routine.id) || !store.connectionState.isConnected)
                    }
                }
            }
        }.padding(22).frame(width: 480, height: 390).background(MoriStyle.canvas)
        .sheet(item: $editor) { RoutineEditorSheet(store: store, routine: $0.routine) }
    }
}

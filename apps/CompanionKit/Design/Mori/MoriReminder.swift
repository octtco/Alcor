import SwiftUI

enum MoriTime {
    static var earliest: Double { floor(Date().timeIntervalSince1970 / 60) + 1 }
    static let latest = 4_223_371_679.0
    static func valid(_ minute: Double) -> Double { min(latest, max(earliest, minute)) }
    static func span(_ width: Double) -> Double { width < 410 ? 180 : 360 }
    static func snap(_ minute: Double) -> Double { valid((minute / 5).rounded() * 5) }
    static func date(_ minute: Double) -> Date { Date(timeIntervalSince1970: minute * 60) }
    static var suggested: Date { date(snap(earliest + 59)) }
}

struct MoriNewReminder: View {
    @ObservedObject var store: CompanionStore
    var inSheet: Bool = false
    var onCreated: (() -> Void)? = nil
    @Environment(\.dismiss) private var dismiss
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
        let content = VStack(alignment: .leading, spacing: 20) {
            if !inSheet {
                HStack(spacing: 8) {
                    Image(systemName: "bell").font(.system(size: 14, weight: .light)).foregroundStyle(MoriStyle.secondary)
                    Text(zh ? "新建提醒" : "New reminder").font(.system(size: 14, weight: .medium))
                    Spacer()
                    MoriIconButton(symbol: "xmark", label: zh ? "关闭" : "Close") { dismiss() }
                }
            }
            TextField(zh ? "提醒我做什么…" : "Remind me to…", text: $title, axis: .vertical)
                .textFieldStyle(.plain).font(.system(size: 18)).focused($focused).lineLimit(1...3)
            MoriReminderClock(date: $date, accent: store.accent.color, zh: zh, large: true)
            if let error { Text(error).font(.system(size: 12)).foregroundStyle(MoriStyle.danger) }
            HStack(spacing: 15) {
                if busy { ProgressView().controlSize(.small) }
                else if clean.count > 160 { Text(zh ? "最多 160 字" : "160 characters max").foregroundStyle(MoriStyle.danger) }
                else if !futureEnough { Text(zh ? "请重新选择时间" : "Choose a future time").foregroundStyle(MoriStyle.secondary) }
                Spacer()
                Button(zh ? "取消" : "Cancel") { dismiss() }.keyboardShortcut(.cancelAction).foregroundStyle(MoriStyle.secondary)
                Button(action: submit) {
                    #if os(iOS)
                    Text(zh ? "确认提醒" : "Confirm")
                        .font(.system(size: 13.5, weight: .medium))
                        .padding(.horizontal, 16).frame(height: 37)
                        .foregroundStyle(valid ? MoriStyle.canvas : MoriStyle.quiet)
                        .background(valid ? MoriStyle.ink : MoriStyle.bubble, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
                    #else
                    Text(zh ? "确认提醒" : "Confirm").padding(.horizontal, 15).frame(height: 31)
                        .foregroundStyle(valid ? MoriStyle.canvas : MoriStyle.quiet)
                        .background(valid ? MoriStyle.ink : MoriStyle.bubble, in: Capsule())
                    #endif
                }.keyboardShortcut(.defaultAction).disabled(!valid)
            }.font(.system(size: 12.5)).buttonStyle(.plain)
        }
        .foregroundStyle(MoriStyle.ink)
        .padding(inSheet ? 20 : 24)

        #if os(macOS)
        content
            .frame(width: 418)
            .background(MoriStyle.canvas)
            .disabled(busy).interactiveDismissDisabled(busy).onAppear { focused = true }
            .onChange(of: store.serverURL) { dismiss() }
        #else
        content
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(MoriStyle.canvas)
            .disabled(busy).interactiveDismissDisabled(busy).onAppear { focused = true }
            .onChange(of: store.serverURL) { dismiss() }
        #endif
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
                if let onCreated { onCreated() } else { dismiss() }
                if !store.isHubOpen {
                    store.scrollToMessageRequest = (message.id, (store.scrollToMessageRequest?.nonce ?? 0) &+ 1)
                }
            } catch {
                if store.serverURL == base { self.error = error.localizedDescription }
            }
        }
    }
}

struct MoriReminderClock: View {
    @Binding var date: Date
    let accent: Color
    let zh: Bool
    var large = false
    @State private var precise = false

    private func dayPrefix(for d: Date) -> String? {
        let cal = Calendar.current
        if cal.isDateInToday(d) { return zh ? "今天" : "Today" }
        if cal.isDateInTomorrow(d) { return zh ? "明天" : "Tomorrow" }
        if let dayAfter = cal.date(byAdding: .day, value: 2, to: Date()), cal.isDate(d, inSameDayAs: dayAfter) {
            return zh ? "后天" : "In 2 days"
        }
        return nil
    }

    var body: some View {
        #if os(macOS)
        VStack(alignment: .leading, spacing: 10) {
            Button { precise.toggle() } label: {
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 5) {
                        if let prefix = dayPrefix(for: date) { Text("\(prefix) ·") }
                        Text(date, format: .dateTime.month().day().weekday())
                        Image(systemName: "chevron.down").font(.system(size: 9))
                    }.font(.system(size: 12)).foregroundStyle(MoriStyle.secondary)
                    Text(date, format: .dateTime.hour(.twoDigits(amPM: .omitted)).minute(.twoDigits))
                        .font(.system(size: large ? 36 : 28, weight: .regular)).monospacedDigit()
                }.contentShape(Rectangle())
            }.buttonStyle(.plain).help(zh ? "精确设置日期和时间" : "Set exact date and time")
            .popover(isPresented: $precise) {
                let minDate = MoriTime.date(MoriTime.earliest)
                VStack(alignment: .leading, spacing: 15) {
                    DatePicker(zh ? "日期" : "Date", selection: $date, in: minDate..., displayedComponents: .date)
                        .datePickerStyle(.graphical).labelsHidden()
                    HStack {
                        DatePicker(zh ? "时间" : "Time", selection: $date, in: minDate..., displayedComponents: .hourAndMinute).datePickerStyle(.field)
                        Spacer(minLength: 14)
                        Button(zh ? "完成" : "Done") { precise = false }.buttonStyle(.plain).foregroundStyle(accent)
                    }
                }.font(.system(size: 12.5)).padding(16).background(MoriStyle.elevated).tint(accent)
            }
            MoriRuler(date: $date, accent: accent, zh: zh)
        }
        #else
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Spacer(minLength: 0)
                Button {
                    ChromaticHaptics.soft()
                    precise = true
                } label: {
                    HStack(spacing: 4) {
                        if let prefix = dayPrefix(for: date) { Text("\(prefix) ·") }
                        Text(date, format: .dateTime.month().day())
                        Image(systemName: "chevron.down").font(.system(size: 10, weight: .medium))
                    }
                    .font(.system(size: 12.5))
                    .foregroundStyle(MoriStyle.secondary)
                    .frame(minHeight: 32)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            HStack(alignment: .center, spacing: 14) {
                Button {
                    ChromaticHaptics.soft()
                    precise = true
                } label: {
                    Text(date, format: .dateTime.hour(.twoDigits(amPM: .omitted)).minute(.twoDigits))
                        .font(.system(size: large ? 34 : 32, weight: .semibold))
                        .tracking(-1.4)
                        .monospacedDigit()
                        .foregroundStyle(MoriStyle.ink)
                        .frame(minHeight: 52)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                MoriRuler(date: $date, accent: accent, zh: zh)
                    .frame(maxWidth: .infinity)
            }
        }
        .sheet(isPresented: $precise) {
            MoriIOSExactTimeSheet(date: $date, accent: accent, zh: zh)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        #endif
    }
}

#if os(iOS)
private struct MoriIOSExactTimeSheet: View {
    @Binding var date: Date
    let accent: Color
    let zh: Bool
    @Environment(\.dismiss) private var dismiss
    @State private var showCalendar = false

    private var quickDays: [(offset: Int, label: String)] {
        [(0, zh ? "今天" : "Today"), (1, zh ? "明天" : "Tomorrow"), (2, zh ? "后天" : "Day after")]
    }

    private func isOffsetSelected(_ offset: Int) -> Bool {
        let cal = Calendar.current
        guard let target = cal.date(byAdding: .day, value: offset, to: Date()) else { return false }
        return cal.isDate(date, inSameDayAs: target)
    }

    private func selectDayOffset(_ offset: Int) {
        let cal = Calendar.current
        guard let targetDay = cal.date(byAdding: .day, value: offset, to: Date()) else { return }
        let time = cal.dateComponents([.hour, .minute], from: date)
        let day = cal.dateComponents([.year, .month, .day], from: targetDay)
        var merged = DateComponents()
        merged.year = day.year; merged.month = day.month; merged.day = day.day
        merged.hour = time.hour; merged.minute = time.minute
        if let candidate = cal.date(from: merged) {
            let minDate = MoriTime.date(MoriTime.earliest)
            date = max(minDate, candidate)
            ChromaticHaptics.soft()
        }
    }

    var body: some View {
        let minDate = MoriTime.date(MoriTime.earliest)
        ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .leading, spacing: 18) {
                HStack {
                    Text(zh ? "提醒时间" : "Reminder time")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(MoriStyle.ink)
                    Spacer()
                    Button {
                        showCalendar.toggle()
                    } label: {
                        Text(showCalendar ? (zh ? "收起日历" : "Hide calendar") : (zh ? "更多日期" : "More dates"))
                            .font(.system(size: 13))
                            .foregroundStyle(accent)
                    }
                    .buttonStyle(.plain)
                }

                HStack(spacing: 10) {
                    ForEach(quickDays, id: \.offset) { item in
                        let picked = isOffsetSelected(item.offset)
                        Button { selectDayOffset(item.offset) } label: {
                            Text(item.label)
                                .font(.system(size: 14, weight: picked ? .semibold : .regular))
                                .foregroundStyle(picked ? MoriStyle.canvas : MoriStyle.ink)
                                .frame(maxWidth: .infinity)
                                .frame(height: 40)
                                .background(picked ? MoriStyle.ink : MoriStyle.bubble, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        }
                        .buttonStyle(.plain)
                    }
                }

                if showCalendar {
                    DatePicker(zh ? "日期" : "Date", selection: $date, in: minDate..., displayedComponents: .date)
                        .datePickerStyle(.graphical)
                        .labelsHidden()
                        .tint(accent)
                }

                DatePicker(zh ? "时间" : "Time", selection: $date, in: minDate..., displayedComponents: .hourAndMinute)
                    .datePickerStyle(.wheel)
                    .labelsHidden()
                    .frame(maxWidth: .infinity)
                    .frame(height: 150)
                    .clipped()

                Button {
                    ChromaticHaptics.light()
                    dismiss()
                } label: {
                    Text(zh ? "完成" : "Done")
                        .font(.system(size: 15, weight: .medium))
                        .foregroundStyle(MoriStyle.canvas)
                        .frame(maxWidth: .infinity)
                        .frame(height: 46)
                        .background(MoriStyle.ink, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
                .buttonStyle(.plain)
            }
            .padding(22)
        }
        .scrollIndicators(.hidden)
        .background(MoriStyle.canvas.ignoresSafeArea())
        .tint(accent)
    }
}
#endif

struct MoriReminderCard: View {
    @ObservedObject var store: CompanionStore
    let approval: ApprovalDTO
    var inInspector = false
    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @AppStorage("mori.reduceMotion") private var appReduce = false
    @State private var confirmCancel = false
    @State private var cancelling = false
    @State private var settledReveal = true
    private var still: Bool { sysReduce || appReduce }
    private var zh: Bool { store.language == .zh }
    private var pending: Bool { approval.status == "pending" }
    private var busy: Bool { store.busyApprovalIds.contains(approval.id) }
    private var draft: [String: JSONValue] { approval.reminderDraft ?? [:] }
    private var deterministicFallback: Date {
        if let created = LocalTimestampFormatter.parse(approval.createdAt) {
            return MoriTime.date(MoriTime.snap(created.timeIntervalSince1970 / 60 + 60))
        }
        return MoriTime.suggested
    }
    private var date: Binding<Date> {
        Binding(get: { store.reminderDates[approval.id] ?? LocalTimestampFormatter.parse(draft["dueIso"]?.stringValue) ?? deterministicFallback },
                set: { store.reminderDates[approval.id] = $0 })
    }
    var body: some View {
        Group {
            if pending { editor.transition(.opacity.combined(with: .scale(scale: still ? 1 : 0.96, anchor: .leading))) }
            else if confirmCancel && approval.details?["canCancel"]?.boolValue == true { cancellation.transition(.opacity) }
            else { receipt.transition(.opacity) }
        }
        .animation(still ? nil : .easeInOut(duration: 0.34), value: pending)
        .onAppear {
            if store.reminderDates[approval.id] == nil {
                store.reminderDates[approval.id] = LocalTimestampFormatter.parse(draft["dueIso"]?.stringValue) ?? deterministicFallback
            }
        }
        .onChange(of: pending) { wasPending, nowPending in
            guard wasPending && !nowPending && !still else { settledReveal = true; return }
            settledReveal = false
            withAnimation(.easeOut(duration: 0.28).delay(0.14)) { settledReveal = true }
        }
    }

    private var editor: some View {
        let canConfirm = date.wrappedValue >= MoriTime.date(MoriTime.earliest) && !busy
        return VStack(alignment: .leading, spacing: 8) {
            if !inInspector {
                #if os(iOS)
                HStack(spacing: 7) {
                    Image(systemName: "bell")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundStyle(store.accent.color)
                    Text(approval.summary)
                        .font(.system(size: 14, weight: .medium))
                        .foregroundStyle(MoriStyle.ink)
                        .textSelection(.enabled)
                }
                #else
                Text(approval.summary).font(.system(size: 14)).textSelection(.enabled)
                #endif
            }
            if let notes = draft["notes"]?.stringValue, !notes.isEmpty { Text(notes).font(.caption).foregroundStyle(MoriStyle.secondary) }
            MoriReminderClock(date: date, accent: store.accent.color, zh: zh)
            HStack(spacing: 14) {
                if busy {
                    HStack(spacing: 5) {
                        ProgressView().controlSize(.mini)
                        Text(zh ? "提交中…" : "Saving…").foregroundStyle(MoriStyle.quiet)
                    }
                } else if date.wrappedValue < MoriTime.date(MoriTime.earliest) {
                    Text(zh ? "时间已过，请重新选择" : "Pick a future time").font(.caption).foregroundStyle(MoriStyle.danger)
                }
                Spacer(minLength: 0)
                Button(zh ? "跳过" : "Skip") {
                    ChromaticHaptics.light()
                    Task { await store.resolveApproval(approval, approve: false) }
                }
                .foregroundStyle(MoriStyle.quiet)
                #if os(iOS)
                .frame(minHeight: 38).padding(.horizontal, 8)
                #endif
                Button {
                    ChromaticHaptics.light()
                    store.reminderDates[approval.id] = date.wrappedValue
                    Task { await store.resolveApproval(approval, approve: true) }
                } label: {
                    #if os(iOS)
                    HStack(spacing: 5) {
                        Image(systemName: "checkmark").font(.system(size: 12, weight: .semibold))
                        Text(zh ? "确认提醒" : "Confirm")
                    }
                    .font(.system(size: 13.5, weight: .medium))
                    .padding(.horizontal, 15).frame(height: 37)
                    .foregroundStyle(canConfirm ? MoriStyle.canvas : MoriStyle.quiet)
                    .background(canConfirm ? MoriStyle.ink : MoriStyle.bubble, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
                    #else
                    Text(zh ? "确认提醒" : "Confirm").padding(.horizontal, 14).frame(height: 29)
                        .foregroundStyle(canConfirm ? MoriStyle.canvas : MoriStyle.quiet)
                        .background(canConfirm ? MoriStyle.ink : MoriStyle.bubble, in: Capsule())
                    #endif
                }.disabled(!canConfirm)
            }.buttonStyle(.plain).font(.system(size: 13))
        }.padding(.vertical, 6).frame(maxWidth: 452, alignment: .leading)
            .disabled(busy)
    }

    private var cancellation: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(zh ? "不再提醒你吗？" : "Stop this reminder?").font(.system(size: 14, weight: .medium))
            if !inInspector { Text(approval.summary).font(.system(size: 13.5)).lineLimit(3) }
            Text(zh ? "这条记录会保留在系统「提醒事项」里，标为已完成。" : "The entry stays in Reminders, marked as completed.")
                .font(.system(size: 12.5)).lineSpacing(4).foregroundStyle(MoriStyle.secondary)
            HStack(spacing: 18) {
                if cancelling { ProgressView().controlSize(.mini) }
                Spacer(minLength: 0)
                Button(zh ? "保留提醒" : "Keep reminder") { confirmCancel = false }.foregroundStyle(MoriStyle.secondary)
                Button(action: cancel) {
                    #if os(iOS)
                    Text(zh ? "不再提醒" : "Stop reminder").padding(.horizontal, 14).frame(height: 36)
                        .foregroundStyle(MoriStyle.canvas)
                        .background(MoriStyle.ink, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    #else
                    Text(zh ? "不再提醒" : "Stop reminder").padding(.horizontal, 13).frame(height: 29)
                        .foregroundStyle(MoriStyle.canvas).background(MoriStyle.ink, in: Capsule())
                    #endif
                }
            }.buttonStyle(.plain).font(.system(size: 12.5)).padding(.top, 3)
        }.frame(maxWidth: 452, alignment: .leading).disabled(cancelling)
    }

    private func cancel() {
        guard !cancelling, approval.details?["canCancel"]?.boolValue == true else { return }
        ChromaticHaptics.light()
        let base = store.serverURL
        cancelling = true
        Task {
            defer { cancelling = false; confirmCancel = false }
            do {
                let result = try await store.api.cancelReminder(baseURL: base, id: approval.id)
                guard store.serverURL == base else { return }
                if let index = store.approvals.firstIndex(where: { $0.id == result.id }) { store.approvals[index] = result }
                else { store.approvals.append(result) }
                if result.details?["cancelled"]?.boolValue != true {
                    store.showToast(zh ? "取消尚未确认，请在工作区核实。" : "Check cancellation in your workspace.")
                }
            } catch { store.showToast(error.localizedDescription) }
            await store.refreshInbox()
        }
    }

    private var receipt: some View {
        let outcome = approval.details?["executionStatus"]?.stringValue
        let ended = approval.details?["cancelled"]?.boolValue == true
        let done = outcome == "completed" && !ended
        let skipped = approval.status == "rejected"
        let duplicate = approval.details?["deduplicated"]?.boolValue == true
        let label: String = {
            if ended { return zh ? "已取消" : "Cancelled" }
            if let status = approval.details?["cancellationStatus"]?.stringValue {
                if status == "awaiting_approval" { return zh ? "取消待审批" : "Review cancellation" }
                if status == "failed" || status == "rejected" { return zh ? "取消失败" : "Could not cancel" }
                return zh ? "请核实取消结果" : "Check cancellation"
            }
            if approval.details?["verified"]?.boolValue == true { return zh ? "已核实创建" : "Verified" }
            if skipped { return zh ? "已跳过" : "Skipped" }
            if done { return duplicate ? (zh ? "已有同名提醒" : "Already exists") : (zh ? "已确认" : "Confirmed") }
            if outcome == "awaiting_approval" { return zh ? "请在工作区审批" : "Review in workspace" }
            if outcome == "failed" || outcome == "rejected" { return zh ? "创建失败" : "Not created" }
            return zh ? "请核实提醒状态" : "Check reminder status"
        }()
        let due = LocalTimestampFormatter.parse(approval.details?["dueIso"]?.stringValue)
        #if os(iOS)
        let receiptFont: CGFloat = 14
        #else
        let receiptFont: CGFloat = 13
        #endif
        return HStack(alignment: .firstTextBaseline, spacing: 7) {
            Image(systemName: done ? "checkmark" : "bell")
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(done ? store.accent.textColor : MoriStyle.quiet)
                .scaleEffect(settledReveal ? 1 : 0.65)
                .opacity(settledReveal ? 1 : 0)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 7) {
                    if !inInspector { Text(approval.summary).lineLimit(1) }
                    receiptStatus(due, label)
                }
                VStack(alignment: .leading, spacing: 4) {
                    if !inInspector { Text(approval.summary) }
                    receiptStatus(due, label)
                }
            }
            .opacity(settledReveal ? 1 : 0.35)
            if approval.details?["canCancel"]?.boolValue == true {
                Button(zh ? "取消提醒" : "Cancel reminder") { confirmCancel = true }
                    .buttonStyle(.plain).font(.system(size: 12)).foregroundStyle(MoriStyle.quiet).disabled(cancelling)
            } else if skipped || outcome == "failed" {
                Button(zh ? "重新调整" : "Reschedule") { store.showReminderPrompt = true }
                    .buttonStyle(.plain).font(.system(size: 12)).foregroundStyle(store.accent.textColor)
            }
        }.font(.system(size: receiptFont)).foregroundStyle(MoriStyle.secondary).help(approval.summary)
    }

    private func receiptStatus(_ due: Date?, _ label: String) -> some View {
        HStack(spacing: 5) {
            if let due {
                if Calendar.current.isDateInToday(due) {
                    Text(zh ? "今天" : "Today")
                } else if Calendar.current.isDateInTomorrow(due) {
                    Text(zh ? "明天" : "Tomorrow")
                } else {
                    Text(due, format: .dateTime.month().day())
                }
                Text(due, format: .dateTime.hour(.twoDigits(amPM: .omitted)).minute(.twoDigits))
                    .monospacedDigit().foregroundStyle(MoriStyle.ink)
                Text("·")
            }
            Text(label)
        }
    }
}

struct MoriRuler: View {
    @Binding var date: Date
    let accent: Color
    var zh: Bool = true
    @AppStorage("mori.multi") private var multi = true
    @AppStorage("mori.minimal") private var simple = false
    @AppStorage("mori.reduceMotion") private var appReduce = false
    @Environment(\.accessibilityReduceMotion) private var sysReduce
    @Environment(\.colorScheme) private var colorScheme
    @State private var p = 0.0
    @State private var origin: Double?
    @State private var initialMinute: Double?
    @State private var lean = 0.0
    @State private var faceLean = 0.0
    @State private var squashX = 1.0
    @State private var squashY = 1.0
    @State private var touchLift = 0.0
    @State private var edge = 0.0
    @State private var settleClock = MoriDisplayClock()
    @State private var edgeClock = MoriDisplayClock()
    @State private var wheelTask: Task<Void, Never>?
    @State private var wheeling = false
    @State private var dragged = false
    @State private var wheelOrigin: Double?
    #if os(macOS)
    @FocusState private var focus: Bool
    #endif
    private var still: Bool { sysReduce || appReduce }
    private var isDark: Bool { colorScheme == .dark }
    private var minute: Double { (date.timeIntervalSince1970 / 60).rounded(.down) }

    #if os(macOS)
    private static let rulerHeight: CGFloat = 86
    #else
    private static let rulerHeight: CGFloat = 82
    #endif

    var body: some View {
        let base = GeometryReader { geo in
            let width = max(1, geo.size.width), span = MoriTime.span(width)
            ZStack(alignment: .top) {
                Canvas { ctx, size in paint(&ctx, size: size, span: span) }
                    .allowsHitTesting(false)
                MoriMark().frame(width: 22, height: 22)
                    .rotationEffect(.degrees(6.0 + faceLean), anchor: .init(x: 0.5, y: 0.8))
                    .scaleEffect(x: squashX, y: squashY, anchor: .bottom)
                    .rotationEffect(.degrees(lean), anchor: .init(x: 0.5, y: 0.86))
                    .offset(y: -touchLift)
                    .padding(.top, simple ? 11 : 2)
                    .allowsHitTesting(false)
            }
            .contentShape(Rectangle())
            #if os(macOS)
            .gesture(DragGesture(minimumDistance: 0).onChanged { g in
                focus = true
                if origin == nil { settleClock.stop(); wheelTask?.cancel(); wheelTask = nil; wheeling = false; wheelOrigin = nil; origin = p; initialMinute = minute; squashX = 1; squashY = 1; dragged = false }
                guard dragged || abs(g.translation.width) >= 3 else { return }
                dragged = true
                let f = g.location.x / width
                edge = f < 0.04 ? 1 : f > 0.96 ? -1 : 0
                move((origin ?? p) - g.translation.width * span / width)
            }.onEnded { g in
                let delta = (g.startLocation.x / width - 0.5) * span
                let target = !dragged && abs(delta) >= 2.5 ? MoriTime.snap((origin ?? minute) + delta) : minute
                settle(target)
            })
            .overlay(MoriWheel { delta in
                guard origin == nil else { return }
                if !wheeling { wheelOrigin = minute }
                settleClock.stop(); wheelTask?.cancel(); wheeling = true; move(p + max(-60, min(60, delta / 2.4)))
                wheelTask = Task { @MainActor in
                    try? await Task.sleep(for: .milliseconds(150))
                    if !Task.isCancelled { settle(minute) }
                }
            })
            #else
            .overlay {
                MoriHorizontalTouchOverlay(
                    onTap: { pt in
                        let delta = (pt.x / width - 0.5) * span
                        let target = abs(delta) < 2.5 ? minute : MoriTime.snap(p + delta)
                        settle(target)
                    },
                    onDragBegan: { _ in
                        settleClock.stop(); wheelTask?.cancel(); wheelTask = nil
                        wheeling = false; wheelOrigin = nil
                        origin = p
                        initialMinute = minute
                        squashX = 1; squashY = 1
                        dragged = false
                        if !still {
                            withAnimation(.easeOut(duration: 0.18)) { touchLift = 7 }
                        }
                    },
                    onDragChanged: { loc, translation in
                        guard dragged || abs(translation.width) >= max(3, abs(translation.height)) else { return }
                        dragged = true
                        let f = loc.x / width
                        edge = f < 0.04 ? 1 : f > 0.96 ? -1 : 0
                        move((origin ?? p) - translation.width * span / width)
                    },
                    onDragEnded: { loc, _ in
                        let target: Double
                        if dragged {
                            target = minute
                        } else {
                            let delta = (loc.x / width - 0.5) * span
                            target = abs(delta) < 2.5 ? (initialMinute ?? minute) : MoriTime.snap((origin ?? minute) + delta)
                        }
                        settle(target)
                    },
                    onDragCancelled: {
                        let restore = initialMinute ?? minute
                        settleClock.stop(); edgeClock.stop(); wheelTask?.cancel(); wheelTask = nil
                        origin = nil; initialMinute = nil; edge = 0; lean = 0; faceLean = 0
                        touchLift = 0; squashX = 1; squashY = 1; dragged = false
                        p = restore
                        date = MoriTime.date(restore)
                    }
                )
            }
            #endif
        }
        .frame(height: Self.rulerHeight)
        .accessibilityElement(children: .ignore).accessibilityLabel(zh ? "提醒时间" : "Reminder time").accessibilityValue(date.formatted())
        .accessibilityAdjustableAction { settle(minute + ($0 == .increment ? 5 : -5)) }
        .onChange(of: date, initial: true) { if origin == nil && !wheeling && !settleClock.isRunning { p = minute } }
        .onChange(of: edge) { _, nextEdge in
            edgeClock.stop()
            guard nextEdge != 0 else { return }
            var last = MoriDisplayClock.now()
            edgeClock.start { now in
                guard let start = origin, edge != 0 else { return false }
                let step = edge * min(max(0, now - last), 0.04) * 75
                let clamped = MoriTime.valid(p + step)
                let applied = clamped - p
                origin = start + applied
                if applied != 0 { move(clamped) }
                last = now
                return true
            }
        }
        .onDisappear { settleClock.stop(); edgeClock.stop(); wheelTask?.cancel(); wheelTask = nil; origin = nil; initialMinute = nil; edge = 0; wheeling = false; wheelOrigin = nil; touchLift = 0 }

        #if os(macOS)
        base
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(accent.opacity(focus ? 0.42 : 0), lineWidth: 1.4))
            .focusable().focused($focus).focusEffectDisabled()
            .onKeyPress(keys: [.leftArrow, .rightArrow, .upArrow, .downArrow, .pageUp, .pageDown]) { key in
                let step = key.key == .pageUp || key.key == .pageDown ? 60.0 : key.modifiers.contains(.shift) ? 1 : 5
                let forward = key.key == .rightArrow || key.key == .upArrow || key.key == .pageUp
                settle(minute + (forward ? step : -step)); return .handled
            }
        #else
        base
        #endif
    }

    private func move(_ value: Double) {
        let nextP = MoriTime.valid(value)
        let delta = nextP - p
        if still {
            lean = 0; faceLean = 0
        } else if abs(delta) > 0.001 {
            let dir = delta > 0 ? 1.0 : -1.0
            lean = max(-15, min(15, lean * 0.52 + dir * min(15, abs(delta) * 2.4 + 6)))
            faceLean = max(-6, min(6, faceLean * 0.5 + dir * 6))
        }
        p = nextP
        let fineOrigin = wheelOrigin ?? initialMinute
        let next = fineOrigin.flatMap { abs(p - $0) < 2.5 ? $0 : nil } ?? MoriTime.snap(p)
        if next != minute {
            date = MoriTime.date(next)
            #if os(iOS)
            ChromaticHaptics.soft()
            #endif
        }
    }

    private func settle(_ value: Double) {
        let target = MoriTime.valid(value), start = p, began = MoriDisplayClock.now()
        settleClock.stop(); edgeClock.stop(); wheelTask?.cancel(); wheelTask = nil
        origin = nil; initialMinute = nil; edge = 0; lean = 0; faceLean = 0; wheeling = false; wheelOrigin = nil; dragged = false
        date = MoriTime.date(target)
        #if os(iOS)
        withAnimation(still ? nil : .easeOut(duration: 0.22)) { touchLift = 0 }
        ChromaticHaptics.soft()
        #endif
        if still { p = target; squashX = 1; squashY = 1; return }
        settleClock.start { now in
            let ms = max(0, now - began) * 1000
            let u = min(1, max(0, ms / 200))
            p = target + (start - target) * pow(1 - u, 3)
            // 320ms bounce: 1 -> (1.15, 0.88) -> (0.94, 1.08) -> 1
            let b = min(1, max(0, ms / 320))
            let (sx, sy) = bounceScale(at: b)
            squashX = sx; squashY = sy
            if ms >= 320 {
                p = target; squashX = 1; squashY = 1
                return false
            }
            return true
        }
    }

    private func smoothStep(_ x: Double) -> Double {
        let u = min(1, max(0, x))
        return u * u * (3 - 2 * u)
    }

    private func bounceScale(at t: Double) -> (Double, Double) {
        // Keyframes at 0.0 -> (1, 1), 0.33 -> (1.15, 0.88), 0.67 -> (0.94, 1.08), 1.0 -> (1, 1)
        if t < 1.0 / 3.0 {
            let k = smoothStep(t * 3.0)
            return (1.0 + 0.15 * k, 1.0 - 0.12 * k)
        } else if t < 2.0 / 3.0 {
            let k = smoothStep((t - 1.0 / 3.0) * 3.0)
            return (1.15 - 0.21 * k, 0.88 + 0.20 * k)
        } else {
            let k = smoothStep((t - 2.0 / 3.0) * 3.0)
            return (0.94 + 0.06 * k, 1.08 - 0.08 * k)
        }
    }

    private func paint(_ ctx: inout GraphicsContext, size: CGSize, span: Double) {
        let w = size.width
        #if os(iOS)
        let base = size.height - 19
        let maxH = base - 25
        #else
        let base = size.height - 23
        let maxH = base - 29
        #endif
        let mid = w / 2.0
        let unitPx = w / span
        let step = w > 500 || span == 180 ? 5 : 10
        let fullWidth = min(7.5, max(2.0, unitPx * Double(step) * 0.64))
        let ww = simple ? min(3.0, fullWidth) : fullWidth
        let first = Int(floor((p - span / 2) / Double(step))) * step
        let earliest = MoriTime.earliest
        let mono = multi ? [] : MoriSkyWavePalette.monoRamp(accent: accent, isDark: isDark)
        let tzOffsetMin = Double(TimeZone.current.secondsFromGMT(for: MoriTime.date(p)) / 60)
        let localCenter = p + tzOffsetMin

        for n in stride(from: first, through: first + Int(span) + step, by: step) {
            let a = Double(n)
            let x = mid + (a - p) * unitPx
            guard a >= earliest, a <= MoriTime.latest, x > 1, x < w - 1 else { continue }
            let u = x / w
            let d = abs(x - mid) / max(1.0, mid)
            let fade = min(1.0, max(0.08, (1.0 - d) * 3.2 + 0.11))
            let localA = a + tzOffsetMin
            let beat = sin(localA * 0.034 + 1.9) * 0.135 + sin(localA * 0.068) * 0.052
            let amp = simple
                ? 0.22 + 0.35 * exp(-d * 7) + (n % 30 == 0 ? 0.18 : 0)
                : min(1.0, max(0.06, 0.105 + (1.0 - pow(d, 1.6)) * (0.55 + beat) + 0.34 * exp(-d * 7)))
            let ht = max(2.0, maxH * amp)
            let top = base - ht
            let upperColor = MoriSkyWavePalette.ink(time: localA, u: u, multi: multi, mono: mono, isDark: isDark)
            let barPath = Path(roundedRect: CGRect(x: x - ww / 2, y: top, width: ww, height: ht), cornerRadius: ww / 2)

            if simple {
                let quietTick = Color(hex: isDark ? 0x57565E : 0xDBDBE2)
                ctx.fill(barPath, with: .color((a <= p ? upperColor : quietTick).opacity(fade)))
            } else {
                ctx.fill(barPath, with: .color(upperColor.opacity(fade)))
                let altColor = MoriSkyWavePalette.ink(
                    time: localA + 94.0,
                    u: min(1.0, u + 150.0 / max(1.0, w)),
                    multi: multi,
                    mono: mono,
                    isDark: isDark
                )
                var clipped = ctx
                clipped.clip(to: barPath)
                let h1 = ht * (0.35 + 0.22 * cos(localA * 0.037))
                clipped.fill(
                    Path(CGRect(x: x - ww / 2, y: base - h1, width: ww, height: h1 + 1)),
                    with: .color(altColor.opacity(fade))
                )
                let h2 = ht * (0.15 + 0.10 * cos(localA * 0.064))
                clipped.fill(
                    Path(CGRect(x: x - ww / 2, y: base - h2, width: ww, height: h2 + 1)),
                    with: .color(altColor.opacity(fade * 0.58))
                )

                // Exact ruler.js micro-square dust above flanking capsules
                if d < 0.88 && abs(x - mid) > 25 {
                    for k in 1...3 {
                        let rVal = (sin(localA * 27.11 + Double(k) * 91.5) + 1.0) * 0.5
                        guard rVal >= 0.29 else { continue }
                        let sq = (0.6 + rVal) * 1.23
                        let py = top - Double(k) * (2.5 + rVal * 4.2)
                        ctx.fill(
                            Path(CGRect(x: x - sq / 2, y: py - sq / 2, width: sq, height: sq)),
                            with: .color(upperColor.opacity(fade * (0.9 - 0.2 * Double(k))))
                        )
                    }
                }
            }

            let local = n + Int(tzOffsetMin)
            if local % 60 == 0 && x > 14 && x < w - 14 {
                #if os(iOS)
                let time = String(format: "%02d", ((local / 60) % 24 + 24) % 24)
                ctx.draw(Text(time).font(.system(size: 11, weight: .medium)).foregroundColor(MoriStyle.quiet.opacity(min(1.0, 0.38 + fade))), at: CGPoint(x: x, y: size.height - 6))
                #else
                let time = String(format: "%02d:00", ((local / 60) % 24 + 24) % 24)
                ctx.draw(Text(time).font(.system(size: 10.5)).foregroundColor(MoriStyle.quiet.opacity(min(1.0, 0.38 + fade))), at: CGPoint(x: x, y: base + 14))
                #endif
            }
        }

        // Exact ruler.js 4 concave four-point sparkle stars
        if !simple {
            let stars: [(Double, Double, Double)] = [
                (0.22, 0.43, 6.0),
                (0.34, 0.18, 4.0),
                (0.67, 0.23, 7.0),
                (0.84, 0.55, 4.0),
            ]
            for (fx, fy, sz) in stars {
                let sx = w * fx
                let sy = 9.0 + fy * maxH
                let col = MoriSkyWavePalette.ink(
                    time: localCenter + (fx - 0.5) * span,
                    u: fx,
                    multi: multi,
                    mono: mono,
                    isDark: isDark
                )
                MoriSkyWavePalette.drawStar(&ctx, at: CGPoint(x: sx, y: sy), radius: sz * 0.78, color: col)
            }
        }
    }
}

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
        VStack(alignment: .leading, spacing: 20) {
            HStack(spacing: 8) {
                Image(systemName: "bell").font(.system(size: 14, weight: .light)).foregroundStyle(MoriStyle.secondary)
                Text(zh ? "新建提醒" : "New reminder").font(.system(size: 14, weight: .medium))
                Spacer()
                MoriIconButton(symbol: "xmark", label: zh ? "关闭" : "Close") { dismiss() }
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
                    Text(zh ? "确认提醒" : "Confirm").padding(.horizontal, 15).frame(height: 31)
                        .foregroundStyle(valid ? MoriStyle.canvas : MoriStyle.quiet)
                        .background(valid ? MoriStyle.ink : MoriStyle.bubble, in: Capsule())
                }.keyboardShortcut(.defaultAction).disabled(!valid)
            }.font(.system(size: 12.5)).buttonStyle(.plain)
        }
        .foregroundStyle(MoriStyle.ink).padding(24).frame(width: 418).background(MoriStyle.canvas)
        .disabled(busy).interactiveDismissDisabled(busy).onAppear { focused = true }
        .onChange(of: store.serverURL) { dismiss() }
    }

    private func submit() {
        guard !busy, valid else { return }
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
                dismiss()
                if !store.isHubOpen {
                    store.scrollToMessageRequest = (message.id, (store.scrollToMessageRequest?.nonce ?? 0) &+ 1)
                }
            } catch {
                if store.serverURL == base { self.error = error.localizedDescription }
            }
        }
    }
}

private struct MoriReminderClock: View {
    @Binding var date: Date
    let accent: Color
    let zh: Bool
    var large = false
    @State private var precise = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button { precise.toggle() } label: {
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 5) {
                        if Calendar.current.isDateInToday(date) { Text(zh ? "今天 ·" : "Today ·") }
                        else if Calendar.current.isDateInTomorrow(date) { Text(zh ? "明天 ·" : "Tomorrow ·") }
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
    }
}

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
            if !inInspector { Text(approval.summary).font(.system(size: 14)).textSelection(.enabled) }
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
                Button(zh ? "跳过" : "Skip") { Task { await store.resolveApproval(approval, approve: false) } }
                    .foregroundStyle(MoriStyle.quiet)
                Button {
                    store.reminderDates[approval.id] = date.wrappedValue
                    Task { await store.resolveApproval(approval, approve: true) }
                } label: {
                    Text(zh ? "确认提醒" : "Confirm").padding(.horizontal, 14).frame(height: 29)
                        .foregroundStyle(canConfirm ? MoriStyle.canvas : MoriStyle.quiet)
                        .background(canConfirm ? MoriStyle.ink : MoriStyle.bubble, in: Capsule())
                }.disabled(!canConfirm)
            }.buttonStyle(.plain).font(.system(size: 12))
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
                    Text(zh ? "不再提醒" : "Stop reminder").padding(.horizontal, 13).frame(height: 29)
                        .foregroundStyle(MoriStyle.canvas).background(MoriStyle.ink, in: Capsule())
                }
            }.buttonStyle(.plain).font(.system(size: 12)).padding(.top, 3)
        }.frame(maxWidth: 350, alignment: .leading).disabled(cancelling)
    }

    private func cancel() {
        guard !cancelling, approval.details?["canCancel"]?.boolValue == true else { return }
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
        return HStack(alignment: .firstTextBaseline, spacing: 7) {
            Image(systemName: done ? "checkmark" : "bell")
                .font(.system(size: 11, weight: .medium))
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
                    .buttonStyle(.plain).font(.system(size: 11.5)).foregroundStyle(MoriStyle.quiet).disabled(cancelling)
            } else if skipped || outcome == "failed" {
                Button(zh ? "重新调整" : "Reschedule") { store.showReminderPrompt = true }
                    .buttonStyle(.plain).font(.system(size: 11.5)).foregroundStyle(store.accent.textColor)
            }
        }.font(.system(size: 13)).foregroundStyle(MoriStyle.secondary).help(approval.summary)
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
    @State private var p = 0.0
    @State private var origin: Double?
    @State private var lean = 0.0
    @State private var squash = 0.0
    @State private var edge = 0.0
    @State private var motion: Task<Void, Never>?
    @State private var wheeling = false
    @State private var dragged = false
    @State private var wheelOrigin: Double?
    @FocusState private var focus: Bool
    private var still: Bool { sysReduce || appReduce }
    private var minute: Double { (date.timeIntervalSince1970 / 60).rounded(.down) }

    var body: some View {
        GeometryReader { geo in
            let width = max(1, geo.size.width), span = MoriTime.span(width)
            ZStack(alignment: .top) {
                Canvas { ctx, size in paint(&ctx, size: size, span: span) }
                MoriMark(accent: accent).frame(width: 22, height: 22)
                    .scaleEffect(x: 1 + squash, y: 1 - squash, anchor: .bottom)
                    .rotationEffect(.degrees(lean), anchor: .bottom).padding(.top, 3)
            }
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 0).onChanged { g in
                focus = true
                if origin == nil { motion?.cancel(); wheeling = false; wheelOrigin = nil; origin = p; squash = 0; dragged = false }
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
                motion?.cancel(); wheeling = true; move(p + max(-60, min(60, delta / 2.4)))
                motion = Task { @MainActor in
                    try? await Task.sleep(for: .milliseconds(150))
                    if !Task.isCancelled { settle(minute) }
                }
            })
        }
        .frame(height: 86)
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(accent.opacity(focus ? 0.42 : 0), lineWidth: 1.4))
        .focusable().focused($focus).focusEffectDisabled()
        .accessibilityElement(children: .ignore).accessibilityLabel(zh ? "提醒时间" : "Reminder time").accessibilityValue(date.formatted())
        .accessibilityAdjustableAction { settle(minute + ($0 == .increment ? 5 : -5)) }
        .onKeyPress(keys: [.leftArrow, .rightArrow, .upArrow, .downArrow, .pageUp, .pageDown]) { key in
            let step = key.key == .pageUp || key.key == .pageDown ? 60.0 : key.modifiers.contains(.shift) ? 1 : 5
            let forward = key.key == .rightArrow || key.key == .upArrow || key.key == .pageUp
            settle(minute + (forward ? step : -step)); return .handled
        }
        .onChange(of: date, initial: true) { if origin == nil && !wheeling && motion == nil { p = minute } }
        .task(id: edge) {
            guard edge != 0 else { return }
            var last = ProcessInfo.processInfo.systemUptime
            while !Task.isCancelled && origin != nil {
                try? await Task.sleep(for: .milliseconds(16))
                guard !Task.isCancelled, let start = origin else { break }
                let now = ProcessInfo.processInfo.systemUptime
                let step = edge * min(now - last, 0.04) * 75
                let clamped = MoriTime.valid(p + step)
                let applied = clamped - p
                origin = start + applied
                if applied != 0 { move(clamped) }
                last = now
            }
        }.onDisappear { motion?.cancel(); motion = nil; origin = nil; edge = 0; wheeling = false; wheelOrigin = nil }
    }

    private func move(_ value: Double) {
        let nextP = MoriTime.valid(value)
        let delta = nextP - p
        if still {
            lean = 0
        } else if abs(delta) > 0.001 {
            lean = max(-15, min(15, lean * 0.52 + delta * 2.4))
        }
        p = nextP
        let next = wheelOrigin.flatMap { abs(p - $0) < 2.5 ? $0 : nil } ?? MoriTime.snap(p)
        if next != minute { date = MoriTime.date(next) }
    }

    private func settle(_ value: Double) {
        let target = MoriTime.valid(value), start = p, began = ProcessInfo.processInfo.systemUptime
        motion?.cancel(); origin = nil; edge = 0; lean = 0; wheeling = false; wheelOrigin = nil
        date = MoriTime.date(target)
        if still { p = target; motion = nil; return }
        motion = Task { @MainActor in
            while !Task.isCancelled {
                let ms = (ProcessInfo.processInfo.systemUptime - began) * 1000
                p = target + (start - target) * pow(max(0, 1 - ms / 200), 3)
                squash = 0.20 * sin(ms / 320 * 2 * .pi) * max(0, 1 - ms / 320)
                if ms >= 320 { motion = nil; break }
                try? await Task.sleep(for: .milliseconds(12))
            }
        }
    }

    private func paint(_ ctx: inout GraphicsContext, size: CGSize, span: Double) {
        let w = size.width, base = size.height - 23, step = w > 500 || span == 180 ? 5 : 10
        let first = Int(floor((p - span / 2) / Double(step))) * step
        let earliest = MoriTime.earliest
        let colors: [Color] = [accent, Color(hex: 0x8774FA), Color(hex: 0x529BFF), Color(hex: 0xE674A8), Color(hex: 0xF69962)]
        for n in stride(from: first, through: first + Int(span) + step, by: step) {
            let a = Double(n), x = w / 2 + (a - p) * w / span
            guard a >= earliest, a <= MoriTime.latest, x > 0, x < w else { continue }
            let d = abs(x - w / 2) / (w / 2), fade = min(1, (1 - d) * 3.2 + 0.11)
            let beat = sin(a * 0.034 + 1.9) * 0.135 + sin(a * 0.068) * 0.052
            let amp = simple ? 0.22 + 0.35 * exp(-d * 7) + (n % 30 == 0 ? 0.18 : 0) : 0.105 + (1 - pow(d, 1.6)) * (0.55 + beat) + 0.34 * exp(-d * 7)
            let h = (base - 29) * min(1, max(0.06, amp))
            let bw = simple ? 3 : min(7.5, w / span * Double(step) * 0.64)
            let tone = multi ? colors[abs(n / 45) % colors.count] : accent
            let bar = Path(roundedRect: CGRect(x: x - bw / 2, y: base - h, width: bw, height: h), cornerRadius: bw / 2)
            ctx.fill(bar, with: .linearGradient(Gradient(colors: [tone.opacity(fade), accent.opacity(0.38 * fade)]), startPoint: CGPoint(x: x, y: base - h), endPoint: CGPoint(x: x, y: base)))
            if !simple && !still && d < 0.86 && abs(x - w / 2) > 23 {
                for j in 1...3 {
                    let f = (sin(a * 27.11 + Double(j) * 91.5) + 1) / 2
                    if f > 0.29 {
                        let r = 0.9 + 1.5 * f
                        ctx.fill(Path(ellipseIn: CGRect(x: x + sin(a) * 2, y: base - h - f * 20, width: r, height: r)), with: .color(tone.opacity(fade * f)))
                    }
                }
            }
            let local = n + TimeZone.current.secondsFromGMT(for: MoriTime.date(a)) / 60
            if local % 60 == 0 && x > 15 && x < w - 15 {
                let time = String(format: "%02d:00", (local / 60) % 24)
                ctx.draw(Text(time).font(.system(size: 10.5)).foregroundColor(MoriStyle.quiet), at: CGPoint(x: x, y: base + 14))
            }
        }
    }
}

import Foundation
import Observation
#if os(iOS)
import QuartzCore
import UIKit
#elseif os(macOS)
import AppKit
#endif

/// Fine-grained observable store for high-frequency streaming tokens, live tool activities,
/// live reasoning, and live inline approvals.
///
/// Includes a VSync-aligned adaptive smooth reveal pacer (`CADisplayLink` 60Hz on iOS, 16ms cadence
/// on macOS) so bursty network/relay chunks glide onto screen smoothly with zero artificial lag
/// and 0% idle CPU when drained.
@MainActor
@Observable
public final class StreamingTurnStore {
    public var contentByMessage: [String: String] = [:]
    public var liveActivitiesByMessage: [String: [LiveToolActivityItem]] = [:]
    public var liveReasoningByMessage: [String: String] = [:]
    public var liveApprovalsByMessage: [String: [ApprovalDTO]] = [:]
    public private(set) var hasRunningLiveTool: Bool = false
    public private(set) var hasLiveApprovals: Bool = false
    public private(set) var mainStreamTick: UInt64 = 0
    public private(set) var sideStreamTickBySession: [String: UInt64] = [:]

    @ObservationIgnored private var pacedStreams: [String: PacedStreamState] = [:]
    @ObservationIgnored private var lastPacerTimestamp: Double = 0
    #if os(iOS)
    @ObservationIgnored nonisolated(unsafe) private var displayLink: CADisplayLink?
    @ObservationIgnored private var displayProxy: DisplayLinkProxy?
    #else
    @ObservationIgnored nonisolated(unsafe) private var pacerTask: Task<Void, Never>?
    #endif

    private struct PacedStreamState {
        var displayedText: String
        var pendingChars: [Character]
        var pendingHead: Int = 0
        var charBudget: Double = 0
        var sessionId: String
        var isMain: Bool

        var remainingCount: Int { pendingChars.count - pendingHead }

        mutating func appendPending(_ delta: String) {
            pendingChars.append(contentsOf: delta)
        }

        mutating func advance(by count: Int) {
            guard count > 0 else { return }
            let actual = min(count, remainingCount)
            guard actual > 0 else { return }
            let nextHead = pendingHead + actual
            displayedText.append(contentsOf: pendingChars[pendingHead..<nextHead])
            pendingHead = nextHead
            if pendingHead == pendingChars.count {
                pendingChars.removeAll(keepingCapacity: true)
                pendingHead = 0
            } else if pendingHead >= 256 {
                pendingChars.removeFirst(pendingHead)
                pendingHead = 0
            }
        }
    }

    #if os(iOS)
    private final class DisplayLinkProxy: NSObject {
        weak var owner: StreamingTurnStore?
        init(owner: StreamingTurnStore) { self.owner = owner }
        @objc func step(_ link: CADisplayLink) {
            MainActor.assumeIsolated {
                owner?.stepPacer(now: CACurrentMediaTime())
            }
        }
    }
    #endif

    public init() {}

    deinit {
        #if os(iOS)
        displayLink?.invalidate()
        #else
        pacerTask?.cancel()
        #endif
    }

    private var reduceMotionEnabled: Bool {
        #if os(iOS)
        return UIAccessibility.isReduceMotionEnabled || UserDefaults.standard.bool(forKey: "mori.reduceMotion")
        #elseif os(macOS)
        return NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        #else
        return false
        #endif
    }

    public func effectiveContent(for message: MessageDTO) -> String {
        guard message.status == "streaming", let live = contentByMessage[message.id] else {
            return message.content
        }
        return live
    }

    public func seedContentIfNeeded(messageId: String, initialContent: String) {
        if contentByMessage[messageId] == nil {
            contentByMessage[messageId] = initialContent
        }
    }

    public func setContent(_ text: String, for messageId: String, sessionId: String, isMain: Bool) {
        pacedStreams.removeValue(forKey: messageId)
        stopPacerIfIdle()
        if contentByMessage[messageId] != text {
            contentByMessage[messageId] = text
            bumpTick(sessionId: sessionId, isMain: isMain)
        }
    }

    public func appendDelta(_ delta: String, for messageId: String, baseContent: String, sessionId: String, isMain: Bool) {
        guard !delta.isEmpty else { return }

        // Respect Reduce Motion by rendering chunks immediately without character pacing.
        if reduceMotionEnabled {
            pacedStreams.removeValue(forKey: messageId)
            stopPacerIfIdle()
            if var existing = contentByMessage[messageId] {
                existing += delta
                contentByMessage[messageId] = existing
            } else {
                contentByMessage[messageId] = baseContent + delta
            }
            bumpTick(sessionId: sessionId, isMain: isMain)
            return
        }

        var state = pacedStreams[messageId] ?? PacedStreamState(
            displayedText: contentByMessage[messageId] ?? baseContent,
            pendingChars: [],
            sessionId: sessionId,
            isMain: isMain
        )
        state.sessionId = sessionId
        state.isMain = isMain
        let wasEmpty = state.displayedText.isEmpty && state.remainingCount == 0
        state.appendPending(delta)

        // Zero time-to-first-visible-character: reveal the first 1-2 characters immediately
        // when transitioning out of the thinking indicator, then glide the remainder at 60Hz.
        if wasEmpty && state.remainingCount > 0 {
            let initialStep = min(2, state.remainingCount)
            state.advance(by: initialStep)
            contentByMessage[messageId] = state.displayedText
            bumpTick(sessionId: sessionId, isMain: isMain)
        } else if state.remainingCount <= 2 {
            // Tiny 1-2 char steady trickle can render immediately with zero buffering delay.
            state.advance(by: state.remainingCount)
            contentByMessage[messageId] = state.displayedText
            bumpTick(sessionId: sessionId, isMain: isMain)
        }

        if state.remainingCount > 0 {
            pacedStreams[messageId] = state
            ensurePacerRunning()
        } else {
            pacedStreams.removeValue(forKey: messageId)
            stopPacerIfIdle()
        }
    }

    private func ensurePacerRunning() {
        #if os(iOS)
        guard displayLink == nil else { return }
        lastPacerTimestamp = CACurrentMediaTime()
        let proxy = DisplayLinkProxy(owner: self)
        let link = CADisplayLink(target: proxy, selector: #selector(DisplayLinkProxy.step(_:)))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 60, preferred: 60)
        link.add(to: .main, forMode: .common)
        displayProxy = proxy
        displayLink = link
        #else
        guard pacerTask == nil else { return }
        lastPacerTimestamp = ProcessInfo.processInfo.systemUptime
        pacerTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(16))
                guard let self, !Task.isCancelled else { return }
                self.stepPacer(now: ProcessInfo.processInfo.systemUptime)
                if self.pacedStreams.isEmpty {
                    self.pacerTask = nil
                    return
                }
            }
        }
        #endif
    }

    private func stopPacerIfIdle() {
        guard pacedStreams.isEmpty else { return }
        #if os(iOS)
        displayLink?.invalidate()
        displayLink = nil
        displayProxy = nil
        #else
        pacerTask?.cancel()
        pacerTask = nil
        #endif
    }

    private func stepPacer(now: Double) {
        let dt = min(0.05, max(0.008, now - lastPacerTimestamp))
        lastPacerTimestamp = now

        guard !pacedStreams.isEmpty else {
            stopPacerIfIdle()
            return
        }

        var finishedIds: [String] = []
        for messageId in Array(pacedStreams.keys) {
            guard var state = pacedStreams[messageId] else { continue }
            let remaining = state.remainingCount
            if remaining <= 0 {
                finishedIds.append(messageId)
                continue
            }

            // Adaptive drain target (~140ms) smooths network bursts into liquid 60Hz flow
            // while automatically accelerating for large code blocks or high-speed models.
            let targetCharsPerSec = min(960.0, max(44.0, Double(remaining) / 0.14))
            state.charBudget += targetCharsPerSec * dt
            var step = min(remaining, Int(state.charBudget.rounded(.down)))
            if step <= 0 {
                pacedStreams[messageId] = state
                continue
            }

            // Avoid stopping right on a half-closed inline syntax token (`**`, `` ` ``, `\`) when
            // the completing character is already buffered 1-2 chars ahead.
            if step < remaining {
                let tailChar = state.pendingChars[state.pendingHead + step - 1]
                if tailChar == "*" || tailChar == "`" || tailChar == "\\" || tailChar == "_" {
                    let nextChar = state.pendingChars[state.pendingHead + step]
                    if nextChar == tailChar || tailChar == "\\" {
                        step = min(remaining, step + 1)
                    }
                }
            }

            state.charBudget = max(0, state.charBudget - Double(step))
            state.advance(by: step)
            contentByMessage[messageId] = state.displayedText
            bumpTick(sessionId: state.sessionId, isMain: state.isMain)

            if state.remainingCount <= 0 {
                finishedIds.append(messageId)
            } else {
                pacedStreams[messageId] = state
            }
        }

        for id in finishedIds {
            pacedStreams.removeValue(forKey: id)
        }
        stopPacerIfIdle()
    }

    public func appendReasoning(_ delta: String, for messageId: String, sessionId: String, isMain: Bool) {
        guard !delta.isEmpty else { return }
        liveReasoningByMessage[messageId, default: ""] += delta
        bumpTick(sessionId: sessionId, isMain: isMain)
    }

    public func setReasoning(_ text: String, for messageId: String) {
        if liveReasoningByMessage[messageId] != text {
            liveReasoningByMessage[messageId] = text
        }
    }

    public func setActivities(_ items: [LiveToolActivityItem], for messageId: String, sessionId: String? = nil, isMain: Bool = false) {
        if liveActivitiesByMessage[messageId] != items {
            liveActivitiesByMessage[messageId] = items
            recomputeHasRunningLiveTool()
            if let sessionId { bumpTick(sessionId: sessionId, isMain: isMain) }
        }
    }

    public func setApprovals(_ items: [ApprovalDTO], for messageId: String, sessionId: String? = nil, isMain: Bool = false) {
        if liveApprovalsByMessage[messageId] != items {
            liveApprovalsByMessage[messageId] = items
            recomputeHasLiveApprovals()
            if let sessionId { bumpTick(sessionId: sessionId, isMain: isMain) }
        }
    }

    public func clear(messageId: String) {
        pacedStreams.removeValue(forKey: messageId)
        stopPacerIfIdle()
        if contentByMessage[messageId] != nil { contentByMessage.removeValue(forKey: messageId) }
        if liveActivitiesByMessage[messageId] != nil {
            liveActivitiesByMessage.removeValue(forKey: messageId)
            recomputeHasRunningLiveTool()
        }
        if liveReasoningByMessage[messageId] != nil { liveReasoningByMessage.removeValue(forKey: messageId) }
        if liveApprovalsByMessage[messageId] != nil {
            liveApprovalsByMessage.removeValue(forKey: messageId)
            recomputeHasLiveApprovals()
        }
    }

    public func clearAll() {
        pacedStreams.removeAll()
        stopPacerIfIdle()
        if !contentByMessage.isEmpty { contentByMessage.removeAll() }
        if !liveActivitiesByMessage.isEmpty { liveActivitiesByMessage.removeAll() }
        if !liveReasoningByMessage.isEmpty { liveReasoningByMessage.removeAll() }
        if !liveApprovalsByMessage.isEmpty { liveApprovalsByMessage.removeAll() }
        if hasRunningLiveTool { hasRunningLiveTool = false }
        if hasLiveApprovals { hasLiveApprovals = false }
    }

    public func clearContentForMessages(notInStreamingIds streamingIds: Set<String>) {
        clearStaleMessages(keepingActiveIds: streamingIds)
    }

    /// Clears stale entries across all 4 live maps (`contentByMessage`, `liveActivitiesByMessage`,
    /// `liveReasoningByMessage`, `liveApprovalsByMessage`) so turns that completed while offline
    /// never leave phantom live tool/reasoning/approval UI behind after reconnect or snapshot apply.
    public func clearStaleMessages(keepingActiveIds activeIds: Set<String>, scopedToMessageIds scope: Set<String>? = nil) {
        var allKeys = Set(contentByMessage.keys)
        allKeys.formUnion(pacedStreams.keys)
        allKeys.formUnion(liveActivitiesByMessage.keys)
        allKeys.formUnion(liveReasoningByMessage.keys)
        allKeys.formUnion(liveApprovalsByMessage.keys)

        var touchedActivities = false
        var touchedApprovals = false
        for id in allKeys where !activeIds.contains(id) {
            if let scope, !scope.contains(id) { continue }
            pacedStreams.removeValue(forKey: id)
            if contentByMessage[id] != nil { contentByMessage.removeValue(forKey: id) }
            if liveActivitiesByMessage[id] != nil {
                liveActivitiesByMessage.removeValue(forKey: id)
                touchedActivities = true
            }
            if liveReasoningByMessage[id] != nil { liveReasoningByMessage.removeValue(forKey: id) }
            if liveApprovalsByMessage[id] != nil {
                liveApprovalsByMessage.removeValue(forKey: id)
                touchedApprovals = true
            }
        }
        stopPacerIfIdle()
        if touchedActivities { recomputeHasRunningLiveTool() }
        if touchedApprovals { recomputeHasLiveApprovals() }
    }

    private func bumpTick(sessionId: String, isMain: Bool) {
        if isMain {
            mainStreamTick &+= 1
        } else {
            sideStreamTickBySession[sessionId, default: 0] &+= 1
        }
    }

    private func recomputeHasRunningLiveTool() {
        let next = liveActivitiesByMessage.values.contains { items in
            items.contains { $0.stepStatus == .running }
        }
        if hasRunningLiveTool != next { hasRunningLiveTool = next }
    }

    private func recomputeHasLiveApprovals() {
        let next = liveApprovalsByMessage.values.contains { !$0.isEmpty }
        if hasLiveApprovals != next { hasLiveApprovals = next }
    }
}

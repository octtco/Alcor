import Foundation
import Observation

/// Fine-grained observable store for high-frequency (~30Hz) streaming tokens, live tool activities,
/// live reasoning, and live inline approvals. Keeping these out of monolithic `CompanionStore`'s
/// `@Published` properties prevents full-app SwiftUI redraw storms while streaming.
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

    public init() {}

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
        if contentByMessage[messageId] != text {
            contentByMessage[messageId] = text
            bumpTick(sessionId: sessionId, isMain: isMain)
        }
    }

    public func appendDelta(_ delta: String, for messageId: String, baseContent: String, sessionId: String, isMain: Bool) {
        guard !delta.isEmpty else { return }
        if var existing = contentByMessage[messageId] {
            existing += delta
            contentByMessage[messageId] = existing
        } else {
            contentByMessage[messageId] = baseContent + delta
        }
        bumpTick(sessionId: sessionId, isMain: isMain)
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
        allKeys.formUnion(liveActivitiesByMessage.keys)
        allKeys.formUnion(liveReasoningByMessage.keys)
        allKeys.formUnion(liveApprovalsByMessage.keys)

        var touchedActivities = false
        var touchedApprovals = false
        for id in allKeys where !activeIds.contains(id) {
            if let scope, !scope.contains(id) { continue }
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

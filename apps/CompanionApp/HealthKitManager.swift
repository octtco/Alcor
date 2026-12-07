import Foundation
import HealthKit
import UIKit

/// Read-only Apple Health exporter for heart rate, HRV, resting HR, sleep, and activity.
@MainActor
final class HealthKitManager: ObservableObject {
    static let shared = HealthKitManager()

    @Published private(set) var isAuthorized: Bool = false
    @Published private(set) var lastExportStatus: String = "尚未导出健康数据"

    private let store = HKHealthStore()
    private static let lastExportKey = "personal_agent.health.last_export_ts.v1"
    private var isExporting: Bool = false

    /// Automatically exports incremental Apple Health data whenever the iPhone is unlocked
    /// (`isProtectedDataAvailable == true`) and at least `minIntervalHours` have passed since
    /// the last export — zero manual taps required, and compatible with free Apple Developer accounts.
    func exportAutomaticallyIfDue(minIntervalHours: Double = 1.5, maxLookbackHours: Double = 12.0) async {
        guard HKHealthStore.isHealthDataAvailable(),
              UIApplication.shared.isProtectedDataAvailable,
              !isExporting else {
            return
        }
        let nowTS = Date().timeIntervalSince1970
        let lastTS = UserDefaults.standard.double(forKey: Self.lastExportKey)
        if lastTS > 0 && nowTS - lastTS < minIntervalHours * 3600 {
            return
        }
        // Incremental window (+15 min overlap) capped at 12h so overnight sleep is captured without duplicating steps.
        let lookbackHours: Double
        if lastTS > 0 {
            lookbackHours = min(maxLookbackHours, max(1.0, (nowTS - lastTS) / 3600.0 + 0.25))
        } else {
            lookbackHours = 6.0
        }
        await exportRecentWindow(hours: lookbackHours, promptAuthorization: false)
    }

    func exportInBackgroundIfDue(hours: Double = 6, minIntervalHours: Double = 1.5) async {
        await exportAutomaticallyIfDue(minIntervalHours: minIntervalHours, maxLookbackHours: max(hours, 12.0))
    }

    private var readTypes: Set<HKObjectType> {
        let identifiers: [HKQuantityTypeIdentifier] = [
            .heartRate,
            .heartRateVariabilitySDNN,
            .restingHeartRate,
            .stepCount,
            .activeEnergyBurned,
            .respiratoryRate,
            .oxygenSaturation,
        ]
        var set = Set<HKObjectType>()
        for id in identifiers {
            if let q = HKObjectType.quantityType(forIdentifier: id) {
                set.insert(q)
            }
        }
        if let sleep = HKObjectType.categoryType(forIdentifier: .sleepAnalysis) {
            set.insert(sleep)
        }
        return set
    }

    func requestAuthorization() async {
        guard HKHealthStore.isHealthDataAvailable() else {
            lastExportStatus = "当前设备不支持 HealthKit（如模拟器）"
            return
        }
        do {
            try await store.requestAuthorization(toShare: [], read: readTypes)
            isAuthorized = true
            lastExportStatus = "HealthKit 已授权"
        } catch {
            lastExportStatus = "HealthKit 授权失败: \(error.localizedDescription)"
        }
    }

    func exportRecentWindow(hours: Double = 6, promptAuthorization: Bool = true) async {
        guard HKHealthStore.isHealthDataAvailable() else {
            lastExportStatus = "当前设备不支持 HealthKit"
            return
        }
        guard !isExporting else { return }
        isExporting = true
        defer { isExporting = false }
        if !isAuthorized && promptAuthorization {
            await requestAuthorization()
        }

        let end = Date()
        let start = end.addingTimeInterval(-hours * 3600)
        var samples: [HealthSampleRecord] = []

        let quantitySpecs: [(HKQuantityTypeIdentifier, String, HKUnit, String)] = [
            (.heartRate, "heart_rate", HKUnit.count().unitDivided(by: .minute()), "bpm"),
            (.heartRateVariabilitySDNN, "hrv_sdnn", .secondUnit(with: .milli), "ms"),
            (.restingHeartRate, "resting_hr", HKUnit.count().unitDivided(by: .minute()), "bpm"),
            (.stepCount, "steps", .count(), "count"),
            (.activeEnergyBurned, "active_energy", .kilocalorie(), "kcal"),
            (.respiratoryRate, "respiratory_rate", HKUnit.count().unitDivided(by: .minute()), "rpm"),
            (.oxygenSaturation, "blood_oxygen", .percent(), "%"),
        ]

        var hadQueryError = false
        for (identifier, metricName, unit, unitLabel) in quantitySpecs {
            let (fetched, failed) = await fetchQuantitySamples(
                identifier: identifier,
                metricName: metricName,
                unit: unit,
                unitLabel: unitLabel,
                start: start,
                end: end
            )
            if failed { hadQueryError = true }
            samples.append(contentsOf: fetched)
        }

        let (sleepSamples, sleepFailed) = await fetchSleepSamples(start: start, end: end)
        if sleepFailed { hadQueryError = true }
        samples.append(contentsOf: sleepSamples)

        // Skip empty batches or protected-data errors without advancing `lastExportKey`,
        // so missed windows retry cleanly on the next unlock.
        if samples.isEmpty && (hadQueryError || !promptAuthorization) {
            if hadQueryError {
                lastExportStatus = "健康数据读取受限（设备锁屏或未授权），下次解锁自动重试"
            }
            return
        }

        let batch = HealthBatchPayload(windowStart: start, windowEnd: end, samples: samples)
        do {
            _ = try OutboxStore.shared.enqueueHealthBatch(batch)
            if !hadQueryError {
                UserDefaults.standard.set(Date().timeIntervalSince1970, forKey: Self.lastExportKey)
            }
            lastExportStatus = "已入队 \(samples.count) 条健康记录（近 \(Int(hours)) 小时）"
            SyncUploader.shared.logEvent(lastExportStatus)
            await SyncUploader.shared.flushAsync()
        } catch {
            lastExportStatus = "健康数据入队失败: \(error.localizedDescription)"
        }
    }

    private func fetchQuantitySamples(
        identifier: HKQuantityTypeIdentifier,
        metricName: String,
        unit: HKUnit,
        unitLabel: String,
        start: Date,
        end: Date
    ) async -> ([HealthSampleRecord], Bool) {
        guard let type = HKObjectType.quantityType(forIdentifier: identifier) else { return ([], false) }
        let predicate = HKQuery.predicateForSamples(withStart: start, end: end, options: .strictStartDate)
        let sort = NSSortDescriptor(key: HKSampleSortIdentifierStartDate, ascending: true)

        return await withCheckedContinuation { continuation in
            let query = HKSampleQuery(
                sampleType: type,
                predicate: predicate,
                limit: HKObjectQueryNoLimit,
                sortDescriptors: [sort]
            ) { _, results, error in
                if error != nil {
                    continuation.resume(returning: ([], true))
                    return
                }
                let quantitySamples = (results as? [HKQuantitySample]) ?? []
                let mapped = quantitySamples.map { sample in
                    var val = sample.quantity.doubleValue(for: unit)
                    // HealthKit `.percent()` reports a 0.0...1.0 fraction; convert to 0...100 for `%` display.
                    if unitLabel == "%" && val <= 1.0 {
                        val *= 100.0
                    }
                    return HealthSampleRecord(
                        metric: metricName,
                        start: sample.startDate,
                        end: sample.endDate,
                        value: val,
                        unit: unitLabel
                    )
                }
                continuation.resume(returning: (mapped, false))
            }
            store.execute(query)
        }
    }

    private func fetchSleepSamples(start: Date, end: Date) async -> ([HealthSampleRecord], Bool) {
        guard let type = HKObjectType.categoryType(forIdentifier: .sleepAnalysis) else { return ([], false) }
        // Use empty options (overlap) so overnight sleep starting before `start` is never silently clipped.
        let predicate = HKQuery.predicateForSamples(withStart: start, end: end, options: [])
        let sort = NSSortDescriptor(key: HKSampleSortIdentifierStartDate, ascending: true)

        return await withCheckedContinuation { continuation in
            let query = HKSampleQuery(
                sampleType: type,
                predicate: predicate,
                limit: HKObjectQueryNoLimit,
                sortDescriptors: [sort]
            ) { _, results, error in
                if error != nil {
                    continuation.resume(returning: ([], true))
                    return
                }
                let categorySamples = (results as? [HKCategorySample]) ?? []
                let mapped = categorySamples.map { sample in
                    HealthSampleRecord(
                        metric: "sleep",
                        start: sample.startDate,
                        end: sample.endDate,
                        category: Self.sleepStageName(sample.value)
                    )
                }
                continuation.resume(returning: (mapped, false))
            }
            store.execute(query)
        }
    }

    private nonisolated static func sleepStageName(_ value: Int) -> String {
        guard let stage = HKCategoryValueSleepAnalysis(rawValue: value) else {
            return "unknown"
        }
        switch stage {
        case .inBed: return "in_bed"
        case .asleepUnspecified: return "asleep"
        case .awake: return "awake"
        case .asleepCore: return "core"
        case .asleepDeep: return "deep"
        case .asleepREM: return "rem"
        @unknown default: return "unknown"
        }
    }
}

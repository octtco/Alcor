import Accelerate
import AVFoundation
import Foundation
import WatchKit

/// Serial off-main-thread PCM->AAC chunk writer driven directly by `AVAudioEngine` tap buffers.
///
/// Key watchOS reliability & battery wins:
/// 1. `AVAudioEngine` stays continuously running so watchOS never revokes background audio.
/// 2. In power-saving voice-activated mode (default), silent periods skip `AVAudioConverter`
///    resampling, AAC encoding, and flash writes entirely — keeping only a lightweight 2.0 s
///    in-RAM pre-roll ring buffer so the first syllable is never clipped when speech starts.
/// 3. Active speech is encoded at 48 kbps (up from 24 kbps) for sharper consonants & voiceprints,
///    while total daily flash & radio traffic still drops 50–70% by not uploading dead silence.
private final class SeamlessChunkWriter: @unchecked Sendable {
    private let queue = DispatchQueue(label: "com.local.personalagent.watch.audiowriter", qos: .utility)
    private let targetSampleRate: Double = 16_000
    private let targetChannels: AVAudioChannelCount = 1
    private let targetBitRate: Int = 48_000
    private let maxChunkDurationSeconds: Double
    private let voiceActivated: Bool

    // Energy-gate parameters calibrated to Mac's `-38 dBFS` speech floor.
    private let triggerPeakLinear: Float = 0.0126       // ~ -38 dBFS
    private let preRollMaxSeconds: Double = 2.0
    private let silenceHangoverSeconds: Double = 10.0
    private let minActiveSpeechSeconds: Double = 0.8    // Drop isolated <0.8s clicks/bumps
    private let minValidDurationSeconds: Double = 1.0
    private let minValidFileBytes: Int = 2048

    private var converter: AVAudioConverter?
    private var outputPCMFormat: AVAudioFormat?
    private var needsConversion: Bool = true
    private var reusableConvertBuffer: AVAudioPCMBuffer?

    // Ring buffer of recent raw buffers while idle (waiting for sound above threshold).
    private var preRollBuffers: [(buffer: AVAudioPCMBuffer, timestamp: Date, duration: Double)] = []
    private var preRollDuration: Double = 0

    // Active recording file state.
    private var currentFile: AVAudioFile?
    private var currentFileURL: URL?
    private var currentChunkStart: Date?
    private var writtenFrames: AVAudioFramePosition = 0
    private var activeSoundDuration: Double = 0
    private var trailingSilenceDuration: Double = 0
    private var isOpen: Bool = false
    private var lastReportedCapturing: Bool?

    var onChunkCompleted: (@Sendable (URL, AudioChunkMeta) -> Void)?
    var onActiveFilenameChanged: (@Sendable (String?) -> Void)?
    var onCaptureStateChanged: (@Sendable (Bool) -> Void)?
    var onSilentBurstSkipped: (@Sendable () -> Void)?

    init(maxChunkDurationSeconds: Double, voiceActivated: Bool) {
        self.maxChunkDurationSeconds = maxChunkDurationSeconds
        self.voiceActivated = voiceActivated
    }

    func prepare(inputFormat: AVAudioFormat) throws {
        try queue.sync {
            guard let pcmFormat = AVAudioFormat(
                commonFormat: .pcmFormatFloat32,
                sampleRate: targetSampleRate,
                channels: targetChannels,
                interleaved: false
            ) else {
                throw NSError(
                    domain: "PersonalAgentWatch",
                    code: -1,
                    userInfo: [NSLocalizedDescriptionKey: "无法创建 16kHz PCM 格式"]
                )
            }

            let isAlreadyTarget =
                abs(inputFormat.sampleRate - targetSampleRate) < 1.0 &&
                inputFormat.channelCount == targetChannels &&
                inputFormat.commonFormat == .pcmFormatFloat32 &&
                !inputFormat.isInterleaved

            self.needsConversion = !isAlreadyTarget
            if self.needsConversion {
                guard let conv = AVAudioConverter(from: inputFormat, to: pcmFormat) else {
                    throw NSError(
                        domain: "PersonalAgentWatch",
                        code: -2,
                        userInfo: [NSLocalizedDescriptionKey: "无法创建音频重采样转换器"]
                    )
                }
                self.converter = conv
            } else {
                self.converter = nil
            }

            self.outputPCMFormat = pcmFormat
            self.reusableConvertBuffer = nil
            self.preRollBuffers.removeAll()
            self.preRollDuration = 0
            self.isOpen = true
            self.lastReportedCapturing = nil

            if !voiceActivated {
                try self.openNextFileLocked(startDate: Date())
                self.reportCaptureStateLocked(true)
            } else {
                self.reportCaptureStateLocked(false)
            }
        }
    }

    func append(buffer: AVAudioPCMBuffer) {
        let now = Date()
        // Fast vectorized peak scan directly on the tap buffer before copying.
        let peak = Self.peakAmplitude(of: buffer)

        // Copy buffer data synchronously before leaving the real-time audio tap callback.
        guard let copy = AVAudioPCMBuffer(
            pcmFormat: buffer.format,
            frameCapacity: buffer.frameLength
        ) else {
            return
        }
        copy.frameLength = buffer.frameLength
        let channelCount = Int(buffer.format.channelCount)
        if let src = buffer.floatChannelData, let dst = copy.floatChannelData {
            let bytes = Int(buffer.frameLength) * MemoryLayout<Float>.size
            for ch in 0 ..< channelCount {
                memcpy(dst[ch], src[ch], bytes)
            }
        } else if let src = buffer.int16ChannelData, let dst = copy.int16ChannelData {
            let bytes = Int(buffer.frameLength) * MemoryLayout<Int16>.size
            for ch in 0 ..< channelCount {
                memcpy(dst[ch], src[ch], bytes)
            }
        } else {
            return
        }

        queue.async { [weak self] in
            self?.handleBufferLocked(copy, peak: peak, timestamp: now)
        }
    }

    func finishAndClose(interrupted: Bool) {
        queue.sync {
            isOpen = false
            finalizeCurrentFileLocked(interrupted: interrupted)
            preRollBuffers.removeAll()
            preRollDuration = 0
            reusableConvertBuffer = nil
            converter = nil
            outputPCMFormat = nil
            reportCaptureStateLocked(false)
        }
    }

    private static func peakAmplitude(of buffer: AVAudioPCMBuffer) -> Float {
        let count = Int(buffer.frameLength)
        guard count > 0 else { return 0 }
        if let ch0 = buffer.floatChannelData?[0] {
            var peak: Float = 0
            vDSP_maxmgv(ch0, 1, &peak, vDSP_Length(count))
            return peak
        }
        if let ch0 = buffer.int16ChannelData?[0] {
            var maxVal: Int32 = 0
            for i in stride(from: 0, to: count, by: 2) {
                let sample = abs(Int32(ch0[i]))
                if sample > maxVal { maxVal = sample }
            }
            return Float(maxVal) / 32768.0
        }
        return 0
    }

    private func reportCaptureStateLocked(_ capturing: Bool) {
        if lastReportedCapturing != capturing {
            lastReportedCapturing = capturing
            onCaptureStateChanged?(capturing)
        }
    }

    private func handleBufferLocked(_ inputBuffer: AVAudioPCMBuffer, peak: Float, timestamp: Date) {
        guard isOpen, outputPCMFormat != nil else { return }

        let bufDuration = Double(inputBuffer.frameLength) / max(inputBuffer.format.sampleRate, 1.0)
        let isActiveSound = peak >= triggerPeakLinear

        if voiceActivated && currentFile == nil {
            if !isActiveSound {
                // Idle standby: keep only a 2 s pre-roll ring buffer (zero resample / AAC / disk I/O).
                appendPreRollLocked(buffer: inputBuffer, timestamp: timestamp, duration: bufDuration)
                reportCaptureStateLocked(false)
                return
            }

            // Sound detected! Open a new file stamped at the start of the pre-roll window.
            let chunkStart = preRollBuffers.first?.timestamp ?? timestamp.addingTimeInterval(-bufDuration)
            do {
                try openNextFileLocked(startDate: chunkStart)
            } catch {
                return
            }
            reportCaptureStateLocked(true)

            // Flush pre-roll buffers first so the opening syllable is preserved cleanly.
            for item in preRollBuffers {
                writeConvertedBufferLocked(item.buffer)
            }
            preRollBuffers.removeAll()
            preRollDuration = 0
        }

        if currentFile == nil {
            do {
                try openNextFileLocked(startDate: timestamp)
                reportCaptureStateLocked(true)
            } catch {
                return
            }
        }

        writeConvertedBufferLocked(inputBuffer)

        if isActiveSound {
            activeSoundDuration += bufDuration
            trailingSilenceDuration = 0
        } else {
            trailingSilenceDuration += bufDuration
        }

        let targetFrames = AVAudioFramePosition(targetSampleRate * maxChunkDurationSeconds)
        if writtenFrames >= targetFrames {
            finalizeCurrentFileLocked(interrupted: false)
            if isOpen && !voiceActivated {
                try? openNextFileLocked(startDate: Date())
            } else if isOpen && voiceActivated {
                reportCaptureStateLocked(false)
            }
            return
        }

        if voiceActivated && trailingSilenceDuration >= silenceHangoverSeconds {
            finalizeCurrentFileLocked(interrupted: false)
            reportCaptureStateLocked(false)
        }
    }

    private func appendPreRollLocked(buffer: AVAudioPCMBuffer, timestamp: Date, duration: Double) {
        preRollBuffers.append((buffer: buffer, timestamp: timestamp, duration: duration))
        preRollDuration += duration
        while preRollDuration > preRollMaxSeconds && preRollBuffers.count > 1 {
            let removed = preRollBuffers.removeFirst()
            preRollDuration -= removed.duration
        }
    }

    private func writeConvertedBufferLocked(_ inputBuffer: AVAudioPCMBuffer) {
        guard let outputPCMFormat else { return }

        if !needsConversion {
            do {
                try currentFile?.write(from: inputBuffer)
                writtenFrames += AVAudioFramePosition(inputBuffer.frameLength)
            } catch {
                return
            }
            return
        }

        guard let converter else { return }
        let ratio = outputPCMFormat.sampleRate / inputBuffer.format.sampleRate
        let neededCapacity = AVAudioFrameCount(ceil(Double(inputBuffer.frameLength) * ratio)) + 64

        let converted: AVAudioPCMBuffer
        if let existing = reusableConvertBuffer, existing.frameCapacity >= neededCapacity {
            existing.frameLength = 0
            converted = existing
        } else if let allocated = AVAudioPCMBuffer(pcmFormat: outputPCMFormat, frameCapacity: neededCapacity) {
            reusableConvertBuffer = allocated
            converted = allocated
        } else {
            return
        }

        var consumed = false
        var conversionError: NSError?
        let status = converter.convert(to: converted, error: &conversionError) { _, outStatus in
            if consumed {
                outStatus.pointee = .noDataNow
                return nil
            }
            consumed = true
            outStatus.pointee = .haveData
            return inputBuffer
        }

        guard status != .error, conversionError == nil, converted.frameLength > 0 else {
            return
        }

        do {
            try currentFile?.write(from: converted)
            writtenFrames += AVAudioFramePosition(converted.frameLength)
        } catch {
            return
        }
    }

    private func openNextFileLocked(startDate: Date) throws {
        let shortId = String(UUID().uuidString.prefix(6)).lowercased()
        let filename = "\(ISO8601Helper.fileStamp(from: startDate))_\(shortId).m4a"
        let dir = WatchConnectivityManager.activeRecordingDirectory()
        let url = dir.appendingPathComponent(filename)

        let aacSettings: [String: Any] = [
            AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
            AVSampleRateKey: targetSampleRate,
            AVNumberOfChannelsKey: Int(targetChannels),
            AVEncoderBitRateKey: targetBitRate,
            AVEncoderAudioQualityKey: AVAudioQuality.medium.rawValue,
        ]

        let file = try AVAudioFile(
            forWriting: url,
            settings: aacSettings,
            commonFormat: .pcmFormatFloat32,
            interleaved: false
        )
        currentFile = file
        currentFileURL = url
        currentChunkStart = startDate
        writtenFrames = 0
        activeSoundDuration = 0
        trailingSilenceDuration = 0
        onActiveFilenameChanged?(filename)
    }

    private func finalizeCurrentFileLocked(interrupted: Bool) {
        guard let fileURL = currentFileURL,
              let startedAt = currentChunkStart else {
            currentFile = nil
            onActiveFilenameChanged?(nil)
            return
        }

        // Dropping the AVAudioFile reference flushes and finalizes the `.m4a` moov atom.
        currentFile = nil
        currentFileURL = nil
        currentChunkStart = nil
        let capturedFrames = writtenFrames
        let capturedActiveSound = activeSoundDuration
        writtenFrames = 0
        activeSoundDuration = 0
        trailingSilenceDuration = 0
        onActiveFilenameChanged?(nil)

        let audioDuration = Double(capturedFrames) / targetSampleRate
        let endedAt = startedAt.addingTimeInterval(audioDuration)
        let fileSize = (try? FileManager.default.attributesOfItem(atPath: fileURL.path)[.size] as? NSNumber)?.intValue ?? 0

        // Drop empty/corrupt files or brief isolated bumps (< 0.8s active sound in voice-activated mode).
        let belowDurationOrSize = audioDuration < minValidDurationSeconds || fileSize < minValidFileBytes
        let isolatedClick = voiceActivated && capturedActiveSound < minActiveSpeechSeconds
        guard !belowDurationOrSize && !isolatedClick else {
            try? FileManager.default.removeItem(at: fileURL)
            if isolatedClick {
                onSilentBurstSkipped?()
            }
            return
        }

        let finalURL = WatchConnectivityManager.chunksDirectory().appendingPathComponent(fileURL.lastPathComponent)
        do {
            if FileManager.default.fileExists(atPath: finalURL.path) {
                try FileManager.default.removeItem(at: finalURL)
            }
            try FileManager.default.moveItem(at: fileURL, to: finalURL)
        } catch {
            try? FileManager.default.removeItem(at: fileURL)
            return
        }

        let meta = AudioChunkMeta(
            filename: finalURL.lastPathComponent,
            startedAt: startedAt,
            endedAt: endedAt,
            sampleRate: Int(targetSampleRate),
            channels: Int(targetChannels),
            bitRate: targetBitRate,
            interrupted: interrupted
        )
        onChunkCompleted?(finalURL, meta)
    }
}

/// Continuous all-day watchOS audio recorder powered by a single unbroken `AVAudioEngine`.
@MainActor
final class WatchAudioRecorder: NSObject, ObservableObject {
    @Published private(set) var isRecording: Bool = false
    @Published private(set) var isCapturingSpeech: Bool = false
    @Published private(set) var chunkCount: Int = 0
    @Published private(set) var skippedSilentCount: Int = 0
    @Published private(set) var sessionStart: Date?
    @Published private(set) var statusMessage: String = "未开始录制"
    @Published private(set) var recentMarkers: [MarkerEvent] = []

    /// Power-saving voice-activated encoding (default ON): keeps mic listening with zero
    /// resampling/AAC/disk/radio work during silence; toggle OFF for raw continuous recording.
    @Published var powerSavingEnabled: Bool {
        didSet {
            UserDefaults.standard.set(powerSavingEnabled, forKey: Self.powerSavingKey)
            if isRecording {
                _ = startEnginePipeline()
            }
        }
    }

    private static let powerSavingKey = "personal_agent.watch.power_saving_vad.v1"

    /// Max single-chunk duration in seconds (5 minutes = 300s).
    let maxChunkDurationSeconds: TimeInterval = 300

    private var engine: AVAudioEngine?
    private var writer: SeamlessChunkWriter?
    private var activeFilename: String?
    private var shouldKeepRecording: Bool = false
    private var interruptionObserver: NSObjectProtocol?
    private var configChangeObserver: NSObjectProtocol?

    override init() {
        if UserDefaults.standard.object(forKey: Self.powerSavingKey) == nil {
            self.powerSavingEnabled = true
        } else {
            self.powerSavingEnabled = UserDefaults.standard.bool(forKey: Self.powerSavingKey)
        }
        super.init()
        WatchConnectivityManager.shared.activeRecordingFilenameProvider = { [weak self] in
            self?.activeFilename
        }
        setupObservers()
    }

    deinit {
        if let interruptionObserver {
            NotificationCenter.default.removeObserver(interruptionObserver)
        }
        if let configChangeObserver {
            NotificationCenter.default.removeObserver(configChangeObserver)
        }
    }

    func toggleRecording() {
        if isRecording || shouldKeepRecording {
            stopRecording()
        } else {
            Task { await startRecording() }
        }
    }

    func startRecording() async {
        let granted = await AVAudioApplication.requestRecordPermission()
        guard granted else {
            statusMessage = "请先授予麦克风权限"
            return
        }

        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .default)
            try session.setActive(true)
        } catch {
            statusMessage = "音频会话启动失败: \(error.localizedDescription)"
            return
        }

        guard startEnginePipeline() else {
            shouldKeepRecording = false
            return
        }

        shouldKeepRecording = true
        sessionStart = Date()
        WKInterfaceDevice.current().play(.start)
    }

    func stopRecording() {
        shouldKeepRecording = false
        stopEnginePipeline(interrupted: false)
        isRecording = false
        isCapturingSpeech = false
        sessionStart = nil
        statusMessage = "已停止录制"
        // Flush any batched chunks immediately when user stops recording.
        WatchConnectivityManager.shared.flushPendingChunks(force: true)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        WKInterfaceDevice.current().play(.stop)
    }

    /// Honest UI check: if watchOS terminated the audio engine unexpectedly, reflect it immediately.
    func syncEngineHealth() {
        guard isRecording else { return }
        if engine?.isRunning != true {
            isRecording = false
            shouldKeepRecording = false
            isCapturingSpeech = false
            statusMessage = "后台录音被系统暂停，点击恢复"
        }
    }

    func recordMarker(label: String, tags: [String] = []) {
        let marker = MarkerEvent(label: label, tags: tags)
        recentMarkers.insert(marker, at: 0)
        if recentMarkers.count > 10 {
            recentMarkers.removeLast()
        }
        WatchConnectivityManager.shared.sendMarker(marker)
        WKInterfaceDevice.current().play(.click)
    }

    @discardableResult
    private func startEnginePipeline() -> Bool {
        stopEnginePipeline(interrupted: false)

        let newEngine = AVAudioEngine()
        let inputNode = newEngine.inputNode
        let hwFormat = inputNode.outputFormat(forBus: 0)
        guard hwFormat.sampleRate > 0, hwFormat.channelCount > 0 else {
            statusMessage = "无法获取手表麦克风音频格式"
            isRecording = false
            return false
        }

        let usePowerSaving = powerSavingEnabled
        let newWriter = SeamlessChunkWriter(
            maxChunkDurationSeconds: maxChunkDurationSeconds,
            voiceActivated: usePowerSaving
        )
        newWriter.onActiveFilenameChanged = { [weak self] name in
            Task { @MainActor in
                self?.activeFilename = name
            }
        }
        newWriter.onCaptureStateChanged = { [weak self] capturing in
            Task { @MainActor in
                guard let self, self.isRecording else { return }
                self.isCapturingSpeech = capturing
                if self.powerSavingEnabled {
                    self.statusMessage = capturing
                        ? "有声录制中 (已存 \(self.chunkCount) 片)"
                        : "静音省电待机 (已存 \(self.chunkCount) 片)"
                }
            }
        }
        newWriter.onSilentBurstSkipped = { [weak self] in
            Task { @MainActor in
                self?.skippedSilentCount += 1
            }
        }
        newWriter.onChunkCompleted = { [weak self] fileURL, meta in
            Task { @MainActor in
                guard let self else { return }
                self.chunkCount += 1
                self.statusMessage = self.powerSavingEnabled
                    ? "静音省电待机 (已存 \(self.chunkCount) 片)"
                    : "持续录制中 (已完成 \(self.chunkCount) 片)"
                WatchConnectivityManager.shared.enqueueAudioChunk(fileURL: fileURL, meta: meta)
            }
        }

        do {
            try newWriter.prepare(inputFormat: hwFormat)
            // Larger 8192-frame tap cuts callback wakeup rate in half on 48 kHz hardware.
            inputNode.installTap(onBus: 0, bufferSize: 8192, format: hwFormat) { buffer, _ in
                newWriter.append(buffer: buffer)
            }
            newEngine.prepare()
            try newEngine.start()

            self.engine = newEngine
            self.writer = newWriter
            self.isRecording = true
            self.isCapturingSpeech = !usePowerSaving
            self.statusMessage = usePowerSaving
                ? "静音省电待机 (监听中)"
                : "无缝全天录制中 (切片 #\(chunkCount + 1))"
            return true
        } catch {
            inputNode.removeTap(onBus: 0)
            newEngine.stop()
            newWriter.finishAndClose(interrupted: true)
            self.statusMessage = "录音引擎启动失败: \(error.localizedDescription)"
            self.isRecording = false
            self.isCapturingSpeech = false
            return false
        }
    }

    private func stopEnginePipeline(interrupted: Bool) {
        if let engine {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
        }
        writer?.finishAndClose(interrupted: interrupted)
        engine = nil
        writer = nil
        activeFilename = nil
    }

    private func setupObservers() {
        interruptionObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: AVAudioSession.sharedInstance(),
            queue: .main
        ) { [weak self] notification in
            guard let userInfo = notification.userInfo,
                  let typeValue = userInfo[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: typeValue) else {
                return
            }
            Task { @MainActor in
                guard let self, self.shouldKeepRecording else { return }
                switch type {
                case .began:
                    self.stopEnginePipeline(interrupted: true)
                    self.isRecording = false
                    self.isCapturingSpeech = false
                    self.statusMessage = "系统中断，等待自动续录..."
                case .ended:
                    try? AVAudioSession.sharedInstance().setActive(true)
                    _ = self.startEnginePipeline()
                @unknown default:
                    break
                }
            }
        }

        configChangeObserver = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.shouldKeepRecording else { return }
                if self.engine?.isRunning != true {
                    try? AVAudioSession.sharedInstance().setActive(true)
                    _ = self.startEnginePipeline()
                }
            }
        }
    }
}

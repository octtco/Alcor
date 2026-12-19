import SwiftUI
import ImageIO
#if os(macOS)
import AppKit
public typealias MoriPlatformImage = NSImage
#else
import UIKit
public typealias MoriPlatformImage = UIImage
#endif

// MARK: - Proxy-Bypassing Local Workspace Image Cache

public final class WorkspaceImageCache: @unchecked Sendable {
    public static let shared = WorkspaceImageCache()

    private let cache = NSCache<NSString, NSData>()
    private let decodedCache = NSCache<NSString, MoriPlatformImage>()
    private let directSession: URLSession
    private let remoteSession: URLSession
    private let tokenLock = NSLock()
    private var apiToken: String = ""

    public func setApiToken(_ token: String) {
        let clean = token.trimmingCharacters(in: .whitespacesAndNewlines)
        tokenLock.lock()
        let changed = apiToken != clean
        apiToken = clean
        tokenLock.unlock()
        if changed {
            cache.removeAllObjects()
            decodedCache.removeAllObjects()
        }
    }

    private func currentToken() -> String {
        tokenLock.lock()
        defer { tokenLock.unlock() }
        return apiToken
    }

    private init() {
        cache.countLimit = 80
        cache.totalCostLimit = 64 * 1024 * 1024
        decodedCache.countLimit = 120
        decodedCache.totalCostLimit = 48 * 1024 * 1024
        let pair = BackendSessionRouter.makeSessions(requestTimeout: 15, resourceTimeout: 30)
        self.directSession = pair.direct
        self.remoteSession = pair.remote
    }

    public func store(data: Data, baseURL: String, workspacePath: String) {
        let key = "\(baseURL)|\(workspacePath)" as NSString
        cache.setObject(data as NSData, forKey: key, cost: data.count)
    }

    private func decodedCacheKey(baseURL: String, workspacePath: String, maxPixelSize: Int?) -> NSString {
        "\(baseURL)|\(workspacePath)|\(maxPixelSize ?? 0)" as NSString
    }

    private static func decodedCost(for image: MoriPlatformImage) -> Int {
        #if os(macOS)
        if let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) {
            return max(1, cg.width * cg.height * 4)
        }
        return max(1, Int(image.size.width) * Int(image.size.height) * 4)
        #else
        if let cg = image.cgImage {
            return max(1, cg.width * cg.height * 4)
        }
        let scale = max(1, image.scale)
        return max(1, Int(image.size.width * scale) * Int(image.size.height * scale) * 4)
        #endif
    }

    public static func decodeImageOffMain(from data: Data, maxPixelSize: Int?) async -> MoriPlatformImage? {
        await Task.detached(priority: .userInitiated) {
            Self.decodeImageSync(from: data, maxPixelSize: maxPixelSize)
        }.value
    }

    private static func decodeImageSync(from data: Data, maxPixelSize: Int?) -> MoriPlatformImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else {
            return MoriPlatformImage(data: data)
        }
        let cgImage: CGImage?
        if let maxPixelSize, maxPixelSize > 0 {
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceShouldCacheImmediately: true,
                kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
            ]
            cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
        } else {
            let options: [CFString: Any] = [
                kCGImageSourceShouldCacheImmediately: true,
            ]
            cgImage = CGImageSourceCreateImageAtIndex(source, 0, options as CFDictionary)
        }
        guard let cgImage else { return MoriPlatformImage(data: data) }
        #if os(macOS)
        return NSImage(cgImage: cgImage, size: NSSize(width: cgImage.width, height: cgImage.height))
        #else
        return UIImage(cgImage: cgImage)
        #endif
    }

    public func cachedDecodedImage(baseURL: String, workspacePath: String, maxPixelSize: Int?) -> MoriPlatformImage? {
        decodedCache.object(forKey: decodedCacheKey(baseURL: baseURL, workspacePath: workspacePath, maxPixelSize: maxPixelSize))
    }

    public func loadDecodedImage(baseURL: String, workspacePath: String, maxPixelSize: Int?) async -> MoriPlatformImage? {
        let dKey = decodedCacheKey(baseURL: baseURL, workspacePath: workspacePath, maxPixelSize: maxPixelSize)
        if let hit = decodedCache.object(forKey: dKey) {
            return hit
        }
        guard let data = await load(baseURL: baseURL, workspacePath: workspacePath) else {
            return nil
        }
        guard let decoded = await Self.decodeImageOffMain(from: data, maxPixelSize: maxPixelSize) else {
            return nil
        }
        decodedCache.setObject(decoded, forKey: dKey, cost: Self.decodedCost(for: decoded))
        return decoded
    }

    public func load(baseURL: String, workspacePath: String) async -> Data? {
        let key = "\(baseURL)|\(workspacePath)" as NSString
        if let cached = cache.object(forKey: key) {
            return cached as Data
        }
        let trimmed = baseURL.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let root = URL(string: trimmed) else { return nil }
        var comps = URLComponents(url: root, resolvingAgainstBaseURL: false)
        comps?.path = "/api/workspace/image"
        comps?.queryItems = [URLQueryItem(name: "path", value: workspacePath)]
        guard let url = comps?.url else { return nil }

        do {
            var req = URLRequest(url: url)
            let tok = currentToken()
            if !tok.isEmpty { req.setValue("Bearer \(tok)", forHTTPHeaderField: "Authorization") }
            let targetSession = BackendSessionRouter.isDirectLocalHost(url) ? directSession : remoteSession
            let (data, response) = try await targetSession.data(for: req)
            guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode), !data.isEmpty else {
                return nil
            }
            cache.setObject(data as NSData, forKey: key, cost: data.count)
            return data
        } catch {
            return nil
        }
    }
}

// MARK: - Image Detection, Normalization & Clipboard Image Read

public enum NativeImageCodec {
    public static func isSupportedWireImage(_ data: Data) -> Bool {
        detectSupportedMime(data) != nil
    }

    public static func detectSupportedMime(_ data: Data) -> String? {
        let bytes = [UInt8](data.prefix(12))
        if bytes.count >= 8,
           bytes[0] == 0x89, bytes[1] == 0x50, bytes[2] == 0x4E, bytes[3] == 0x47,
           bytes[4] == 0x0D, bytes[5] == 0x0A, bytes[6] == 0x1A, bytes[7] == 0x0A {
            return "image/png"
        }
        if bytes.count >= 3, bytes[0] == 0xFF, bytes[1] == 0xD8, bytes[2] == 0xFF {
            return "image/jpeg"
        }
        if bytes.count >= 6,
           bytes[0] == 0x47, bytes[1] == 0x49, bytes[2] == 0x46, bytes[3] == 0x38,
           (bytes[4] == 0x37 || bytes[4] == 0x39), bytes[5] == 0x61 {
            return "image/gif"
        }
        if bytes.count >= 12,
           bytes[0] == 0x52, bytes[1] == 0x49, bytes[2] == 0x46, bytes[3] == 0x46,
           bytes[8] == 0x57, bytes[9] == 0x45, bytes[10] == 0x42, bytes[11] == 0x50 {
            return "image/webp"
        }
        return nil
    }

    /// Converts HEIC / TIFF / BMP or oversized photos into a backend-supported PNG or JPEG payload under 8 MB.
    public static func normalizeForUpload(_ data: Data, filename: String) -> (data: Data, filename: String)? {
        if let mime = detectSupportedMime(data), data.count <= 8 * 1024 * 1024 {
            let ext = mime == "image/png" ? "png" : mime == "image/jpeg" ? "jpg" : mime == "image/gif" ? "gif" : "webp"
            let finalName = filename.contains(".") ? filename : "\(filename).\(ext)"
            return (data, finalName)
        }
        #if os(macOS)
        guard let nsImage = NSImage(data: data),
              let tiff = nsImage.tiffRepresentation,
              let rep = NSBitmapImageRep(data: tiff) else { return nil }
        if let png = rep.representation(using: .png, properties: [:]), png.count <= 8 * 1024 * 1024 {
            let base = (filename as NSString).deletingPathExtension
            return (png, "\(base.isEmpty ? "image" : base).png")
        }
        if let jpg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.82]), jpg.count <= 8 * 1024 * 1024 {
            let base = (filename as NSString).deletingPathExtension
            return (jpg, "\(base.isEmpty ? "image" : base).jpg")
        }
        return nil
        #else
        guard let uiImage = UIImage(data: data) else { return nil }
        if let jpg = uiImage.jpegData(compressionQuality: 0.84), jpg.count <= 8 * 1024 * 1024 {
            let base = (filename as NSString).deletingPathExtension
            return (jpg, "\(base.isEmpty ? "photo" : base).jpg")
        }
        if let jpgLow = uiImage.jpegData(compressionQuality: 0.6), jpgLow.count <= 8 * 1024 * 1024 {
            let base = (filename as NSString).deletingPathExtension
            return (jpgLow, "\(base.isEmpty ? "photo" : base).jpg")
        }
        return nil
        #endif
    }

    public static func makeSwiftUIImage(from image: MoriPlatformImage) -> Image {
        #if os(macOS)
        return Image(nsImage: image)
        #else
        return Image(uiImage: image)
        #endif
    }

    public static func makeSwiftUIImage(from data: Data) -> Image? {
        #if os(macOS)
        guard let nsImage = NSImage(data: data) else { return nil }
        return Image(nsImage: nsImage)
        #else
        guard let uiImage = UIImage(data: data) else { return nil }
        return Image(uiImage: uiImage)
        #endif
    }
}

public extension NativeClipboard {
    static func readImageData() -> (data: Data, filename: String)? {
        #if os(macOS)
        let pb = NSPasteboard.general
        if let png = pb.data(forType: .png), !png.isEmpty {
            return (png, "clipboard-\(Int(Date().timeIntervalSince1970)).png")
        }
        if let tiff = pb.data(forType: .tiff),
           let normalized = NativeImageCodec.normalizeForUpload(tiff, filename: "clipboard-\(Int(Date().timeIntervalSince1970)).png") {
            return normalized
        }
        if let urls = pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL],
           let url = urls.first,
           let raw = try? Data(contentsOf: url),
           let normalized = NativeImageCodec.normalizeForUpload(raw, filename: url.lastPathComponent) {
            return normalized
        }
        return nil
        #else
        if let image = UIPasteboard.general.image {
            if let png = image.pngData(), png.count <= 8 * 1024 * 1024 {
                return (png, "clipboard-\(Int(Date().timeIntervalSince1970)).png")
            }
            if let jpg = image.jpegData(compressionQuality: 0.84) {
                return (jpg, "clipboard-\(Int(Date().timeIntervalSince1970)).jpg")
            }
        }
        return nil
        #endif
    }
}

// MARK: - Message Inline Image Strip + Fullscreen Lightbox

public struct MessageImageStrip: View, Equatable {
    public let images: [MessageImageAttachmentDTO]
    public let serverURL: String
    public let accent: ChromaticAccent
    public let compact: Bool

    @State private var inspectedImage: MessageImageAttachmentDTO? = nil

    public init(
        images: [MessageImageAttachmentDTO],
        serverURL: String,
        accent: ChromaticAccent,
        compact: Bool = false
    ) {
        self.images = images
        self.serverURL = serverURL
        self.accent = accent
        self.compact = compact
    }

    public static func == (lhs: MessageImageStrip, rhs: MessageImageStrip) -> Bool {
        lhs.images == rhs.images && lhs.serverURL == rhs.serverURL && lhs.accent == rhs.accent && lhs.compact == rhs.compact
    }

    public var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(images) { item in
                    Button {
                        ChromaticHaptics.light()
                        inspectedImage = item
                    } label: {
                        WorkspaceAsyncThumbnail(
                            workspacePath: item.workspacePath,
                            serverURL: serverURL,
                            width: compact ? 88 : 118,
                            height: compact ? 68 : 88,
                            cornerRadius: 12
                        )
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .scrollIndicators(.hidden)
        .sheet(item: $inspectedImage) { item in
            WorkspaceImageLightbox(image: item, serverURL: serverURL, accent: accent)
        }
    }
}

public struct PendingImageChip: View {
    public let image: MessageImageAttachmentDTO
    public let serverURL: String
    public let accent: ChromaticAccent
    public let onRemove: () -> Void

    public init(
        image: MessageImageAttachmentDTO,
        serverURL: String,
        accent: ChromaticAccent,
        onRemove: @escaping () -> Void
    ) {
        self.image = image
        self.serverURL = serverURL
        self.accent = accent
        self.onRemove = onRemove
    }

    public var body: some View {
        ZStack(alignment: .topTrailing) {
            WorkspaceAsyncThumbnail(
                workspacePath: image.workspacePath,
                serverURL: serverURL,
                width: 52,
                height: 52,
                cornerRadius: 11
            )

            Button {
                ChromaticHaptics.soft()
                onRemove()
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 8, weight: .bold))
                    .foregroundStyle(MoriStyle.canvas)
                    .frame(width: 17, height: 17)
                    .background(Circle().fill(MoriStyle.ink.opacity(0.78)))
                    .overlay(Circle().stroke(MoriStyle.canvas, lineWidth: 1.2))
            }
            .buttonStyle(.plain)
            .offset(x: 4, y: -4)
        }
        .padding(.top, 4)
        .padding(.trailing, 4)
    }
}

public struct WorkspaceAsyncThumbnail: View {
    public let workspacePath: String
    public let serverURL: String
    public let width: CGFloat
    public let height: CGFloat
    public let cornerRadius: CGFloat
    public var fit: Bool = false

    @State private var decodedImage: MoriPlatformImage?
    @State private var failed: Bool = false

    private static func thumbnailPixelCap(width: CGFloat, height: CGFloat) -> Int {
        max(120, Int(ceil(max(width, height) * 3)))
    }

    public init(
        workspacePath: String,
        serverURL: String,
        width: CGFloat,
        height: CGFloat,
        cornerRadius: CGFloat,
        fit: Bool = false
    ) {
        self.workspacePath = workspacePath
        self.serverURL = serverURL
        self.width = width
        self.height = height
        self.cornerRadius = cornerRadius
        self.fit = fit
        let cap = Self.thumbnailPixelCap(width: width, height: height)
        self._decodedImage = State(initialValue: WorkspaceImageCache.shared.cachedDecodedImage(
            baseURL: serverURL,
            workspacePath: workspacePath,
            maxPixelSize: cap
        ))
    }

    public var body: some View {
        let pixelCap = Self.thumbnailPixelCap(width: width, height: height)
        ZStack {
            if !fit {
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .fill(ChromaticPalette.bgWell)
            }

            if let decodedImage {
                let img = NativeImageCodec.makeSwiftUIImage(from: decodedImage)
                if fit {
                    img
                        .resizable()
                        .aspectRatio(contentMode: .fit)
                        .frame(maxWidth: width, maxHeight: height)
                        .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
                } else {
                    img
                        .resizable()
                        .aspectRatio(contentMode: .fill)
                        .frame(width: width, height: height)
                        .clipped()
                }
            } else if failed {
                Image(systemName: "photo")
                    .font(.system(size: 16))
                    .foregroundStyle(ChromaticPalette.fgMuted)
                    .frame(width: fit ? min(width, 160) : width, height: fit ? min(height, 120) : height)
                    .background(fit ? ChromaticPalette.bgWell : Color.clear, in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
            } else {
                ProgressView()
                    .controlSize(.mini)
                    .frame(width: fit ? min(width, 160) : width, height: fit ? min(height, 120) : height)
            }
        }
        .frame(width: fit ? nil : width, height: fit ? nil : height)
        .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
        .task(id: "\(serverURL)|\(workspacePath)|\(pixelCap)") {
            failed = false
            if let cached = WorkspaceImageCache.shared.cachedDecodedImage(
                baseURL: serverURL,
                workspacePath: workspacePath,
                maxPixelSize: pixelCap
            ) {
                decodedImage = cached
                return
            }
            decodedImage = nil
            if let loaded = await WorkspaceImageCache.shared.loadDecodedImage(
                baseURL: serverURL,
                workspacePath: workspacePath,
                maxPixelSize: pixelCap
            ) {
                decodedImage = loaded
            } else {
                failed = true
            }
        }
    }
}

private struct WorkspaceImageLightbox: View {
    let image: MessageImageAttachmentDTO
    let serverURL: String
    let accent: ChromaticAccent

    @Environment(\.dismiss) private var dismiss
    @State private var decodedImage: MoriPlatformImage?

    private static let lightboxMaxPixelSize = 2048

    init(image: MessageImageAttachmentDTO, serverURL: String, accent: ChromaticAccent) {
        self.image = image
        self.serverURL = serverURL
        self.accent = accent
        self._decodedImage = State(initialValue: WorkspaceImageCache.shared.cachedDecodedImage(
            baseURL: serverURL,
            workspacePath: image.workspacePath,
            maxPixelSize: Self.lightboxMaxPixelSize
        ))
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(image.basename)
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(ChromaticPalette.fgPrimary)
                        .lineLimit(1)
                    Text("\(image.mimeType) · \(image.formattedSize)")
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(ChromaticPalette.fgMuted)
                }
                Spacer()
                Button {
                    dismiss()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(ChromaticPalette.fgMuted)
                        .frame(width: 28, height: 28)
                        .background(Circle().fill(ChromaticPalette.bgWell))
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 14)
            .background(MoriStyle.canvas)
            .overlay(alignment: .bottom) {
                Rectangle().fill(MoriStyle.line).frame(height: 0.5)
            }

            ZStack {
                ChromaticPalette.bgCanvas.ignoresSafeArea()
                if let decodedImage {
                    NativeImageCodec.makeSwiftUIImage(from: decodedImage)
                        .resizable()
                        .aspectRatio(contentMode: .fit)
                        .padding(20)
                } else {
                    ProgressView()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        #if os(macOS)
        .frame(minWidth: 560, idealWidth: 720, minHeight: 440, idealHeight: 560)
        #endif
        .task(id: "\(serverURL)|\(image.workspacePath)") {
            if let cached = WorkspaceImageCache.shared.cachedDecodedImage(
                baseURL: serverURL,
                workspacePath: image.workspacePath,
                maxPixelSize: Self.lightboxMaxPixelSize
            ) {
                decodedImage = cached
                return
            }
            decodedImage = await WorkspaceImageCache.shared.loadDecodedImage(
                baseURL: serverURL,
                workspacePath: image.workspacePath,
                maxPixelSize: Self.lightboxMaxPixelSize
            )
        }
    }
}

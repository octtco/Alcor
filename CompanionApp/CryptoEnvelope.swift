import CryptoKit
import Foundation

/// Native Apple CryptoKit AES-256-GCM envelope for `.r2Encrypted` relay mode.
/// Wire format: `nonce (12B) || ciphertext || tag (16B)` (standard `AES.GCM.SealedBox.combined`).
enum CryptoEnvelopeError: LocalizedError {
    case invalidKey

    var errorDescription: String? {
        switch self {
        case .invalidKey:
            return "加密密钥无效：需要 32 字节 Base64 编码的 AES-256 密钥。"
        }
    }
}

enum CryptoEnvelope {
    static func generateBase64Key() -> String {
        let key = SymmetricKey(size: .bits256)
        return key.withUnsafeBytes { Data($0).base64EncodedString() }
    }

    static func seal(_ plaintext: Data, base64Key: String) throws -> Data {
        guard let keyData = Data(base64Encoded: base64Key.trimmingCharacters(in: .whitespacesAndNewlines)),
              keyData.count == 32 else {
            throw CryptoEnvelopeError.invalidKey
        }
        let key = SymmetricKey(data: keyData)
        let sealed = try AES.GCM.seal(plaintext, using: key)
        guard let combined = sealed.combined else {
            throw CryptoEnvelopeError.invalidKey
        }
        return combined
    }
}

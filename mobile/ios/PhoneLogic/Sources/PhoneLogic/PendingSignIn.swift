/// One sign-in on its way through the browser. The verifier is the secret half (RFC 7636): the site
/// sees its hash first and the verifier itself only when the code is claimed. The state ties the
/// answer to this request.
public struct PendingSignIn {

    static let lifeSeconds: Int64 = 30 * 60

    public let state: String
    private let verifier: String
    private let started: Int64
    private var used = false

    public init(now: Int64) {
        self.init(verifier: Secret.make(), state: Secret.make(), started: now)
    }

    init(verifier: String, state: String, started: Int64) {
        self.verifier = verifier
        self.state = state
        self.started = started
    }

    public var challenge: String { Secret.base64(Sha256.hash(Array(verifier.utf8))) }

    func alive(_ now: Int64) -> Bool {
        !used && now >= started && now - started <= Self.lifeSeconds
    }

    /// The verifier, once, for the answer that carries this request's state; nil otherwise. A wrong
    /// state changes nothing: it would end a real sign-in.
    public mutating func take(_ answered: String?, now: Int64) -> String? {
        guard alive(now), let answered, Self.same(Array(state.utf8), Array(answered.utf8)) else { return nil }
        used = true
        return verifier
    }

    /// Takes the same time wherever the two differ.
    private static func same(_ a: [UInt8], _ b: [UInt8]) -> Bool {
        a.count == b.count && zip(a, b).reduce(UInt8(0)) { $0 | ($1.0 ^ $1.1) } == 0
    }
}

/// Random text nobody can guess, in the letters an address takes.
public enum Secret {

    /// The system's own generator, which is made for secrets.
    public static func make(bytes: Int = 32) -> String {
        var random = SystemRandomNumberGenerator()
        return base64((0..<bytes).map { _ in UInt8.random(in: .min ... .max, using: &random) })
    }

    static func base64(_ bytes: [UInt8]) -> String {
        let letters = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_".utf8)
        var out: [UInt8] = []
        var at = 0
        while at < bytes.count {
            let left = min(3, bytes.count - at)
            var group = 0
            for i in 0..<3 { group = (group << 8) + (i < left ? Int(bytes[at + i]) : 0) }
            for part in 0...left { out.append(letters[(group >> (18 - 6 * part)) & 63]) }
            at += 3
        }
        return String(decoding: out, as: UTF8.self)
    }
}

/// SHA-256 (FIPS 180-4). The system's own is not there where `swift test` runs on Linux.
enum Sha256 {

    private static let k: [UInt32] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ]

    static func hash(_ message: [UInt8]) -> [UInt8] {
        var h: [UInt32] = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
        var text = message
        text.append(0x80)
        while text.count % 64 != 56 { text.append(0) }
        let bits = UInt64(message.count) * 8
        for shift in stride(from: 56, through: 0, by: -8) { text.append(UInt8(truncatingIfNeeded: bits >> UInt64(shift))) }

        for block in stride(from: 0, to: text.count, by: 64) {
            var w = [UInt32](repeating: 0, count: 64)
            for i in 0..<16 {
                var word: UInt32 = 0
                for byte in text[(block + i * 4)..<(block + i * 4 + 4)] { word = (word << 8) | UInt32(byte) }
                w[i] = word
            }
            for i in 16..<64 {
                let near: UInt32 = w[i - 2]
                let far: UInt32 = w[i - 15]
                let s0: UInt32 = turn(far, 7) ^ turn(far, 18) ^ (far >> 3)
                let s1: UInt32 = turn(near, 17) ^ turn(near, 19) ^ (near >> 10)
                w[i] = w[i - 16] &+ s0 &+ w[i - 7] &+ s1
            }
            var v = h
            for i in 0..<64 {
                let s1: UInt32 = turn(v[4], 6) ^ turn(v[4], 11) ^ turn(v[4], 25)
                let choice: UInt32 = (v[4] & v[5]) ^ (~v[4] & v[6])
                let one: UInt32 = v[7] &+ s1 &+ choice &+ k[i] &+ w[i]
                let s0: UInt32 = turn(v[0], 2) ^ turn(v[0], 13) ^ turn(v[0], 22)
                let most: UInt32 = (v[0] & v[1]) ^ (v[0] & v[2]) ^ (v[1] & v[2])
                let first: UInt32 = one &+ s0 &+ most
                let fifth: UInt32 = v[3] &+ one
                v = [first, v[0], v[1], v[2], fifth, v[4], v[5], v[6]]
            }
            for i in 0..<8 { h[i] = h[i] &+ v[i] }
        }
        return h.flatMap { word -> [UInt8] in [24, 16, 8, 0].map { UInt8(truncatingIfNeeded: word >> $0) } }
    }

    private static func turn(_ word: UInt32, _ by: UInt32) -> UInt32 { (word >> by) | (word << (32 - by)) }
}

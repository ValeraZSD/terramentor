/// An address taken apart without repairing it. The rules that serve a file read `path`, byte for
/// byte as it arrived; the rules that forbid one read `loosePath`, the furthest anything on the way
/// could take it to mean.
public struct WebAddress: Equatable {

    /// Lower case, without the colon; nil when the address is broken.
    public let scheme: String?
    /// Host and port as written in lower case, without the scheme's own port. Nil outside the web's schemes.
    public let authority: String?
    public let userInfo: Bool
    /// Without query and fragment, still percent-encoded, at least "/". Nil outside the web's schemes.
    public let path: String?
    /// The path with its query and fragment.
    public let rest: String?

    private static let brokenOne = WebAddress(scheme: nil, authority: nil, userInfo: false, path: nil, rest: nil)

    public var broken: Bool { scheme == nil }

    public var web: Bool { scheme == "https" || scheme == "http" }

    /// - Parameter page: the app's own scheme, read like https
    public static func parse(_ url: String?, page: String? = nil) -> WebAddress {
        // Bytes, not characters: a combining mark after a slash would hide the slash.
        let text = Array((url ?? "").utf8)
        guard let colon = text.firstIndex(of: Ascii.colon), colon > 0 else { return brokenOne }
        let scheme = lowerCase(text[..<colon])
        guard isScheme(scheme) else { return brokenOne }
        let name = String(decoding: scheme, as: UTF8.self)
        guard name == "https" || name == "http" || name == page else {
            return WebAddress(scheme: name, authority: nil, userInfo: false, path: nil, rest: nil)
        }

        let from = colon + 3
        guard text.count >= from, text[colon + 1] == Ascii.slash, text[colon + 2] == Ascii.slash else { return brokenOne }
        let query = text[from...].firstIndex { $0 == Ascii.question || $0 == Ascii.hash } ?? text.count
        for byte in text[from..<query] where byte <= Ascii.space || byte == 0x7F || byte == Ascii.backslash { return brokenOne }
        let slash = text[from..<query].firstIndex(of: Ascii.slash) ?? query
        let authority = lowerCase(text[from..<slash])
        let at = authority.lastIndex(of: Ascii.at)
        var host = String(decoding: authority[(at.map { $0 + 1 } ?? 0)...], as: UTF8.self)
        let ownPort = name == "https" ? ":443" : name == "http" ? ":80" : ":"
        if host.hasSuffix(ownPort) { host = String(host.dropLast(ownPort.count)) } else if host.hasSuffix(":") { host = String(host.dropLast()) }
        guard host.wholeMatch(of: #/(\[[0-9a-f:.]+\]|[a-z0-9_.\-]+)(:[0-9]{1,5})?/#) != nil else { return brokenOne }
        let path = slash == query ? "/" : String(decoding: text[slash..<query], as: UTF8.self)
        return WebAddress(scheme: name, authority: host, userInfo: at != nil, path: path, rest: path + String(decoding: text[query...], as: UTF8.self))
    }

    private static func isScheme(_ text: [UInt8]) -> Bool {
        guard let first = text.first, Ascii.isLetter(first) else { return false }
        return text.allSatisfy { Ascii.isLetter($0) || Ascii.isDigit($0) || $0 == 0x2B || $0 == 0x2E || $0 == 0x2D }
    }

    private static func lowerCase(_ text: ArraySlice<UInt8>) -> [UInt8] {
        text.map { $0 >= 0x41 && $0 <= 0x5A ? $0 + 0x20 : $0 }
    }

    /// Decoded until nothing changes, one kind of slash, no empty or dot segments, lower case.
    public static func loosePath(_ path: String) -> String {
        var kept: [ArraySlice<UInt8>] = []
        let bytes = decodeAll(Array(path.utf8)).map { $0 == Ascii.backslash ? Ascii.slash : $0 }
        for segment in bytes.split(separator: Ascii.slash) {
            if segment.elementsEqual([Ascii.dot]) { continue }
            if segment.elementsEqual([Ascii.dot, Ascii.dot]) { _ = kept.popLast() } else { kept.append(segment) }
        }
        return kept.map { "/" + String(decoding: lowerCase($0), as: UTF8.self) }.joined().nonEmpty ?? "/"
    }

    /// Decoded again and again, for an escape hidden in an escape.
    static func decodeAll(_ text: [UInt8]) -> [UInt8] {
        var decoded = text
        for _ in 0..<4 {
            let next = decode(decoded)
            if next == decoded { break }
            decoded = next
        }
        return decoded
    }

    /// Percent-decoding that leaves a broken escape as it is.
    private static func decode(_ text: [UInt8]) -> [UInt8] {
        var out: [UInt8] = []
        out.reserveCapacity(text.count)
        var at = 0
        while at < text.count {
            if text[at] == Ascii.percent, at + 2 < text.count, let high = Ascii.hex(text[at + 1]), let low = Ascii.hex(text[at + 2]) {
                out.append(high * 16 + low)
                at += 3
            } else {
                out.append(text[at])
                at += 1
            }
        }
        return out
    }
}

enum Ascii {
    static let space = UInt8(ascii: " ")
    static let hash = UInt8(ascii: "#")
    static let percent = UInt8(ascii: "%")
    static let dot = UInt8(ascii: ".")
    static let slash = UInt8(ascii: "/")
    static let colon = UInt8(ascii: ":")
    static let question = UInt8(ascii: "?")
    static let at = UInt8(ascii: "@")
    static let backslash = UInt8(ascii: "\\")

    static func isDigit(_ byte: UInt8) -> Bool { byte >= 0x30 && byte <= 0x39 }

    static func isLetter(_ byte: UInt8) -> Bool { (byte >= 0x41 && byte <= 0x5A) || (byte >= 0x61 && byte <= 0x7A) }

    static func hex(_ byte: UInt8) -> UInt8? {
        switch byte {
        case 0x30...0x39: return byte - 0x30
        case 0x41...0x46: return byte - 0x37
        case 0x61...0x66: return byte - 0x57
        default: return nil
        }
    }
}

extension String {
    var nonEmpty: String? { isEmpty ? nil : self }
}

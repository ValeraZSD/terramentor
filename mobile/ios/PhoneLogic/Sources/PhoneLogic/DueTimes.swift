import Foundation

/// The review times the site gave: what was owed at one moment, and when more comes due. Seconds since 1970.
public struct DueTimes: Equatable {

    public static let most = 4000
    private static let mostCards: Int64 = 10_000_000

    public let at: Int64
    public let owed: Int64
    let when: [Int64]
    let many: [Int64]
    /// Nothing is known past this moment.
    public let until: Int64

    /// Nil when the list is not one the site would send.
    public init?(at: Int64, owed: Int64, when: [Int64], many: [Int64], until: Int64) {
        guard at > 0, until >= at, owed >= 0, owed <= Self.mostCards, when.count == many.count, when.count <= Self.most else { return nil }
        guard when.allSatisfy({ $0 > 0 }), many.allSatisfy({ $0 >= 1 && $0 <= Self.mostCards }), zip(when, when.dropFirst()).allSatisfy({ $0 <= $1 }) else { return nil }
        self.at = at
        self.owed = owed
        self.when = when
        self.many = many
        self.until = until
    }

    func dueBy(_ now: Int64) -> Int64 {
        zip(when, many).prefix { $0.0 <= now }.reduce(owed) { $0 + $1.1 }
    }

    /// The next moment more comes due, or nil.
    func nextAfter(_ now: Int64) -> Int64? {
        when.first { $0 > now }
    }
}

/// Written and read in the site's own shape: `{v: 1, at: ISO, owed, due: [[seconds, how many]], until}`.
extension DueTimes: Codable {

    private enum Key: String, CodingKey {
        case v, at, owed, due, until
    }

    public init(from decoder: Decoder) throws {
        let list = try decoder.container(keyedBy: Key.self)
        let due = try list.decode([[Int64]].self, forKey: .due)
        guard try list.decode(Int.self, forKey: .v) == 1, due.allSatisfy({ $0.count == 2 }), let at = Self.seconds(try list.decode(String.self, forKey: .at)),
              let read = DueTimes(at: at, owed: try list.decode(Int64.self, forKey: .owed), when: due.map { $0[0] }, many: due.map { $0[1] },
                                  until: try list.decode(Int64.self, forKey: .until)) else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "not a list of review times"))
        }
        self = read
    }

    public func encode(to encoder: Encoder) throws {
        var list = encoder.container(keyedBy: Key.self)
        try list.encode(1, forKey: .v)
        try list.encode(ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: TimeInterval(at))), forKey: .at)
        try list.encode(owed, forKey: .owed)
        try list.encode(zip(when, many).map { [$0, $1] }, forKey: .due)
        try list.encode(until, forKey: .until)
    }

    private static func seconds(_ text: String) -> Int64? {
        let format = ISO8601DateFormatter()
        if let date = format.date(from: text) { return Int64(date.timeIntervalSince1970.rounded(.down)) }
        format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return format.date(from: text).map { Int64($0.timeIntervalSince1970.rounded(.down)) }
    }
}

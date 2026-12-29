import Foundation

/// What the site told about the days ahead: the reviews owed at one moment and when more comes due, in seconds since 1970, how many topics each day has, and the most reviews each day asks for.
public struct DueTimes: Equatable {

    public static let most = 4000
    /// Of cards at one moment, and of topics on one day.
    private static let mostAtOnce: Int64 = 10_000_000
    private static let mostDays = 60

    public let at: Int64
    public let owed: Int64
    let when: [Int64]
    let many: [Int64]
    /// Nothing is known past this moment.
    public let until: Int64
    /// The first day of the plan as `PhoneDay` counts them, or nil when the site told none; `topics` has a number for it and for each day after it.
    private(set) var from: Int64?
    private(set) var topics: [Int64] = []
    /// The most reviews each of those days asks for (0 on a day off, a share while catching up), or `all`. As many as `topics`, or none when the site told none.
    private(set) var reviews: [Int64] = []
    private static let all: Int64 = -1

    /// Nil when the list is not one the site would send.
    public init?(at: Int64, owed: Int64, when: [Int64], many: [Int64], until: Int64) {
        guard at > 0, until >= at, owed >= 0, owed <= Self.mostAtOnce, when.count == many.count, when.count <= Self.most else { return nil }
        guard when.allSatisfy({ $0 > 0 }), many.allSatisfy({ $0 >= 1 && $0 <= Self.mostAtOnce }), zip(when, when.dropFirst()).allSatisfy({ $0 <= $1 }) else { return nil }
        self.at = at
        self.owed = owed
        self.when = when
        self.many = many
        self.until = until
    }

    /// The same with a plan. Nil when it is not one the site would send.
    func with(topics: [Int64], reviews: [Int64] = [], from: Int64) -> DueTimes? {
        guard !topics.isEmpty, topics.count <= Self.mostDays, topics.allSatisfy({ $0 >= 0 && $0 <= Self.mostAtOnce }) else { return nil }
        guard reviews.isEmpty || reviews.count == topics.count, reviews.allSatisfy({ $0 >= Self.all && $0 <= Self.mostAtOnce }) else { return nil }
        var planned = self
        planned.from = from
        planned.topics = topics
        planned.reviews = reviews
        return planned
    }

    /// What is due by then, and no more than its day asks for.
    func dueBy(_ now: Int64, day: Int64) -> Int64 {
        let count = zip(when, many).prefix { $0.0 <= now }.reduce(owed) { $0 + $1.1 }
        let limit = mostOn(day)
        return limit == Self.all ? count : min(count, limit)
    }

    /// Past the last day nothing is known to hold any back.
    private func mostOn(_ day: Int64) -> Int64 {
        guard let from else { return Self.all }
        let index = max(0, day - from)
        return index < Int64(reviews.count) ? reviews[Int(index)] : Self.all
    }

    /// Whether the words of these two days are the same with nothing coming due between them.
    func same(on one: Int64, as other: Int64) -> Bool {
        topicsOn(one) == topicsOn(other) && mostOn(one) == mostOn(other)
    }

    /// Before the first day it is the first day's number, as on the site; after the last one the last day's, for what is not done stays planned.
    func topicsOn(_ day: Int64) -> Int64 {
        guard let from else { return 0 }
        return topics[Int(max(0, min(day - from, Int64(topics.count) - 1)))]
    }

    /// The next moment more comes due, or nil.
    func nextAfter(_ now: Int64) -> Int64? {
        when.first { $0 > now }
    }
}

/// Written and read in the site's own shape: `{v: 1, at: ISO, owed, due: [[seconds, how many]], until, topics: {from: 'YYYY-MM-DD', days: [how many], reviews: [the most, or -1]}}`,
/// `topics` and its `reviews` optional.
extension DueTimes: Codable {

    private enum Key: String, CodingKey {
        case v, at, owed, due, until, topics
    }

    private struct Plan: Codable {
        let from: String
        let days: [Int64]
        let reviews: [Int64]?
    }

    public init(from decoder: Decoder) throws {
        let list = try decoder.container(keyedBy: Key.self)
        let due = try list.decode([[Int64]].self, forKey: .due)
        let wrong = DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "not a list of review times"))
        guard try list.decode(Int.self, forKey: .v) == 1, due.allSatisfy({ $0.count == 2 }), let at = Self.seconds(try list.decode(String.self, forKey: .at)),
              let read = DueTimes(at: at, owed: try list.decode(Int64.self, forKey: .owed), when: due.map { $0[0] }, many: due.map { $0[1] },
                                  until: try list.decode(Int64.self, forKey: .until)) else { throw wrong }
        guard let plan = try list.decodeIfPresent(Plan.self, forKey: .topics) else {
            self = read
            return
        }
        guard let from = PhoneDay.read(plan.from), let planned = read.with(topics: plan.days, reviews: plan.reviews ?? [], from: from) else { throw wrong }
        self = planned
    }

    public func encode(to encoder: Encoder) throws {
        var list = encoder.container(keyedBy: Key.self)
        try list.encode(1, forKey: .v)
        try list.encode(ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: TimeInterval(at))), forKey: .at)
        try list.encode(owed, forKey: .owed)
        try list.encode(zip(when, many).map { [$0, $1] }, forKey: .due)
        try list.encode(until, forKey: .until)
        try list.encodeIfPresent(from.map { Plan(from: PhoneDay.text($0), days: topics, reviews: reviews.isEmpty ? nil : reviews) }, forKey: .topics)
    }

    private static func seconds(_ text: String) -> Int64? {
        let format = ISO8601DateFormatter()
        if let date = format.date(from: text) { return Int64(date.timeIntervalSince1970.rounded(.down)) }
        format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return format.date(from: text).map { Int64($0.timeIntervalSince1970.rounded(.down)) }
    }
}

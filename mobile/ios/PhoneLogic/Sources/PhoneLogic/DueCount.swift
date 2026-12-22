/// What the widget and the reminder may say about reviews at one moment.
public struct DueCount: Equatable {

    public enum Account: String, Codable {
        case out, ended, `in`
    }

    public enum Words {
        /// Nobody has signed in.
        case signIn
        /// The site ended the session.
        case signInAgain
        /// `count` reviews.
        case count
        case nothing
        /// Reviews, without a number: the last contact is too old for one.
        case time
    }

    static let freshSeconds: Int64 = 26 * 3600
    /// A phone's clock may run this far behind the site's.
    private static let clockSlackSeconds: Int64 = 600

    public let words: Words
    public let count: Int64

    /// - Parameters:
    ///   - due: the stored review times
    ///   - contact: when the site last answered
    public static func at(_ account: Account, due: DueTimes?, contact: Int64, now: Int64) -> DueCount {
        switch account {
        case .out: return DueCount(words: .signIn, count: 0)
        case .ended: return DueCount(words: .signInAgain, count: 0)
        case .in: break
        }
        guard let due else { return DueCount(words: .time, count: 0) }
        let count = due.dueBy(now)
        let fresh = now - contact <= freshSeconds && contact - now <= clockSlackSeconds && now <= due.until
        if !fresh { return DueCount(words: .time, count: count) }
        return DueCount(words: count == 0 ? .nothing : .count, count: count)
    }

    /// Whether a reminder has something to say. A stored list that holds nothing due is no reason to ring, however old.
    public var worthAReminder: Bool { words == .signInAgain || count > 0 }

    /// The next moment the words can change by themselves, or nil.
    static func nextChange(_ account: Account, due: DueTimes?, contact: Int64, now: Int64) -> Int64? {
        guard account == .in, let due, at(account, due: due, contact: contact, now: now).words != .time else { return nil }
        let moments: [Int64?] = [due.nextAfter(now), contact + freshSeconds + 1, due.until + 1]
        return moments.compactMap { $0 }.filter { $0 > now }.min()
    }
}

/// The widget's looks ahead of time: the phone shows each at its moment without waking the app.
public struct WidgetPlan: Equatable {

    public struct Look: Equatable {
        /// Seconds since 1970.
        public let at: Int64
        public let count: DueCount
    }

    /// The phone takes no closer ones.
    static let leastSeconds: Int64 = 300

    public let looks: [Look]
    /// The words change again after the last look, so the phone has to ask for more.
    public let goesOn: Bool

    public static func make(_ account: DueCount.Account, due: DueTimes?, contact: Int64, now: Int64, most: Int = 60) -> WidgetPlan {
        var looks = [Look(at: now, count: DueCount.at(account, due: due, contact: contact, now: now))]
        var last = now
        while let change = DueCount.nextChange(account, due: due, contact: contact, now: last) {
            if looks.count == most { return WidgetPlan(looks: looks, goesOn: true) }
            last = max(change, last + leastSeconds)
            looks.append(Look(at: last, count: DueCount.at(account, due: due, contact: contact, now: last)))
        }
        return WidgetPlan(looks: looks, goesOn: false)
    }
}

import Foundation

/// What the widget and the reminder may say about today.
public struct DueCount: Equatable {

    public enum Account: String, Codable {
        case out, ended, `in`
    }

    public enum Words {
        /// Nobody has signed in.
        case signIn
        /// The site ended the session.
        case signInAgain
        /// `topics` and `cards`; one of them can be 0.
        case count
        case nothing
        /// Something, without a number: the last contact is too old for one.
        case time
    }

    /// Where a tap leads: the page's address.
    public enum Goal: String, CaseIterable {
        case review = "/review"
        /// Today with the list of its topics open (PhoneGate.tsx).
        case today = "/?topics"
    }

    static let freshSeconds: Int64 = 26 * 3600
    /// A phone's clock may run this far behind the site's.
    private static let clockSlackSeconds: Int64 = 600

    /// For the phone's list of widgets.
    public static let sample = DueCount(words: .count, topics: 3, cards: 12)

    public let words: Words
    /// Planned for today.
    public let topics: Int64
    /// To review now.
    public let cards: Int64

    /// - Parameters:
    ///   - due: what the site told
    ///   - contact: when the site last answered
    ///   - zone: the phone's: its day is the learner's
    public static func at(_ account: Account, due: DueTimes?, contact: Int64, now: Int64, zone: TimeZone) -> DueCount {
        switch account {
        case .out: return DueCount(words: .signIn, topics: 0, cards: 0)
        case .ended: return DueCount(words: .signInAgain, topics: 0, cards: 0)
        case .in: break
        }
        guard let due else { return DueCount(words: .time, topics: 0, cards: 0) }
        let today = PhoneDay.of(now, zone: zone)
        let topics = due.topicsOn(today)
        let cards = due.dueBy(now, day: today)
        let fresh = now - contact <= freshSeconds && contact - now <= clockSlackSeconds && now <= due.until
        return DueCount(words: !fresh ? .time : topics == 0 && cards == 0 ? .nothing : .count, topics: topics, cards: cards)
    }

    /// The learner is taken to the review when it is all there is, and otherwise to Today.
    public var goal: Goal { topics == 0 && cards > 0 ? .review : .today }

    /// Whether a reminder has something to say. A stored list that holds nothing to do is no reason to ring, however old.
    public var worthAReminder: Bool { words == .signInAgain || topics > 0 || cards > 0 }

    /// The next moment the words can change by themselves, or nil.
    static func nextChange(_ account: Account, due: DueTimes?, contact: Int64, now: Int64, zone: TimeZone) -> Int64? {
        guard account == .in, let due, at(account, due: due, contact: contact, now: now, zone: zone).words != .time else { return nil }
        let today = PhoneDay.of(now, zone: zone)
        // The numbers are good for 26 hours, so for two midnights at most.
        let midnight = (1...2).first { !due.same(on: today + $0, as: today) }.map { PhoneDay.moment(today + $0, zone: zone) }
        let moments: [Int64?] = [due.nextAfter(now), midnight, contact + freshSeconds + 1, due.until + 1]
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

    public static func make(_ account: DueCount.Account, due: DueTimes?, contact: Int64, now: Int64, zone: TimeZone, most: Int = 60) -> WidgetPlan {
        var looks = [Look(at: now, count: DueCount.at(account, due: due, contact: contact, now: now, zone: zone))]
        var last = now
        while let change = DueCount.nextChange(account, due: due, contact: contact, now: last, zone: zone) {
            if looks.count == most { return WidgetPlan(looks: looks, goesOn: true) }
            last = max(change, last + leastSeconds)
            looks.append(Look(at: last, count: DueCount.at(account, due: due, contact: contact, now: last, zone: zone)))
        }
        return WidgetPlan(looks: looks, goesOn: false)
    }
}

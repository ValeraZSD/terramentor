import Foundation

/// What the app remembers outside the page: whose reviews it counts, their times, and the reminder.
/// The session itself is not here. Moments are seconds since 1970.
public struct PhoneRecord: Codable, Equatable {

    static let refreshSeconds: Int64 = 20 * 3600
    /// After no answer, which is most often a phone that has just been switched on or is in flight mode.
    static let againSeconds: Int64 = 3600

    public private(set) var account = DueCount.Account.out
    /// Kept after the session ended, so another account is noticed.
    public private(set) var accountId: String?
    public private(set) var email: String?
    public private(set) var due: DueTimes?
    /// When the site last told the review times.
    public private(set) var contact: Int64 = 0
    /// When the app last asked the site by itself, whether or not it answered.
    private var attempt: Int64 = 0
    public private(set) var reminderWanted = false
    private var time: String?
    /// When the phone tells, or told, that the session ended; once is enough.
    private var endedNotice: Int64?

    /// What the page said last about its theme; nil when that is the phone's.
    private var pageIsDark: Bool?
    /// A sign-out is not over until the page's data is gone; the phone may close the app before.
    public private(set) var mustWipe = false

    private static let defaultTime = "09:00"

    public init() {}

    public var reminderTime: ClockTime {
        // The default is a clock time, so there always is one.
        ClockTime(time) ?? ClockTime(Self.defaultTime)!
    }

    // Who is signed in

    public mutating func signedIn(accountId: String, email: String) {
        if accountId != self.accountId {
            due = nil
            contact = 0
            attempt = 0
        }
        account = .in
        self.accountId = accountId
        self.email = email
        endedNotice = nil
    }

    public mutating func ended() {
        if account == .in { account = .ended }
    }

    /// Everything about the account goes, the reminder with it. What the page kept is still there until `wiped`.
    public mutating func signedOut() {
        self = PhoneRecord()
        mustWipe = true
    }

    /// Whether the page's data is somebody else's than this account's.
    public func mustWipe(for nextAccountId: String) -> Bool {
        mustWipe || (accountId != nil && accountId != nextAccountId)
    }

    public mutating func wiped() {
        mustWipe = false
    }

    // The page's look

    /// Whether the page is dark: what it said last, or the phone's own mode when it follows that or has not said anything.
    public func isDark(phone: Bool) -> Bool {
        pageIsDark ?? phone
    }

    public mutating func look(dark: Bool, followsPhone: Bool) {
        pageIsDark = followsPhone ? nil : dark
    }

    // Review times

    /// The page asked the site for this list, or the app did and the site answered now. The newer of two lists stays.
    public mutating func keepDue(_ list: DueTimes, answered: Int64 = 0, now: Int64) {
        contact = max(contact > now ? 0 : contact, answered, list.at)
        if let held = due, held.at <= now, list.at < held.at { return }
        due = list
    }

    public func count(_ now: Int64, zone: TimeZone = .current) -> DueCount {
        DueCount.at(account, due: due, contact: contact, now: now, zone: zone)
    }

    public func widget(_ now: Int64, zone: TimeZone = .current) -> WidgetPlan {
        WidgetPlan.make(account, due: due, contact: contact, now: now, zone: zone)
    }

    /// When the app may ask the site by itself again: at most once in 20 hours.
    public func nextRefresh(_ now: Int64) -> Int64 {
        attempt > now ? now : attempt + Self.refreshSeconds
    }

    public mutating func attempted(_ now: Int64) {
        attempt = now
    }

    /// The attempt made at `now` came to nothing.
    public mutating func attemptFailed(_ now: Int64) {
        attempt = now - Self.refreshSeconds + Self.againSeconds
    }

    /// The site itself spoke. The rest is a server that is starting, too busy or not there.
    public static func isAnswer(_ status: Int) -> Bool {
        status < 500 && status != 429
    }

    // The reminder

    public mutating func setReminder(_ on: Bool, time: ClockTime) {
        reminderWanted = on
        self.time = time.text
    }

    public struct Notice: Equatable {
        public let moment: ReminderClock.Moment
        public let count: DueCount
    }

    /// The reminders of the days ahead, each with what is known now about its moment. A day with nothing to do gets none.
    public func notices(from now: Int64, moments: [ReminderClock.Moment], zone: TimeZone = .current) -> [Notice] {
        if !reminderWanted || account == .out { return [] }
        if account == .ended, let told = endedNotice, told <= now { return [] }
        let all = moments.map { Notice(moment: $0, count: count($0.at, zone: zone)) }.filter(\.count.worthAReminder)
        return account == .ended ? Array(all.prefix(1)) : all
    }

    /// The phone has taken these notices and will show them.
    public mutating func planned(_ notices: [Notice], now: Int64) {
        guard account == .ended else { return }
        if let told = endedNotice, told <= now { return }
        endedNotice = notices.first?.moment.at
    }
}

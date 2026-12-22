import Foundation

/// A time of day, 'HH:MM'.
public struct ClockTime: Equatable {

    public let hour: Int
    public let minute: Int

    /// Nil for anything but 'HH:MM'.
    public init?(_ text: String?) {
        guard let match = text?.wholeMatch(of: #/([01][0-9]|2[0-3]):([0-5][0-9])/#), let hour = Int(match.1), let minute = Int(match.2) else { return nil }
        self.hour = hour
        self.minute = minute
    }

    public var text: String { Self.two(hour) + ":" + Self.two(minute) }

    private static func two(_ number: Int) -> String { number < 10 ? "0\(number)" : String(number) }
}

/// When the daily reminder rings: once a day at the chosen time of the place the phone is in.
/// The phone rings by itself, so the days ahead are set one by one and set anew at every use of the app.
public enum ReminderClock {

    /// Days without the app after which the reminder stops.
    public static let days = 14

    public struct Moment: Equatable {
        /// Seconds since 1970, in the zone the phone is in now.
        public let at: Int64
        /// The same moment on that zone's clock. The phone keeps to the clock when it travels.
        public let clock: DateComponents
    }

    /// The next moments. A time that has passed today starts tomorrow.
    public static func moments(from now: Int64, zone: TimeZone, time: ClockTime, count: Int = ReminderClock.days) -> [Moment] {
        let today = floorDivide(now + offset(zone, now), 86_400)
        let first = momentOn(day: today, time: time, zone: zone) > now ? today : today + 1
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return (first..<(first + Int64(count))).map { day in
            let at = momentOn(day: day, time: time, zone: zone)
            let read = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: Date(timeIntervalSince1970: TimeInterval(at)))
            return Moment(at: at, clock: DateComponents(year: read.year, month: read.month, day: read.day, hour: read.hour, minute: read.minute))
        }
    }

    /// A time the clocks skip moves on by the skipped hour; one they repeat is the first of the two.
    /// - Parameter day: days since 1 January 1970
    private static func momentOn(day: Int64, time: ClockTime, zone: TimeZone) -> Int64 {
        let wall = day * 86_400 + Int64(time.hour * 3600 + time.minute * 60)
        let before = offset(zone, wall - 86_400)
        let first = wall - before
        let after = offset(zone, first)
        if after == before { return first }
        let second = wall - after
        return offset(zone, second) == after ? second : first
    }

    private static func offset(_ zone: TimeZone, _ moment: Int64) -> Int64 {
        Int64(zone.secondsFromGMT(for: Date(timeIntervalSince1970: TimeInterval(moment))))
    }

    private static func floorDivide(_ a: Int64, _ b: Int64) -> Int64 {
        a >= 0 ? a / b : (a - b + 1) / b
    }
}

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

    /// The next moments, in seconds since 1970. A time that has passed today starts tomorrow.
    /// - Parameter zone: the one the phone is in now
    public static func moments(from now: Int64, zone: TimeZone, time: ClockTime, count: Int = ReminderClock.days) -> [Int64] {
        let seconds = Int64(time.hour * 3600 + time.minute * 60)
        let today = PhoneDay.of(now, zone: zone)
        let first = PhoneDay.moment(today, seconds: seconds, zone: zone) > now ? today : today + 1
        return (first..<(first + Int64(count))).map { PhoneDay.moment($0, seconds: seconds, zone: zone) }
    }

    /// A moment as the phone is told it. Without a zone, so that it keeps to the clock when the phone travels.
    /// - Parameter calendar: the phone's own, in which it reads a date without one: 2026 is 2569 in the Buddhist calendar
    public static func clock(_ moment: Int64, in calendar: Calendar) -> DateComponents {
        calendar.dateComponents([.year, .month, .day, .hour, .minute], from: Date(timeIntervalSince1970: TimeInterval(moment)))
    }
}

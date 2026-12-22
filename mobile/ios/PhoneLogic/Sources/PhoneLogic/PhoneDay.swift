import Foundation

/// A day on the phone's calendar, as the number of days since 1 January 1970.
enum PhoneDay {

    static func of(_ moment: Int64, zone: TimeZone) -> Int64 {
        floorDivide(moment + offset(zone, moment), 86_400)
    }

    /// Seconds since 1970. A time the clocks skip moves on by the skipped hour; one they repeat is the first of the two.
    /// - Parameter seconds: of the clock on the wall, since midnight
    static func moment(_ day: Int64, seconds: Int64 = 0, zone: TimeZone) -> Int64 {
        let wall = day * 86_400 + seconds
        let before = offset(zone, wall - 86_400)
        let first = wall - before
        let after = offset(zone, first)
        if after == before { return first }
        let second = wall - after
        return offset(zone, second) == after ? second : first
    }

    /// 'YYYY-MM-DD'. Nil for anything else.
    static func read(_ text: String) -> Int64? {
        guard let date = format.date(from: text), format.string(from: date) == text else { return nil }
        return floorDivide(Int64(date.timeIntervalSince1970), 86_400)
    }

    static func text(_ day: Int64) -> String {
        format.string(from: Date(timeIntervalSince1970: TimeInterval(day * 86_400)))
    }

    private static var format: ISO8601DateFormatter {
        let format = ISO8601DateFormatter()
        format.formatOptions = [.withFullDate]
        return format
    }

    private static func offset(_ zone: TimeZone, _ moment: Int64) -> Int64 {
        Int64(zone.secondsFromGMT(for: Date(timeIntervalSince1970: TimeInterval(moment))))
    }

    private static func floorDivide(_ a: Int64, _ b: Int64) -> Int64 {
        a >= 0 ? a / b : (a - b + 1) / b
    }
}

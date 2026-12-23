import Foundation
import PhoneLogic

/// What a count is called, in the widget and in the reminder.
enum Words {

    /// One line: the topics when there are any, for they are what the day is planned around.
    static func of(_ count: DueCount) -> String {
        switch count.words {
        case .signIn: return String(localized: "sign_in")
        case .signInAgain: return String(localized: "sign_in_again")
        case .nothing: return String(localized: "today_done")
        case .time: return String(localized: "today_time")
        case .count: return count.topics > 0 ? topics(count) : cards(count)
        }
    }

    /// What `of` leaves out, or nil.
    static func rest(_ count: DueCount) -> String? { both(count) ? cards(count) : nil }

    /// Everything on two short lines, for the lock screen.
    static func brief(_ count: DueCount) -> String {
        if !both(count) { return of(count) }
        return String(localized: "topics_short \(Int(count.topics))", locale: digits) + "\n" + String(localized: "cards_short \(Int(count.cards))", locale: digits)
    }

    static func topics(_ count: DueCount) -> String { String(localized: "topics_today \(Int(count.topics))", locale: digits) }
    static func cards(_ count: DueCount) -> String { String(localized: "due_count \(Int(count.cards))", locale: digits) }

    /// Under a number of its own.
    static func topicsUnit(_ count: DueCount) -> String { below(String(localized: "topics_unit \(Int(count.topics))", locale: digits)) }
    static func cardsUnit(_ count: DueCount) -> String { below(String(localized: "cards_unit \(Int(count.cards))", locale: digits)) }

    /// The words alone: Xcode wants the number in every plural form, so these have it on a line above.
    private static func below(_ text: String) -> String { text.split(separator: "\n").last.map(String.init) ?? text }

    /// In the digits the site prints, whatever the phone's language.
    static func number(_ count: Int64) -> String { String(count) }

    private static func both(_ count: DueCount) -> Bool { count.words == .count && count.topics > 0 && count.cards > 0 }

    private static let digits: Locale = {
        var parts = Locale.Components(locale: .current)
        parts.numberingSystem = Locale.NumberingSystem("latn")
        return Locale(components: parts)
    }()
}

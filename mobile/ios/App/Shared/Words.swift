import Foundation
import PhoneLogic

/// What a count is called, in the widget and in the reminder.
enum Words {

    static func of(_ count: DueCount) -> String {
        switch count.words {
        case .signIn: return String(localized: "sign_in")
        case .signInAgain: return String(localized: "sign_in_again")
        case .nothing: return String(localized: "due_nothing")
        case .time: return String(localized: "due_time")
        case .count: return String(localized: "due_count \(Int(count.count))", locale: digits)
        }
    }

    /// In the digits the site prints, whatever the phone's language.
    static func number(_ count: DueCount) -> String { String(count.count) }

    private static let digits: Locale = {
        var parts = Locale.Components(locale: .current)
        parts.numberingSystem = Locale.NumberingSystem("latn")
        return Locale(components: parts)
    }()
}

import PhoneLogic
import UserNotifications

/// The daily reminder: the next two weeks, one notice for each day, with its text written now.
/// Set anew whenever the app learns something, so a learner who stays away longer hears no more.
@MainActor
enum Reminders {

    enum Permission: String {
        case granted, denied, ask
    }

    private static let center = UNUserNotificationCenter.current()
    private static let names = (0..<ReminderClock.days).map { "reviews-\($0)" }

    private static let goalKey = "goal"

    /// Where a tap on the reminder leads.
    static func goal(_ response: UNNotificationResponse) -> DueCount.Goal {
        (response.notification.request.content.userInfo[goalKey] as? String).flatMap(DueCount.Goal.init(rawValue:)) ?? .today
    }

    static func permission() async -> Permission {
        switch await center.notificationSettings().authorizationStatus {
        case .notDetermined: return .ask
        case .denied: return .denied
        default: return .granted
        }
    }

    static func askPermission() async {
        _ = try? await center.requestAuthorization(options: [.alert, .sound])
    }

    static func plan() async {
        let allowed = await permission() == .granted
        let now = Int64.now
        let record = PhoneStore.app.record
        let moments = ReminderClock.moments(from: now, zone: .current, time: record.reminderTime)
        let notices = allowed ? record.notices(from: now, moments: moments) : []
        center.removePendingNotificationRequests(withIdentifiers: Array(names.dropFirst(notices.count)))
        for (name, notice) in zip(names, notices) {
            let content = UNMutableNotificationContent()
            content.title = Words.of(notice.count)
            if let body = notice.count.words == .signInAgain ? String(localized: "signed_out") : Words.rest(notice.count) { content.body = body }
            content.userInfo = [goalKey: notice.count.goal.rawValue]
            content.sound = .default
            // The clock on the phone, wherever it is by then.
            let trigger = UNCalendarNotificationTrigger(dateMatching: ReminderClock.clock(notice.moment, in: .current), repeats: false)
            try? await center.add(UNNotificationRequest(identifier: name, content: content, trigger: trigger))
        }
        PhoneStore.app.change { $0.planned(notices, now: now) }
    }

    /// With the app in front of the learner there is nothing to remind of.
    static func takeDown() {
        center.removeAllDeliveredNotifications()
    }
}

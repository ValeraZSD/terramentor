import BackgroundTasks
import PhoneLogic
import WidgetKit

/// Asks the site for the review times without the page, at most once a day, and brings the reminder and the widget up to date.
@MainActor
enum Refresh {

    private static let task = (Bundle.main.bundleIdentifier ?? "") + ".refresh"
    private static var planning: Task<Void, Never>?

    /// The widget and the reminders follow what the app now knows.
    static func show() {
        WidgetCenter.shared.reloadAllTimelines()
        let before = planning
        // One after the other: a plan overtaken by an older one would bring its words back.
        planning = Task {
            await before?.value
            await Reminders.plan()
        }
    }

    static func ifDue() async {
        let store = PhoneStore.app
        let now = Int64.now
        guard store.record.account == .in, store.record.nextRefresh(now) <= now, let session = SessionKey.read() else { return }
        store.change { $0.attempted(now) }
        guard let answer = try? await Site.ask("GET", "/site/app/due.json", session: session), PhoneRecord.isAnswer(answer.status) else {
            store.change { $0.attemptFailed(now) }
            return
        }
        // The answer is about the session that asked, which may have been replaced meanwhile.
        guard session == SessionKey.read() else { return }
        if answer.status == 401 {
            store.change { $0.ended() }
            SiteCookies.app.clear()
        } else if answer.status == 200, let due = try? JSONDecoder().decode(DueTimes.self, from: answer.body) {
            store.change { $0.keepDue(due, answered: .now, now: .now) }
        } else {
            return
        }
        show()
    }

    // While the app is closed, when the phone allows it

    static func register() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: task, using: .main) { task in
            MainActor.assumeIsolated {
                let work = Task {
                    await ifDue()
                    await planning?.value
                    schedule()
                    task.setTaskCompleted(success: !Task.isCancelled)
                }
                task.expirationHandler = { work.cancel() }
            }
        }
    }

    static func schedule() {
        let record = PhoneStore.app.record
        guard record.account == .in else {
            BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: task)
            return
        }
        let request = BGAppRefreshTaskRequest(identifier: task)
        request.earliestBeginDate = Date(timeIntervalSince1970: TimeInterval(record.nextRefresh(.now)))
        try? BGTaskScheduler.shared.submit(request)
    }
}

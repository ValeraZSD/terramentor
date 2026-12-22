import XCTest
@testable import PhoneLogic

private let noon: Int64 = 1_800_000_000
private let hour: Int64 = 3600
private let day: Int64 = 24 * hour

/// 3 owed at noon, 2 more at one, 5 more at six the next morning.
private let due = DueTimes(at: noon, owed: 3, when: [noon + hour, noon + 18 * hour], many: [2, 5], until: noon + 60 * day)
private let none = DueTimes(at: noon, owed: 0, when: [], many: [], until: noon + 60 * day)

final class DueCountTests: XCTestCase {

    private func says(_ words: DueCount.Words, _ count: Int64, _ got: DueCount, line: UInt = #line) {
        XCTAssertEqual(DueCount(words: words, count: count), got, line: line)
    }

    private func at(_ list: DueTimes?, contact: Int64 = noon, _ now: Int64) -> DueCount {
        DueCount.at(.in, due: list, contact: contact, now: now)
    }

    func testCountsWhatIsOwedAndWhatCameDueSince() {
        says(.count, 3, at(due, noon))
        says(.count, 3, at(due, noon + hour - 1))
        says(.count, 5, at(due, noon + hour))
        says(.count, 10, at(due, noon + 20 * hour))
    }

    func testNothingIsSaidOnlyWhenItIsKnown() {
        let one = DueTimes(at: noon, owed: 0, when: [noon + hour], many: [1], until: noon + 60 * day)
        says(.nothing, 0, at(one, noon))
        says(.count, 1, at(one, noon + hour))
        XCTAssertEqual(.time, at(nil, contact: 0, noon).words)
        XCTAssertEqual(.time, at(one, noon + 27 * hour).words)
        // A list cut short at its end says nothing about later.
        let cut = DueTimes(at: noon, owed: 0, when: [noon + hour], many: [1], until: noon + hour)
        XCTAssertEqual(.time, at(cut, noon + 2 * hour).words)
    }

    func testTheNumberGoesAfter26HoursWithoutContact() {
        XCTAssertEqual(.count, at(due, noon + 26 * hour).words)
        XCTAssertEqual(.time, at(due, noon + 26 * hour + 1).words)
        // A later contact keeps it, although the list itself is older.
        XCTAssertEqual(.count, at(due, contact: noon + 25 * hour, noon + 40 * hour).words)
        // A clock that was set back makes the age unknown.
        XCTAssertEqual(.time, at(due, noon - 5 * hour).words)
    }

    func testSignedOutHidesEveryNumber() {
        says(.signIn, 0, DueCount.at(.out, due: due, contact: noon, now: noon))
        says(.signInAgain, 0, DueCount.at(.ended, due: due, contact: noon, now: noon))
    }

    func testAReminderRingsOnlyForSomething() {
        XCTAssertTrue(at(due, noon).worthAReminder)
        XCTAssertTrue(at(due, noon + 3 * day).worthAReminder)
        XCTAssertFalse(at(none, noon).worthAReminder)
        XCTAssertFalse(at(none, noon + 3 * day).worthAReminder)
        XCTAssertFalse(at(nil, contact: 0, noon).worthAReminder)
        XCTAssertFalse(DueCount.at(.out, due: due, contact: noon, now: noon).worthAReminder)
        XCTAssertTrue(DueCount.at(.ended, due: due, contact: noon, now: noon).worthAReminder)
    }

    func testAListTheSiteWouldNotSendIsRefused() {
        XCTAssertNil(DueTimes(at: noon, owed: -1, when: [], many: [], until: noon))
        XCTAssertNil(DueTimes(at: noon, owed: 0, when: [noon + 2, noon + 1], many: [1, 1], until: noon + day))
        XCTAssertNil(DueTimes(at: noon, owed: 0, when: [noon + 1], many: [0], until: noon + day))
        XCTAssertNil(DueTimes(at: noon, owed: 0, when: [noon + 1], many: [1, 1], until: noon + day))
        XCTAssertNil(DueTimes(at: noon, owed: 0, when: Array(repeating: noon, count: 4001), many: Array(repeating: 1, count: 4001), until: noon + day))
        XCTAssertNil(DueTimes(at: noon, owed: 0, when: [], many: [], until: noon - 1))
    }

    func testReadsTheSitesListAndKeepsIt() throws {
        let text = #"{"v":1,"at":"2027-01-15T08:00:00.000Z","owed":3,"due":[[1800003600,2],[1800064800,5]],"until":1805184000,"later":true}"#
        let read = try JSONDecoder().decode(DueTimes.self, from: Data(text.utf8))
        XCTAssertEqual(due, read)
        XCTAssertEqual(read, try JSONDecoder().decode(DueTimes.self, from: JSONEncoder().encode(read)))
        for wrong in [text.replacingOccurrences(of: "\"v\":1", with: "\"v\":2"), text.replacingOccurrences(of: ",2]", with: "]"),
                      text.replacingOccurrences(of: "2027-01-15T", with: "yesterday "), text.replacingOccurrences(of: "\"owed\":3,", with: ""), "null", "<html>"] {
            XCTAssertThrowsError(try JSONDecoder().decode(DueTimes.self, from: Data(wrong.utf8)), wrong)
        }
    }
}

final class WidgetPlanTests: XCTestCase {

    func testEachChangeHasItsLookAndTheLastOneStays() {
        let plan = WidgetPlan.make(.in, due: due, contact: noon, now: noon)
        XCTAssertEqual([noon, noon + hour, noon + 18 * hour, noon + 26 * hour + 1], plan.looks.map(\.at))
        XCTAssertEqual([3, 5, 10, 10], plan.looks.map(\.count.count))
        // Without a word from the site the number goes, also when the app is never opened again.
        XCTAssertEqual([.count, .count, .count, .time], plan.looks.map(\.count.words))
        XCTAssertFalse(plan.goesOn)
        XCTAssertEqual([.signIn], WidgetPlan.make(.out, due: due, contact: noon, now: noon).looks.map(\.count.words))
    }

    func testCloseChangesShareALook() {
        let close = DueTimes(at: noon, owed: 0, when: [noon + 10, noon + 20, noon + 30], many: [1, 1, 1], until: noon + 60 * day)
        let plan = WidgetPlan.make(.in, due: close, contact: noon, now: noon)
        XCTAssertEqual([noon, noon + 300, noon + 26 * hour + 1], plan.looks.map(\.at))
        XCTAssertEqual(3, plan.looks[1].count.count)
    }

    func testALongDayAsksForMore() {
        let times = (1...50).map { noon + Int64($0) * 600 }
        let long = DueTimes(at: noon, owed: 0, when: times, many: times.map { _ in 1 }, until: noon + 60 * day)
        let plan = WidgetPlan.make(.in, due: long, contact: noon, now: noon, most: 10)
        XCTAssertEqual(10, plan.looks.count)
        XCTAssertTrue(plan.goesOn)
    }
}

final class PhoneRecordTests: XCTestCase {

    private var record = PhoneRecord()

    override func setUp() {
        record = PhoneRecord()
        record.signedIn(accountId: "a1", email: "a@learn.example")
    }

    private func list(_ at: Int64, _ owed: Int64) throws -> DueTimes {
        try XCTUnwrap(DueTimes(at: at, owed: owed, when: [], many: [], until: at + 60 * day))
    }

    func testAnotherAccountSeesNothingOfTheLastOne() throws {
        record.keepDue(try list(noon, 7), now: noon)
        record.ended()
        record.signedIn(accountId: "a1", email: "a@learn.example")
        XCTAssertEqual(7, record.count(noon).count)
        record.signedIn(accountId: "b2", email: "b@learn.example")
        XCTAssertEqual(DueCount(words: .time, count: 0), record.count(noon))
        XCTAssertEqual(0, record.contact)
    }

    func testSigningOutForgetsEverything() throws {
        record.keepDue(try list(noon, 7), now: noon)
        record.setReminder(true, time: try XCTUnwrap(ClockTime("07:30")))
        record.signedOut()
        record.wiped()
        XCTAssertEqual(PhoneRecord(), record)
        XCTAssertEqual("09:00", record.reminderTime.text)
        XCTAssertFalse(record.reminderWanted)
    }

    func testASignOutIsNotOverUntilThePagesDataIsGone() throws {
        XCTAssertFalse(record.mustWipe)
        record.signedOut()
        // The app was closed before it could.
        record = try JSONDecoder().decode(PhoneRecord.self, from: JSONEncoder().encode(record))
        XCTAssertTrue(record.mustWipe)
        // Nobody is named any more, so the next account is another one whoever it is.
        XCTAssertTrue(record.mustWipe(for: "a1"))
        record.wiped()
        XCTAssertFalse(record.mustWipe(for: "b2"))
    }

    func testAnotherAccountStartsWithoutThePagesData() {
        XCTAssertFalse(PhoneRecord().mustWipe(for: "a1"))
        record.ended()
        XCTAssertFalse(record.mustWipe(for: "a1"))
        XCTAssertTrue(record.mustWipe(for: "b2"))
    }

    func testThePagesLookCountsOnceItIsKnown() {
        XCTAssertFalse(record.isDark(phone: false))
        XCTAssertTrue(record.isDark(phone: true))
        record.look(dark: true)
        XCTAssertTrue(record.isDark(phone: false))
        record.look(dark: false)
        XCTAssertFalse(record.isDark(phone: true))
        // It was the account's choice, and the page starts afresh without one.
        record.signedOut()
        XCTAssertTrue(record.isDark(phone: true))
    }

    func testTheNewerOfTwoListsStays() throws {
        record.keepDue(try list(noon + 60, 4), now: noon + 60)
        record.keepDue(try list(noon, 9), now: noon + 61)
        XCTAssertEqual(4, record.count(noon + 61).count)
        // A list from a clock that ran ahead must not block every later one.
        record.keepDue(try list(noon + 9 * day, 1), now: noon + 9 * day)
        record.keepDue(try list(noon + 120, 2), now: noon + 120)
        XCTAssertEqual(DueCount(words: .count, count: 2), record.count(noon + 120))
    }

    func testAsksTheSiteOnceIn20Hours() {
        XCTAssertLessThanOrEqual(record.nextRefresh(noon), noon)
        record.attempted(noon)
        XCTAssertEqual(noon + 20 * hour, record.nextRefresh(noon + 1))
        // A clock set back must not stop it for long.
        XCTAssertEqual(noon - day, record.nextRefresh(noon - day))
    }

    func testAsksAgainAfterAnHourWhenNothingCameBack() {
        record.attempted(noon)
        record.attemptFailed(noon)
        XCTAssertEqual(noon + hour, record.nextRefresh(noon))
        for status in [200, 204, 401, 404] { XCTAssertTrue(PhoneRecord.isAnswer(status), "\(status)") }
        for status in [429, 500, 502, 503, 504] { XCTAssertFalse(PhoneRecord.isAnswer(status), "\(status)") }
    }

    func testIsReadBackAsItWasWritten() throws {
        record.keepDue(try XCTUnwrap(due), now: noon)
        record.setReminder(true, time: try XCTUnwrap(ClockTime("19:00")))
        record.attempted(noon)
        XCTAssertEqual(record, try JSONDecoder().decode(PhoneRecord.self, from: JSONEncoder().encode(record)))
    }
}

final class NoticeTests: XCTestCase {

    private var record = PhoneRecord()
    private var moments: [ReminderClock.Moment] = []

    override func setUpWithError() throws {
        record = PhoneRecord()
        record.signedIn(accountId: "a1", email: "a@learn.example")
        record.keepDue(try XCTUnwrap(due), now: noon)
        let time = try XCTUnwrap(ClockTime("19:00"))
        record.setReminder(true, time: time)
        moments = ReminderClock.moments(from: noon, zone: try XCTUnwrap(TimeZone(identifier: "UTC")), time: time)
    }

    func testEachDayIsPlannedWithWhatIsKnownAboutIt() {
        let notices = record.notices(from: noon, moments: moments)
        XCTAssertEqual(14, notices.count)
        // Noon here is eight in the morning: this evening still has a number, tomorrow evening has none.
        XCTAssertEqual(DueCount(words: .count, count: 5), notices[0].count)
        XCTAssertEqual(Array(repeating: DueCount.Words.time, count: 13), notices.dropFirst().map(\.count.words))
    }

    func testADayWithNothingDueStaysSilent() throws {
        record.keepDue(try XCTUnwrap(DueTimes(at: noon + 1, owed: 0, when: [noon + 3 * day], many: [1], until: noon + 60 * day)), now: noon + 1)
        XCTAssertEqual(moments.filter { $0.at >= noon + 3 * day }, record.notices(from: noon + 1, moments: moments).map(\.moment))
    }

    func testNobodyIsRemindedWithoutAskingForIt() throws {
        record.setReminder(false, time: try XCTUnwrap(ClockTime("19:00")))
        XCTAssertEqual([], record.notices(from: noon, moments: moments))
        record.signedOut()
        XCTAssertEqual([], record.notices(from: noon, moments: moments))
    }

    func testTheEndOfASessionIsToldOnce() {
        record.ended()
        let notices = record.notices(from: noon, moments: moments)
        XCTAssertEqual([.signInAgain], notices.map(\.count.words))
        record.planned(notices, now: noon)
        // Before it is shown the plan stays the same; after that there is nothing more to say.
        XCTAssertEqual(notices, record.notices(from: noon + 1, moments: moments))
        XCTAssertEqual([], record.notices(from: notices[0].moment.at, moments: moments))
        record.signedIn(accountId: "a1", email: "a@learn.example")
        XCTAssertEqual(14, record.notices(from: noon, moments: moments).count)
    }

    func testANoticeThatWasTakenBackWasNotTold() throws {
        record.ended()
        record.planned(record.notices(from: noon, moments: moments), now: noon)
        record.setReminder(false, time: record.reminderTime)
        record.planned([], now: noon + 1)
        record.setReminder(true, time: record.reminderTime)
        XCTAssertEqual(1, record.notices(from: noon + 2 * day, moments: moments).count)
    }
}

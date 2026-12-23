import XCTest
@testable import PhoneLogic

final class ReminderClockTests: XCTestCase {

    private func moment(_ text: String) throws -> Int64 {
        Int64(try XCTUnwrap(ISO8601DateFormatter().date(from: text)).timeIntervalSince1970)
    }

    private func next(_ want: [String], from now: String, _ time: String, zone: String = "Europe/Amsterdam", line: UInt = #line) throws {
        let got = ReminderClock.moments(from: try moment(now), zone: try XCTUnwrap(TimeZone(identifier: zone)), time: try XCTUnwrap(ClockTime(time)), count: want.count)
        XCTAssertEqual(try want.map(moment), got, line: line)
    }

    func testRingsOnceADayAtItsTime() throws {
        try next(["2026-07-10T17:00:00Z", "2026-07-11T17:00:00Z", "2026-07-12T17:00:00Z"], from: "2026-07-10T08:00:00Z", "19:00")
        // The moment itself has passed.
        try next(["2026-07-11T17:00:00Z"], from: "2026-07-10T17:00:00Z", "19:00")
        try next(["2026-07-10T17:00:00Z"], from: "2026-07-09T22:01:00Z", "19:00")
        try next(["2026-07-10T18:30:00Z"], from: "2026-07-10T18:00:00Z", "20:30")
    }

    func testTwoWeeksAreSetAhead() throws {
        let zone = try XCTUnwrap(TimeZone(identifier: "Europe/Amsterdam"))
        let all = ReminderClock.moments(from: try moment("2026-07-10T08:00:00Z"), zone: zone, time: try XCTUnwrap(ClockTime("19:00")))
        XCTAssertEqual(14, all.count)
        XCTAssertEqual(try moment("2026-07-23T17:00:00Z"), all.last)
    }

    func testTheClockIsReadInThePhonesOwnCalendar() throws {
        for (kind, year) in [(Calendar.Identifier.gregorian, 2026), (.buddhist, 2569)] {
            var calendar = Calendar(identifier: kind)
            calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "Europe/Amsterdam"))
            XCTAssertEqual(DateComponents(year: year, month: 7, day: 23, hour: 19, minute: 0), ReminderClock.clock(try moment("2026-07-23T17:00:00Z"), in: calendar))
        }
    }

    func testTheClockChangesMoveItsMoment() throws {
        // Summer time starts on 29 March 2026 at 02:00 and ends on 25 October 2026 at 03:00.
        try next(["2026-03-29T17:00:00Z"], from: "2026-03-28T18:30:00Z", "19:00")
        try next(["2026-10-25T18:00:00Z"], from: "2026-10-24T17:30:00Z", "19:00")
        // 02:30 does not exist that day: 03:30 summer time.
        try next(["2026-03-29T01:30:00Z", "2026-03-30T00:30:00Z"], from: "2026-03-28T12:00:00Z", "02:30")
        // 02:30 comes twice: the first rings, the second does not.
        try next(["2026-10-25T00:30:00Z", "2026-10-26T01:30:00Z"], from: "2026-10-24T12:00:00Z", "02:30")
        try next(["2026-10-26T01:30:00Z"], from: "2026-10-25T01:30:00Z", "02:30")
    }

    func testAnotherZoneMeansItsOwnEvening() throws {
        try next(["2026-07-10T23:00:00Z"], from: "2026-07-10T12:00:00Z", "19:00", zone: "America/New_York")
        try next(["2026-07-11T10:00:00Z"], from: "2026-07-10T12:00:00Z", "19:00", zone: "Asia/Tokyo")
    }

    func testReadsOnlyAClockTime() {
        XCTAssertEqual(7, ClockTime("07:05")?.hour)
        XCTAssertEqual(5, ClockTime("07:05")?.minute)
        XCTAssertEqual("07:05", ClockTime("07:05")?.text)
        let others: [String?] = [nil, "", "7:05", "24:00", "07:60", "07:05:00", "07:05 "]
        for text in others { XCTAssertNil(ClockTime(text), text ?? "nil") }
    }
}

final class SignInTests: XCTestCase {

    private let now: Int64 = 1_800_000_000
    private var pending = PendingSignIn(now: 1_800_000_000)

    override func setUp() {
        pending = PendingSignIn(now: now)
    }

    /// The example of RFC 7636, appendix B.
    func testTheChallengeIsTheOneOfTheStandard() {
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
        var known = PendingSignIn(verifier: verifier, state: "s", started: now)
        XCTAssertEqual("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", known.challenge)
        XCTAssertEqual(verifier, known.take("s", now: now))
    }

    /// The examples of FIPS 180: nothing, one block, and a text whose length needs a second block.
    func testTheHashIsTheOneOfTheStandard() {
        func hex(_ text: String) -> String { Sha256.hash(Array(text.utf8)).map { String(format: "%02x", Int($0)) }.joined() }
        XCTAssertEqual("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", hex(""))
        XCTAssertEqual("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", hex("abc"))
        XCTAssertEqual("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1", hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"))
    }

    func testTheRightAnswerWorksOnce() {
        XCTAssertEqual(43, pending.take(pending.state, now: now + 60)?.count)
        XCTAssertNil(pending.take(pending.state, now: now + 60))
    }

    func testAWrongAnswerGetsNothingAndEndsNothing() {
        let other = PendingSignIn(now: now)
        XCTAssertNotEqual(other.state, pending.state)
        let wrong: [String?] = [nil, "", other.state, pending.state + "x", String(pending.state.dropFirst())]
        for state in wrong { XCTAssertNil(pending.take(state, now: now), state ?? "nil") }
        XCTAssertNotNil(pending.take(pending.state, now: now))
    }

    func testItLivesHalfAnHour() {
        XCTAssertNil(pending.take(pending.state, now: now + 30 * 60 + 1))
        // A clock set back must not lengthen it.
        XCTAssertNil(pending.take(pending.state, now: now - 1))
        XCTAssertNotNil(pending.take(pending.state, now: now + 30 * 60))
    }

    func testTheSiteIsAskedWithTheContractsWords() throws {
        let known = PendingSignIn(verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk", state: "st", started: now)
        let url = try XCTUnwrap(SiteSignIn.connect(site: "learn.example", app: "com.terramentor.app", device: "A+B & C", pending: known))
        XCTAssertEqual(
            "https://learn.example/connect?v=1&kind=app&app=com.terramentor.app&platform=ios&state=st&challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&name=A%2BB%20%26%20C",
            url.absoluteString
        )
        let new = try XCTUnwrap(SiteSignIn.connect(site: "learn.example", app: "com.terramentor.app", device: "A+B & C", pending: known, create: true))
        XCTAssertEqual(url.absoluteString + "&new=1", new.absoluteString)
    }

    func testOnlyTheSitesAnswerIsOne() {
        let code = String(repeating: "c", count: 43)
        let back = "https://learn.example/site/app/signed-in"
        XCTAssertEqual(.code(code, state: "s"), SiteSignIn.back("\(back)?code=\(code)&state=s", site: "learn.example"))
        XCTAssertEqual(.denied(state: "s"), SiteSignIn.back("\(back)?error=denied&state=s", site: "learn.example"))
        for answer in ["code=short", "code=\(code)%0A", "x=1"] { XCTAssertEqual(.failed(state: "s"), SiteSignIn.back("\(back)?\(answer)&state=s", site: "learn.example"), answer) }
        for url in ["\(back)?code=\(code)", "https://evil.example/site/app/signed-in?code=\(code)&state=s", "http://learn.example/site/app/signed-in?code=\(code)&state=s",
                    "https://learn.example/connect?code=\(code)&state=s", "terramentor://learn.example/site/app/signed-in?code=\(code)&state=s", ""] {
            XCTAssertNil(SiteSignIn.back(url, site: "learn.example"), url)
        }
    }

    func testASessionThatCannotBeACookieIsRefused() {
        func read(_ session: String, _ cookie: String = "__Host-tm_session", _ age: Int = 60) -> SiteSignIn.Session? {
            SiteSignIn.session(Data(#"{"session":"\#(session)","cookie":"\#(cookie)","maxAge":\#(age),"account":{"id":"a1","email":"a@learn.example"}}"#.utf8))
        }
        XCTAssertEqual("abc", read("abc")?.session)
        XCTAssertEqual("a@learn.example", read("abc")?.account.email)
        for session in ["", "a b", "a;b", "a\\r\\nb", "a,b"] { XCTAssertNil(read(session), session) }
        XCTAssertNil(read("abc", "a=b"))
        XCTAssertNil(read("abc", "__Host-tm_session", 0))
        XCTAssertNil(SiteSignIn.session(Data("<html>".utf8)))
    }
}

final class FileTests: XCTestCase {

    /// Hands the bytes out in pieces, as another app may.
    private func pieces(_ bytes: Data, of size: Int) -> () -> Data? {
        var rest = bytes[...]
        return {
            let next = Data(rest.prefix(size))
            rest = rest.dropFirst(size)
            return next.isEmpty ? nil : next
        }
    }

    func testTakesAWholePdf() throws {
        let pdf = Data(("%PDF-1.7\n" + String(repeating: "x", count: 20_000)).utf8)
        for size in [1, 7, 65_536] {
            var out = Data()
            XCTAssertEqual(Int64(pdf.count), try SharedPdf.copy(read: pieces(pdf, of: size), write: { out.append($0) }, largest: Int64(pdf.count)))
            XCTAssertEqual(pdf, out)
        }
    }

    func testRefusesWhatIsNotOneOrIsTooLarge() {
        func refusal(_ text: String, _ size: Int, _ largest: Int64) -> SharedPdf.Refused? {
            do {
                _ = try SharedPdf.copy(read: pieces(Data(text.utf8), of: size), write: { _ in }, largest: largest)
                return nil
            } catch {
                return error as? SharedPdf.Refused
            }
        }
        for size in [1, 100] {
            for text in ["", "%PD", "<html>%PDF-1.7", " %PDF-1.7", "%pdf-1.7"] { XCTAssertEqual(.notPdf, refusal(text, size, 100), text) }
            XCTAssertEqual(.tooBig, refusal("%PDF-12345", size, 9))
        }
        XCTAssertEqual("too_big", SharedPdf.Refused.tooBig.rawValue)
        XCTAssertEqual("not_pdf", SharedPdf.Refused.notPdf.rawValue)
    }

    func testANameIsOnlyAName() {
        XCTAssertEqual("evil.pdf", SharedPdf.cleanName("../../files/client/evil.pdf"))
        XCTAssertEqual("evil.pdf", SharedPdf.cleanName("..\\..\\evil.pdf"))
        XCTAssertEqual("index.html.pdf", SharedPdf.cleanName("a/index.html"))
        XCTAssertEqual("Linear algebra (2).PDF", SharedPdf.cleanName("Linear algebra (2).PDF"))
        XCTAssertEqual("Матан.pdf", SharedPdf.cleanName("Матан.pdf"))
        XCTAssertEqual("fdp.exe.pdf", SharedPdf.cleanName("\u{202E}fdp.exe\u{0}\n"))
        XCTAssertEqual("a_b.pdf", SharedPdf.cleanName("a:b.pdf"))
        let empty: [String?] = [nil, "", "..", "/", "\u{200B}", " . "]
        for name in empty { XCTAssertEqual("document.pdf", SharedPdf.cleanName(name)) }
        let cut = SharedPdf.cleanName(String(repeating: "\u{1F600}", count: 300) + ".pdf")
        XCTAssertTrue(cut.unicodeScalars.count <= 120 && cut.utf8.count <= 240 && cut.hasSuffix("\u{1F600}.pdf"), cut)
    }

    func testTheHeadersRealNameWins() {
        XCTAssertEqual("Матан+1.pdf", FileNames.fromDisposition("attachment; filename=\"_.pdf\"; filename*=UTF-8''%D0%9C%D0%B0%D1%82%D0%B0%D0%BD+1.pdf"))
        XCTAssertEqual("a b.pdf", FileNames.fromDisposition("inline; filename=\"a b.pdf\""))
        XCTAssertEqual("_.pdf", FileNames.fromDisposition("attachment; filename=\"_.pdf\"; filename*=UTF-8''%ZZ"))
        XCTAssertNil(FileNames.fromDisposition("inline"))
        XCTAssertNil(FileNames.fromDisposition(nil))
    }
}

final class UploadFormTests: XCTestCase {

    private func text(_ data: Data) -> String { String(decoding: data, as: UTF8.self) }

    func testIsTheFormABrowserWouldSend() throws {
        var form = try XCTUnwrap(UploadForm(parts: [
            .text(name: "title", value: "Één"),
            .file(name: "file", filename: "a\"b\r\n.pdf", type: "application/pdf", size: 5),
            .file(name: "file", filename: "empty", type: "nonsense\r\nX: y", size: 0),
            .text(name: "last", value: "")
        ], boundary: "B"))
        XCTAssertEqual("multipart/form-data; boundary=B", form.contentType)
        var sent = try form.take(1, Data("ab".utf8))
        sent.append(try form.take(1, Data("cde".utf8)))
        sent.append(try form.finish())
        XCTAssertEqual(text(sent), """
        --B\r
        Content-Disposition: form-data; name="title"\r
        \r
        Één\r
        --B\r
        Content-Disposition: form-data; name="file"; filename="a%22b%0D%0A.pdf"\r
        Content-Type: application/pdf\r
        \r
        abcde\r
        --B\r
        Content-Disposition: form-data; name="file"; filename="empty"\r
        Content-Type: application/octet-stream\r
        \r
        \r
        --B\r
        Content-Disposition: form-data; name="last"\r
        \r
        \r
        --B--\r

        """)
    }

    /// A file that arrived with a hole in it must not be stored as whole.
    func testAMissingOrStrayPieceStopsIt() throws {
        let parts: [UploadForm.Part] = [.file(name: "a", filename: "a", type: "", size: 2), .file(name: "b", filename: "b", type: "", size: 2)]
        var early = try XCTUnwrap(UploadForm(parts: parts))
        _ = try early.take(0, Data([1]))
        XCTAssertThrowsError(try early.finish())
        var late = try XCTUnwrap(UploadForm(parts: parts))
        XCTAssertThrowsError(try late.take(1, Data([1])))
        var long = try XCTUnwrap(UploadForm(parts: parts))
        XCTAssertThrowsError(try long.take(0, Data([1, 2, 3])))
        XCTAssertNil(UploadForm(parts: []))
        XCTAssertNil(UploadForm(parts: [.file(name: "a", filename: "a", type: "", size: UploadForm.largest + 1)]))
        XCTAssertNil(UploadForm(parts: [.file(name: "a", filename: "a", type: "", size: -1)]))
    }
}

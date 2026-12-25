import XCTest
@testable import PhoneLogic

final class RequestRuleTests: XCTestCase {

    private let page = "terramentor://learn.example"
    private var rule: RequestRule!

    override func setUpWithError() throws {
        rule = try RequestRule(
            page: "terramentor",
            site: "learn.example",
            screens: ["/", "/projects", "/review", "/project/:projectId", "/project/:projectId/:view/:nodeId"],
            files: ["/index.html", "/sandbox.html", "/theme-boot.js", "/assets/index-AbC1.js"]
        )
    }

    private func main(_ want: RequestRule.Answer, _ urls: String..., line: UInt = #line) {
        for url in urls { XCTAssertEqual(want, rule.answer(method: "GET", url: url, mainFrame: true), "main GET \(url)", line: line) }
    }

    private func sub(_ want: RequestRule.Answer, _ urls: String..., line: UInt = #line) {
        for url in urls { XCTAssertEqual(want, rule.answer(method: "GET", url: url, mainFrame: false), "sub GET \(url)", line: line) }
    }

    func testTheAppAnswersItsFilesAndScreens() {
        sub(.file, page + "/assets/index-AbC1.js", page + "/theme-boot.js?v=2")
        XCTAssertEqual(.file, rule.answer(method: "HEAD", url: page + "/theme-boot.js", mainFrame: false))
        main(.screen, page, page + "/", page + "/projects", page + "/projects/", page + "/project/12?tab=/api/x#/site/y", page + "/project/12/study/34")
    }

    /// The failure this rule exists for: the client's page as a 200 for a call of the server.
    func testTheServerKeepsEverythingElse() {
        for path in ["/api/projects", "/site/account.json", "/site/sign-in", "/site/privacy", "/connect", "/unknown", "/api"] {
            main(.network, page + path)
            sub(.network, page + path)
        }
        // A screen only as the main page; every form and upload goes out, also to a screen's or a file's path.
        sub(.network, page + "/projects")
        for method in ["POST", "PUT", "DELETE", "PATCH", "OPTIONS", "get"] {
            XCTAssertEqual(.network, rule.answer(method: method, url: page + "/projects", mainFrame: false))
            XCTAssertEqual(.network, rule.answer(method: method, url: page + "/theme-boot.js", mainFrame: false))
        }
        // One segment for a name, no more and no less.
        main(.network, page + "/project", page + "/project//", page + "/project/1/2", page + "/project/1/2/3/4", page + "/PROJECTS")
    }

    /// The answer to a form that leaves the page would take the client's place.
    func testAFormNeverBecomesTheMainPage() {
        for method in ["POST", "PUT", "DELETE", "get"] {
            for path in ["/site/sign-out", "/projects", "/theme-boot.js"] {
                XCTAssertEqual(.missing, rule.answer(method: method, url: page + path, mainFrame: true), "\(method) \(path)")
            }
        }
    }

    func testAFileOfAnotherBuildIsMissing() {
        sub(.missing, page + "/assets/index-Old9.js", page + "/assets/../assets/index-AbC1.js", page + "/ASSETS/index-AbC1.js", page + "/assets/%69ndex-AbC1.js")
        main(.missing, page + "/assets/")
    }

    func testAServiceWorkerIsNeverFound() {
        for path in ["/sw.js", "/sw.js?x=1", "/%73w.js", "/%2573w.js", "//sw.js", "/x/../sw.js", "/x/%2e%2e/sw.js", "/SW.js", "/./sw.js"] {
            sub(.missing, page + path)
        }
    }

    func testNativePathsNeverReachTheNetwork() {
        sub(.native, page + "/__app/shared/abc")
        XCTAssertEqual(.native, rule.answer(method: "POST", url: page + "/__app/shared/abc", mainFrame: false))
        for path in ["/__app", "/%5f_app/shared/abc", "//__app/shared/abc", "/__APP/shared/abc", "/api/../__app/shared/abc",
                     "/api/%2e%2e/__app/x", "/__app%2fshared/abc", "/__app%5cshared", "/%252e%252e/%255f_app/x"] {
            sub(.missing, page + path)
        }
        sub(.missing, "terramentor://user@learn.example/__app/shared/abc")
        sub(.network, page + "/__apple")
    }

    func testHostilePathsNeverBecomeAScreen() {
        for path in ["/project/..%2f..%2fapi", "/project/%2e%2e", "/project/..", "/project/a%2fb", "/project/a%5cb", "/project/a%252fb", "/project/a%2f..%2fb",
                     "/project/a%00", "//projects", "/projects//", "/./projects", "/%70rojects"] {
            main(.network, page + path)
        }
        main(.missing, page + "/project\\api", page + "/project/a b", page + "\\projects")
    }

    /// The app reaches one site. What asks for another place gets nothing, and never with the session.
    func testAnotherPlaceIsNotTheSite() {
        for url in ["https://learn.example/", "http://learn.example/", "terramentor://learn.example:8443/", "terramentor://learn.example.evil.example/",
                    "terramentor://evil.example/api/projects", "terramentor://learn.example@evil.example/", "terramentor://learn.example./",
                    "terramentor://a:b@learn.example/projects", "terramentor:/learn.example/projects", "terramentor://learn%2eexample/projects",
                    "terramentor:projects", "terramentor-app://learn.example/projects", "data:text/html,x", "blob:terramentor://learn.example/1"] {
            main(.missing, url)
            sub(.missing, url)
        }
        main(.screen, "TERRAMENTOR://LEARN.example/projects")
        let onAPort = try? RequestRule(page: "terramentor", site: "tm.example:8443", screens: ["/"], files: [])
        XCTAssertEqual(.screen, onAPort?.answer(method: "GET", url: "terramentor://tm.example:8443/", mainFrame: true))
        XCTAssertEqual(.missing, onAPort?.answer(method: "GET", url: "terramentor://tm.example/", mainFrame: true))
    }

    func testAPageLeavesOnlyForTheRightPlace() {
        for url in [page + "/", page + "/?topics", page + "/review", page + "/project/1?x=/api", "https://learn.example/review"] { XCTAssertEqual(.stay, rule.mainFrameWay(url), url) }
        for url in [page + "/site/sign-in", page + "/api/documents/1/original", page + "/sandbox.html", page + "/projects//", "https://learn.example/site/privacy",
                    "http://learn.example/", "https://en.wikipedia.org/wiki/X", "https://learn.example:8443/"] {
            XCTAssertEqual(.browser, rule.mainFrameWay(url), url)
        }
        for url in ["mailto:a@b.example", "tel:+311", "MAILTO:a@b.example"] { XCTAssertEqual(.app, rule.mainFrameWay(url), url) }
        for url in ["shortcuts://run-shortcut", "file:///private/var/x", "itms-apps://x", "javascript:alert(1)", "data:text/html,x", "about:blank",
                    "blob:terramentor://learn.example/1", "terramentor://evil.example/", "capacitor://localhost/", "https://learn.example@evil.example/",
                    "https://learn.example\\@evil.example/", page + "/__app/shared/x", "https://learn.example/__app/shared/x", "", "projects"] {
            XCTAssertEqual(.refuse, rule.mainFrameWay(url), url)
        }
    }

    func testAFrameCannotOpenAnotherApp() {
        for url in [page + "/sandbox.html", page + "/api/documents/1/original", "about:srcdoc", "blob:terramentor://learn.example/1"] {
            XCTAssertEqual(.stay, rule.subFrameWay(url), url)
        }
        for url in ["shortcuts://x", "tel:+311", "mailto:a@b.example", "https://evil.example/", "https://learn.example/", "capacitor://localhost/", "javascript:1"] {
            XCTAssertEqual(.refuse, rule.subFrameWay(url), url)
        }
    }

    func testAnAddressGoesOutAsTheSitesAndComesInAsThePages() {
        XCTAssertEqual("https://learn.example/settings?a=1#ai", rule.outsideAddress(page + "/settings?a=1#ai"))
        XCTAssertEqual("https://en.wikipedia.org/wiki/X#y", rule.outsideAddress("https://en.wikipedia.org/wiki/X#y"))
        for url in ["terramentor://evil.example/", "file:///x", "tel:+311", "https://a@b.example/", ""] { XCTAssertNil(rule.outsideAddress(url), url) }
        XCTAssertEqual(page + "/review?a=1#b", rule.pageAddress("https://learn.example/review?a=1#b"))
        XCTAssertEqual(page + "/", rule.pageAddress(page))
        for url in ["https://evil.example/review", "http://learn.example/review", "terramentor://evil.example/"] { XCTAssertNil(rule.pageAddress(url), url) }
    }

    func testOnlyTheServersPathsAreFetchedWithTheSession() {
        for path in ["/api/documents/1/original", "/site/export/download?x=%2F..", "/api/files/a%2Fb.pdf", "/site/sign-ins"] { XCTAssertTrue(RequestRule.isServerPath(path), path) }
        let others: [String?] = [nil, "", "/", "api/x", "//evil.example/api/x", "/api/../__app/shared/x", "/api/%2e%2e/%2e%2e/connect", "/api\\x", "/api/a b", "/api/x#y",
                                 "/connect", "https://evil.example/api/x", "@evil.example/api/x", "/site/sign-in", "/site/sign-in?x=1", "/site/%2573ign-in", "/SITE/Sign-In/code", "/api/../site/sign-in"]
        for path in others {
            XCTAssertFalse(RequestRule.isServerPath(path), path ?? "nil")
            XCTAssertFalse(RequestRule.isUploadPath(path), path ?? "nil")
        }
    }

    func testOnlyFilesAndExportsAreSavedAndFormsGoToTheApi() {
        for path in ["/api/projects/1/export", "/site/export/download?x=1"] { XCTAssertTrue(RequestRule.isDownloadPath(path), path) }
        for path in ["/site/sign-out", "/site/export", "/site/export/%2e%2e/admin", "/site/exports/x", "/connect"] {
            XCTAssertFalse(RequestRule.isDownloadPath(path), path)
        }
        XCTAssertTrue(RequestRule.isUploadPath("/api/documents?x=1"))
        for path in ["/site/import", "/api/%2e%2e/site/import"] { XCTAssertFalse(RequestRule.isUploadPath(path), path) }
    }

    func testAScreenListThatWouldHideTheServerIsRefused() {
        for pattern in ["/*", "/:any", "/api/x", "/site/x", "/__app/x", "projects"] {
            XCTAssertThrowsError(try RequestRule(page: "terramentor", site: "learn.example", screens: [pattern], files: []), pattern)
        }
    }
}

final class OwnRequestTests: XCTestCase {

    private let page = "terramentor://learn.example"

    /// Lesson content runs in frames with the origin "null". It must never speak to the site as the client.
    func testOnlyThePageItselfIsTheClient() {
        XCTAssertTrue(OwnRequest.isPages(method: "POST", headers: ["Origin": page], page: page))
        XCTAssertTrue(OwnRequest.isPages(method: "GET", headers: [:], page: page))
        XCTAssertTrue(OwnRequest.isPages(method: "GET", headers: ["Sec-Fetch-Site": "same-origin"], page: page))
        for origin in ["null", "", "https://learn.example", "terramentor://evil.example", "capacitor://localhost"] {
            for method in ["GET", "POST"] { XCTAssertFalse(OwnRequest.isPages(method: method, headers: ["origin": origin], page: page), "\(method) \(origin)") }
        }
        // A form without an origin is not known to be the page's.
        XCTAssertFalse(OwnRequest.isPages(method: "POST", headers: [:], page: page))
        XCTAssertFalse(OwnRequest.isPages(method: "GET", headers: ["Sec-Fetch-Site": "cross-site"], page: page))
    }

    func testTheSiteGetsItsOwnNamesAndNoSecretOfThePage() {
        let sent = OwnRequest.toSite(
            ["Origin": page, "Referer": page + "/review", "Cookie": "a=b", "Content-Type": "application/json", "X-Time-Zone": "Europe/Amsterdam", "X-Answer": "{}", "User-Agent": "Mozilla/5.0"],
            site: "https://learn.example",
            agent: "TerramentorApp/1.2.3"
        )
        XCTAssertEqual(sent, [
            "origin": "https://learn.example", "sec-fetch-site": "same-origin", "content-type": "application/json", "x-time-zone": "Europe/Amsterdam", "x-answer": "{}",
            "user-agent": "Mozilla/5.0 TerramentorApp/1.2.3"
        ])
        XCTAssertEqual("A TerramentorApp/1.2.3", OwnRequest.toSite(["user-agent": "A TerramentorApp/1.2.3"], site: "", agent: "TerramentorApp/1.2.3")["user-agent"])
    }

    func testTheSessionNeverReachesThePage() {
        let kept = OwnRequest.toPage(["Set-Cookie": "s=1", "Content-Encoding": "gzip", "Content-Length": "12", "Content-Type": "text/event-stream", "X-Build-Key": "k"])
        XCTAssertEqual(kept, ["Content-Type": "text/event-stream", "X-Build-Key": "k"])
    }

    func testAPartOfAFile() {
        XCTAssertEqual(0..<2, ByteRange.of("bytes=0-1", size: 10))
        XCTAssertEqual(4..<10, ByteRange.of("bytes=4-", size: 10))
        XCTAssertEqual(4..<10, ByteRange.of("bytes=4-99", size: 10))
        XCTAssertEqual(7..<10, ByteRange.of("bytes=-3", size: 10))
        XCTAssertEqual(0..<10, ByteRange.of("bytes=-30", size: 10))
        XCTAssertEqual(true, ByteRange.of("bytes=10-", size: 10)?.isEmpty)
        for header in [nil, "", "bytes=-", "bytes=5-2", "bytes=0-1,3-4", "items=0-1", "bytes=99999999999999999999-"] { XCTAssertNil(ByteRange.of(header, size: 10), header ?? "nil") }
    }
}

/// Who answers a request of the web view, and where a page may go.
///
/// The page lives under the app's own scheme and the site's name, so every request of it arrives
/// here. The app answers only what it carries itself: the files of the build it holds, and the
/// client's screens as main pages. Everything else goes to the site. A screen answered for a call of
/// the API would read as success.
public struct RequestRule {

    public enum Answer {
        /// The site, over https.
        case network
        /// A file of the build, under the request's own path.
        case file
        /// The client's page.
        case screen
        /// A path of the app's own code.
        case native
        /// Not found, said by the app.
        case missing
    }

    public enum Way {
        /// The web view may load it, at its `pageAddress`.
        case stay
        /// The phone's browser, at its `outsideAddress`.
        case browser
        /// The phone's mail or telephone app.
        case app
        case refuse
    }

    public struct NotAScreen: Error {
        public let pattern: String
    }

    public static let nativeRoot = "/__app"
    private static let neverScreens: Set<String> = ["api", "site", "assets", "__app"]

    private let page: String
    private let site: String
    private let screens: [[String]]
    private let files: Set<String>

    /// - Parameters:
    ///   - page: the app's own scheme
    ///   - site: the site's host, with a port when it is not 443
    ///   - screens: path patterns, one segment for each `:name`
    ///   - files: the paths of the build's files
    public init(page: String, site: String, screens: [String], files: Set<String>) throws {
        self.page = page
        self.site = site
        self.files = files
        self.screens = try screens.map { pattern in
            let segments = Self.segments(pattern)
            let first = segments.first ?? ""
            guard pattern.hasPrefix("/"), !pattern.contains("*"), !first.hasPrefix(":"), !Self.neverScreens.contains(first) else {
                throw NotAScreen(pattern: pattern)
            }
            return segments
        }
    }

    public func answer(method: String, url: String, mainFrame: Bool) -> Answer {
        let address = WebAddress.parse(url, page: page)
        guard address.scheme == page, address.authority == site, !address.userInfo, let path = address.path else { return .missing }

        // The web view does not ask where a form may go, and its answer would take the client's place.
        let reads = method == "GET" || method == "HEAD"
        if mainFrame, !reads { return .missing }
        let loose = WebAddress.loosePath(path)
        if Self.under(loose, Self.nativeRoot) { return path.hasPrefix(Self.nativeRoot + "/") ? .native : .missing }
        if loose == "/sw.js" { return .missing }
        if !reads { return .network }
        if files.contains(path) { return .file }
        if Self.under(loose, "/assets") { return .missing }
        return mainFrame && isScreen(path) ? .screen : .network
    }

    /// Where a page that wants to leave for `url` goes. The site's https address of a screen is that screen.
    public func mainFrameWay(_ url: String) -> Way {
        let address = WebAddress.parse(url, page: page)
        if address.broken || address.userInfo { return .refuse }
        if address.scheme == "mailto" || address.scheme == "tel" { return .app }
        guard let path = address.path else { return .refuse }
        guard address.authority == site, address.scheme != "http" else { return address.web ? .browser : .refuse }
        if isScreen(path) { return .stay }
        return Self.under(WebAddress.loosePath(path), Self.nativeRoot) ? .refuse : .browser
    }

    /// A frame inside the page: the page's own addresses and documents made on the spot, nothing that opens another app.
    public func subFrameWay(_ url: String) -> Way {
        let address = WebAddress.parse(url, page: page)
        if address.broken || address.userInfo { return .refuse }
        if address.scheme == "about" || address.scheme == "blob" { return .stay }
        return address.scheme == page && address.authority == site ? .stay : .refuse
    }

    /// The same place under the app's own scheme; nil for an address that is not the site's.
    public func pageAddress(_ url: String) -> String? {
        let address = WebAddress.parse(url, page: page)
        guard address.scheme == page || address.scheme == "https", address.authority == site, !address.userInfo, let rest = address.rest else { return nil }
        return "\(page)://\(site)\(rest)"
    }

    /// What another app can open: the page's own address becomes the site's. Nil when it is not https or http.
    public func outsideAddress(_ url: String) -> String? {
        let address = WebAddress.parse(url, page: page)
        if address.broken || address.userInfo { return nil }
        if address.scheme == page { return address.authority == site ? address.rest.map { "https://\(site)\($0)" } : nil }
        return address.web ? url : nil
    }

    /// A path the page may ask native code to fetch with the session: the API and the site's own pages,
    /// nothing else. The sign-in page is none of them: the site sends there whoever has no session.
    public static func isServerPath(_ path: String?) -> Bool {
        guard let loose = looseServerPath(path) else { return false }
        return loose.hasPrefix("/api/") || (loose.hasPrefix("/site/") && !under(loose, "/site/sign-in"))
    }

    /// Of those, the ones a file may be saved from.
    public static func isDownloadPath(_ path: String?) -> Bool {
        guard let loose = looseServerPath(path) else { return false }
        return loose.hasPrefix("/api/") || loose.hasPrefix("/site/export/")
    }

    /// Of those, the ones a form may be sent to.
    public static func isUploadPath(_ path: String?) -> Bool {
        looseServerPath(path)?.hasPrefix("/api/") ?? false
    }

    private static func looseServerPath(_ path: String?) -> String? {
        guard let path, path.hasPrefix("/api/") || path.hasPrefix("/site/"), !path.utf8.contains(Ascii.hash) else { return nil }
        return WebAddress.parse("https://host" + path).path.map(WebAddress.loosePath)
    }

    private func isScreen(_ path: String) -> Bool {
        let segments = Self.segments(path.utf8.count > 1 && path.hasSuffix("/") ? String(path.dropLast()) : path)
        return screens.contains { Self.matches($0, segments) }
    }

    private static func matches(_ pattern: [String], _ segments: [String]) -> Bool {
        pattern.count == segments.count && zip(pattern, segments).allSatisfy { $0.hasPrefix(":") ? isValue($1) : $0 == $1 }
    }

    /// One segment that stays one segment however often it is decoded.
    private static func isValue(_ segment: String) -> Bool {
        let text = WebAddress.decodeAll(Array(segment.utf8))
        if text.isEmpty || text == [Ascii.dot] || text == [Ascii.dot, Ascii.dot] { return false }
        return text.allSatisfy { $0 != Ascii.slash && $0 != Ascii.backslash && $0 >= Ascii.space && $0 != 0x7F }
    }

    private static func segments(_ path: String) -> [String] {
        if path == "/" { return [] }
        return path.utf8.dropFirst().split(separator: Ascii.slash, omittingEmptySubsequences: false).map { String(decoding: $0, as: UTF8.self) }
    }

    private static func under(_ path: String, _ root: String) -> Bool {
        path == root || path.utf8.starts(with: (root + "/").utf8)
    }
}

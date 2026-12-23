import Foundation

/// The addresses and the answer of a sign-in through the browser.
public enum SiteSignIn {

    /// The page of the site the browser goes back to; the site sends `code` or `error`, and `state`.
    public static let returnPath = "/site/app/signed-in"

    public static func connect(site: String, app: String, device: String, pending: PendingSignIn, create: Bool = false) -> URL? {
        var parts = URLComponents()
        parts.path = "/connect"
        parts.queryItems = [
            URLQueryItem(name: "v", value: "1"),
            URLQueryItem(name: "kind", value: "app"),
            URLQueryItem(name: "app", value: app),
            URLQueryItem(name: "platform", value: "ios"),
            URLQueryItem(name: "state", value: pending.state),
            URLQueryItem(name: "challenge", value: pending.challenge),
            URLQueryItem(name: "name", value: String(device.prefix(60)))
        ]
        if create { parts.queryItems?.append(URLQueryItem(name: "new", value: "1")) }
        // URLComponents leaves "+" as it is, and the site reads it as a space.
        return parts.string.flatMap { URL(string: "https://\(site)\($0.replacingOccurrences(of: "+", with: "%2B"))") }
    }

    public enum Return: Equatable {
        case code(String, state: String)
        /// The person said no on the site.
        case denied(state: String)
        /// Not an answer the site gives.
        case failed(state: String)
    }

    /// Nil for an address that is not the site's answer to a sign-in.
    public static func back(_ url: String, site: String) -> Return? {
        let address = WebAddress.parse(url)
        guard address.scheme == "https", address.authority == site, !address.userInfo, address.path == returnPath,
              let query = URLComponents(string: url)?.queryItems else { return nil }
        func value(_ name: String) -> String? { query.first { $0.name == name }?.value }
        guard let state = value("state") else { return nil }
        if value("error") != nil { return .denied(state: state) }
        guard let code = value("code"), code.wholeMatch(of: #/[A-Za-z0-9_\-]{43}/#) != nil else { return .failed(state: state) }
        return .code(code, state: state)
    }

    public static func claim(app: String, code: String, verifier: String) -> Data? {
        try? JSONEncoder().encode(["code": code, "verifier": verifier, "platform": "ios", "app": app])
    }

    /// What the site gave for the code.
    public struct Session: Decodable, Equatable {

        public struct Account: Decodable, Equatable {
            public let id: String
            public let email: String
        }

        public let session: String
        public let cookie: String
        public let maxAge: Int64
        public let account: Account
    }

    /// Nil when it is not an answer to keep: the cookie goes into a header, so nothing in it may end one.
    public static func session(_ answer: Data) -> Session? {
        guard let read = try? JSONDecoder().decode(Session.self, from: answer), read.maxAge > 0, !read.account.id.isEmpty,
              read.cookie.wholeMatch(of: #/[A-Za-z0-9_\-]{1,64}/#) != nil,
              read.session.utf8.count <= 4096, !read.session.isEmpty, read.session.utf8.allSatisfy(isCookieByte) else { return nil }
        return read
    }

    private static func isCookieByte(_ byte: UInt8) -> Bool {
        byte > Ascii.space && byte < 0x7F && !Array("\",;\\".utf8).contains(byte)
    }
}

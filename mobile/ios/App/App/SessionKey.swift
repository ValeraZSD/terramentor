import Foundation
import PhoneLogic
import Security

/// The session on this phone. In the keychain, for this device alone: no backup and no other phone gets it.
enum SessionKey {

    struct Session: Equatable {
        let cookie: String
        let value: String
    }

    private static let item: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "session"]

    static func read() -> Session? {
        var asked = item
        asked[kSecReturnAttributes as String] = true
        asked[kSecReturnData as String] = true
        asked[kSecMatchLimit as String] = kSecMatchLimitOne
        var found: CFTypeRef?
        guard SecItemCopyMatching(asked as CFDictionary, &found) == errSecSuccess, let read = found as? [String: Any],
              let cookie = read[kSecAttrAccount as String] as? String, let data = read[kSecValueData as String] as? Data else { return nil }
        return Session(cookie: cookie, value: String(decoding: data, as: UTF8.self))
    }

    static func write(_ session: Session) -> Bool {
        clear()
        var next = item
        next[kSecAttrAccount as String] = session.cookie
        next[kSecValueData as String] = Data(session.value.utf8)
        // A refresh in the background has to read it while the phone is locked.
        next[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(next as CFDictionary, nil) == errSecSuccess
    }

    static func clear() {
        SecItemDelete(item as CFDictionary)
    }
}

/// The cookies of the page's requests. They live here and not in the web view, so the page cannot read the session.
@MainActor
final class SiteCookies {

    static let app = SiteCookies()

    /// For the page's requests. A lesson may take minutes before its first word.
    let settings: URLSessionConfiguration
    private let store: HTTPCookieStorage
    private var session: SessionKey.Session?

    private init() {
        settings = .ephemeral
        settings.timeoutIntervalForRequest = 600
        settings.httpCookieAcceptPolicy = .always
        store = settings.httpCookieStorage ?? HTTPCookieStorage()
        settings.httpCookieStorage = store
    }

    /// Takes up the session of the last use. False when there is none.
    func begin() -> Bool {
        guard let read = SessionKey.read() else { return false }
        put(read)
        return true
    }

    func write(_ next: SessionKey.Session) -> Bool {
        guard SessionKey.write(next) else { return false }
        put(next)
        return true
    }

    /// The session goes, on the phone and out of the requests.
    func clear() {
        SessionKey.clear()
        session = nil
        for cookie in store.cookies ?? [] { store.deleteCookie(cookie) }
    }

    /// The site may give the session a new value, or take it back, in any answer.
    func follow(_ answer: HTTPURLResponse) {
        guard let session, answer.value(forHTTPHeaderField: "Set-Cookie")?.contains("\(session.cookie)=") == true else { return }
        let value = store.cookies?.first { $0.name == session.cookie }?.value ?? ""
        if value == session.value { return }
        if value.isEmpty {
            SessionKey.clear()
            self.session = nil
        } else {
            let next = SessionKey.Session(cookie: session.cookie, value: value)
            if SessionKey.write(next) { self.session = next }
        }
    }

    private func put(_ next: SessionKey.Session) {
        session = next
        let host = URL(string: Site.origin)?.host ?? Site.host
        guard let cookie = HTTPCookie(properties: [.name: next.cookie, .value: next.value, .domain: host, .path: "/", .secure: "TRUE"]) else { return }
        store.setCookie(cookie)
    }
}

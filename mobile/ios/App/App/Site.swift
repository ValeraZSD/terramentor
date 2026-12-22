import Foundation
import PhoneLogic

/// The site this app is for, and the app's own talk with it.
enum Site {

    static let host = Bundle.main.object(forInfoDictionaryKey: "TMHost") as? String ?? ""
    static let origin = "https://\(host)"
    /// The scheme the page lives under. The web view gives every request of it to the app.
    static let page = "terramentor"
    static let pageOrigin = "\(page)://\(host)"
    static let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
    static let agent = "TerramentorApp/\(version)"

    private static let largestAnswer = 1024 * 1024
    private static let quick: URLSession = {
        let settings = URLSessionConfiguration.ephemeral
        settings.timeoutIntervalForRequest = 8
        settings.timeoutIntervalForResource = 30
        settings.httpCookieStorage = nil
        return URLSession(configuration: settings, delegate: NoRedirect(), delegateQueue: nil)
    }()

    struct Answer {
        let status: Int
        let body: Data
    }

    /// Never follows a redirect.
    /// - Parameters:
    ///   - path: a path of the site with its query
    ///   - session: sent as the cookie; nil for none
    ///   - json: the body
    static func ask(_ method: String, _ path: String, session: SessionKey.Session?, json: Data? = nil) async throws -> Answer {
        var request = try Self.request(method, path, session: session)
        if method == "POST" {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = json ?? Data()
        }
        let (body, response) = try await quick.data(for: request)
        guard let status = (response as? HTTPURLResponse)?.statusCode, body.count <= largestAnswer else { throw URLError(.badServerResponse) }
        return Answer(status: status, body: body)
    }

    static func request(_ method: String, _ path: String, session: SessionKey.Session?) throws -> URLRequest {
        guard let url = URL(string: origin + path) else { throw URLError(.badURL) }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        request.httpMethod = method
        request.httpShouldHandleCookies = false
        let system = ProcessInfo.processInfo.operatingSystemVersion
        request.setValue("iPhone iOS/\(system.majorVersion).\(system.minorVersion) \(agent)", forHTTPHeaderField: "User-Agent")
        if let session { request.setValue("\(session.cookie)=\(session.value)", forHTTPHeaderField: "Cookie") }
        return request
    }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

/// A refusal with a code the page knows (src/phoneApp.ts).
enum Refusal: String, Error {
    case offline, denied, busy, failed
    case tooBig = "too_big"
}

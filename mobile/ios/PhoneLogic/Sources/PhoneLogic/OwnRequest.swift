import Foundation

/// The page's request as the site gets it, and the site's answer as the page gets it.
///
/// The site takes a request for the client's own only when a browser says so. Here the app says it,
/// so it has to know: a frame with content the app did not write has the origin "null", and gets nothing.
public enum OwnRequest {

    /// What of the page's headers goes on. The rest is the web view's own talk with the app's scheme.
    static let sent: Set<String> = [
        "accept", "accept-language", "cache-control", "content-type", "if-match", "if-modified-since", "if-none-match", "if-range", "range",
        "user-agent", "x-answer", "x-time-zone"
    ]

    /// What of the site's headers stays here. The session is the app's; the body arrives unpacked, so its packed length is wrong.
    static let kept: Set<String> = [
        "set-cookie", "content-encoding", "content-length", "transfer-encoding", "connection", "keep-alive", "alt-svc", "strict-transport-security",
        "clear-site-data"
    ]

    /// Whether the page itself asked.
    /// - Parameter page: the page's origin, `scheme://host`
    public static func isPages(method: String, headers: [String: String], page: String) -> Bool {
        let named = lowerNames(headers)
        if let site = named["sec-fetch-site"], site != "same-origin", site != "none" { return false }
        guard let origin = named["origin"] else { return method == "GET" || method == "HEAD" }
        return origin.lowercased() == page.lowercased()
    }

    /// - Parameters:
    ///   - site: the site's origin, `https://host`
    ///   - agent: the app's name and version, added to the web view's own name
    public static func toSite(_ headers: [String: String], site: String, agent: String) -> [String: String] {
        var result = lowerNames(headers).filter { sent.contains($0.key) }
        if let own = result["user-agent"] {
            if !own.contains(agent) { result["user-agent"] = "\(own) \(agent)" }
        } else {
            result["user-agent"] = agent
        }
        result["origin"] = site
        result["sec-fetch-site"] = "same-origin"
        return result
    }

    public static func toPage(_ headers: [String: String]) -> [String: String] {
        headers.filter { !kept.contains($0.key.lowercased()) }
    }

    private static func lowerNames(_ headers: [String: String]) -> [String: String] {
        Dictionary(headers.map { ($0.key.lowercased(), $0.value) }, uniquingKeysWith: { first, _ in first })
    }
}

/// The part of a file a `Range` header asks for, as sound and film are read.
public enum ByteRange {

    /// Nil when the whole file is the answer; an empty range when nothing of the file is asked for.
    public static func of(_ header: String?, size: Int) -> Range<Int>? {
        guard let header, let match = header.wholeMatch(of: #/bytes=([0-9]{0,15})-([0-9]{0,15})/#) else { return nil }
        let first = Int(match.1)
        let last = Int(match.2)
        switch (first, last) {
        case (nil, nil): return nil
        case (nil, let count?): return max(0, size - count)..<size
        case (let first?, _):
            let end = min(last ?? size - 1, size - 1)
            if let last, last < first { return nil }
            return first <= end ? first..<(end + 1) : size..<size
        }
    }
}

import Foundation
import PhoneLogic

/// The built client inside the app, as app-shell.json lists it (mobile/tools/prepare.mjs).
final class ShellFiles {

    struct Answer {
        let status: Int
        let headers: [String: String]
        let body: Data
    }

    /// Written by the build; `client` in it holds the files.
    static let folder = Bundle.main.bundleURL.appendingPathComponent("Client", isDirectory: true)
    static let client = folder.appendingPathComponent("client", isDirectory: true)
    private static let page = "/index.html"

    let buildId: String
    let rule: RequestRule
    private let list: List

    private struct List: Decodable {
        struct File: Decodable {
            let type: String
        }
        let v: Int
        let buildId: String
        let screens: [String]
        let headers: [String: [String: String]]
        let files: [String: File]
    }

    private struct Broken: Error {
        let what: String
    }

    init() throws {
        list = try JSONDecoder().decode(List.self, from: Data(contentsOf: Self.folder.appendingPathComponent("app-shell.json")))
        guard list.v == 1, list.files[Self.page] != nil else { throw Broken(what: "app-shell.json") }
        buildId = list.buildId
        rule = try RequestRule(page: Site.page, site: Site.host, screens: list.screens, files: Set(list.files.keys))
        for path in list.files.keys where headers(of: path) == nil { throw Broken(what: path) }
    }

    func screen(_ method: String) -> Answer { file(Self.page, method: method, range: nil) }

    func file(_ path: String, method: String, range: String?) -> Answer {
        guard let type = list.files[path]?.type, var headers = headers(of: path),
              let body = try? Data(contentsOf: Self.client.appendingPathComponent(String(path.dropFirst())), options: .mappedIfSafe) else { return Self.missing }
        headers["Content-Type"] = type
        headers["Accept-Ranges"] = "bytes"
        var part = body
        var status = 200
        if let asked = ByteRange.of(range, size: body.count) {
            status = asked.isEmpty ? 416 : 206
            headers["Content-Range"] = asked.isEmpty ? "bytes */\(body.count)" : "bytes \(asked.lowerBound)-\(asked.upperBound - 1)/\(body.count)"
            part = body.subdata(in: asked)
        }
        headers["Content-Length"] = String(part.count)
        return Answer(status: status, headers: headers, body: method == "HEAD" ? Data() : part)
    }

    static let missing = refusal(404)

    static func refusal(_ status: Int) -> Answer {
        Answer(status: status, headers: ["Content-Type": "text/plain;charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"], body: Data())
    }

    /// A document other than the page has a policy of its own or is not served.
    private func headers(of path: String) -> [String: String]? {
        let own = list.headers[path == Self.page ? "page" : path] ?? (path.hasSuffix(".html") ? nil : list.headers["file"])
        return own?["Content-Security-Policy"] == nil ? nil : own
    }
}

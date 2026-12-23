import PhoneLogic
import UIKit
import WebKit

/// Answers every request of the web view: with a file of the build, with a file another app shared,
/// or with what the site says, passed on as it arrives.
@MainActor
final class SiteHandler: NSObject, WKURLSchemeHandler {

    /// One request of the web view. It gets no word after it was stopped: WebKit ends the app for that.
    private final class Job {
        let scheme: any WKURLSchemeTask
        let url: URL
        var task: URLSessionTask?
        var stay = UIBackgroundTaskIdentifier.invalid

        init(_ scheme: any WKURLSchemeTask, _ url: URL) {
            self.scheme = scheme
            self.url = url
        }
    }

    nonisolated private static let step = 1024 * 1024

    private let files: ShellFiles
    private var open: [ObjectIdentifier: Job] = [:]
    private var running: [Int: Job] = [:]
    private lazy var session = URLSession(configuration: SiteCookies.app.settings, delegate: self, delegateQueue: .main)
    /// The main page the web view was just let to load.
    private var document: String?

    init(_ files: ShellFiles) {
        self.files = files
    }

    func willLoadPage(_ url: String) {
        document = Self.withoutHash(url)
    }

    @objc(webView:startURLSchemeTask:)
    func webView(_ webView: WKWebView, start urlSchemeTask: any WKURLSchemeTask) {
        let request = urlSchemeTask.request
        guard let url = request.url else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }
        let job = Job(urlSchemeTask, url)
        open[ObjectIdentifier(urlSchemeTask)] = job

        let method = request.httpMethod ?? "GET"
        let address = WebAddress.parse(url.absoluteString, page: Site.page)
        let main = document == Self.withoutHash(url.absoluteString)
        if main { document = nil }
        let own = OwnRequest.isPages(method: method, headers: request.allHTTPHeaderFields ?? [:], page: Site.pageOrigin)

        switch files.rule.answer(method: method, url: url.absoluteString, mainFrame: main) {
        case .file: give(job, files.file(address.path ?? "", method: method, range: request.value(forHTTPHeaderField: "Range")))
        case .screen: give(job, files.screen(method))
        case .native: giveShared(job, method == "GET" && own && !main ? SharedInbox.app.take(address.path ?? "") : nil)
        case .missing: give(job, ShellFiles.missing)
        case .network:
            if own { ask(job, request, method, address) } else { give(job, ShellFiles.refusal(403)) }
        }
    }

    @objc(webView:stopURLSchemeTask:)
    func webView(_ webView: WKWebView, stop urlSchemeTask: any WKURLSchemeTask) {
        guard let job = open[ObjectIdentifier(urlSchemeTask)] else { return }
        close(job)
        job.task?.cancel()
    }

    // The app's own answers

    private func give(_ job: Job, _ answer: ShellFiles.Answer) {
        guard say(job, answer.status, answer.headers) else { return }
        if !answer.body.isEmpty { job.scheme.didReceive(answer.body) }
        close(job)
        job.scheme.didFinish()
    }

    /// The head of an answer. False when it could not be given and the job is over.
    private func say(_ job: Job, _ status: Int, _ headers: [String: String]) -> Bool {
        guard let response = HTTPURLResponse(url: job.url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers) else {
            fail(job, URLError(.badServerResponse))
            return false
        }
        job.scheme.didReceive(response)
        return true
    }

    private func fail(_ job: Job, _ error: Error) {
        close(job)
        job.scheme.didFailWithError(error)
    }

    private func close(_ job: Job) {
        open[ObjectIdentifier(job.scheme)] = nil
        if let task = job.task { running[task.taskIdentifier] = nil }
        if job.stay != .invalid { UIApplication.shared.endBackgroundTask(job.stay) }
        job.stay = .invalid
    }

    private func isOpen(_ job: Job) -> Bool { open[ObjectIdentifier(job.scheme)] === job }

    private func giveShared(_ job: Job, _ file: SharedInbox.File?) {
        guard let file, let input = try? FileHandle(forReadingFrom: file.url) else {
            give(job, ShellFiles.missing)
            return
        }
        let headers = [
            "Content-Type": "application/pdf",
            "Content-Length": String(file.size),
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "sandbox; default-src 'none'; frame-ancestors 'none'",
            "Cross-Origin-Resource-Policy": "same-origin",
            "Cache-Control": "no-store"
        ]
        guard say(job, 200, headers) else { return }
        Task { @MainActor in
            defer { try? input.close() }
            do {
                while let next = try await Self.read(input), self.isOpen(job) { job.scheme.didReceive(next) }
                guard self.isOpen(job) else { return }
                self.close(job)
                job.scheme.didFinish()
            } catch {
                if self.isOpen(job) { self.fail(job, error) }
            }
        }
    }

    /// Away from the screen's thread. Nil at the end.
    nonisolated private static func read(_ input: FileHandle) async throws -> Data? {
        let next = try input.read(upToCount: step)
        return next?.isEmpty == true ? nil : next
    }

    // The site's answers

    private func ask(_ job: Job, _ request: URLRequest, _ method: String, _ address: WebAddress) {
        guard let rest = address.rest, let url = URL(string: Site.origin + Self.withoutHash(rest)) else {
            give(job, ShellFiles.missing)
            return
        }
        var out = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        out.httpMethod = method
        for (name, value) in OwnRequest.toSite(request.allHTTPHeaderFields ?? [:], site: Site.origin, agent: Site.agent) { out.setValue(value, forHTTPHeaderField: name) }

        if method != "GET", method != "HEAD" {
            // An answer to a card is on its way when the learner leaves the app.
            job.stay = UIApplication.shared.beginBackgroundTask { [weak self] in
                guard let self, self.isOpen(job) else { return }
                UIApplication.shared.endBackgroundTask(job.stay)
                job.stay = .invalid
            }
        }
        guard let stream = request.httpBodyStream else {
            out.httpBody = request.httpBody
            send(job, out)
            return
        }
        let head = out
        Task { @MainActor in
            let read = await Self.whole(stream)
            guard self.isOpen(job) else { return }
            guard let body = read else {
                self.fail(job, URLError(.cannotDecodeContentData))
                return
            }
            var whole = head
            whole.httpBody = body
            self.send(job, whole)
        }
    }

    private func send(_ job: Job, _ request: URLRequest) {
        let task = session.dataTask(with: request)
        job.task = task
        running[task.taskIdentifier] = job
        task.resume()
    }

    nonisolated private static func whole(_ stream: InputStream) async -> Data? {
        stream.open()
        defer { stream.close() }
        var body = Data()
        var piece = [UInt8](repeating: 0, count: 64 * 1024)
        while true {
            let count = stream.read(&piece, maxLength: piece.count)
            if count < 0 { return nil }
            if count == 0 { return body }
            body.append(contentsOf: piece[..<count])
        }
    }

    private static func withoutHash(_ url: String) -> String {
        String(url.prefix { $0 != "#" })
    }
}

extension HTTPURLResponse {
    /// What of the site's headers the page gets.
    var headersForPage: [String: String] {
        var headers: [String: String] = [:]
        for case (let name as String, let value as String) in allHeaderFields { headers[name] = value }
        return OwnRequest.toPage(headers)
    }
}

/// The session calls these on the main queue (`delegateQueue`).
extension SiteHandler: URLSessionDataDelegate {

    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                                completionHandler: @escaping (URLRequest?) -> Void) {
        let url = request.url?.absoluteString ?? ""
        let reads = task.originalRequest?.httpMethod == "GET" || task.originalRequest?.httpMethod == "HEAD"
        let stays = url.hasPrefix(Site.origin + "/") && RequestRule.isServerPath(String(url.dropFirst(Site.origin.count)))
        completionHandler(reads && stays ? request : nil)
    }

    nonisolated func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                                completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        MainActor.assumeIsolated {
            guard let job = running[dataTask.taskIdentifier], let answer = response as? HTTPURLResponse else {
                completionHandler(.cancel)
                return
            }
            SiteCookies.app.follow(answer)
            completionHandler(say(job, answer.statusCode, answer.headersForPage) ? .allow : .cancel)
        }
    }

    nonisolated func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        MainActor.assumeIsolated { running[dataTask.taskIdentifier]?.scheme.didReceive(data) }
    }

    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        MainActor.assumeIsolated {
            guard let job = running[task.taskIdentifier] else { return }
            if let error {
                fail(job, error)
            } else {
                close(job)
                job.scheme.didFinish()
            }
        }
    }
}

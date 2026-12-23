import PhoneLogic
import UIKit

/// Forms with files. The web view would lose their bytes on the way to `SiteHandler`, so the page
/// hands them over in pieces: `start`, each file's pieces in order, then `send`.
@MainActor
final class Uploads: NSObject {

    typealias Answer = (status: Int, headers: [String: String], body: String)

    private final class Upload {
        let request: URLRequest
        let file: URL
        let out: FileHandle
        var form: UploadForm
        var task: URLSessionUploadTask?
        var answer = Data()
        var stay = UIBackgroundTaskIdentifier.invalid
        var done: CheckedContinuation<Answer, Error>?

        init(request: URLRequest, file: URL, out: FileHandle, form: UploadForm) {
            self.request = request
            self.file = file
            self.out = out
            self.form = form
        }
    }

    /// A message takes ten files, each a form of its own.
    private static let most = 16
    private static let largestAnswer = 8 * 1024 * 1024
    private static let folder = FileManager.default.temporaryDirectory.appendingPathComponent("upload", isDirectory: true)

    /// Told while a form is on its way.
    var progress: (_ id: String, _ fraction: Double) -> Void = { _, _ in }
    private var open: [String: Upload] = [:]
    private lazy var session = URLSession(configuration: SiteCookies.app.settings, delegate: self, delegateQueue: .main)

    static func wipe() {
        try? FileManager.default.removeItem(at: folder)
    }

    /// - Parameter path: a path of the API with its query
    func start(_ path: String?, zone: String?, parts: [UploadForm.Part]) throws -> String {
        guard let path, RequestRule.isUploadPath(path), let url = URL(string: Site.origin + path) else { throw Refusal.denied }
        if open.count >= Self.most { throw Refusal.busy }
        guard let form = UploadForm(parts: parts) else { throw Refusal.tooBig }

        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        request.httpMethod = "POST"
        var headers = ["accept": "application/json", "content-type": form.contentType]
        headers["x-time-zone"] = zone
        for (name, value) in OwnRequest.toSite(headers, site: Site.origin, agent: Site.agent) { request.setValue(value, forHTTPHeaderField: name) }

        let id = UUID().uuidString
        let file = Self.folder.appendingPathComponent(id)
        try FileManager.default.createDirectory(at: Self.folder, withIntermediateDirectories: true)
        guard FileManager.default.createFile(atPath: file.path, contents: nil) else { throw Refusal.failed }
        open[id] = Upload(request: request, file: file, out: try FileHandle(forWritingTo: file), form: form)
        return id
    }

    func add(_ id: String?, part: Int?, base64: String?) throws {
        guard let id, let upload = open[id], upload.task == nil, let part, let base64, let bytes = Data(base64Encoded: base64) else { throw Refusal.failed }
        do {
            try upload.out.write(contentsOf: upload.form.take(part, bytes))
        } catch {
            drop(id)
            throw Refusal.failed
        }
    }

    /// The site's answer, whatever its status.
    func send(_ id: String?) async throws -> Answer {
        guard let id, let upload = open[id], upload.task == nil else { throw Refusal.failed }
        defer { drop(id) }
        try upload.out.write(contentsOf: upload.form.finish())
        try upload.out.close()
        let task = session.uploadTask(with: upload.request, fromFile: upload.file)
        task.taskDescription = id
        upload.task = task
        upload.stay = UIApplication.shared.beginBackgroundTask { Self.mayStop(upload) }
        defer { Self.mayStop(upload) }
        return try await withCheckedThrowingContinuation { next in
            upload.done = next
            task.resume()
        }
    }

    private static func mayStop(_ upload: Upload) {
        if upload.stay != .invalid { UIApplication.shared.endBackgroundTask(upload.stay) }
        upload.stay = .invalid
    }

    func drop(_ id: String?) {
        guard let id, let upload = open.removeValue(forKey: id) else { return }
        upload.task?.cancel()
        upload.done?.resume(throwing: Refusal.failed)
        upload.done = nil
        try? upload.out.close()
        try? FileManager.default.removeItem(at: upload.file)
    }

    /// The page that started them is gone.
    func dropAll() {
        for id in Array(open.keys) { drop(id) }
    }

    private func owner(_ task: URLSessionTask) -> Upload? { task.taskDescription.flatMap { open[$0] } }
}

/// The session calls these on the main queue (`delegateQueue`).
extension Uploads: URLSessionDataDelegate {

    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                                completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        MainActor.assumeIsolated {
            guard let id = task.taskDescription, totalBytesExpectedToSend > 0 else { return }
            progress(id, Double(totalBytesSent) / Double(totalBytesExpectedToSend))
        }
    }

    nonisolated func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        MainActor.assumeIsolated {
            guard let upload = owner(dataTask) else { return }
            upload.answer.append(data)
            if upload.answer.count > Self.largestAnswer { dataTask.cancel() }
        }
    }

    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        MainActor.assumeIsolated {
            guard let upload = owner(task), let done = upload.done else { return }
            upload.done = nil
            if let error {
                done.resume(throwing: error)
            } else if let answer = task.response as? HTTPURLResponse {
                SiteCookies.app.follow(answer)
                done.resume(returning: (answer.statusCode, answer.headersForPage, String(decoding: upload.answer, as: UTF8.self)))
            } else {
                done.resume(throwing: URLError(.badServerResponse))
            }
        }
    }
}

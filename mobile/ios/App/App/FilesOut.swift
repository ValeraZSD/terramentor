import PhoneLogic
import QuickLook
import UIKit
import UniformTypeIdentifiers

/// Files leaving the app: one of the site's shown on the phone, one the page made saved where the learner says.
@MainActor
final class FilesOut: NSObject {

    /// A file on its way out, in a folder of its own so it keeps its name.
    struct Held {
        let file: URL

        func drop() { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
    }

    private static let largestShown: Int64 = 200 * 1024 * 1024
    private static let largestSaved: Int64 = 2000 * 1024 * 1024
    /// What the page hands over is a text in memory, so less of it.
    private static let largestBase64 = 64 * 1024 * 1024
    nonisolated private static let place = FileManager.default.temporaryDirectory.appendingPathComponent("out", isDirectory: true)

    private var opening = false
    private var saving = false
    private var shown: Held?
    /// What shows it.
    private weak var sheet: UIViewController?
    private var chosen: ((Bool) -> Void)?

    static func wipe() {
        try? FileManager.default.removeItem(at: place)
    }

    /// Resolves once the file is on the screen.
    func open(_ path: String?, name: String?, over stage: @escaping () -> UIViewController?) async throws {
        guard let path, RequestRule.isServerPath(path) else { throw Refusal.denied }
        if opening || sheet?.presentingViewController != nil { throw Refusal.busy }
        close()
        opening = true
        defer { opening = false }
        let held = try await Self.fetch(path, RequestRule.isServerPath, name: name, largest: Self.largestShown)
        guard let screen = Self.free(stage()) else {
            held.drop()
            throw Refusal.failed
        }
        shown = held
        if QLPreviewController.canPreview(held.file as NSURL) {
            let preview = QLPreviewController()
            preview.dataSource = self
            preview.delegate = self
            sheet = preview
            screen.present(preview, animated: true)
        } else {
            let share = UIActivityViewController(activityItems: [held.file], applicationActivities: nil)
            // Also called for a choice given up while the sheet stays: the next one needs the file.
            share.completionWithItemsHandler = { [weak self, weak share] _, _, _, _ in
                if share?.presentingViewController == nil || share?.isBeingDismissed == true { self?.close() }
            }
            sheet = share
            screen.present(share, animated: true)
        }
    }

    /// A screen whose last dialog is still closing takes no new one, and says nothing about it.
    private static func free(_ screen: UIViewController?) -> UIViewController? {
        screen?.presentedViewController == nil ? screen : nil
    }

    private func close() {
        shown?.drop()
        shown = nil
    }

    /// A file of the site's export. It is whole before a place is asked for.
    func save(path: String, name: String?, over stage: @escaping () -> UIViewController?) async throws -> Bool {
        guard RequestRule.isDownloadPath(path) else { throw Refusal.denied }
        return try await save(over: stage) { try await Self.fetch(path, RequestRule.isDownloadPath, name: name, largest: Self.largestSaved) }
    }

    /// What the page made.
    func save(base64: String, name: String?, over stage: @escaping () -> UIViewController?) async throws -> Bool {
        if base64.utf8.count > Self.largestBase64 { throw Refusal.tooBig }
        return try await save(over: stage) { try await Self.hold(base64, name: name) }
    }

    /// False when the learner closed the question.
    private func save(over stage: () -> UIViewController?, _ make: () async throws -> Held) async throws -> Bool {
        if saving { throw Refusal.busy }
        saving = true
        defer { saving = false }
        let held = try await make()
        defer { held.drop() }
        guard let screen = Self.free(stage()) else { throw Refusal.failed }
        let picker = UIDocumentPickerViewController(forExporting: [held.file], asCopy: true)
        picker.delegate = self
        return await withCheckedContinuation { done in
            chosen = { done.resume(returning: $0) }
            screen.present(picker, animated: true)
        }
    }

    private func choose(_ saved: Bool) {
        chosen?(saved)
        chosen = nil
    }

    // Making the file, away from the screen's thread

    nonisolated private static func newFolder() throws -> URL {
        let folder = place.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder
    }

    nonisolated private static func hold(_ base64: String, name: String?) async throws -> Held {
        guard let data = Data(base64Encoded: base64) else { throw Refusal.failed }
        let held = Held(file: try newFolder().appendingPathComponent(FileNames.clean(name, fallback: "file")))
        do {
            try data.write(to: held.file)
            return held
        } catch {
            held.drop()
            throw error
        }
    }

    /// The site's file, after redirects. Whatever answers there is taken for the file, so each must lead
    /// to a path the file could have been asked for at.
    nonisolated private static func fetch(_ path: String, _ allowed: (String?) -> Bool, name: String?, largest: Int64) async throws -> Held {
        let folder = try newFolder()
        var kept = false
        defer { if !kept { try? FileManager.default.removeItem(at: folder) } }
        let part = folder.appendingPathComponent("part")
        var next = path
        for _ in 0..<5 {
            guard allowed(next) else { throw Refusal.denied }
            let answer = try await SiteFile(part, largest: largest).get(try Site.request("GET", next, session: SessionKey.read()))
            switch answer.statusCode {
            case 200:
                let given = name?.nonBlank ?? FileNames.fromDisposition(answer.value(forHTTPHeaderField: "Content-Disposition")) ?? lastPart(next)
                let file = folder.appendingPathComponent(withEnding(FileNames.clean(given, fallback: "file"), answer.mimeType))
                if file.lastPathComponent != part.lastPathComponent { try FileManager.default.moveItem(at: part, to: file) }
                kept = true
                return Held(file: file)
            case 300..<400:
                guard let to = answer.value(forHTTPHeaderField: "Location"), let whole = URL(string: to, relativeTo: answer.url)?.absoluteString else { throw Refusal.failed }
                guard whole.hasPrefix(Site.origin + "/") else { throw Refusal.denied }
                next = String(whole.dropFirst(Site.origin.count))
            case 401, 403:
                throw Refusal.denied
            default:
                throw Refusal.failed
            }
        }
        throw Refusal.failed
    }

    nonisolated private static func lastPart(_ path: String) -> String? {
        path.prefix { $0 != "?" }.split(separator: "/").last.flatMap { String($0).removingPercentEncoding }
    }

    /// The phone goes by the ending.
    nonisolated private static func withEnding(_ name: String, _ type: String?) -> String {
        if !(name as NSString).pathExtension.isEmpty { return name }
        guard let ending = type.flatMap({ UTType(mimeType: $0)?.preferredFilenameExtension }) else { return name }
        return "\(name).\(ending)"
    }
}

private extension String {
    var nonBlank: String? { trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : self }
}

extension FilesOut: QLPreviewControllerDataSource, @preconcurrency QLPreviewControllerDelegate {

    func numberOfPreviewItems(in controller: QLPreviewController) -> Int { shown == nil ? 0 : 1 }

    func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> any QLPreviewItem {
        (shown?.file ?? Self.place) as NSURL
    }

    func previewControllerDidDismiss(_ controller: QLPreviewController) { close() }
}

extension FilesOut: UIDocumentPickerDelegate {

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { choose(!urls.isEmpty) }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { choose(false) }
}

/// One answer of the site, written into a file as it arrives. Its calls come one after the other on the session's own queue.
private final class SiteFile: NSObject, URLSessionDataDelegate, @unchecked Sendable {

    private let file: URL
    private let largest: Int64
    private var out: FileHandle?
    private var size: Int64 = 0
    private var stopped: Error?
    private var done: CheckedContinuation<HTTPURLResponse, Error>?

    init(_ file: URL, largest: Int64) {
        self.file = file
        self.largest = largest
    }

    /// The body is only kept of a 200.
    func get(_ request: URLRequest) async throws -> HTTPURLResponse {
        let settings = URLSessionConfiguration.ephemeral
        // The site may have to wake a library before it answers.
        settings.timeoutIntervalForRequest = 60
        let session = URLSession(configuration: settings, delegate: self, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        return try await withCheckedThrowingContinuation { next in
            done = next
            session.dataTask(with: request).resume()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        if (response as? HTTPURLResponse)?.statusCode == 200 {
            if response.expectedContentLength > largest { stopped = Refusal.tooBig }
            FileManager.default.createFile(atPath: file.path, contents: nil)
            do { out = try FileHandle(forWritingTo: file) } catch { stopped = error }
        }
        completionHandler(stopped == nil ? .allow : .cancel)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard let out, stopped == nil else { return }
        size += Int64(data.count)
        do {
            if size > largest { throw Refusal.tooBig }
            try out.write(contentsOf: data)
        } catch CocoaError.fileWriteOutOfSpace {
            stop(dataTask, Refusal.tooBig)
        } catch {
            stop(dataTask, error)
        }
    }

    private func stop(_ task: URLSessionTask, _ why: Error) {
        stopped = why
        task.cancel()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        try? out?.close()
        let next = done
        done = nil
        if let wrong = stopped ?? error {
            next?.resume(throwing: wrong)
        } else if let answer = task.response as? HTTPURLResponse {
            next?.resume(returning: answer)
        } else {
            next?.resume(throwing: URLError(.badServerResponse))
        }
    }
}

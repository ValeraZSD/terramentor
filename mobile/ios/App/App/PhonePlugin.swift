import Capacitor
import Foundation
import PhoneLogic
import UIKit

/// What the page may ask of the app (src/phoneApp.ts). A refusal carries a code the page knows. No
/// answer holds the session, a sign-in code or its secret.
final class PhonePlugin: CAPPlugin, CAPBridgedPlugin {

    let identifier = "PhonePlugin"
    let jsName = "Phone"
    let pluginMethods: [CAPPluginMethod] = [
        "info", "account", "signIn", "signOut", "sessionEnded", "reminder", "setReminder", "openNotificationSettings", "setDue",
        "shared", "sharedDone", "openFile", "saveFile", "openOutside", "ready", "look",
        "uploadStart", "uploadPart", "uploadSend", "uploadDrop"
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    weak var shell: PhoneViewController?

    /// Runs a method's work on the screen's thread; whatever goes wrong in it is a refusal.
    private func answer(_ call: CAPPluginCall, _ work: @escaping @MainActor (PhoneViewController) async throws -> [String: Any]) {
        Task { @MainActor [weak self] in
            do {
                guard let shell = self?.shell else { throw Refusal.failed }
                call.resolve(try await work(shell))
            } catch {
                let refusal = error as? Refusal ?? (error is URLError ? .offline : .failed)
                call.reject(refusal.rawValue, refusal.rawValue)
            }
        }
    }

    @objc func info(_ call: CAPPluginCall) {
        answer(call) { ["platform": "ios", "appVersion": Site.version, "buildId": $0.files.buildId, "host": Site.host] }
    }

    @objc func ready(_ call: CAPPluginCall) {
        answer(call) { shell in
            shell.firstScreenUp()
            return [:]
        }
    }

    @objc func look(_ call: CAPPluginCall) {
        answer(call) { shell in
            guard let dark = call.getBool("dark") else { throw Refusal.failed }
            let followsPhone = call.getBool("followsPhone") ?? false
            PhoneStore.app.change { $0.look(dark: dark, followsPhone: followsPhone) }
            shell.drawLook()
            return [:]
        }
    }

    // The account

    @objc func account(_ call: CAPPluginCall) {
        answer(call) { _ in
            let record = PhoneStore.app.record
            guard record.account != .out, let email = record.email, let id = record.accountId else { return ["state": "out"] }
            return ["state": record.account == .in ? "in" : "ended", "email": email, "accountId": id]
        }
    }

    @objc func signIn(_ call: CAPPluginCall) {
        answer(call) { shell in
            guard shell.signIn.start(create: call.getBool("create") ?? false) else { throw Refusal.failed }
            return ["started": true]
        }
    }

    @objc func signOut(_ call: CAPPluginCall) {
        answer(call) { shell in
            if let session = SessionKey.read() {
                // Wiped without the site's word, the session would live on there with nobody able to end it from here.
                let status = try await Site.ask("POST", "/site/app/sign-out", session: session).status
                guard status == 401 || (200..<300).contains(status) else { throw Refusal.failed }
            }
            // After the answer: signing out puts the page away.
            DispatchQueue.main.async { shell.signedOut() }
            return [:]
        }
    }

    @objc func sessionEnded(_ call: CAPPluginCall) {
        answer(call) { _ in
            if PhoneStore.app.record.account == .in {
                PhoneStore.app.change { $0.ended() }
                SiteCookies.app.clear()
                Refresh.show()
            }
            return [:]
        }
    }

    // Reviews due

    @objc func setDue(_ call: CAPPluginCall) {
        answer(call) { _ in
            guard PhoneStore.app.record.account == .in, let given = call.getObject("due"), JSONSerialization.isValidJSONObject(given),
                  let due = try? JSONDecoder().decode(DueTimes.self, from: JSONSerialization.data(withJSONObject: given)) else { throw Refusal.failed }
            PhoneStore.app.change { $0.keepDue(due, now: .now) }
            Refresh.show()
            return [:]
        }
    }

    @objc func reminder(_ call: CAPPluginCall) {
        answer(call) { _ in await Self.reminder() }
    }

    @objc func setReminder(_ call: CAPPluginCall) {
        answer(call) { _ in
            guard let time = ClockTime(call.getString("time")), let on = call.getBool("on") else { throw Refusal.failed }
            PhoneStore.app.change { $0.setReminder(on, time: time) }
            if on, await Reminders.permission() == .ask { await Reminders.askPermission() }
            Refresh.show()
            return await Self.reminder()
        }
    }

    /// On is what works: a reminder the phone holds back is off, and is on again once the phone lets it through.
    @MainActor
    private static func reminder() async -> [String: Any] {
        let permission = await Reminders.permission()
        let record = PhoneStore.app.record
        return ["on": permission == .granted && record.reminderWanted, "time": record.reminderTime.text, "permission": permission.rawValue]
    }

    @objc func openNotificationSettings(_ call: CAPPluginCall) {
        answer(call) { _ in
            guard let settings = URL(string: UIApplication.openNotificationSettingsURLString), await UIApplication.shared.open(settings) else { throw Refusal.failed }
            return [:]
        }
    }

    // Files

    @objc func shared(_ call: CAPPluginCall) {
        answer(call) { _ in
            guard let offer = SharedInbox.app.offer() else { return ["file": NSNull()] }
            return ["file": ["id": offer.note.id, "name": offer.note.name, "size": Int(offer.note.size), "url": offer.address] as [String: Any]]
        }
    }

    @objc func sharedDone(_ call: CAPPluginCall) {
        answer(call) { _ in
            SharedInbox.app.done(call.getString("id"))
            return [:]
        }
    }

    @objc func openFile(_ call: CAPPluginCall) {
        answer(call) { shell in
            try await shell.filesOut.open(call.getString("path"), name: call.getString("name")) { [weak shell] in shell?.front }
            return [:]
        }
    }

    @objc func saveFile(_ call: CAPPluginCall) {
        answer(call) { shell in
            let front = { [weak shell] in shell?.front }
            let name = call.getString("name")
            if let path = call.getString("path") { return ["saved": try await shell.filesOut.save(path: path, name: name, over: front)] }
            guard let base64 = call.getString("base64") else { throw Refusal.failed }
            return ["saved": try await shell.filesOut.save(base64: base64, name: name, over: front)]
        }
    }

    @objc func openOutside(_ call: CAPPluginCall) {
        answer(call) { shell in
            // The page names its own places by its own address; outside they are the site's.
            guard let address = shell.files.rule.outsideAddress(call.getString("url") ?? ""), let url = URL(string: address), url.scheme?.lowercased() == "https" else { throw Refusal.denied }
            guard await UIApplication.shared.open(url) else { throw Refusal.failed }
            return [:]
        }
    }

    // Forms with files

    @objc func uploadStart(_ call: CAPPluginCall) {
        answer(call) { shell in
            let parts = try (call.getArray("parts", [String: Any].self) ?? []).map { part -> UploadForm.Part in
                guard let name = part["name"] as? String else { throw Refusal.failed }
                if let value = part["value"] as? String { return .text(name: name, value: value) }
                guard let filename = part["filename"] as? String, let size = part["size"] as? NSNumber else { throw Refusal.failed }
                return .file(name: name, filename: filename, type: part["type"] as? String ?? "", size: size.int64Value)
            }
            return ["id": try shell.uploads.start(call.getString("path"), zone: call.getString("zone"), parts: parts)]
        }
    }

    @objc func uploadPart(_ call: CAPPluginCall) {
        answer(call) { shell in
            try shell.uploads.add(call.getString("id"), part: call.getInt("part"), base64: call.getString("base64"))
            return [:]
        }
    }

    @objc func uploadSend(_ call: CAPPluginCall) {
        answer(call) { shell in
            let answer = try await shell.uploads.send(call.getString("id"))
            return ["status": answer.status, "headers": answer.headers, "body": answer.body]
        }
    }

    @objc func uploadDrop(_ call: CAPPluginCall) {
        answer(call) { shell in
            shell.uploads.drop(call.getString("id"))
            return [:]
        }
    }
}

/// Stands in the place of Capacitor's plugin that moves the page to another folder.
final class NoWebViewPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "NoWebViewPlugin"
    let jsName = "WebView"
    let pluginMethods: [CAPPluginMethod] = []
}

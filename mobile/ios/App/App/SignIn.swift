import AuthenticationServices
import PhoneLogic
import UIKit

/// Signing in through the phone's browser: out with a hash, back with a code, and the code for a session.
/// The site's own https address brings the code back, so no other app can take it.
@MainActor
final class SignIn: NSObject, ASWebAuthenticationPresentationContextProviding {

    enum Ended {
        case signedIn(SiteSignIn.Session)
        /// A code the page knows: offline, denied or failed.
        case failed(Refusal)
    }

    private let window: () -> UIWindow?
    private let ended: (Ended) -> Void
    private var browser: ASWebAuthenticationSession?
    private var pending: PendingSignIn?
    private var claiming: Task<Void, Never>?

    init(window: @escaping () -> UIWindow?, ended: @escaping (Ended) -> Void) {
        self.window = window
        self.ended = ended
    }

    private static let app = Bundle.main.bundleIdentifier ?? ""

    /// Opens the browser, on the page for a new account with `create`. False when the phone would not.
    func start(create: Bool) -> Bool {
        drop()
        let next = PendingSignIn(now: .now)
        guard let page = SiteSignIn.connect(site: Site.host, app: Self.app, device: UIDevice.current.model, pending: next, create: create) else { return false }
        let session = ASWebAuthenticationSession(url: page, callback: .https(host: Site.host, path: SiteSignIn.returnPath)) { [weak self] back, error in
            DispatchQueue.main.async { self?.cameBack(back, error, next.state) }
        }
        session.presentationContextProvider = self
        pending = next
        browser = session
        if session.start() { return true }
        drop()
        return false
    }

    /// Forgets a sign-in under way.
    func drop() {
        pending = nil
        claiming?.cancel()
        claiming = nil
        browser?.cancel()
        browser = nil
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        window() ?? ASPresentationAnchor()
    }

    /// An answer that does not belong to the sign-in under way changes nothing and says nothing.
    private func cameBack(_ url: URL?, _ error: Error?, _ state: String) {
        guard pending?.state == state else { return }
        browser = nil
        guard let url else {
            pending = nil
            // Closed by the learner: nothing to say.
            if (error as? ASWebAuthenticationSessionError)?.code != .canceledLogin { ended(.failed(.failed)) }
            return
        }
        switch SiteSignIn.back(url.absoluteString, site: Site.host) {
        case .code(let code, state: let answered):
            guard let verifier = pending?.take(answered, now: .now) else { return }
            pending = nil
            claiming = Task { await self.claim(code, verifier) }
        case .denied(state: let answered):
            if pending?.take(answered, now: .now) != nil { stop(.denied) }
        case .failed(state: let answered):
            if pending?.take(answered, now: .now) != nil { stop(.failed) }
        case nil:
            stop(.failed)
        }
    }

    private func stop(_ why: Refusal) {
        pending = nil
        ended(.failed(why))
    }

    private func claim(_ code: String, _ verifier: String) async {
        let json = SiteSignIn.claim(app: Self.app, code: code, verifier: verifier)
        var answer = try? await Site.ask("POST", "/site/app/claim", session: nil, json: json)
        // The network often drops the first request after another app was in front.
        if answer == nil, !Task.isCancelled { answer = try? await Site.ask("POST", "/site/app/claim", session: nil, json: json) }
        if Task.isCancelled { return }
        claiming = nil
        guard let answer else {
            ended(.failed(.offline))
            return
        }
        guard answer.status == 200, let session = SiteSignIn.session(answer.body) else {
            ended(.failed(.failed))
            return
        }
        ended(.signedIn(session))
    }
}

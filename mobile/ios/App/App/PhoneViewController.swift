import Capacitor
import PhoneLogic
import UIKit
import os
import WebKit

/// The app's one screen: the site's client in a web view, and what it needs from the phone around it.
final class PhoneViewController: CAPBridgeViewController {

    private static let coverSeconds = 4.0
    private static let crashAgainSeconds = 30.0

    let filesOut = FilesOut()
    let uploads = Uploads()
    lazy var files: ShellFiles = {
        do { return try ShellFiles() } catch { fatalError("The build puts the client there; without it there is no app to show: \(error)") }
    }()
    lazy var signIn = SignIn(window: { [weak self] in self?.view.window }, ended: { [weak self] in self?.signInEnded($0) })

    private lazy var handler = SiteHandler(files)
    private var navigation: PageNavigation?
    private var watched: NSKeyValueObservation?
    private var cover: UIView?
    private var screenUp = false
    private var waiting: (() -> Void)?
    private var wiping = false
    /// Why the last sign-in gave no account, until a page can be told.
    private var signInFailure: Refusal?
    private var lastCrash = Date.distantPast
    private var waitsForUse = false
    /// The page's screen, for a start after the phone closed the app.
    private(set) var path = "/"

    /// - Parameter path: the screen to begin with
    init(path: String?) {
        super.init(nibName: nil, bundle: nil)
        if let path { self.path = path }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("made in code") }

    // Capacitor's part

    override func instanceDescriptor() -> InstanceDescriptor {
        let descriptor = InstanceDescriptor(at: ShellFiles.client, configuration: nil)
        descriptor.serverURL = Site.pageOrigin
        descriptor.appendedUserAgentString = Site.agent
        // It writes every call of the page with its data into the phone's log.
        descriptor.loggingBehavior = .none
        #if DEBUG
        descriptor.isWebDebuggable = true
        #else
        descriptor.isWebDebuggable = false
        #endif
        descriptor.handleApplicationNotifications = false
        descriptor.displayFeaturesPolyfillEnabled = false
        descriptor.allowLinkPreviews = false
        descriptor.zoomingEnabled = false
        descriptor.contentInsetAdjustmentBehavior = .never
        descriptor.backgroundColor = UIColor(named: "Page")
        // The last one gives the clock and icons at the top a colour of its own (drawLook).
        descriptor.pluginConfigurations = ["CapacitorCookies": ["disabled": true], "CapacitorHttp": ["disabled": true], "SystemBars": ["disabled": true]]
        return descriptor
    }

    override func webViewConfiguration(for instanceConfiguration: InstanceConfiguration) -> WKWebViewConfiguration {
        let configuration = super.webViewConfiguration(for: instanceConfiguration)
        configuration.setURLSchemeHandler(handler, forURLScheme: Site.page)
        return configuration
    }

    /// Capacitor would look for a client loaded later here.
    override func updateAppLocationIfNeeded() {}

    override func capacitorDidLoad() {
        guard let web = webView, let bridge else { return }
        bridge.registerPluginInstance(NoWebViewPlugin())
        let plugin = PhonePlugin()
        plugin.shell = self
        bridge.registerPluginInstance(plugin)

        let navigation = PageNavigation(capacitor: web.navigationDelegate, rule: files.rule, handler: handler)
        navigation.finished = { [weak self] in self?.pageFinished(blank: $0) }
        navigation.died = { [weak self] in self?.pageDied() }
        web.navigationDelegate = navigation
        self.navigation = navigation
        web.allowsBackForwardNavigationGestures = true
        uploads.progress = { [weak self] in self?.tell("tm:upload", ["id": $0, "fraction": $1]) }
        watched = web.observe(\.url) { [weak self] web, _ in MainActor.assumeIsolated { self?.moved(web.url) } }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        showCover()
        drawLook()
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (phone: PhoneViewController, _: UITraitCollection) in phone.drawLook() }
        if PhoneStore.app.record.account == .in {
            if !SiteCookies.app.begin() { PhoneStore.app.change { $0.ended() } }
        } else {
            // The keychain outlives an app that was removed.
            SiteCookies.app.clear()
        }
        FilesOut.wipe()
        Uploads.wipe()
        keepOutOfBackups()
        // The rest of a sign-out that was cut off comes before any page.
        if PhoneStore.app.record.mustWipe {
            afterPage { [weak self] in self?.wipe { self?.open("/") } }
        } else {
            open(path)
        }
    }

    /// The web view keeps the page's data in a folder of its own choice.
    private func keepOutOfBackups() {
        guard var folder = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask).first?.appendingPathComponent("WebKit", isDirectory: true) else { return }
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? folder.setResourceValues(values)
    }

    /// The launch screen stays until the page has something to show.
    private func showCover() {
        guard let cover = UIStoryboard(name: "LaunchScreen", bundle: nil).instantiateInitialViewController()?.view else { return }
        cover.frame = view.bounds
        cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(cover)
        self.cover = cover
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.coverSeconds) { [weak self] in self?.dropCover() }
    }

    private func dropCover() {
        cover?.removeFromSuperview()
        cover = nil
    }

    // From the phone

    /// The app is in front.
    func inUse() {
        Reminders.takeDown()
        Refresh.show()
        Task { await Refresh.ifDue() }
        if waitsForUse {
            waitsForUse = false
            open(path)
        } else if SharedFolder.waiting() != nil {
            tell("tm:shared")
        }
    }

    /// A reminder or the widget was tapped.
    func go(to goal: DueCount.Goal) {
        if screenUp { tell(goal == .review ? "tm:review" : "tm:today") } else if path != goal.rawValue { open(goal.rawValue) }
    }

    /// The view above everything else.
    var front: UIViewController {
        var top: UIViewController = self
        while let next = top.presentedViewController, !next.isBeingDismissed { top = next }
        return top
    }

    // The page

    private func open(_ asked: String) {
        // With an account on its way in or out, that decides what comes next.
        if waiting != nil || wiping { return }
        path = files.rule.mainFrameWay(Site.pageOrigin + asked) == .stay ? asked : "/"
        load(path)
    }

    /// Puts the page away first, so nothing of it runs while its data goes.
    private func afterPage(_ next: @escaping () -> Void) {
        waiting = next
        load(nil)
    }

    private func load(_ next: String?) {
        screenUp = false
        uploads.dropAll()
        guard let webView else { return }
        navigation?.open(next, in: webView)
    }

    private func pageFinished(blank: Bool) {
        guard blank else { return }
        let next = waiting
        waiting = nil
        next?()
    }

    private func moved(_ url: URL?) {
        guard let address = url?.absoluteString, address.hasPrefix(Site.pageOrigin + "/"), files.rule.mainFrameWay(address) == .stay else { return }
        path = String(address.dropFirst(Site.pageOrigin.count))
    }

    /// The phone took the page's process: a new one, where the learner was.
    private func pageDied() {
        if waiting != nil {
            pageFinished(blank: true)
            return
        }
        let soon = Date().timeIntervalSince(lastCrash) < Self.crashAgainSeconds
        lastCrash = Date()
        // A page that dies as soon as it opens would do so for ever: the next one waits until the app is used again.
        if soon || UIApplication.shared.applicationState == .background {
            screenUp = false
            waitsForUse = true
            if soon { path = "/" }
        } else {
            open(path)
        }
    }

    /// Each page is told once whose it is. A session that ended by itself is not told: nothing of the account has to go.
    func firstScreenUp() {
        dropCover()
        if screenUp { return }
        screenUp = true
        // The build's check waits for this line (.github/workflows/mobile.yml).
        Logger(subsystem: "com.terramentor.app", category: "page").notice("first screen up")
        let record = PhoneStore.app.record
        if record.account != .ended { tell("tm:account", ["accountId": record.accountId.map { $0 as Any } ?? NSNull()]) }
        tellSignInFailure()
    }

    private func tellSignInFailure() {
        if let signInFailure { tell("tm:signin", ["code": signInFailure.rawValue]) }
        signInFailure = nil
    }

    private func tell(_ event: String, _ detail: [String: Any] = [:]) {
        guard let data = try? JSONSerialization.data(withJSONObject: detail) else { return }
        webView?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('\(event)', {detail: \(String(decoding: data, as: UTF8.self))}))", completionHandler: nil)
    }

    private var look: UIUserInterfaceStyle {
        PhoneStore.app.record.isDark(phone: traitCollection.userInterfaceStyle == .dark) ? .dark : .light
    }

    /// The page has a theme of its own, which the clock and the colour behind it follow. The web view
    /// itself stays in the phone's mode: it tells the page that one as the phone's.
    func drawLook() {
        setStatusBarStyle(look == .dark ? .lightContent : .darkContent)
        cover?.overrideUserInterfaceStyle = look
        guard let page = UIColor(named: "Page")?.resolvedColor(with: UITraitCollection(userInterfaceStyle: look)) else { return }
        view.backgroundColor = page
        webView?.backgroundColor = page
        webView?.scrollView.backgroundColor = page
        webView?.underPageBackgroundColor = page
    }

    // Accounts

    private func signInEnded(_ how: SignIn.Ended) {
        switch how {
        case .signedIn(let session): signedIn(session)
        case .failed(let why):
            signInFailure = why
            if screenUp { tellSignInFailure() }
        }
    }

    private func signedIn(_ session: SiteSignIn.Session) {
        let enter = { [weak self] in
            if SiteCookies.app.write(SessionKey.Session(cookie: session.cookie, value: session.session)) {
                PhoneStore.app.change { $0.signedIn(accountId: session.account.id, email: session.account.email) }
                self?.say(String(localized: "signed_in_as \(session.account.email)"))
            } else {
                self?.signInFailure = .failed
            }
            Refresh.show()
            self?.open("/")
        }
        afterPage { [weak self] in
            if PhoneStore.app.record.mustWipe(for: session.account.id) { self?.wipe(enter) } else { enter() }
        }
    }

    func signedOut() {
        PhoneStore.app.change { $0.signedOut() }
        signIn.drop()
        Reminders.takeDown()
        Refresh.show()
        drawLook()
        afterPage { [weak self] in self?.wipe { self?.open("/") } }
    }

    /// Everything the page and the app kept for an account.
    private func wipe(_ next: @escaping () -> Void) {
        wiping = true
        SharedInbox.app.clear()
        FilesOut.wipe()
        SiteCookies.app.clear()
        WKWebsiteDataStore.default().removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) { [weak self] in
            self?.wiping = false
            PhoneStore.app.change { $0.wiped() }
            next()
        }
    }

    /// A line of text for a moment, above the page.
    private func say(_ text: String) {
        let label = UILabel()
        label.text = text
        label.font = .preferredFont(forTextStyle: .subheadline)
        label.adjustsFontForContentSizeCategory = true
        label.textColor = UIColor(named: "Page")
        label.numberOfLines = 0
        label.textAlignment = .center
        let box = UIView()
        box.backgroundColor = UIColor(named: "Ink")
        box.layer.cornerRadius = 12
        box.isUserInteractionEnabled = false
        box.overrideUserInterfaceStyle = look
        for one in [label, box] { one.translatesAutoresizingMaskIntoConstraints = false }
        box.addSubview(label)
        view.addSubview(box)
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            label.topAnchor.constraint(equalTo: box.topAnchor, constant: 12),
            label.bottomAnchor.constraint(equalTo: box.bottomAnchor, constant: -12),
            label.leadingAnchor.constraint(equalTo: box.leadingAnchor, constant: 16),
            label.trailingAnchor.constraint(equalTo: box.trailingAnchor, constant: -16),
            box.centerXAnchor.constraint(equalTo: safe.centerXAnchor),
            box.widthAnchor.constraint(lessThanOrEqualTo: safe.widthAnchor, constant: -32),
            box.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: -88)
        ])
        UIAccessibility.post(notification: .announcement, argument: text)
        UIView.animate(withDuration: 0.3, delay: 3.5, options: [], animations: { box.alpha = 0 }, completion: { _ in box.removeFromSuperview() })
    }
}

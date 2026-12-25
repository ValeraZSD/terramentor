import PhoneLogic
import UIKit
import WebKit

/// Where the page may go. The rest of what the web view tells goes on to Capacitor, which resets its bridge by it.
@MainActor
final class PageNavigation: NSObject, WKNavigationDelegate {

    private static let blank = "about:blank"

    private let capacitor: (any WKNavigationDelegate)?
    private let rule: RequestRule
    private let handler: SiteHandler
    /// A load the app itself asked for: until it starts, the page goes nowhere.
    private var asked: String?

    var finished: (_ blank: Bool) -> Void = { _ in }
    var died: () -> Void = {}

    init(capacitor: (any WKNavigationDelegate)?, rule: RequestRule, handler: SiteHandler) {
        self.capacitor = capacitor
        self.rule = rule
        self.handler = handler
    }

    /// - Parameter path: a screen; nil puts the page away
    func open(_ path: String?, in web: WKWebView) {
        let address = path.map { Site.pageOrigin + $0 } ?? Self.blank
        guard let url = URL(string: address) else { return }
        asked = address
        web.stopLoading()
        web.load(URLRequest(url: url))
    }

    @objc(webView:decidePolicyForNavigationAction:decisionHandler:)
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(mayGo(webView, navigationAction) ? .allow : .cancel)
    }

    private func mayGo(_ web: WKWebView, _ action: WKNavigationAction) -> Bool {
        guard let url = action.request.url?.absoluteString else { return false }
        if let frame = action.targetFrame, !frame.isMainFrame { return rule.subFrameWay(url) == .stay }

        let way = rule.mainFrameWay(url)
        // A new window has no frame yet.
        let here = action.targetFrame != nil
        if let asked {
            guard here, asked == Self.blank ? url == Self.blank : way == .stay else { return false }
            self.asked = nil
            handler.willLoadPage(url)
            return true
        }
        switch way {
        case .stay:
            guard let address = rule.pageAddress(url) else { return false }
            if here, address == url {
                handler.willLoadPage(url)
                return true
            }
            if let next = URL(string: address) { web.load(URLRequest(url: next)) }
        case .browser, .app:
            leave(url)
        case .refuse:
            break
        }
        return false
    }

    /// Opens the phone's app for it, while this one is in front.
    private func leave(_ url: String) {
        guard UIApplication.shared.applicationState == .active, let outside = URL(string: rule.outsideAddress(url) ?? url) else { return }
        UIApplication.shared.open(outside)
    }

    @objc(webView:didStartProvisionalNavigation:)
    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        capacitor?.webView?(webView, didStartProvisionalNavigation: navigation)
    }

    @objc(webView:didFinishNavigation:)
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        capacitor?.webView?(webView, didFinish: navigation)
        finished(webView.url?.absoluteString == Self.blank)
    }

    @objc(webView:didFailNavigation:withError:)
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        capacitor?.webView?(webView, didFail: navigation, withError: error)
    }

    @objc(webView:didFailProvisionalNavigation:withError:)
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        capacitor?.webView?(webView, didFailProvisionalNavigation: navigation, withError: error)
    }

    @objc(webViewWebContentProcessDidTerminate:)
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        asked = nil
        died()
    }
}

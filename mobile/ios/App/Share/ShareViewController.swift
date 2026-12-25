import PhoneLogic
import UIKit
import UniformTypeIdentifiers

/// Takes one PDF from another app and leaves it for the page. The phone lets no share sheet open its app, so it says to.
final class ShareViewController: UIViewController {

    /// The other app may never finish: a copy that takes longer is given up.
    private static let longestSeconds = 120.0

    private let heading = UINavigationItem(title: Bundle.main.object(forInfoDictionaryKey: "TMName") as? String ?? "")
    private let wheel = UIActivityIndicatorView(style: .large)
    private let label = UILabel()
    private var copying: Progress?
    private var said = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(named: "Page")
        let bar = UINavigationBar()
        heading.leftBarButtonItem = UIBarButtonItem(barButtonSystemItem: .cancel, target: self, action: #selector(stop))
        bar.items = [heading]
        label.font = .preferredFont(forTextStyle: .body)
        label.adjustsFontForContentSizeCategory = true
        label.textColor = UIColor(named: "Ink")
        label.textAlignment = .center
        label.numberOfLines = 0
        for one in [bar, wheel, label] {
            one.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(one)
        }
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            bar.topAnchor.constraint(equalTo: safe.topAnchor),
            bar.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            bar.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
            wheel.centerXAnchor.constraint(equalTo: safe.centerXAnchor),
            wheel.centerYAnchor.constraint(equalTo: safe.centerYAnchor),
            label.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 24),
            label.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -24),
            label.centerYAnchor.constraint(equalTo: safe.centerYAnchor)
        ])
        wheel.startAnimating()
        take()
    }

    @objc private func finish() {
        extensionContext?.completeRequest(returningItems: nil)
    }

    @objc private func stop() {
        copying?.cancel()
        extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
    }

    private func take() {
        let pdf = UTType.pdf.identifier
        let given = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
        guard let file = given.first(where: { $0.hasItemConformingToTypeIdentifier(pdf) }) else {
            say(String(localized: "share_not_pdf"))
            return
        }
        let name = file.suggestedName
        copying = file.loadFileRepresentation(forTypeIdentifier: pdf) { [weak self] from, _ in
            // The phone takes the file away when this returns.
            let words = Self.copy(from, name: name)
            DispatchQueue.main.async { self?.say(words) }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.longestSeconds) { [weak self] in
            guard let self, !self.said else { return }
            self.copying?.cancel()
            self.say(String(localized: "share_failed"))
        }
    }

    nonisolated private static func copy(_ from: URL?, name: String?) -> String {
        guard let from else { return String(localized: "share_failed") }
        do {
            try SharedFolder.take(from, name: name ?? from.lastPathComponent)
            return String(localized: "share_saved")
        } catch SharedPdf.Refused.tooBig {
            return String(localized: "share_too_big")
        } catch SharedPdf.Refused.notPdf {
            return String(localized: "share_not_pdf")
        } catch {
            return String(localized: "share_failed")
        }
    }

    private func say(_ words: String) {
        if said { return }
        said = true
        heading.leftBarButtonItem = nil
        heading.rightBarButtonItem = UIBarButtonItem(barButtonSystemItem: .done, target: self, action: #selector(finish))
        wheel.stopAnimating()
        label.text = words
        UIAccessibility.post(notification: .screenChanged, argument: label)
    }
}

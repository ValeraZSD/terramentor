import Foundation
import PhoneLogic

/// Hands a PDF from the share sheet to the page: a name to show, and an address that works once.
@MainActor
final class SharedInbox {

    static let app = SharedInbox()

    struct File {
        let url: URL
        let size: Int64
    }

    private var address: String?

    /// The waiting file with a new address, or nil. The address given before stops working.
    func offer() -> (note: SharedNote, address: String)? {
        address = nil
        guard let note = SharedFolder.waiting() else { return nil }
        let next = "\(RequestRule.nativeRoot)/shared/\(Secret.make(bytes: 24))"
        address = next
        return (note, next)
    }

    func take(_ path: String) -> File? {
        guard let address, path == address else { return nil }
        self.address = nil
        return SharedFolder.waiting().map { File(url: SharedFolder.file($0.id), size: $0.size) }
    }

    /// The page has it, or the learner does not want it.
    func done(_ id: String?) {
        if id != nil, SharedFolder.waiting()?.id == id { clear() }
    }

    func clear() {
        address = nil
        SharedFolder.clear()
    }
}

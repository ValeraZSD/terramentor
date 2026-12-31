import Foundation
import PhoneLogic

/// The app's record on the phone. The app alone writes it; the widget reads it.
final class PhoneStore {

    static let app = PhoneStore()
    private static let file = PhoneFolder.root.appendingPathComponent("state.json")

    private let lock = NSLock()
    private var held: PhoneRecord?

    /// Nil when there is one that cannot be read now, as before the phone's first unlock.
    static func read() -> PhoneRecord? {
        guard let data = try? Data(contentsOf: file) else { return FileManager.default.fileExists(atPath: file.path) ? nil : PhoneRecord() }
        return (try? JSONDecoder().decode(PhoneRecord.self, from: data)) ?? PhoneRecord()
    }

    var record: PhoneRecord {
        lock.lock()
        defer { lock.unlock() }
        return current() ?? PhoneRecord()
    }

    func change(_ work: (inout PhoneRecord) -> Void) {
        lock.lock()
        defer { lock.unlock() }
        guard let before = current() else { return }
        var next = before
        work(&next)
        if next == before { return }
        held = next
        try? JSONEncoder().encode(next).write(to: Self.file, options: .atomic)
    }

    private func current() -> PhoneRecord? {
        if held == nil { held = Self.read() }
        return held
    }
}

extension Int64 {
    /// Seconds since 1970.
    static var now: Int64 { Int64(Date().timeIntervalSince1970) }
}

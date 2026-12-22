import Foundation
import PhoneLogic

/// The folder the app has in common with its widget and its share sheet. No backup takes it.
enum PhoneFolder {

    static let root: URL = {
        let files = FileManager.default
        let group = Bundle.main.object(forInfoDictionaryKey: "TMGroup") as? String ?? ""
        let base = files.containerURL(forSecurityApplicationGroupIdentifier: group) ?? files.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        var folder = base.appendingPathComponent("Phone", isDirectory: true)
        try? files.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? folder.setResourceValues(values)
        return folder
    }()
}

/// The PDF another app shared, until the page has taken it. The share sheet puts it here, the app hands it over.
enum SharedFolder {

    static let root = PhoneFolder.root.appendingPathComponent("shared", isDirectory: true)
    private static let note = root.appendingPathComponent("waiting.json")

    static func file(_ id: String) -> URL { root.appendingPathComponent(id) }

    static func waiting() -> SharedNote? {
        guard let data = try? Data(contentsOf: note), let read = try? JSONDecoder().decode(SharedNote.self, from: data),
              FileManager.default.fileExists(atPath: file(read.id).path) else { return nil }
        return read
    }

    /// Copies the file in and lets go of the one before it.
    static func take(_ from: URL, name: String?) throws {
        let files = FileManager.default
        try files.createDirectory(at: root, withIntermediateDirectories: true)
        let id = Secret.make()
        let to = file(id)
        var kept = false
        defer { if !kept { try? files.removeItem(at: to) } }
        guard files.createFile(atPath: to.path, contents: nil) else { throw CocoaError(.fileWriteUnknown) }
        let input = try FileHandle(forReadingFrom: from)
        defer { try? input.close() }
        let output = try FileHandle(forWritingTo: to)
        defer { try? output.close() }
        let size = try SharedPdf.copy(
            read: { try autoreleasepool { try input.read(upToCount: 256 * 1024) } },
            write: { try output.write(contentsOf: $0) }
        )
        try JSONEncoder().encode(SharedNote(id: id, name: SharedPdf.cleanName(name), size: size)).write(to: note, options: .atomic)
        kept = true
        for old in (try? files.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? [] where ![id, note.lastPathComponent].contains(old.lastPathComponent) {
            try? files.removeItem(at: old)
        }
    }

    static func clear() {
        try? FileManager.default.removeItem(at: root)
    }
}

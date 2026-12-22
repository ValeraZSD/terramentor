import Foundation

/// What the app takes from another app: one PDF of a bearable size.
public enum SharedPdf {

    public static let largest: Int64 = 200 * 1024 * 1024
    private static let start = Data("%PDF-".utf8)

    public enum Refused: String, Error {
        case tooBig = "too_big"
        case notPdf = "not_pdf"
    }

    public static func cleanName(_ name: String?) -> String {
        let clean = FileNames.clean(name, fallback: "document.pdf")
        return clean.lowercased().hasSuffix(".pdf") ? clean : clean + ".pdf"
    }

    /// Copies the file and returns its size. Stops at the first sign that it is not one to take.
    /// - Parameter read: the next bytes, in any amount; nil or none at the end
    public static func copy(read: () throws -> Data?, write: (Data) throws -> Void, largest: Int64 = SharedPdf.largest) throws -> Int64 {
        var held = Data()
        while held.count < start.count, let next = try read(), !next.isEmpty { held.append(next) }
        guard held.starts(with: start) else { throw Refused.notPdf }
        var size: Int64 = 0
        while true {
            size += Int64(held.count)
            if size > largest { throw Refused.tooBig }
            try write(held)
            guard let next = try read(), !next.isEmpty else { return size }
            held = next
        }
    }
}

/// The file waiting for the page, as the share sheet leaves it: this beside the bytes.
public struct SharedNote: Codable, Equatable {
    public let id: String
    public let name: String
    public let size: Int64

    public init(id: String, name: String, size: Int64) {
        self.id = id
        self.name = name
        self.size = size
    }
}

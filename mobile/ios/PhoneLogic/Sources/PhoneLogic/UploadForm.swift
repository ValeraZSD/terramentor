import Foundation

/// A form with files, written as multipart/form-data while its pieces arrive. The web view loses the
/// body of such a form on its way to the app, so the page hands it over piece by piece.
public struct UploadForm {

    public enum Part: Equatable {
        case text(name: String, value: String)
        case file(name: String, filename: String, type: String, size: Int64)
    }

    public enum Refused: Error {
        /// A piece that is not the next one of the file whose turn it is, or a form sent before its files are whole.
        case outOfOrder
    }

    public static let largest: Int64 = 2000 * 1024 * 1024

    private let parts: [Part]
    private let boundary: String
    private var part = 0
    /// Bytes of the present file still to come; nil before its first piece.
    private var left: Int64?

    /// Nil for a form no page would send.
    public init?(parts: [Part], boundary: String = "tm-" + Secret.make(bytes: 24)) {
        guard !parts.isEmpty, parts.count <= 1000 else { return nil }
        var sum: Int64 = 0
        for case .file(_, _, _, let size) in parts {
            guard size >= 0, size <= Self.largest else { return nil }
            sum += size
        }
        guard sum <= Self.largest else { return nil }
        self.parts = parts
        self.boundary = boundary
    }

    public var contentType: String { "multipart/form-data; boundary=\(boundary)" }

    /// - Parameter index: the part's place in the form
    /// - Returns: what to write next
    public mutating func take(_ index: Int, _ bytes: Data) throws -> Data {
        var out = opening()
        guard index == part, part < parts.count, case .file(_, _, _, let size) = parts[part] else { throw Refused.outOfOrder }
        if left == nil {
            out.append(head(parts[part]))
            left = size
        }
        guard let rest = left, Int64(bytes.count) <= rest else { throw Refused.outOfOrder }
        out.append(bytes)
        left = rest - Int64(bytes.count)
        if left == 0 { close(&out) }
        return out
    }

    /// The end of the form.
    public mutating func finish() throws -> Data {
        var out = opening()
        guard part == parts.count else { throw Refused.outOfOrder }
        out.append(Data("--\(boundary)--\r\n".utf8))
        return out
    }

    /// The texts and the empty files before the next file with something in it.
    private mutating func opening() -> Data {
        var out = Data()
        while left == nil, part < parts.count {
            switch parts[part] {
            case .text(_, let value):
                out.append(head(parts[part]))
                out.append(Data(value.utf8))
            case .file(_, _, _, let size):
                if size > 0 { return out }
                out.append(head(parts[part]))
            }
            close(&out)
        }
        return out
    }

    private mutating func close(_ out: inout Data) {
        out.append(Data("\r\n".utf8))
        part += 1
        left = nil
    }

    private func head(_ part: Part) -> Data {
        var text = "--\(boundary)\r\nContent-Disposition: form-data; name=\""
        switch part {
        case .text(let name, _):
            text += Self.quoted(name) + "\"\r\n\r\n"
        case .file(let name, let filename, let type, _):
            let plain = type.wholeMatch(of: #/[A-Za-z0-9!#$&^_.+\-]+\/[A-Za-z0-9!#$&^_.+\-]+(; ?[a-z]+=[A-Za-z0-9.\-]+)?/#) != nil ? type : "application/octet-stream"
            text += Self.quoted(name) + "\"; filename=\"" + Self.quoted(filename) + "\"\r\nContent-Type: \(plain)\r\n\r\n"
        }
        return Data(text.utf8)
    }

    /// As browsers write it (HTML standard, multipart/form-data encoding).
    private static func quoted(_ text: String) -> String {
        String(decoding: text.utf8.flatMap { byte -> [UInt8] in
            switch byte {
            case 0x0A: return Array("%0A".utf8)
            case 0x0D: return Array("%0D".utf8)
            case 0x22: return Array("%22".utf8)
            default: return [byte]
            }
        }, as: UTF8.self)
    }
}

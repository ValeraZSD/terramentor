import Foundation

/// Names that arrive from outside, made safe to show and to save under. Never used to choose a folder.
public enum FileNames {

    private static let longest = 120
    /// A file system counts bytes: 120 letters of some languages are more than it takes.
    private static let mostBytes = 240

    /// The last part of the name without anything a file system, a list or a reader could trip over.
    public static func clean(_ name: String?, fallback: String) -> String {
        let letters = (name ?? "").unicodeScalars
        let start = letters.lastIndex { $0 == "/" || $0 == "\\" }.map { letters.index(after: $0) } ?? letters.startIndex
        var kept = String.UnicodeScalarView()
        for letter in letters[start...] where !isUnseen(letter) {
            kept.append(":*?\"<>|".unicodeScalars.contains(letter) ? "_" : letter)
        }
        var result = trim(String(kept))
        while result.unicodeScalars.first == "." { result = trim(String(result.unicodeScalars.dropFirst())) }
        if result.isEmpty { return fallback }
        if fits(result) { return result }
        let ending = endingOf(result)
        var stem = result.unicodeScalars.dropLast(ending.unicodeScalars.count)
        while !fits(String(stem) + ending) { stem = stem.dropLast() }
        return trim(String(stem)) + ending
    }

    /// With its dot, when it is a short one; "" otherwise.
    private static func endingOf(_ name: String) -> String {
        let letters = name.unicodeScalars
        guard let dot = letters.lastIndex(of: "."), dot > letters.startIndex, letters[dot...].count <= 10 else { return "" }
        return String(letters[dot...])
    }

    private static func fits(_ name: String) -> Bool {
        name.unicodeScalars.count <= longest && name.utf8.count <= mostBytes
    }

    private static func trim(_ text: String) -> String {
        text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Control and format characters: among them the ones that turn the reading direction and hide an ending.
    private static func isUnseen(_ letter: Unicode.Scalar) -> Bool {
        switch letter.properties.generalCategory {
        case .control, .format, .surrogate, .privateUse, .lineSeparator, .paragraphSeparator, .unassigned: return true
        default: return false
        }
    }

    /// The name in a Content-Disposition header, or nil. The one marked UTF-8 is the real one, the plain one its Latin rest.
    public static func fromDisposition(_ header: String?) -> String? {
        guard let header else { return nil }
        if let full = header.firstMatch(of: #/(?i)filename\*=UTF-8''([^;]+)/#), let name = trim(String(full.1)).removingPercentEncoding { return name }
        return header.firstMatch(of: #/(?i)filename="?([^";]+)/#).map { trim(String($0.1)) }
    }
}

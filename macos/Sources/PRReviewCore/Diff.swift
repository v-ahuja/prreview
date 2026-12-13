import Foundation

public struct DiffLine: Identifiable, Equatable, Sendable {
    public let id: Int; public let old: Int?; public let new: Int?; public let text: String; public let kind: Character
}
public struct DiffRow: Identifiable, Sendable {
    public let id: Int; public let left: DiffLine?; public let right: DiffLine?
}
public enum DiffParser {
    public static func parse(_ patch: String) -> [DiffLine] {
        var old = 0, new = 0, result: [DiffLine] = []
        let regex = try! NSRegularExpression(pattern: #"^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@"#)
        for (index, line) in patch.components(separatedBy: "\n").enumerated() {
            if let match = regex.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)),
               let oldRange = Range(match.range(at: 1), in: line), let newRange = Range(match.range(at: 2), in: line) {
                old = Int(line[oldRange])!; new = Int(line[newRange])!
                result.append(DiffLine(id: index, old: nil, new: nil, text: line, kind: "@")); continue
            }
            guard let prefix = line.first, ["+", "-", " "].contains(prefix) else { continue }
            result.append(DiffLine(id: index, old: prefix == "+" ? nil : old, new: prefix == "-" ? nil : new, text: String(line.dropFirst()), kind: prefix))
            if prefix != "+" { old += 1 }; if prefix != "-" { new += 1 }
        }
        return result
    }
    public static func split(_ lines: [DiffLine]) -> [DiffRow] {
        var rows: [DiffRow] = [], removed: [DiffLine] = [], added: [DiffLine] = []
        func flush() {
            for i in 0..<max(removed.count, added.count) { rows.append(DiffRow(id: rows.count, left: i < removed.count ? removed[i] : nil, right: i < added.count ? added[i] : nil)) }
            removed = []; added = []
        }
        for line in lines {
            if line.kind == "-" { if !added.isEmpty { flush() }; removed.append(line) }
            else if line.kind == "+" { added.append(line) }
            else { flush(); rows.append(DiffRow(id: rows.count, left: line, right: line)) }
        }
        flush(); return rows
    }
}

public extension DiffParser {
    static func ignoringWhitespace(_ lines: [DiffLine]) -> [DiffLine] {
        var omitted = Set<Int>()
        func normalized(_ value: String) -> String { String(value.filter { !$0.isWhitespace }) }
        for row in split(lines) {
            if let left=row.left,let right=row.right,left.kind=="-",right.kind=="+",normalized(left.text)==normalized(right.text) { omitted.insert(left.id);omitted.insert(right.id) }
        }
        return lines.filter { !omitted.contains($0.id) }
    }
}

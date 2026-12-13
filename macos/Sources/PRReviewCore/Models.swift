import Foundation

public enum JSONValue: Codable, Equatable, Sendable {
    case string(String), number(Double), bool(Bool), object([String: JSONValue]), array([JSONValue]), null
    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let v = try? c.decode(String.self) { self = .string(v) }
        else if let v = try? c.decode(Bool.self) { self = .bool(v) }
        else if let v = try? c.decode(Double.self) { self = .number(v) }
        else if let v = try? c.decode([JSONValue].self) { self = .array(v) }
        else { self = .object(try c.decode([String: JSONValue].self)) }
    }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .string(let v): try c.encode(v)
        case .number(let v): try c.encode(v)
        case .bool(let v): try c.encode(v)
        case .object(let v): try c.encode(v)
        case .array(let v): try c.encode(v)
        }
    }
    public subscript(key: String) -> JSONValue { if case .object(let v) = self { return v[key] ?? .null }; return .null }
    public var string: String { if case .string(let v) = self { return v }; return "" }
    public var pretty: String { String(data: (try? JSONEncoder.pretty.encode(self)) ?? Data(), encoding: .utf8) ?? "" }
}
private extension JSONEncoder {
    static var pretty: JSONEncoder { let e = JSONEncoder(); e.outputFormatting = [.prettyPrinted, .sortedKeys]; return e }
}
public struct Credentials: Codable, Sendable {
    public var accessToken: String
    public var refreshToken: String
    public var expiresAt: Date
    public init(accessToken: String, refreshToken: String, expiresAt: Date) { self.accessToken = accessToken; self.refreshToken = refreshToken; self.expiresAt = expiresAt }
}
public struct Identity: Codable, Sendable { public let id: String; public let login: String; public let viewerOrigin: String? }
public struct Repository: Codable, Identifiable, Hashable, Sendable {
    public let id: String; public let owner: String; public let name: String
}
public struct PullSummary: Codable, Identifiable, Hashable, Sendable {
    public let repoId: String; public let owner: String; public let repo: String; public let number: Int
    public let title: String; public let baseSha: String; public let headSha: String
    public init(repoId: String, owner: String, repo: String, number: Int, title: String, baseSha: String, headSha: String) { self.repoId=repoId; self.owner=owner; self.repo=repo; self.number=number; self.title=title; self.baseSha=baseSha; self.headSha=headSha }
    public var id: String { "\(repoId):\(number)" }
    public var apiPath: String { "/v1/pulls/\(owner)/\(repo)/\(number)" }
    public var url: URL { URL(string: "https://github.com/\(owner)/\(repo)/pull/\(number)")! }
}
public struct GitHubUser: Codable, Sendable { public let id: Int64; public let login: String }
public struct Branch: Codable, Sendable { public let sha: String; public let ref: String }
public struct Pull: Codable, Sendable {
    public let id: Int64; public let title: String; public let body: String?; public let user: GitHubUser
    public let base: Branch; public let head: Branch; public let state: String
}
public struct Commit: Codable, Identifiable, Sendable {
    public let sha: String; public let commit: Message; public let parents: [Parent]
    public var id: String { sha }
    public struct Message: Codable, Sendable { public let message: String }
    public struct Parent: Codable, Sendable { public let sha: String }
}
public struct ChangedFile: Codable, Identifiable, Sendable {
    public let filename: String; public let previousFilename: String?; public let status: String
    public let additions: Int; public let deletions: Int; public let patch: String?
    public var id: String { filename }
}
public struct Comment: Codable, Identifiable, Sendable {
    public let id: Int64; public let body: String?; public let user: GitHubUser; public let state: String?
}
public struct ReviewThread: Codable, Identifiable, Sendable {
    public let id: String; public let isResolved: Bool; public let isOutdated: Bool; public let path: String
    public let line: Int?; public let startLine: Int?; public let diffSide: String?
    public let viewerCanResolve: Bool; public let viewerCanUnresolve: Bool; public let comments: Comments
    public struct Comments: Codable, Sendable { public let nodes: [ThreadComment] }
}
public struct ThreadComment: Codable, Identifiable, Sendable {
    public let id: String; public let databaseId: Int64?; public let body: String; public let author: Author?
    public let url: String
    public struct Author: Codable, Sendable { public let login: String }
}
public struct Workspace: Codable, Sendable {
    public let pull: Pull; public let commits: [Commit]; public let files: [ChangedFile]
    public let comments: [Comment]; public let reviews: [Comment]; public let threads: [ReviewThread]
    public let viewedFiles: [String]?
    public let pullId: String; public let mergeBaseSha: String; public let permissions: [String: Bool]
}
public struct Pairing: Codable, Sendable {
    public let deviceCode: String; public let userCode: String; public let verificationUrl: URL; public let expiresIn: Int; public let interval: Int
}
public struct SourceCode: Codable, Sendable { public let file: String; public let sha: String; public let content: String }
public struct VersionSummary: Codable, Identifiable, Sendable {
    public let id: String; public let publishedAt: String; public let publisher: String?
    public let baseSha: String; public let headSha: String; public let scope: String; public let startSha: String; public let endSha: String
}
public struct SelectionContext: Codable, Identifiable, Sendable {
    public var id = UUID(); public var text: String; public var sourceMarkdown: String?
    public var url: String; public var revision: String; public var file: String?; public var side: String?; public var startLine: Int?; public var endLine: Int?
    public var image: Data?; public var imageType: String?
    public init(text: String, sourceMarkdown: String? = nil, url: String, revision: String, file: String? = nil, side: String? = nil, startLine: Int? = nil, endLine: Int? = nil) {
        self.text = text; self.sourceMarkdown = sourceMarkdown; self.url = url; self.revision = revision; self.file = file; self.side = side; self.startLine = startLine; self.endLine = endLine
    }
}
public struct AIMessage: Codable, Identifiable, Sendable {
    public var id = UUID(); public var role: String; public var text: String; public var attachments: [SelectionContext]
    public init(role: String, text: String, attachments: [SelectionContext] = []) { self.role = role; self.text = text; self.attachments = attachments }
}
public struct AIThread: Codable, Identifiable, Sendable {
    public var id = UUID(); public var title: String; public var messages: [AIMessage] = []
    public init(title: String) { self.title = title }
}
public struct ReviewDraft: Codable, Identifiable, Sendable {
    public var id = UUID(); public var body = ""; public var commit: String; public var path: String
    public var side: String; public var line: Int; public var startLine: Int?; public var subjectType = "line"
    public init(commit: String, path: String, side: String = "RIGHT", line: Int = 1, startLine: Int? = nil) {
        self.commit = commit; self.path = path; self.side = side; self.line = line; self.startLine = startLine
    }
    public var payload: JSONValue {
        var object: [String: JSONValue] = ["path": .string(path), "side": .string(side), "line": .number(Double(line)), "body": .string(body), "subjectType": .string(subjectType)]
        if let startLine { object["startLine"] = .number(Double(startLine)); object["startSide"] = .string(side) }
        return .object(object)
    }
}
public struct LocalPRState: Codable, Sendable {
    public var drafts: [ReviewDraft] = []; public var threads: [AIThread] = []; public var viewed: Set<String> = []
    public var scratch: [String: String] = [:]; public var runs: [JSONValue] = []; public var publications: [String: PublicationAttempt] = [:]
    public var reviewBaseline: String?; public var actionKeys: [String: String] = [:]
    public init() {}
}
public struct PublicationAttempt: Codable, Sendable {
    public var key: String; public var envelope: JSONValue; public var publishedId: String?; public var url: String?
    public init(key: String, envelope: JSONValue) { self.key = key; self.envelope = envelope }
}

public extension JSONValue {
    func replacing(path: [String], with value: JSONValue) -> JSONValue {
        guard let key = path.first else { return value }
        let tail = Array(path.dropFirst())
        switch self {
        case .object(var object): object[key] = (object[key] ?? .null).replacing(path: tail, with: value); return .object(object)
        case .array(var array): guard let index = Int(key), array.indices.contains(index) else { return self }; array[index] = array[index].replacing(path: tail, with: value); return .array(array)
        default: return self
        }
    }
    func at(_ path: [String]) -> JSONValue {
        guard let key = path.first else { return self }
        if case .array(let array) = self, let index = Int(key), array.indices.contains(index) { return array[index].at(Array(path.dropFirst())) }
        return self[key].at(Array(path.dropFirst()))
    }
}

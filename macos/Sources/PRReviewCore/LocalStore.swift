import Foundation

public actor LocalStore {
    private let root: URL
    public init(root: URL) { self.root = root }
    private func location(identity: String, service: String, pull: String) -> URL {
        func component(_ value: String) -> String { Data(value.utf8).base64EncodedString().replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "+", with: "-") }
        return root.appendingPathComponent(component(service), isDirectory: true).appendingPathComponent(component(identity), isDirectory: true).appendingPathComponent(component(pull) + ".json")
    }
    public func load(identity: String, service: String, pull: String) throws -> LocalPRState {
        let url = location(identity: identity, service: service, pull: pull)
        guard FileManager.default.fileExists(atPath: url.path) else { return LocalPRState() }
        return try JSONDecoder().decode(LocalPRState.self, from: Data(contentsOf: url))
    }
    public func save(_ value: LocalPRState, identity: String, service: String, pull: String) throws {
        let url = location(identity: identity, service: service, pull: pull)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try JSONEncoder().encode(value).write(to: url, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
    }
}

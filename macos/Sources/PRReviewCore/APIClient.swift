import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public protocol SessionVault: Sendable {
    func load(service: String) async throws -> Credentials?
    func save(_ value: Credentials?, service: String) async throws
}
public struct APIError: LocalizedError, Sendable {
    public let status: Int; public let message: String
    public init(status: Int, message: String) { self.status = status; self.message = message }
    public var errorDescription: String? { message }
}
private final class NoRedirect: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}
public actor APIClient {
    public let service: URL
    private let vault: any SessionVault
    private let session: URLSession
    private var refreshTask: Task<Credentials, Error>?
    public init(service: URL, vault: any SessionVault) throws {
        guard service.scheme == "https" || service.scheme == "http" && ["127.0.0.1", "localhost", "::1", "[::1]"].contains(service.host ?? ""),
              service.host != nil, service.user == nil, service.password == nil, service.query == nil, service.fragment == nil else { throw APIError(status: 422, message: "Choose an HTTPS sharing service URL.") }
        self.service = service; self.vault = vault
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false; configuration.httpCookieStorage = nil; configuration.timeoutIntervalForRequest = 90
        self.session = URLSession(configuration: configuration, delegate: NoRedirect(), delegateQueue: nil)
    }
    public func store(_ credentials: Credentials) async throws { try await vault.save(credentials, service: service.absoluteString) }
    public func isSignedIn() async throws -> Bool { try await vault.load(service: service.absoluteString) != nil }
    private func credential(force: Bool = false) async throws -> Credentials {
        guard let saved = try await vault.load(service: service.absoluteString) else { throw APIError(status: 401, message: "Sign in with GitHub.") }
        if !force && saved.expiresAt.timeIntervalSinceNow > 60 { return saved }
        if let task = refreshTask { return try await task.value }
        let task = Task<Credentials, Error> {
            struct TokenResponse: Decodable { let accessToken: String; let refreshToken: String; let expiresIn: Int }
            let response: TokenResponse = try await self.send("/auth/refresh", method: "POST", body: .object(["refreshToken": .string(saved.refreshToken)]), authenticated: false)
            let value = Credentials(accessToken: response.accessToken, refreshToken: response.refreshToken, expiresAt: Date().addingTimeInterval(Double(response.expiresIn)))
            try await self.vault.save(value, service: self.service.absoluteString); return value
        }
        refreshTask = task
        defer { refreshTask = nil }
        return try await task.value
    }
    public func send<T: Decodable>(_ path: String, method: String = "GET", body: JSONValue? = nil, key: String? = nil, authenticated: Bool = true) async throws -> T {
        try await perform(path, method: method, body: body, key: key, authenticated: authenticated, retry: true)
    }
    private func perform<T: Decodable>(_ path: String, method: String, body: JSONValue?, key: String?, authenticated: Bool, retry: Bool) async throws -> T {
        guard path.hasPrefix("/"), !path.hasPrefix("//"), let url = URL(string: service.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + path), url.host == service.host else { throw APIError(status: 422, message: "Invalid API path.") }
        var request = URLRequest(url: url); request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body { request.httpBody = try JSONEncoder().encode(body); request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        if let key { request.setValue(key.lowercased(), forHTTPHeaderField: "Idempotency-Key") }
        if authenticated { request.setValue("Bearer \(try await credential().accessToken)", forHTTPHeaderField: "Authorization") }
        let (data, raw) = try await session.data(for: request)
        guard let response = raw as? HTTPURLResponse else { throw APIError(status: 503, message: "Invalid server response.") }
        if response.statusCode == 401 && authenticated && retry {
            _ = try await credential(force: true)
            return try await perform(path, method: method, body: body, key: key, authenticated: authenticated, retry: false)
        }
        guard (200..<300).contains(response.statusCode) else {
            let detail = (try? JSONDecoder().decode([String: String].self, from: data))?["error"]
            throw APIError(status: response.statusCode, message: detail ?? "The service could not complete this action (\(response.statusCode)).")
        }
        let decoder = JSONDecoder(); decoder.keyDecodingStrategy = .convertFromSnakeCase
        return try decoder.decode(T.self, from: data)
    }
    public func beginPairing(challenge: String) async throws -> Pairing {
        let result: Pairing = try await send("/auth/device", method: "POST", body: .object(["challenge": .string(challenge)]), authenticated: false)
        guard result.verificationUrl.scheme == service.scheme, result.verificationUrl.host == service.host, result.verificationUrl.port == service.port,
              result.verificationUrl.path == service.path.trimmingCharacters(in: CharacterSet(charactersIn: "/")).withLeadingSlash + "/auth/device/verify" else { throw APIError(status: 422, message: "The service returned an unexpected sign-in URL.") }
        return result
    }
    public func finishPairing(_ pairing: Pairing, verifier: String) async throws {
        let deadline = Date().addingTimeInterval(Double(min(pairing.expiresIn, 600)))
        while Date() < deadline {
            try Task.checkCancellation()
            do {
                struct Reply: Decodable { let accessToken: String; let refreshToken: String; let expiresIn: Int }
                let reply: Reply = try await send("/auth/device/token", method: "POST", body: .object(["deviceCode": .string(pairing.deviceCode), "verifier": .string(verifier)]), authenticated: false)
                try await store(Credentials(accessToken: reply.accessToken, refreshToken: reply.refreshToken, expiresAt: Date().addingTimeInterval(Double(reply.expiresIn))))
                return
            } catch let error as APIError where [428, 429].contains(error.status) {
                try await Task.sleep(nanoseconds: UInt64(max(5, pairing.interval)) * 1_000_000_000)
            }
        }
        throw APIError(status: 401, message: "Connection code expired. Start sign-in again.")
    }
    public func signOut() async throws {
        // Keep the local credential if revocation fails so logout can be retried.
        let _: JSONValue = try await send("/auth/logout", method: "POST", body: .object([:]))
        try await vault.save(nil, service: service.absoluteString)
    }
}
private extension String { var withLeadingSlash: String { isEmpty ? "" : "/" + self } }

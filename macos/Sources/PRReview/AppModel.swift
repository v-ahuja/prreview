import SwiftUI
import AppKit
import CryptoKit
import PRReviewCore

@MainActor final class AppModel: ObservableObject {
    @Published var identity: Identity?
    @Published var repositories: [Repository] = []
    @Published var pulls: [PullSummary] = []
    @Published var selectedRepo: Repository?
    @Published var selectedPull: PullSummary?
    @Published var workspace: Workspace?
    @Published var local = LocalPRState() { didSet { scheduleSave() } }
    @Published var error: String?
    @Published var busy = false
    @Published var pairing: Pairing?
    @Published var versions: [VersionSummary] = []
    @Published var nextVersionCursor: String?
    @Published var selectedSuggestions: Set<Int64> = []
    @Published var selectedVersion: JSONValue?
    @Published var pendingSelections: [SelectionContext] = []
    @Published var selectedThread: UUID?
    @Published var question = ""
    @Published var service = UserDefaults.standard.string(forKey: "sharingService") ?? ""
    @Published var bridge = UserDefaults.standard.string(forKey: "localBridge") ?? ""
    @Published var runner = UserDefaults.standard.string(forKey: "localRunner") ?? "codex"
    @Published var model = UserDefaults.standard.string(forKey: "localModel") ?? ""
    private let vault = KeychainVault()
    private let store = LocalStore(root: FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("PR Review"))
    private var client: APIClient?
    private var pairingTask: Task<Void, Never>?
    private var saving: Task<Void, Never>?
    private var loadingState = false
    private var saveError: Error?
    private var configuredService: String?
    private var stateService: String?
    private var pendingLink: URL?

    func perform(_ operation: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }; busy = true; error = nil
        Task { defer { busy = false; processPendingLink() }; do { try await operation() } catch is CancellationError {} catch { self.error = error.localizedDescription } }
    }
    func receiveLink(_ url: URL) { pendingLink=url; processPendingLink() }
    private func processPendingLink() {
        guard !busy, identity != nil, let url=pendingLink else {return}
        pendingLink=nil;perform{try await self.openLink(url)}
    }
    func configure() throws {
        guard let url = URL(string: service.trimmingCharacters(in: .whitespacesAndNewlines)) else { throw APIError(status: 422, message: "Enter the sharing API URL in Settings.") }
        if identity != nil, configuredService != url.absoluteString { throw APIError(status:422,message:"Sign out before switching sharing services.") }
        client = try APIClient(service: url, vault: vault)
        configuredService = url.absoluteString
        UserDefaults.standard.set(service, forKey: "sharingService")
        UserDefaults.standard.set(bridge, forKey: "localBridge")
        UserDefaults.standard.set(runner, forKey: "localRunner")
        UserDefaults.standard.set(model, forKey: "localModel")
    }
    func connect() async throws {
        try configure(); guard let client else { return }
        identity = try await client.send("/v1/me")
        struct Reply: Decodable { let repositories: [Repository] }
        let response: Reply = try await client.send("/v1/repositories"); repositories = response.repositories
        processPendingLink()
    }
    func signIn() {
        pairingTask?.cancel()
        do { try configure() } catch { self.error = error.localizedDescription; return }
        guard let client else { return }
        pairingTask = Task {
            do {
                let verifier = Data((0..<32).map { _ in UInt8.random(in: 0...255) }).base64URLEncoded
                let challenge = Data(SHA256.hash(data: Data(verifier.utf8))).base64URLEncoded
                let pairing = try await client.beginPairing(challenge: challenge); self.pairing = pairing
                NSWorkspace.shared.open(pairing.verificationUrl)
                try await client.finishPairing(pairing, verifier: verifier); self.pairing = nil
                try await connect()
            } catch is CancellationError { pairing = nil } catch { self.error = error.localizedDescription; pairing = nil }
        }
    }
    func signOut() async throws {
        try await flush()
        try await client?.signOut(); identity = nil; repositories = []; pulls = []; workspace = nil
        loadingState = true; local = LocalPRState(); loadingState = false
        selectedPull = nil; selectedRepo = nil; pendingSelections = []; selectedThread = nil
    }
    func loadPulls(_ repo: Repository) async throws {
        selectedRepo = repo
        struct Reply: Decodable { let pulls: [PullSummary] }
        let query = URLComponents.query(["owner":repo.owner,"repo":repo.name])
        let response: Reply = try await requireClient().send("/v1/pulls?\(query)")
        pulls = response.pulls
    }
    func open(_ pull: PullSummary) async throws {
        try await flush()
        selectedPull = pull; workspace = nil; selectedVersion = nil; pendingSelections = []; selectedThread = nil
        guard let identity else { return }
        stateService = configuredService ?? service
        let value = try await store.load(identity: identity.id, service: stateService!, pull: pull.id)
        loadingState = true; local = value; loadingState = false
        try await reload()
    }
    func reload() async throws {
        guard let pull = selectedPull else { return }
        workspace = try await requireClient().send(pull.apiPath)
        if let workspace, let viewed=workspace.viewedFiles {
            let prefix=workspace.pull.head.sha + ":"
            local.viewed=local.viewed.filter{!$0.hasPrefix(prefix)}.union(viewed.map{prefix+$0})
        }
        try await loadVersions()
    }
    func loadVersions(more: Bool = false) async throws {
        guard let pull = selectedPull else { return }
        struct Reply: Decodable { let versions: [VersionSummary]; let nextCursor: String? }
        let suffix = more ? "?before=\(nextVersionCursor ?? "")" : ""
        let response: Reply = try await requireClient().send(pull.apiPath + "/walkthroughs" + suffix)
        versions = more ? versions + response.versions : response.versions; nextVersionCursor = response.nextCursor
    }
    func loadVersion(_ id: String) async throws {
        selectedVersion = try await requireClient().send("/v1/walkthroughs/\(id)")
    }
    func openLink(_ url: URL) async throws {
        guard url.scheme == "prreview", url.host == "walkthrough", let id = UUID(uuidString: url.lastPathComponent) else { throw APIError(status: 422, message: "Invalid walkthrough link.") }
        // Deep links select a version on the configured service, never a service or credential.
        let version: JSONValue = try await requireClient().send("/v1/walkthroughs/\(id.uuidString.lowercased())")
        guard case .number(let number)=version["number"], number>0 else {throw APIError(status:422,message:"Invalid walkthrough PR.")}
        let pull=PullSummary(repoId:version["repository"]["id"].string,owner:version["repository"]["owner"].string,repo:version["repository"]["name"].string,number:Int(number),title:version["result"]["anchor"]["title"].string,baseSha:version["baseSha"].string,headSha:version["headSha"].string)
        try await open(pull)
        selectedVersion=version
    }
    func code(_ path: String, side: String) async throws -> SourceCode {
        guard let pull = selectedPull else { throw APIError(status: 422, message: "Open a PR first.") }
        return try await requireClient().send(pull.apiPath + "/code?" + URLComponents.query(["file":path,"side":side]))
    }
    func viewerLink(_ id: String) -> String { (identity?.viewerOrigin ?? service) + "/w/" + id }
    func pinnedCode(_ file: String, side: String, versionId: String?, run: JSONValue?) async throws -> SourceCode {
        if let versionId {
            return try await requireClient().send("/v1/walkthroughs/\(versionId)/code?" + URLComponents.query(["file":file,"side":side]))
        }
        guard let run, let pull = selectedPull else { return try await code(file,side:side) }
        let evidence = run["result"]["evidence"]
        let path = evidence["sourceFiles"][file][side].string
        guard !path.isEmpty else { throw APIError(status:422,message:"This file has no source on that side.") }
        let response = try await LocalRunner(bridge:bridge).run(.object(["action":.string("code"),"pr":.string(pull.url.absoluteString),"file":.string(path),"sha":side == "base" ? evidence["baseSha"] : evidence["headSha"]]))
        return try JSONDecoder().decode(SourceCode.self,from:JSONEncoder().encode(response))
    }
    func action(_ input: [String: JSONValue]) async throws {
        guard let pull = selectedPull, let workspace else { return }
        var input = input; if input["expectedHead"] == nil { input["expectedHead"] = .string(workspace.pull.head.sha) }
        let payload = JSONValue.object(input)
        let digest = Data(SHA256.hash(data: Data(payload.pretty.utf8))).base64URLEncoded
        let key = local.actionKeys[digest] ?? UUID().uuidString.lowercased()
        local.actionKeys[digest] = key; try await flush()
        let _: JSONValue = try await requireClient().send(pull.apiPath + "/actions", method: "POST", body: payload, key: key)
        local.actionKeys.removeValue(forKey: digest)
        try await reload()
    }
    func submitReview(event: String, body: String) async throws {
        guard let workspace else { return }
        guard local.drafts.allSatisfy({ $0.commit == workspace.pull.head.sha }) else { throw APIError(status: 409, message: "Draft comments refer to an older revision. Re-anchor them in Files before submitting.") }
        let drafts = local.drafts
        try await action(["action":.string("review"),"event":.string(event),"body":.string(body),"comments":.array(drafts.map(\.payload))])
        local.drafts.removeAll { draft in drafts.contains { $0.id == draft.id } }
    }
    func addSelection(_ value: SelectionContext) { pendingSelections.append(value) }
    func ask() async throws {
        guard !question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, let workspace else { return }
        let captured = pendingSelections
        guard captured.count <= 10 else { throw APIError(status: 422, message: "Attach up to ten selections.") }
        let index: Int
        if let existing = local.threads.firstIndex(where: { $0.id == selectedThread }) { index = existing }
        else { local.threads.append(AIThread(title: String(question.prefix(60)))); index = local.threads.count - 1; selectedThread = local.threads[index].id }
        local.threads[index].messages.append(AIMessage(role: "user", text: question, attachments: captured))
        let messages = local.threads[index].messages
        question = ""; pendingSelections = []; try await flush()
        let data = try JSONEncoder().encode(messages), context = try JSONDecoder().decode(JSONValue.self, from: data)
        let response = try await LocalRunner(bridge: bridge).run(.object(["action":.string("ask"),"runner":.string(runner),"model":.string(model),"messages":context,"headSha":.string(workspace.pull.head.sha)]))
        local.threads[index].messages.append(AIMessage(role:"assistant",text:response["answer"].string))
    }
    func generate(scope: String, from: String, to: String) async throws {
        guard let pull = selectedPull, let workspace else { return }
        let result = try await LocalRunner(bridge: bridge).run(.object(["action":.string("generate"),"pr":.string(pull.url.absoluteString),
            "expectedHead":.string(workspace.pull.head.sha),"expectedBase":.string(workspace.pull.base.sha),"scope":.string(scope),"from":.string(from),"to":.string(to),
            "baseline":.string(local.reviewBaseline ?? ""),"runner":.string(runner),"model":.string(model)]))
        local.runs.insert(result, at: 0); try await flush()
    }
    func complete(_ run: JSONValue) {
        if run["scope"].string == "full", run["headSha"].string == workspace?.pull.head.sha, run["baseSha"].string == workspace?.pull.base.sha { local.reviewBaseline = run["headSha"].string }
    }
    func preparePublication(_ run: JSONValue) async throws {
        guard let pull = selectedPull, let identity else { return }
        let id = run["id"].string
        // Freeze both content and key before sending. A lost response retries
        // this exact envelope even when the author has since edited a draft.
        if local.publications[id] == nil {
            var scope: [String: JSONValue] = ["scope":run["scope"]]
            if run["scope"].string != "full" { scope["startSha"] = run["startSha"]; scope["endSha"] = run["endSha"] }
            let snapshot: JSONValue = try await requireClient().send(pull.apiPath + "/publish-context", method:"POST", body:.object(scope))
            guard snapshot["baseSha"] == run["baseSha"], snapshot["headSha"] == run["headSha"] else { throw APIError(status:409,message:"Generate a walkthrough for the current snapshot before publishing.") }
            let envelope = try PublicationEnvelope.make(run: run, snapshot: snapshot)
            local.publications[id] = PublicationAttempt(key:UUID().uuidString.lowercased(),envelope:envelope); try await flush()
        }
        _ = identity // Identity is displayed in the confirmation sheet.
    }
    func publish(_ run: JSONValue) async throws {
        guard let pull = selectedPull, let attempt = local.publications[run["id"].string] else { return }
        let response: JSONValue = try await requireClient().send(pull.apiPath + "/walkthroughs",method:"POST",body:attempt.envelope,key:attempt.key)
        local.publications[run["id"].string]?.publishedId = response["id"].string
        local.publications[run["id"].string]?.url = response["url"].string
        try await loadVersions()
    }
    private func requireClient() throws -> APIClient { guard let client else { throw APIError(status:401,message:"Connect to a sharing service first.") }; return client }
    func flush() async throws { await saving?.value; if let saveError { throw saveError } }
    private func scheduleSave() {
        guard !loadingState, let identity, let pull = selectedPull else { return }
        let value = local, previous = saving, service = stateService ?? configuredService ?? service
        saving = Task {
            await previous?.value
            do { try await store.save(value,identity:identity.id,service:service,pull:pull.id); saveError = nil }
            catch { saveError = error; self.error = "Could not save local state: \(error.localizedDescription)" }
        }
    }
}
private extension Data { var base64URLEncoded: String { base64EncodedString().replacingOccurrences(of:"+",with:"-").replacingOccurrences(of:"/",with:"_").replacingOccurrences(of:"=",with:"") } }
private extension URLComponents {
    static func query(_ values: [String:String]) -> String { var c = URLComponents(); c.queryItems = values.sorted { $0.key < $1.key }.map { URLQueryItem(name:$0.key,value:$0.value) }; return c.percentEncodedQuery ?? "" }
}

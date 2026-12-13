import XCTest
@testable import PRReviewCore

final class CoreTests: XCTestCase {
    func testDiffNumbersAndSplitAlignmentAcrossHunks() {
        let patch = "@@ -4,3 +4,4 @@\n unchanged\n-old\n+new\n+extra\n tail\n@@ -40 +41 @@\n-before\n+after"
        let lines = DiffParser.parse(patch)
        XCTAssertEqual(lines.first(where: { $0.text == "old" })?.old, 5)
        XCTAssertNil(lines.first(where: { $0.text == "old" })?.new)
        XCTAssertEqual(lines.first(where: { $0.text == "extra" })?.new, 6)
        XCTAssertEqual(lines.first(where: { $0.text == "tail" })?.old, 6)
        XCTAssertEqual(lines.first(where: { $0.text == "after" })?.new, 41)
        let rows = DiffParser.split(lines)
        XCTAssertEqual(rows.first(where: { $0.left?.text == "old" })?.right?.text, "new")
        XCTAssertNil(rows.first(where: { $0.right?.text == "extra" })?.left)
    }
    func testWhitespaceFilteringPreservesCoordinatesAndRealChanges() {
        let lines=DiffParser.parse("@@ -1,2 +1,2 @@\n-a = 1\n+a=1\n-old value\n+new value")
        let filtered=DiffParser.ignoringWhitespace(lines)
        XCTAssertFalse(filtered.contains{$0.text=="a=1"})
        XCTAssertEqual(filtered.first{$0.text=="old value"}?.old,2)
        XCTAssertEqual(filtered.first{$0.text=="new value"}?.new,2)
    }
    func testStateIsSeparatedByServiceIdentityAndPRAndPersistsAttachments() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = LocalStore(root: root)
        var state = LocalPRState()
        var selection = SelectionContext(text: "selected", sourceMarkdown: "**selected**", url: "https://github.com/a/b/pull/1", revision: String(repeating: "a", count: 40), file: "old.swift", side: "LEFT", startLine: 5, endLine: 8)
        selection.image = Data([1,2,3]); selection.imageType = "png"
        var thread = AIThread(title: "Saved question")
        thread.messages.append(AIMessage(role: "user", text: "why?", attachments: [selection]))
        state.threads = [thread]; state.scratch = ["private.swift":"secret draft"]
        state.drafts = [ReviewDraft(commit: "old-head", path: "old.swift", line: 8, startLine: 5)]
        try await store.save(state, identity: "42", service: "https://api.example", pull: "100:1")
        let saved = try await store.load(identity: "42", service: "https://api.example", pull: "100:1")
        XCTAssertEqual(saved.threads[0].messages[0].attachments[0].image, Data([1,2,3]))
        XCTAssertEqual(saved.drafts[0].commit, "old-head")
        let otherUser = try await store.load(identity: "43", service: "https://api.example", pull: "100:1")
        let otherService = try await store.load(identity: "42", service: "https://other.example", pull: "100:1")
        let otherPull = try await store.load(identity: "42", service: "https://api.example", pull: "100:2")
        XCTAssertTrue(otherUser.threads.isEmpty)
        XCTAssertTrue(otherService.threads.isEmpty)
        XCTAssertTrue(otherPull.threads.isEmpty)
    }
    func testPublicationIsAnAllowlistAndRequiresExactScopedEndpoints() throws {
        let slice: JSONValue = .object(["title":.string("Title"),"explanation":.string("**Raw Markdown**"),"file":.string("a.swift"),"excerpt":.string("+code"),"navLabel":.string("Nav"),"takeaway":.string("Takeaway"),"risk":.string("low"),"riskReason":.string("Reason"),"importance":.string("high"),"importanceReason":.string("Reason"),"next":.string(""),"beats":.array([.object(["title":.string("Beat"),"text":.string("text"),"excerpt":.string("+code"),"secret":.string("not sent")])]),"location":.object(["line":.number(9)])])
        let result: JSONValue = .object(["anchor":slice.replacing(path:["rule"],with:.string("Rule")),"slices":.array([slice]),"omittedFiles":.array([]),"evidence":.object(["forged":.string("credential")])])
        let run: JSONValue = .object(["id":.string("local"),"baseSha":.string("base"),"headSha":.string("head"),"scope":.string("range"),"startSha":.string("start"),"endSha":.string("end"),"runner":.string("codex"),"model":.string(""),"createdAt":.string("time"),"result":result,"chat":.string("private chat"),"scratch":.string("scratch")])
        let snapshot: JSONValue = .object(["id":.string("snapshot"),"baseSha":.string("base"),"headSha":.string("head"),"scope":.string("range"),"startSha":.string("start"),"endSha":.string("end")])
        let envelope = try PublicationEnvelope.make(run: run, snapshot: snapshot)
        XCTAssertEqual(envelope["result"]["anchor"]["explanation"].string, "**Raw Markdown**")
        for secret in ["private chat","scratch","location","secret","credential","evidence"] { XCTAssertFalse(envelope.pretty.contains(secret)) }
        XCTAssertThrowsError(try PublicationEnvelope.make(run: run, snapshot: snapshot.replacing(path:["startSha"],with:.string("merge-base"))))
        XCTAssertThrowsError(try PublicationEnvelope.make(run: run, snapshot: snapshot.replacing(path:["headSha"],with:.string("new-head"))))
    }
    func testGitHubWorkspaceDecodesSnakeCaseAndNullableFields() throws {
        let json = #"{"pull":{"id":1,"title":"PR","body":null,"user":{"id":42,"login":"reviewer"},"base":{"sha":"base","ref":"main"},"head":{"sha":"head","ref":"branch"},"state":"open"},"commits":[],"files":[{"filename":"new.swift","previous_filename":"old.swift","status":"renamed","additions":1,"deletions":1,"patch":null}],"comments":[],"reviews":[{"id":4,"body":"review","user":{"id":42,"login":"reviewer"},"state":"PENDING"}],"threads":[],"pullId":"node","mergeBaseSha":"merge","permissions":{"push":false}}"#
        let decoder = JSONDecoder(); decoder.keyDecodingStrategy = .convertFromSnakeCase
        let workspace = try decoder.decode(Workspace.self, from: Data(json.utf8))
        XCTAssertEqual(workspace.files[0].previousFilename, "old.swift")
        XCTAssertNil(workspace.pull.body)
        XCTAssertEqual(workspace.reviews[0].state, "PENDING")
    }
    func testServiceValidationRejectsCredentialBearingAndInsecureURLs() async throws {
        for value in ["http://api.example","https://user:pass@api.example","https://api.example?token=secret","https://api.example#token"] {
            XCTAssertThrowsError(try APIClient(service: URL(string: value)!, vault: MemoryVault()))
        }
        _ = try APIClient(service: URL(string:"https://api.example/functions/v1/sharing")!, vault: MemoryVault())
    }
}
private actor MemoryVault: SessionVault {
    var value: Credentials?
    func load(service: String) -> Credentials? { value }
    func save(_ value: Credentials?, service: String) { self.value = value }
}

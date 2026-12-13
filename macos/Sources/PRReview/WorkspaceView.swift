import SwiftUI
import PRReviewCore

struct WorkspaceView: View {
    @EnvironmentObject var app: AppModel
    let workspace: Workspace
    @State private var tab = "Overview"
    @State private var reviewBody = ""
    @State private var reviewEvent = "COMMENT"
    @State private var showReview = false
    var body: some View {
        VStack(spacing: 0) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(workspace.pull.title).font(.title2.bold()).textSelection(.enabled)
                    Text("#\(app.selectedPull?.number ?? 0) · \(workspace.pull.head.sha.prefix(8)) · @\(workspace.pull.user.login)").font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                Button { app.perform { try await app.reload() } } label: { Image(systemName: "arrow.clockwise") }.help("Refresh from GitHub")
                if let url = app.selectedPull?.url { Link(destination: url) { Image(systemName: "arrow.up.right.square") } }
                Button("Review (\(app.local.drafts.count))") { showReview = true }.buttonStyle(.borderedProminent)
            }.padding()
            Picker("Workspace", selection: $tab) { ForEach(["Overview","Files","Walkthroughs"], id: \.self) { Text($0).tag($0) } }.pickerStyle(.segmented).padding(.horizontal).padding(.bottom, 10)
            Divider()
            switch tab {
            case "Files": FilesView(workspace: workspace)
            case "Walkthroughs": WalkthroughsView()
            default: ConversationView(workspace: workspace)
            }
        }.onChange(of:app.selectedVersion) { _, value in if value != nil {tab="Walkthroughs"} }.sheet(isPresented: $showReview) {
            VStack(alignment: .leading, spacing: 14) {
                Text("Submit your review").font(.title2)
                Text("Pinned to \(workspace.pull.head.sha.prefix(8)). Comments stay saved if submission fails.").foregroundStyle(.secondary)
                ForEach(app.local.drafts) { draft in
                    HStack { Text("\(draft.path):\(draft.line) (\(draft.side))"); Spacer(); Text(draft.commit == workspace.pull.head.sha ? "Ready" : "Needs re-anchoring").foregroundStyle(draft.commit == workspace.pull.head.sha ? Color.secondary : Color.red) }
                }
                MarkdownComposer(text: $reviewBody)
                Picker("Review", selection: $reviewEvent) {
                    Text("Comment").tag("COMMENT"); Text("Approve").tag("APPROVE"); Text("Request changes").tag("REQUEST_CHANGES"); Text("Save pending review on GitHub").tag("PENDING")
                }
                HStack { Button("Cancel") { showReview = false }; Spacer(); Button("Submit") { app.perform { try await app.submitReview(event: reviewEvent, body: reviewBody); reviewBody = ""; showReview = false } }.buttonStyle(.borderedProminent) }
                if let error = app.error { Text(error).foregroundStyle(.red).textSelection(.enabled) }
            }.padding(24).frame(width: 650).disabled(app.busy)
        }
    }
}
struct ConversationView: View {
    @EnvironmentObject var app: AppModel
    let workspace: Workspace
    @State private var comment = ""
    @State private var description = ""
    @State private var editDescription = false
    @State private var reviewers = ""
    @State private var teams = ""
    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 20) {
                HStack { Text("Description").font(.headline); Spacer(); if String(workspace.pull.user.id) == app.identity?.id || workspace.permissions["push"] == true { Button("Edit") { description = workspace.pull.body ?? ""; editDescription = true } } }
                if editDescription {
                    MarkdownComposer(text: $description)
                    HStack { Button("Cancel") { editDescription = false }; Button("Save description") { app.perform { try await app.action(["action":.string("description"),"body":.string(description)]); editDescription = false } } }
                } else { MarkdownBlock(source: workspace.pull.body ?? "_No description._") }
                DisclosureGroup("Commits (\(workspace.commits.count))") {
                    ForEach(workspace.commits) { commit in NativeText(text: .constant("\(commit.sha)\n\(commit.commit.message)"), onAsk: { text, _, _ in select(text, revision: commit.sha) }).frame(height: 65) }
                }
                DisclosureGroup("Review status") {
                    ForEach(workspace.reviews) { review in
                        VStack(alignment: .leading) {
                            Text("@\(review.user.login) · \(review.state ?? "")").font(.headline)
                            if let body = review.body, !body.isEmpty { MarkdownBlock(source: body) }
                            if review.state == "PENDING", String(review.user.id) == app.identity?.id {
                                HStack {
                                    ForEach(["COMMENT","APPROVE","REQUEST_CHANGES"], id: \.self) { event in Button(event.replacingOccurrences(of: "_", with: " ").capitalized) { app.perform { try await app.action(["action":.string("submit-review"),"reviewId":.number(Double(review.id)),"event":.string(event),"body":.string("")]) } } }
                                    Button("Discard pending review", role: .destructive) { app.perform { try await app.action(["action":.string("delete-review"),"reviewId":.number(Double(review.id))]) } }
                                }
                            }
                        }.padding(.vertical, 8)
                    }
                }
                DisclosureGroup("Request reviewers") {
                    TextField("GitHub usernames, separated by commas", text: $reviewers)
                    TextField("Team slugs, separated by commas", text: $teams)
                    Button("Remove review requests") { app.perform { try await app.action(["action":.string("remove-reviewers"),"reviewers":names(reviewers),"teams":names(teams)]) } }
                    Button("Request reviews") { app.perform { try await app.action(["action":.string("request-reviewers"),"reviewers":names(reviewers),"teams":names(teams)]) } }
                }
                Divider(); Text("Conversation").font(.headline)
                ForEach(workspace.comments) { comment in CommentCard(id: comment.id, author: comment.user.login, authorId: String(comment.user.id), source: comment.body ?? "", kind: "issue") }
                ForEach(workspace.threads) { thread in ThreadCard(thread: thread) }
                Text("Add a comment").font(.headline)
                MarkdownComposer(text: $comment)
                Button("Comment on GitHub") { app.perform { try await app.action(["action":.string("comment"),"body":.string(comment)]); comment = "" } }.disabled(comment.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
            }.padding(18)
        }
    }
    private func names(_ text: String) -> JSONValue { .array(text.split(separator:",").map { .string($0.trimmingCharacters(in:.whitespacesAndNewlines)) }.filter { !$0.string.isEmpty }) }
    private func select(_ text: String, revision: String) { app.addSelection(SelectionContext(text:text,url:app.selectedPull?.url.absoluteString ?? "",revision:revision)) }
}
struct CommentCard: View {
    @EnvironmentObject var app: AppModel
    let id: Int64; let author: String; let authorId: String; let source: String; let kind: String
    @State private var editing = false
    @State private var draft = ""
    @State private var confirmDelete = false
    var body: some View {
        VStack(alignment:.leading,spacing:8) {
            HStack { Text("@\(author)").font(.headline); Spacer()
                if authorId == app.identity?.id || author == app.identity?.login {
                    Button("Edit") { draft = source; editing = true }
                    Button("Delete", role:.destructive) { confirmDelete = true }
                }
            }
            if editing {
                MarkdownComposer(text:$draft)
                HStack { Button("Cancel") { editing = false }; Button("Save") { app.perform { try await app.action(["action":.string("edit-comment"),"kind":.string(kind),"commentId":.number(Double(id)),"body":.string(draft)]); editing = false } } }
            } else { MarkdownBlock(source:source) }
        }.padding(12).background(.quaternary.opacity(0.3),in:RoundedRectangle(cornerRadius:8))
        .confirmationDialog("Delete this GitHub comment?",isPresented:$confirmDelete) { Button("Delete comment",role:.destructive) { app.perform { try await app.action(["action":.string("delete-comment"),"kind":.string(kind),"commentId":.number(Double(id))]) } } }
    }
}
struct ThreadCard: View {
    @EnvironmentObject var app: AppModel
    let thread: ReviewThread
    @State private var reply = ""
    @State private var confirmSuggestion = false
    var body: some View {
        VStack(alignment:.leading,spacing:10) {
            HStack { Text("\(thread.path):\(thread.line.map(String.init) ?? "file")").font(.headline); Spacer(); if thread.isOutdated { Text("Outdated").foregroundStyle(.orange) }; if thread.isResolved { Text("Resolved").foregroundStyle(.secondary) } }
            ForEach(thread.comments.nodes) { comment in
                CommentCard(id:comment.databaseId ?? 0,author:comment.author?.login ?? "ghost",authorId:"",source:comment.body,kind:"review")
                if comment.body.contains("```suggestion"), let id = comment.databaseId, !thread.isOutdated, !thread.isResolved {
                    Toggle("Include suggestion in batch",isOn:Binding(get:{app.selectedSuggestions.contains(id)},set:{ if $0 { app.selectedSuggestions.insert(id) } else { app.selectedSuggestions.remove(id) } }))
                    Button("Apply suggestion…") { confirmSuggestion = true }
                        .confirmationDialog("Commit this suggestion to the PR branch?",isPresented:$confirmSuggestion) {
                            Button("Apply and commit") { app.perform { try await app.action(["action":.string("apply-suggestions"),"commentIds":.array([.number(Double(id))])]) } }
                        }
                }
            }
            MarkdownComposer(text:$reply)
            HStack {
                Button("Reply") { if let id=thread.comments.nodes.first?.databaseId { app.perform { try await app.action(["action":.string("reply"),"commentId":.number(Double(id)),"body":.string(reply)]); reply="" } } }.disabled(reply.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                Spacer()
                if thread.viewerCanResolve || thread.viewerCanUnresolve { Button(thread.isResolved ? "Reopen":"Resolve") { app.perform { try await app.action(["action":.string(thread.isResolved ? "reopen":"resolve"),"threadId":.string(thread.id)]) } } }
            }
        }.padding(12).overlay(RoundedRectangle(cornerRadius:8).stroke(.quaternary))
    }
}

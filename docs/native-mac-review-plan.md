# Native Mac PR review plan

Deliver a native macOS app an individual can use to review GitHub pull requests, generate walkthroughs with their own AI account, and publish walkthroughs that teammates can open in a browser. The planning baseline is commit `c478761` on the `native-mac-review` worktree created with `gwork`.

## Product and access rules

- Build the inbox, diff viewer, navigation, review composer, and AI thread interface in SwiftUI or AppKit. Use a bounded `WKWebView` where needed for rich content.
- GitHub remains authoritative for review state. Submit actions as the signed-in GitHub user and show actions taken on GitHub in the app.
- Use the base repository of the PR for repository identity, including fork PRs. Check the caller’s current GitHub permissions and GitHub App access for every protected read and mutation. Apply the permissions for the specific action.
- During the individual release, GitHub authorization is sufficient for both personal and organization repositories. A reviewer with GitHub read access can publish their own walkthrough when the GitHub App covers the repository. Model the future seat policy now and leave its enforcement inactive.
- When billing is enabled, writes through the app against covered organization or enterprise PRs require both an active seat and the appropriate GitHub permissions. Personal repositories remain exempt from seat requirements. GitHub-authorized readers can open published walkthroughs without a seat.

## Data model

Use the private Postgres schema and portable API in the [sharing spike](../supabase/README.md). Supabase Edge Functions are the hosted runtime. Keep the Node adapter working against the same contract. The [previous sharing design](local-generation-and-sharing.md) supplies the session, snapshot, and publishing foundations. This plan updates its publisher permission and launch scope.

| Record | Identity and lifecycle |
| --- | --- |
| GitHub connection and app session | Key identity by GitHub’s numeric user ID. Encrypt GitHub credentials server-side. Issue revocable browser and Mac sessions. Keep the Mac session in Keychain. |
| Repository and PR | Use GitHub’s stable repository ID and PR number. Resolve current owner, canonical names, and installation access from GitHub. |
| PR snapshot and walkthrough scope | Pin the base, head, and merge base. Record the scope and exact comparison endpoints for full-PR, since-last-review, and explicit ranges. Store the changed-file manifest and paths on each side, including renames and deletions. |
| Published walkthrough version | Reference the snapshot and scope. Store immutable Markdown and structured content, publisher identity, timestamps, validation status, provenance, and a digest. Each edit creates a new version. A version link always identifies the same content. |
| Publication attempt | Enforce a unique idempotency key per publisher and request. Commit the version and its idempotency record atomically. A retry returns the same version. |
| Billing account and owner mapping | Give the billing account an internal ID. Link verified GitHub organizations by stable IDs. An enterprise account can cover several verified organizations. Each organization has at most one effective billing account. |
| Billing membership and seat history | Link GitHub user IDs to billing accounts with an admin or member role and effective dates for seat assignment. Admins invite or add members. Count one flat-price seat per assigned user within the account, including when it covers multiple organizations. |
| Usage event | Record successful publications and reviewer activity for reporting. Store the applicable billing account at event time when one exists. Allow no account for personal repositories and for individual use before onboarding. Deduplicate retried actions. Billing totals use seat history. |
| Private local state | Save walkthrough drafts and history, scratch edits, AI threads, messages, and attachments on the Mac. Keep local records separated by signed-in identity and scope AI threads to a PR. |

Put the future seat check at the server’s write authorization boundary, after resolving the repository’s current owner and the action’s GitHub permissions. Leave the seat-check blocks inactive for the individual release. Resolve billing automatically from repository ownership when activated. On transfer, use the new owner’s policy for future writes and preserve historical usage attribution. Version links continue to follow current GitHub repository access.

## Implementation sequence

### 1. Establish native sign-in and the review workspace

- Create the macOS target and a typed API client. Connect sign-in through the system browser, with short-lived pairing and revocable sessions. Keep provider credentials and database access on the backend.
- Load the inbox, PR descriptions, commits, conversations, and changed files. Support split and unified diffs, file and whitespace filters, expandable context, and viewed progress.
- Preserve the existing web and CLI entry points. Reuse the current API behavior, diff fixtures, and review actions where their contracts fit the Mac client.

### 2. Complete GitHub review and Markdown parity

- Support file, line, and line-range comments, immediate comments, pending reviews, replies, edits, deletes, resolve and reopen, and outdated conversations. Include review requests and submission as comment, approve, or request changes.
- Support creating suggestions and applying them individually or in batches with GitHub-equivalent commit, attribution, and thread behavior. Verify API support early with disposable PRs. Track any gaps against the release checklist until the observable workflow passes.
- Bind draft review comments to a commit, path, side, and line range. Recheck the PR revision on submit. Preserve the draft and surface stale anchors when the PR changes.
- Preserve raw Markdown and use a common rendering contract across Mac previews, saved content, and the browser viewer. Include authoring for review comments, walkthroughs, and PR descriptions when the user has permission to edit the PR. Cover CommonMark and GitHub Flavored Markdown, plus GitHub’s surface-specific behavior for tables, task lists, autolinks, mentions, issue links, alerts, footnotes, syntax highlighting, images, math, Mermaid, and review suggestions. Test repository-relative links, nested content, and safe HTML handling. Keep repository context for links and mentions.
- Treat merging, labels, and assignees as PR administration. Review parity covers the reviewer and author feedback loop. [GitHub review workflows](https://docs.github.com/en/pull-requests/how-tos/review-pull-requests) · [GFM specification](https://github.github.com/gfm/) · [GitHub formatting reference](https://docs.github.com/en/get-started/writing-on-github/getting-started-with-writing-and-formatting-on-github/basic-writing-and-formatting-syntax)

### 3. Port walkthroughs and add selection-based AI

- Reuse the existing local generation and validation pipeline through a local subprocess interface. Support the user’s installed Codex or Claude CLI. Carry over full-PR, since-last-review, and explicit range generation, linked source, scratch editing, and saved history. Preserve the current full-review completion baseline.
- Offer **Ask AI** from selectable text throughout the workspace, including raw and rendered Markdown, code and diffs, PR descriptions, comments, walkthroughs, and prior AI replies. Allow users to attach images or diagrams as objects when the selected model can accept them.
- Show the exact selected content before sending. Preserve a source link and, where available, the source Markdown. Code attachments carry the commit, file, diff side, and line range. Keep the captured revision visible when the PR advances.
- Let the reviewer start a new thread or add the selection to an existing thread for that PR. Save threads and attachments locally across restarts. Use the reviewer’s configured local CLI and send context on explicit submit. Keep the private transcript and scratch content outside the walkthrough publication payload.

### 4. Finish publishing, discovery, and browser viewing

- Promote the read spike to authenticated snapshot registration, authoring, and discovery. Keep least-privilege database grants and reuse the access check on index, version, and pinned source endpoints. Validate uploads against the exact scope and changed-file manifest. Keep old version links and legacy records accessible under their existing authorization rules.
- Add an explicit **Publish to repository** action in the Mac app. Name the PR, revision, publisher, and audience. Persist the idempotency key before sending so a lost response can be retried without generating or publishing twice.
- Show current and historical walkthroughs under the PR in the Mac app. Provide a version-specific HTTPS link into the authenticated browser reader and a way to open that same version in the Mac app. Keep old revisions clearly identified when the PR advances.
- Apply additive schema changes for billing accounts, owner mappings, and seats during backend work. Defer billing admin workflows, payments, and seat enforcement until the individual product works end to end.

## Release verification

| Scenario | Expected result |
| --- | --- |
| Individual with GitHub access and no billing account | Can review in the Mac app, use AI, generate and publish walkthroughs for eligible personal and organization repos, and reopen them after restarting. |
| GitHub review round trip | A review submitted in the Mac app appears under that reviewer’s identity on GitHub. Browser replies, resolution, and review state appear in the app. Drafts survive failed or stale submissions. |
| Shared walkthrough | A second GitHub-authorized user opens the same pinned version in the browser with the author’s Mac offline. An unrelated user is denied. Revoking access blocks the next online read. |
| Versions and retries | Editing publishes a new version and the original link still resolves. Concurrent publication retries create one version. Full, since-last-review, and explicit range scopes retain their exact comparison endpoints. |
| Markdown | The same fixtures pass in the compose preview, saved Mac view, and browser reader. Copying source preserves the submitted Markdown. |
| Selection and AI | Text, code, and rendered Markdown can start or continue a thread. Attachments retain their source revision, threads persist locally, and the walkthrough payload excludes chat history. |
| Billing model | Verified owner mappings are unambiguous. Seat history supports flat per-seat pricing. Usage retains its historical account on transfer. The individual release works without a seat record. |
| Backend deployment | Supabase and Node pass the same contract suite. A deployment test with real GitHub identities exercises access, sign-in, and private schema exposure. |

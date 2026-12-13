# PR Review for macOS

Native SwiftUI/AppKit review workspace with a bounded, nonpersistent WKWebView for Markdown. Requires macOS 14+, Xcode command-line tools, Node 22+, and a deployed sharing API. The existing browser and CLI remain available independently.

## Build and run

From this checkout:

```sh
cd app
npm ci
cd ..
bash macos/scripts/build-app.sh
open 'macos/build/PR Review.app'
```

The script builds the shared Markdown bundle, compiles a release executable, assembles the `.app`, registers the `prreview://walkthrough/UUID` URL scheme, and signs it ad hoc. Set `PR_REVIEW_SIGNING_IDENTITY` to your Developer ID identity for a signed build. Distribution notarization is a separate release operation. GitHub Actions builds the app on a Mac and saves a downloadable artifact.

In Settings, choose the explicit sharing API URL (for Supabase, `https://PROJECT.supabase.co/functions/v1/sharing`). Sign-in opens your system browser; enter the displayed ten-character code and approve the Mac connection. The Mac stores its session in Keychain, scoped to that service. Sign out before switching services.

For local generation, install and sign in to `gh` and either `codex` or `claude`. Choose this checkout's `app/bin/pr-native-bridge.js` in Settings. The app invokes it once per operation over stdin/stdout with `/usr/bin/env node`; it never opens a local HTTP listener. The bridge uses the Mac's GitHub CLI account for evidence and your installed model CLI for generation. The sharing account displayed in the publication sheet determines publication identity and access. These accounts can differ.

## Workflows

- Choose a repository, then a PR. Overview loads the description, commits, GitHub comments, reviews and review threads. Refresh retrieves actions taken on GitHub.
- Files supports split/unified diffs, filename filters, whitespace filtering, pinned source expansion, local scratch editing and GitHub viewed-file state. Add file/line/range comments immediately or save line comments into a review. Stale drafts retain their captured head and require explicit re-anchoring.
- Submit a comment, approval, changes request or pending review. Edit/delete your comments, reply, resolve/reopen threads and request/remove reviewers. Suggested changes can be committed individually or in one non-forced batch. The backend derives replacements and coauthor attribution from the GitHub comments; it rejects outdated, overlapping, non-head or non-text suggestions.
- Generate full-PR, since-last-completed-review or inclusive commit-range walkthroughs locally. Only completing a current full walkthrough updates the local baseline. Local history and edited versions survive restarts.
- Select text and use **Ask AI about selection** in native text or rendered Markdown. Review the captured text, source Markdown, revision and code anchors before sending. Start a thread or choose an existing thread for this PR. Images can be explicitly attached to a model that supports them. Rendered images and diagrams also have an **Attach diagram or image to AI** context action, which previews the captured object before sending. Questions, replies and attachments stay in local state.
- **Publish to repository** freezes an allowlisted payload and retry key on disk, then confirms the PR, revision, publisher and GitHub-authorized audience. Retrying an uncertain response uses that exact payload. Editing a previously published local result creates a new local version. Shared history opens pinned versions and source. Links work in the authenticated browser reader or registered Mac app.

Local state lives under `~/Library/Application Support/PR Review`, separated by sharing service, numeric GitHub user ID and stable repository/PR identity. It includes drafts, threads, scratch edits, viewed progress and publication attempts. Owner-only file modes protect it from other local users. Publication uploads no chat history, image attachments, scratch edits, model credentials or arbitrary files.

## Verification

```sh
swift test --package-path macos
```

The portable core tests also run on Linux and cover diff coordinates, scoped publication allowlisting and local identity isolation. The macOS CI job compiles the SwiftUI/AppKit target and packages the app. Live GitHub review, Keychain, system-browser pairing and interactive accessibility/selection checks still require the release scenarios in [the implementation notes](../docs/native-mac-review-implementation.md). A successful build does not establish those live workflows.

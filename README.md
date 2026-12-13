# prreview

PR Walkthrough is a GitHub-connected review workspace with a PR inbox, team collaboration, manual walkthrough generation with harness/model selection, a GitHub-style diff view, linked code, an embedded editor, Markdown/Mermaid/Excalidraw, and contextual chat. It also includes a local CLI and a credential-free interactive demo. The redesign follows the Notion spec, excluding the later agent-memory feature.

See [the app README](app/README.md) for setup and development instructions.

See the [local generation and sharing design](docs/local-generation-and-sharing.md) for the proposed shared backend, GitHub access checks, and implementation plan that preserves local CLI generation.

The [Supabase runtime spike](supabase/README.md) contains the portable sharing contracts, private-schema migration, and authenticated read API, with a Node fallback and database verification instructions.

The [native macOS app](macos/README.md) and [portable sharing service](docs/native-mac-review-implementation.md) implement the individual review workflow, private local AI threads and repository-authorized published walkthroughs.
